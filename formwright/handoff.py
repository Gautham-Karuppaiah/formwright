"""Session splits, continuation evidence and the searchable history of earlier sessions."""
import json
import os
import re
import sys
import time
from pathlib import Path

TOOL = re.compile(r"^mcp__\w+?__")


def claim_split(control):
    """Atomically end the current session unless a send decision is already pending."""
    from .control import change

    def claim(state):
        if state.get("send_pending") or state.get("approval_pending"):
            return False
        state["split"] = True
        return True
    return change(control, claim)


def _ctx(usage):
    return sum(usage.get(k) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))


def _drivers():
    if __package__:
        from . import drivers
        return drivers
    root = str(Path(__file__).resolve().parent.parent)
    if root not in sys.path:
        sys.path.insert(0, root)
    from formwright import drivers
    return drivers


def last_request_tokens(stream):
    """Size of the last request a session sent, from its stream-json output (Claude or agy)."""
    return _drivers().last_request_tokens(stream)


def hook_settings(stream, tokens, control=None, *, started_at=None, timeout=None):
    """--settings JSON for one session: the hook below after every tool call."""
    cmd = f'"{sys.executable}" "{Path(__file__).resolve()}"'
    env = {"FORMWRIGHT_SPLIT_STREAM": str(stream), "FORMWRIGHT_SPLIT_TOKENS": str(tokens)}
    if control:
        env["FORMWRIGHT_SESSION_CONTROL"] = str(control)
    if started_at is not None and timeout is not None:
        env["FORMWRIGHT_RUN_STARTED"] = str(started_at)
        env["FORMWRIGHT_RUN_TIMEOUT"] = str(timeout)
    hook = [{"matcher": "", "hooks": [{"type": "command", "command": cmd}]}]
    return json.dumps({"hooks": {"PostToolUse": hook, "PostToolUseFailure": hook}}), env


