"""Model-agnostic CLI driver registry and unified stream parser.

One owner for selecting a backend (Claude Code `claude -p`, Antigravity `agy -p`),
preparing isolated per-session invocations, and normalizing their stream-json outputs
so sessions, handoff, recovery, and usage accounting work identically across models.
"""
import contextlib
import json
import os
from pathlib import Path
import re
import sys

from . import exe

# Claude Code loads project memory/CLAUDE.md unless explicitly disabled.
CLAUDE_NO_NOTES = {"CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1", "CLAUDE_CODE_DISABLE_CLAUDE_MDS": "1"}
# A run's requests come seconds apart, so the 5-minute prompt cache stays warm; its writes cost 1.25x input against
# 2x for the 1-hour cache Claude Code uses otherwise (Anthropic prompt-caching pricing).
CLAUDE_CACHE = {"FORCE_PROMPT_CACHING_5M": "1"}

# Friendly model aliases -> canonical backend model names.
AGY_ALIASES = {
    "hydrogen": "gemini-4-hydrogen",
    "neon": "gemini-4-neon",
    "carbon": "gemini-4-carbon",
}
AGY_EFFORTS = ("low", "medium", "high", "xhigh")

# Built-in Antigravity browser tools that must not bypass Formwright's Patchright/MCP browser.
AGY_BUILTIN_BROWSER_TOOLS = frozenset({
    "browser_click_element", "browser_drag_pixel_to_pixel", "browser_get_dom",
    "browser_get_network_request", "browser_input", "browser_list_network_requests",
    "browser_mouse_down", "browser_mouse_up", "browser_move_mouse", "browser_press_key",
    "browser_refresh_page", "browser_resize_window", "browser_scroll", "browser_scroll_dom",
    "browser_select_option", "browser_subagent", "capture_browser_console_logs",
    "capture_browser_screenshot", "click_browser_pixel", "execute_browser_javascript",
    "list_browser_pages", "open_browser_url", "read_browser_page",
})

# Keep command-line prompts comfortably below Linux MAX_ARG_STRLEN (128 KiB).
AGY_INLINE_PROMPT_MAX = 60_000

TOOL_PREFIX = re.compile(r"^mcp__\w+?__")
QUOTA_RE = re.compile(r"usage.?limit|rate.?limit|quota.*(exceed|exhaust|limit|reach)|too many requests|429", re.I)


def default_model():
    """Configured default model for the worker and live runs."""
    return (os.environ.get("FORMWRIGHT_MODEL") or "haiku").strip()


def resolve(model=None, effort=None):
    """Resolve a model specifier into (backend_name, canonical_model_name).

    Explicit prefixes (`agy:...`, `claude:...`) override auto-detection.
    Gemini/Hydrogen/Neon/Carbon names route to `agy`; Haiku/Sonnet/Opus/Claude names route to `claude`.
    """
    raw = (model or default_model()).strip()
    eff = (effort or os.environ.get("FORMWRIGHT_PLAIN_EFFORT") or "medium").strip().lower()
    if ":" in raw:
        prefix, _, rest = raw.partition(":")
        p = prefix.strip().lower()
        if p in ("agy", "gemini", "antigravity"):
            return "agy", _agy_model_name(rest.strip(), eff)
        if p == "claude":
            return "claude", rest.strip()
    low = raw.lower()
    if low in AGY_ALIASES or low.startswith(("gemini-", "gemini_", "hydrogen", "neon", "carbon")):
        return "agy", _agy_model_name(raw, eff)
    return "claude", raw


def _agy_model_name(name, effort):
    low = name.lower()
    if low in AGY_ALIASES:
        base = AGY_ALIASES[low]
        e = effort if effort in AGY_EFFORTS else "medium"
        if base == "gemini-4-carbon" and e == "xhigh":
            e = "high"
        return f"{base}-{e}"
    for alias, base in AGY_ALIASES.items():
        if low.startswith(alias + "-"):
            suffix = low.removeprefix(alias + "-")
            return f"{base}-{suffix}"
    return name


def backend_of(model=None):
    return resolve(model)[0]