def _text(content):
    if isinstance(content, str):
        return content
    return "\n".join(c.get("text", "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text")


def actions(stream):
    """[(tool, input, reply text)] in order, and the model's own words, from one session's stream."""
    return _drivers().extract_actions(stream)


def _flat(v):
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return " ".join(s.split())


# Bulk replies remain in the full log. Keep the other applicant-tool receipts whole
# so a continuation can use exact secret references, applicant answers and send decisions.
BULK = {"applicant_context", "writing_context", "workday_read_page", "Grep", "Read", "read_email",
        "read_file", "run_command", "grep_search", "find_by_name", "list_dir"}
CHECKPOINT = """At a meaningful change in progress (a verified save, a new form step, or a blocker that
changes your approach), put a short paragraph in your normal text output beginning with
the marker "CHECKPOINT:". Write it for the next session: what the site confirmed, what remains, what failed,
and the next useful action. Include the actual page evidence behind a save or an error.
Keep any still-relevant facts from the prior checkpoint. Do not include passwords or codes.
Then continue working. The controller may switch sessions between calls."""


def _page_line(reply, label):
    return next((line.removeprefix(label).strip() for raw in reply.splitlines()
                 if (line := raw.removeprefix("- ")).startswith(label)), "")


def _workday_fill(reply):
    """Read the reported results without re-inlining the page inventory and option lists."""
    _, _, body = reply.partition("### Result")
    try:
        result, _ = json.JSONDecoder().raw_decode(body.lstrip())
    except ValueError:
        return {}
    return result if isinstance(result, dict) else {}


def record(streams):
    """Record observed outcomes and the latest model checkpoint, with exact receipts in the archive."""
    fills, workday_fields, workday_pages, routes, documents, facts, errors = {}, {}, {}, {}, {}, {}, {}
    url, title, checkpoint, bulk = "", "", "", set()
    for number, stream in enumerate(streams, start=1):
        acts, words = actions(stream)
        for word in words:
            if word.startswith("CHECKPOINT:"):
                checkpoint = f"Session {number}: {_flat(word.removeprefix('CHECKPOINT:'))}"
        for tool, inp, reply in acts:
            reported_url = _page_line(reply, "Page URL:")
            reported_title = _page_line(reply, "Page Title:")
            if reported_url:
                url, title = reported_url, reported_title
            if crash := _page_line(reply, "Page crashed:"):
                errors[f"Page crashed: {crash}"] = number
            if tool in BULK:
                bulk.add(tool)
            elif tool == "workday_fill_page":
                bulk.add(tool)
                result = _workday_fill(reply)
                page = result.get("page")
                if page:
                    workday_pages[page] = (number, result.get("errors"))
                for field, outcome in (result.get("fields") or {}).items():
                    receipt = {key: value for key, value in outcome.items() if key != "options"}
                    workday_fields[(page, field)] = (number, receipt)
                if "### Error" in reply:
                    errors[f"{tool}: {_flat(reply.split('### Error', 1)[1])}"] = number
            elif tool == "formwright_fill":
                for line in reply.splitlines():
                    if line.startswith(("ok ", "UNSURE ", "NOT DONE ")):
                        fills[line] = number
                if "### Error" in reply:
                    errors[f"formwright_fill: {_flat(reply.split('### Error', 1)[1])}"] = number
            elif tool == "browser_navigate":
                route = f"Tried {inp.get('url')}"
                if reported_url:
                    route += f" → {reported_url}" if reported_url != inp.get("url") else ""
                    route += f" ({reported_title})" if reported_title else ""
                routes[route] = number
            elif tool == "browser_file_upload" and reply and "### Error" not in reply:
                documents[f"Upload tool returned for {[Path(p).name for p in inp.get('paths') or []]}"] = number
            elif tool.startswith("browser_"):
                if "### Error" in reply:
                    target = inp.get("element") or inp.get("target") or inp.get("ref")
                    errors[f"{tool} {target or ''}: {_flat(reply.split('### Error', 1)[1])}"] = number
            elif reply:
                facts[f"{tool} {_flat(inp)} -> {_flat(reply)}"] = number
    return {
        "url": url, "title": title, "checkpoint": checkpoint, "bulk": bulk,
        "evidence": (("Applicant and account tool receipts", facts), ("Fill tool readbacks", fills),
                     ("Workday field readbacks", {
                         f"{page} | {field}: {_flat(outcome)}": number
                         for (page, field), (number, outcome) in workday_fields.items()
                     }),
                     ("Last reported Workday page errors", {
                         f"{page}: {_flat(messages)}": number
                         for page, (number, messages) in workday_pages.items() if messages
                     }),
                     ("Files passed to the upload tool", documents), ("Navigation attempts", routes),
                     ("Browser and fill errors", errors)),
    }


def log_text(streams):
    """The earlier sessions in full as plain text (calls, replies, the model's words), for searching."""
    out = []
    for n, s in enumerate(streams, 1):
        acts, said = actions(s)
        out.append(f"===== session {n}")
        for tool, inp, reply in acts:
            out.append(f"--- {tool} {json.dumps(inp, ensure_ascii=False)}\n{reply.strip()}")
        out.append("--- the model's own words:\n" + "\n".join(said))
    return "\n".join(out)


def note(streams, log_path):
    state = record(streams)
    lines = ["", "", "CONTINUING AN EARLIER SESSION",
             f"Last page reported by the browser: {state['url'] or 'unknown'}"
             + (f" ({state['title']})" if state["title"] else ""),
             "Inspect the live page before acting. Earlier readbacks describe that point in time. "
             "Reconcile saved rows and delivery before repeating Add, Save or Submit. An uncertain send must never be repeated."]
    if state["checkpoint"]:
        lines += ["", "Earlier model's checkpoint (verify against the live page and tool evidence)", state["checkpoint"]]
    for heading, entries in state["evidence"]:
        if entries:
            lines += ["", heading]
            lines.extend(f"- Session {number}: {entry}" for entry, number in entries.items())
    lines += ["", f"Search the complete log at {log_path} with Grep. It contains the earlier model's comments, "
              "all browser actions and replies, scripts and results, and page snapshots. Search by session, tool "
              "name (for example \"--- browser_evaluate\"), or field label."]
    if state["bulk"]:
        lines.append("Also archived there: " + ", ".join(sorted(state["bulk"])) + ".")
    return "\n".join(lines)


def clock_note(stream, tokens, started_at, timeout, now=None):
    """Periodic elapsed-time and session-split note for PostToolUse additionalContext; '' when nothing new."""
    now = time.time() if now is None else now
    elapsed_m = max(0, int((now - started_at) // 60))
    limit_m = max(1, round(timeout / 60))
    rem_m = max(0, limit_m - elapsed_m)
    used = last_request_tokens(stream)
    min_bucket = (1000 + elapsed_m // 2) if rem_m <= 10 and elapsed_m > 0 else elapsed_m // 5
    tok_bucket = 2 if tokens > 0 and used >= int(tokens * 0.88) else 1 if tokens > 0 and used >= int(tokens * 0.75) else 0
    state_path = Path(stream).with_suffix(".clock.json")
    try:
        prev = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        prev = {}
    if not ((min_bucket > prev.get("min_bucket", 0) and elapsed_m > 0) or tok_bucket > prev.get("tok_bucket", 0)):
        return ""
    try:
        state_path.write_text(json.dumps({"min_bucket": max(min_bucket, prev.get("min_bucket", 0)),
                                          "tok_bucket": max(tok_bucket, prev.get("tok_bucket", 0))}), encoding="utf-8")
    except OSError:
        pass
    msg = f"[clock: {elapsed_m}m/{limit_m}m elapsed ({rem_m}m left) | ~{round(used / 1000)}k/{round(tokens / 1000)}k tokens this session]"
    if tok_bucket >= 1:
        msg += " — approaching automatic session split; emit CHECKPOINT: and keep going (do not end the run or call StructuredOutput; the runner splits automatically)"
    elif rem_m <= 10:
        msg += " — time nearly up; emit CHECKPOINT: and keep going (do not stop early; only call StructuredOutput if finished or truly blocked)"
    return msg


def _agy_pre_tool(hook_in):
    """Antigravity PreToolUse hook: block built-in browser tools, disallowed MCP tools, and secret paths."""
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from formwright.drivers import AGY_BUILTIN_BROWSER_TOOLS
    tc = hook_in.get("toolCall") or {}
    name = tc.get("name") or ""
    args = tc.get("args") or {}
    if name in AGY_BUILTIN_BROWSER_TOOLS:
        return {"decision": "deny",
                "reason": "Built-in browser tools are disabled. Use call_mcp_tool with ServerName='pw' instead."}
    disallowed = {t.strip() for t in (os.environ.get("FORMWRIGHT_AGY_DISALLOWED") or "").split(",") if t.strip()}
    if name == "call_mcp_tool":
        tname = args.get("ToolName") or args.get("toolName") or ""
        if tname in disallowed:
            return {"decision": "deny", "reason": f"Tool {tname} is not enabled for this run."}
    try:
        deny_paths = json.loads(os.environ.get("FORMWRIGHT_AGY_DENY_PATHS") or "[]")
    except ValueError:
        deny_paths = []
    if deny_paths:
        blob = json.dumps(args, ensure_ascii=False)
        for prefix in deny_paths:
            if prefix and prefix in blob:
                return {"decision": "deny", "reason": "Access to run secret files is not permitted."}
    return {"decision": "allow"}


def _agy_post_invocation():
    """Antigravity PostInvocation hook: enforce session splits, controller stops, and clock notes."""
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from formwright.drivers import last_request_tokens as _last_tokens
    control = {}
    if os.environ.get("FORMWRIGHT_SESSION_CONTROL"):
        try:
            control = json.loads(Path(os.environ["FORMWRIGHT_SESSION_CONTROL"]).read_text())
        except (OSError, ValueError):
            control = {}
    if control.get("route"):
        return {"terminationBehavior": "terminate"}
    if not any(control.get(k) for k in ("send_pending", "approval_pending", "delivery_uncertain", "applicant_pending")):
        stream = os.environ.get("FORMWRIGHT_SPLIT_STREAM")
        limit = int(os.environ.get("FORMWRIGHT_SPLIT_TOKENS") or 0)
        if stream and limit and _last_tokens(stream) >= limit:
            return {"terminationBehavior": "terminate"}
        if stream and os.environ.get("FORMWRIGHT_RUN_STARTED") and os.environ.get("FORMWRIGHT_RUN_TIMEOUT"):
            note_text = clock_note(stream, limit, float(os.environ["FORMWRIGHT_RUN_STARTED"]),
                                   float(os.environ["FORMWRIGHT_RUN_TIMEOUT"]))
            if note_text:
                return {"injectSteps": [{"systemMessage": {"systemMessage": note_text}}]}
    return {}


if __name__ == "__main__":
    hook_in = json.load(sys.stdin)
    if "--agy-pre-tool" in sys.argv:
        print(json.dumps(_agy_pre_tool(hook_in)))
        sys.exit(0)
    if "--agy-post-invocation" in sys.argv:
        print(json.dumps(_agy_post_invocation()))
        sys.exit(0)
    control = {}
    if os.environ.get("FORMWRIGHT_SESSION_CONTROL"):
        control = json.loads(Path(os.environ["FORMWRIGHT_SESSION_CONTROL"]).read_text())
    model_loop = None
    if control.get("progress_file") and control.get("stall_mode") != "off":
        # This file is also an executable hook, outside package import resolution.
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        from formwright.stall import poll
        model_loop = poll(os.environ["FORMWRIGHT_SESSION_CONTROL"], control["progress_file"])
        control = json.loads(Path(os.environ["FORMWRIGHT_SESSION_CONTROL"]).read_text())
    if control.get("route"):
        print(json.dumps({"continue": False, "stopReason": "controller handover requested; stop browser actions now"}))
    elif not any(control.get(k) for k in ("send_pending", "approval_pending", "delivery_uncertain", "applicant_pending")):
        stream = os.environ["FORMWRIGHT_SPLIT_STREAM"]
        limit = int(os.environ["FORMWRIGHT_SPLIT_TOKENS"])
        if model_loop:
            print(json.dumps({"continue": False, "stopReason": "the application continues with the recovery model"}))
        elif last_request_tokens(stream) >= limit:
            print(json.dumps({"continue": False, "stopReason": "history limit reached: the run goes on in a new session"}))
        elif (hook_in.get("hook_event_name") or "PostToolUse") == "PostToolUse" \
                and os.environ.get("FORMWRIGHT_RUN_STARTED") and os.environ.get("FORMWRIGHT_RUN_TIMEOUT"):
            note_text = clock_note(stream, limit, float(os.environ["FORMWRIGHT_RUN_STARTED"]),
                                   float(os.environ["FORMWRIGHT_RUN_TIMEOUT"]))
            if note_text:
                print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": note_text}}))