def _normalize_agy_mcp(mcp):
    """Convert Formwright MCP config ({mcpServers: {name: {command/args/env | type:http,url}}})
    into Antigravity's mcp_config.json schema, preserving real HOME for child processes."""
    real_home = str(Path.home())
    out = {}
    for name, entry in (mcp or {}).get("mcpServers", {}).items():
        if entry.get("url") or entry.get("serverUrl"):
            out[name] = {"url": entry.get("url") or entry.get("serverUrl")}
            if entry.get("headers"):
                out[name]["headers"] = dict(entry["headers"])
        else:
            child_env = {"HOME": real_home, **(entry.get("env") or {})}
            out[name] = {
                "command": entry["command"],
                "args": list(entry.get("args") or []),
                "env": child_env,
            }
    return {"mcpServers": out}


class ClaudeDriver:
    name = "claude"

    def prepare(self, prompt, *, model, effort, system, mcp, schema, budget, cwd,
                settings=None, allowed_tools=None, disallowed_tools=None, deny_paths=(),
                env=None, stream=None, split_tokens=0, control=None, started_at=None, timeout=None,
                builtin_tools=None):
        _, canonical = resolve(model, effort)
        tools_arg = "" if builtin_tools is None else ",".join(builtin_tools)
        cmd = [exe("claude"), "-p", prompt, "--model", canonical, "--effort", effort,
               "--system-prompt", system, "--tools", tools_arg]
        if mcp is not None:
            cmd += ["--mcp-config", json.dumps(mcp), "--strict-mcp-config"]
        if allowed_tools:
            cmd += ["--allowedTools", ",".join(allowed_tools) if isinstance(allowed_tools, (list, tuple)) else allowed_tools]
        if disallowed_tools:
            dis = ",".join(disallowed_tools) if isinstance(disallowed_tools, (list, tuple)) else disallowed_tools
            cmd += ["--disallowedTools", dis]
        merged_settings = settings
        if deny_paths:
            base = json.loads(settings) if settings else {}
            base["permissions"] = {"deny": list(deny_paths)}
            merged_settings = json.dumps(base)
        if merged_settings:
            cmd += ["--settings", merged_settings]
        cmd += ["--setting-sources", "", "--disable-slash-commands", "--no-session-persistence",
                "--max-budget-usd", str(budget), "--json-schema", json.dumps(schema),
                "--verbose", "--output-format", "stream-json"]
        run_env = {**CLAUDE_NO_NOTES, **CLAUDE_CACHE, **(env or {})}
        return cmd, run_env, None


class AgyDriver:
    name = "agy"

    def prepare(self, prompt, *, model, effort, system, mcp, schema, budget, cwd,
                settings=None, allowed_tools=None, disallowed_tools=None, deny_paths=(),
                env=None, stream=None, split_tokens=0, control=None, started_at=None, timeout=None,
                builtin_tools=None):
        _, canonical = resolve(model, effort)
        d = Path(cwd)
        d.mkdir(parents=True, exist_ok=True)
        real_home = Path.home()

        # Isolated HOME per run: symlinks ~/.gemini/antigravity-cli for auth/daemon,
        # while giving this run its own clean mcp_config.json without personal GEMINI.md.
        agy_home = d / ".agy-home"
        cfg_dir = agy_home / ".gemini" / "config"
        cfg_dir.mkdir(parents=True, exist_ok=True)
        cli_link = agy_home / ".gemini" / "antigravity-cli"
        real_cli = real_home / ".gemini" / "antigravity-cli"
        if not cli_link.exists() and not cli_link.is_symlink():
            cli_link.symlink_to(real_cli)
        (cfg_dir / "mcp_config.json").write_text(json.dumps(_normalize_agy_mcp(mcp), indent=2), encoding="utf-8")

        # Put system instructions in workspace rules so they stay cleanly separated from the user task.
        rules_dir = d / ".agents" / "rules"
        rules_dir.mkdir(parents=True, exist_ok=True)
        mcp_note = (
            "\n\nTOOL ROUTING (call_mcp_tool):\n"
            "- Use `ServerName: \"pw\"` for ALL browser actions; NEVER use built-in browser tools (`open_browser_url`, etc.).\n"
            "- Use `ServerName: \"applicant\"` for applicant/account tools.\n"
            "- When reading saved snapshots (`mcp/page-*.yml`) or earlier logs, use `read_file` with a large line range "
            "(e.g. StartLine: 1, EndLine: 800) in one call rather than small slices, or `grep_search`.\n"
            "- Batch `formwright_fill` to at most ~10 fields per call so each call finishes well within the tool timeout; "
            "do not call `browser_evaluate` in parallel with `formwright_fill`.\n"
            "\nCORE MCP TOOL SIGNATURES (* = required; do not waste turns reading .json schema files for these):\n"
            "pw:\n"
            "- browser_navigate(url*)\n"
            "- browser_snapshot(boxes?, depth?, target?)\n"
            "- browser_click(target*, element?, doubleClick?, button?)\n"
            "- browser_type(target*, text*, element?, submit?, slowly?)\n"
            "- browser_press_key(key*)\n"
            "- browser_select_option(target*, values*, element?)\n"
            "- browser_file_upload(paths*)\n"
            "- browser_wait_for(time?, text?, textGone?)\n"
            "- browser_tabs(action*, index?, url?)\n"
            "- browser_take_screenshot(fullPage?, scale?, target?, element?)\n"
            "- browser_evaluate(function*, target?, element?)\n"
            "- browser_run_code_unsafe(code*)\n"
            "- browser_mouse_click_xy(x*, y*, button?, clickCount?)\n"
            "- formwright_fill(fields*: [{target*, value*, name?}])\n"
            "- workday_read_page() | workday_fill_page(answers*, rowSections?, openRowSections?) | workday_save_continue(checkedEmptySections?)\n"
            "applicant:\n"
            "- job_found(employer*, job_title*, place?, requisition_id?)\n"
            "- site_login(url*, employer?, purpose?, new_password?, rules?)\n"
            "- applicant_context()\n"
            "- writing_context()\n"
            "- read_email(query?)\n"
            "- ask_applicant(questions*: [{question*, options?, multiple?, why?, action?}])\n"
            "- ready_to_send(employer*, job_title*, summary*, review*: {url*, resume*: {status*, evidence*}, "
            "education*: {status*, evidence*}, experience*: {status*, evidence*}, required_answers*: {status*, evidence*}, "
            "known_omissions*: [{importance*, detail*, reason*}], unresolved*: [string], choices?: [string]}) "
            "(status: \"complete\"|\"not_offered\"|\"unresolved\"; importance: \"core\"|\"optional\"; evidence/detail/reason >= 8 chars)\n"
            "- submission_result(status*: \"confirmed\"|\"not_sent\"|\"uncertain\", evidence*)\n"
            "- email_application(employer*, job_title*, recipient*, subject*, body*, instructions*, source_url*)\n"
            "- request_help(reason*, attempted*, remaining_work*, give_up?)\n"
        )
        (rules_dir / "AGENTS.md").write_text(system + mcp_note, encoding="utf-8")

        # Write lifecycle hooks for secret/tool gating and session splitting + clock notes.
        handoff_py = Path(__file__).resolve().with_name("handoff.py")
        hooks_cfg = {
            "formwright-guard": {
                "PreToolUse": [{
                    "matcher": "*",
                    "hooks": [{"type": "command", "command": f'"{sys.executable}" "{handoff_py}" --agy-pre-tool', "timeout": 15}],
                }],
                "PostInvocation": [{
                    "type": "command",
                    "command": f'"{sys.executable}" "{handoff_py}" --agy-post-invocation',
                    "timeout": 15,
                }],
            }
        }
        (d / ".agents" / "hooks.json").write_text(json.dumps(hooks_cfg, indent=2), encoding="utf-8")

        schema_path = d / ".agy-schema.json"
        schema_path.write_text(json.dumps(schema), encoding="utf-8")

        # Avoid Linux MAX_ARG_STRLEN (128 KiB) on large continuation prompts.
        if len(prompt.encode("utf-8")) > AGY_INLINE_PROMPT_MAX:
            prompt_file = d / "task-prompt.txt"
            prompt_file.write_text(prompt, encoding="utf-8")
            prompt_arg = f"Read {prompt_file} completely using read_file and execute every instruction in it."
        else:
            prompt_arg = prompt

        cmd = [
            exe("agy"),
            "--model", canonical,
            "--output-format", "stream-json",
            "--json-schema", str(schema_path),
            "--dangerously-skip-permissions",
            "--disable-slash-commands",
            "-p", prompt_arg,
        ]

        # Extract plain disallowed tool names (strip mcp__pw__ prefix if present).
        dis_names = []
        for item in (disallowed_tools or []):
            for part in str(item).split(","):
                p = part.strip()
                if p:
                    dis_names.append(TOOL_PREFIX.sub("", p))

        # Extract filesystem prefixes to deny in PreToolUse (from Claude Read(/path/**) rules or plain paths).
        deny_prefixes = []
        for rule in (deny_paths or []):
            s = str(rule)
            m = re.match(r"^Read\((.+)\)$", s)
            if m:
                s = m.group(1).rstrip("*").rstrip("/")
                if s.startswith("//"):
                    s = s[1:]
            if s:
                deny_prefixes.append(s)

        run_env = {
            **(env or {}),
            "HOME": str(agy_home),
            "FORMWRIGHT_REAL_HOME": str(real_home),
            "FORMWRIGHT_AGY_DISALLOWED": ",".join(sorted(set(dis_names))),
            "FORMWRIGHT_AGY_DENY_PATHS": json.dumps(deny_prefixes),
        }
        return cmd, run_env, None


DRIVERS = {
    "claude": ClaudeDriver(),
    "agy": AgyDriver(),
}


def get(model=None):
    return DRIVERS[backend_of(model)]


# ---------------------------------------------------------------- unified stream-json helpers

def _iter_json(stream_or_text, *, is_path=True):
    try:
        text = Path(stream_or_text).read_text(encoding="utf-8", errors="replace") if is_path else stream_or_text
    except OSError:
        return
    for line in text.splitlines():
        if not line.strip():
            continue
        with contextlib.suppress(ValueError):
            obj = json.loads(line)
            if isinstance(obj, dict):
                yield obj


def _text(content):
    if isinstance(content, str):
        return content
    return "\n".join(c.get("text", "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text")


def _agy_tool_name(tool_name, params):
    """Normalize an agy tool call into Formwright's canonical tool name (mcp__<server>__<tool> or builtin)."""
    if tool_name == "call_mcp_tool" and isinstance(params, dict):
        srv = params.get("ServerName") or params.get("serverName") or params.get("server_name") or ""
        tname = params.get("ToolName") or params.get("toolName") or params.get("tool_name") or ""
        if srv and tname:
            # Strip plugin prefix if present (e.g. formwright-run_pw -> pw)
            if srv.endswith("_pw"):
                srv = "pw"
            elif srv.endswith("_applicant"):
                srv = "applicant"
            return f"mcp__{srv}__{tname}"
        if tname:
            return tname
    return tool_name or ""


def _agy_tool_input(tool_name, params):
    if tool_name == "call_mcp_tool" and isinstance(params, dict):
        args = params.get("Arguments")
        if isinstance(args, dict):
            return args
        args = params.get("arguments")
        if isinstance(args, dict):
            return args
    return params if isinstance(params, dict) else {}


def count_calls(stream_text):
    """Count tool invocations across either Claude or agy stream-json text."""
    if '"event":"step_update"' in stream_text or '"event": "step_update"' in stream_text:
        return len(re.findall(r'"state"\s*:\s*"DONE"[^}]*"step_type"\s*:\s*"tool"', stream_text))
    return stream_text.count('"type":"tool_use"')


def last_tool(stream_text):
    """Name of the most recent MCP/browser tool invoked in stream_text, or None."""
    tail = stream_text[-25000:]
    if '"event":"step_update"' in tail or '"event": "step_update"' in tail:
        found = re.findall(r'"ToolName"\s*:\s*"([^"]+)"', tail)
        if found:
            return found[-1]
        found = re.findall(r'"tool_name"\s*:\s*"([^"]+)"', tail)
        return found[-1] if found else None
    found = re.findall(r'"type":"tool_use","id":"[^"]*","name":"mcp__\w+?__(\w+)"', tail)
    return found[-1] if found else None


def last_request_tokens(stream_path):
    """Context size of the last model request in a session stream (Claude or agy)."""
    size = 0
    for m in _iter_json(stream_path, is_path=True):
        if m.get("type") == "assistant":
            u = (m.get("message") or {}).get("usage") or {}
            ctx = sum(u.get(k) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
            if ctx:
                size = ctx
        elif m.get("event") == "step_update":
            su = m.get("step_update") or {}
            u = su.get("usage") or {}
            if isinstance(u, dict) and u:
                ctx = (u.get("input_tokens") or 0) + (u.get("cache_read_tokens") or 0)
                if ctx:
                    size = ctx
    return size


def extract_blocks(streams):
    """Yield normalized Claude-shaped content blocks ({type: tool_use|tool_result, ...}) from one or more streams."""
    for stream in streams:
        for m in _iter_json(stream, is_path=True):
            # Claude format
            content = (m.get("message") or {}).get("content")
            if isinstance(content, list):
                for c in content:
                    if isinstance(c, dict):
                        yield c
                continue
            # Agy format
            if m.get("event") == "step_update":
                su = m.get("step_update") or {}
                if su.get("step_type") == "tool" and su.get("state") == "DONE":
                    info = su.get("tool_info") or {}
                    raw_name = info.get("name") or su.get("tool_name") or ""
                    params = info.get("parameters") or {}
                    cid = f"agy-{su.get('step_index')}"
                    yield {
                        "type": "tool_use",
                        "id": cid,
                        "name": _agy_tool_name(raw_name, params),
                        "input": _agy_tool_input(raw_name, params),
                    }
                    yield {
                        "type": "tool_result",
                        "tool_use_id": cid,
                        "content": str(info.get("output") or ""),
                    }


def extract_actions(stream_path):
    """Return ([(tool, input, reply_text)], said_texts) from either a Claude or agy session stream."""
    calls, order, said = {}, [], []
    agy_text_buf = {}
    for m in _iter_json(stream_path, is_path=True):
        # Claude format
        if m.get("type") == "assistant":
            for c in (m.get("message") or {}).get("content") or []:
                if not isinstance(c, dict):
                    continue
                if c.get("type") == "tool_use":
                    if c["id"] not in calls:
                        order.append(c["id"])
                    calls[c["id"]] = [TOOL_PREFIX.sub("", c["name"]), c.get("input") or {}, ""]
                elif c.get("type") == "text" and c.get("text", "").strip():
                    said.append(c["text"].strip())
        elif m.get("type") == "user":
            content = (m.get("message") or {}).get("content")
            if isinstance(content, list):
                for c in content:
                    if isinstance(c, dict) and c.get("type") == "tool_result" and c.get("tool_use_id") in calls:
                        calls[c["tool_use_id"]][2] = _text(c.get("content"))
        # Agy format
        elif m.get("event") == "step_update":
            su = m.get("step_update") or {}
            stype = su.get("step_type")
            idx = su.get("step_index")
            if stype == "agent_response":
                delta = su.get("text_delta") or ""
                if delta:
                    agy_text_buf[idx] = agy_text_buf.get(idx, "") + delta
                if su.get("state") == "DONE":
                    full = agy_text_buf.pop(idx, "").strip()
                    if full:
                        said.append(full)
            elif stype == "tool" and su.get("state") == "DONE":
                info = su.get("tool_info") or {}
                raw_name = info.get("name") or su.get("tool_name") or ""
                params = info.get("parameters") or {}
                cid = f"agy-{idx}"
                norm = TOOL_PREFIX.sub("", _agy_tool_name(raw_name, params))
                if cid not in calls:
                    order.append(cid)
                calls[cid] = [norm, _agy_tool_input(raw_name, params), str(info.get("output") or "")]
    for leftover in agy_text_buf.values():
        if leftover.strip():
            said.append(leftover.strip())
    return [tuple(calls[i]) for i in order], said


def parse_result(stream_path, model):
    """Parse final result, usage, structured output, and rate-limit signals from a Claude or agy stream."""
    claude_res, agy_res, reset = None, None, None
    agy_turns = 0
    for m in _iter_json(stream_path, is_path=True):
        if m.get("type") == "result":
            claude_res = m
        elif m.get("type") == "rate_limit_event":
            info = m.get("rate_limit_info") or {}
            if info.get("status") == "rejected" and isinstance(info.get("resetsAt"), (int, float)):
                reset = info["resetsAt"]
        elif m.get("event") == "result" and isinstance(m.get("result"), dict):
            agy_res = m["result"]
        elif m.get("event") == "step_update":
            su = m.get("step_update") or {}
            if su.get("step_type") == "agent_response" and su.get("state") == "DONE":
                agy_turns += 1

    if claude_res is not None:
        u = claude_res.get("usage") or {}
        tin = sum(u.get(k) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
        out = {
            "turns": claude_res.get("num_turns"),
            "usd": claude_res.get("total_cost_usd"),
            "tokens_in": tin,
            "cache_read": u.get("cache_read_input_tokens"),
            "tokens_out": u.get("output_tokens"),
            "duration_ms": claude_res.get("duration_ms"),
        }
        so = claude_res.get("structured_output")
        if isinstance(so, dict):
            out["state"], out["note"], out["why"] = so.get("end"), so.get("note") or "", so.get("why")
            out["structured_output"] = so
        else:
            text = str(claude_res.get("result") or "").strip()[:400]
            kind = (claude_res.get("api_error") or "error") if claude_res.get("is_error") else claude_res.get("subtype")
            out["note"] = text if kind in (None, "success") else f"{kind}: {text}" if text else kind
        if claude_res.get("is_error") and claude_res.get("api_error") == "usage_limit_reached":
            out["usage_limit"] = str(claude_res.get("result") or "usage limit reached")
            if reset:
                out["usage_reset"] = reset
        return out

    if agy_res is not None:
        u = agy_res.get("usage") or {}
        cache_read = u.get("cache_read_tokens") or 0
        tin = (u.get("input_tokens") or 0) + cache_read
        tout = u.get("output_tokens") or 0
        dur_s = agy_res.get("duration_seconds")
        out = {
            "turns": agy_res.get("num_turns") or agy_turns or None,
            "usd": 0.0,  # Antigravity CLI is quota-billed; 0.0 keeps budget accounting priced.
            "tokens_in": tin,
            "cache_read": cache_read,
            "tokens_out": tout,
            "duration_ms": round(dur_s * 1000) if isinstance(dur_s, (int, float)) else None,
        }
        so = agy_res.get("structured_output")
        if not isinstance(so, dict) and agy_res.get("response"):
            with contextlib.suppress(ValueError):
                parsed = json.loads(str(agy_res["response"]).strip())
                if isinstance(parsed, dict):
                    so = parsed
        if isinstance(so, dict):
            out["state"], out["note"], out["why"] = so.get("end"), so.get("note") or "", so.get("why")
            out["structured_output"] = so
        else:
            err = str(agy_res.get("error") or agy_res.get("response") or "").strip()[:400]
            status = str(agy_res.get("status") or "").upper()
            if status == "ERROR" or agy_res.get("error"):
                out["note"] = f"error: {err}" if err else "error"
                if QUOTA_RE.search(err):
                    out["usage_limit"] = err or "usage limit reached"
            else:
                out["note"] = err
        return out

    return None


def extract_structured_output(directory, streams=None):
    """Read the latest structured_output dict from Claude or agy session streams."""
    d = Path(directory)
    paths = [Path(p) for p in streams] if streams else sorted(
        d.glob("plain*.jsonl"), key=lambda p: (p.name != "plain.jsonl", p.name)
    )
    for p in reversed(paths):
        if not p.exists():
            continue
        lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
        for line in reversed(lines):
            if '"result"' not in line:
                continue
            with contextlib.suppress(ValueError):
                m = json.loads(line)
                if m.get("type") == "result":
                    return m.get("structured_output") or {}
                if m.get("event") == "result" and isinstance(m.get("result"), dict):
                    so = m["result"].get("structured_output")
                    if isinstance(so, dict):
                        return so
                    resp = m["result"].get("response")
                    if resp:
                        with contextlib.suppress(ValueError):
                            parsed = json.loads(str(resp).strip())
                            if isinstance(parsed, dict):
                                return parsed
    return {}
