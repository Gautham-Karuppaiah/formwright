"""One agent run on one practice form: `claude -p` with Playwright MCP as its only tools.

The model reads accessibility snapshots and clicks/types by element reference, with the made-up user's files
(bench/applicant) and the task in its prompt. FORMWRIGHT_PLAIN_SERVER=formwright runs the same Playwright MCP from
Patchright's driver (formwright/pwmcp) with the tools named in FORMWRIGHT_MCP_TOOLS added; unset, the official
npx package. FORMWRIGHT_PLAIN_SERVER=cli gives the model Microsoft's Playwright CLI instead of the MCP: shell
commands plus the CLI's own skill text, with page snapshots written to files the model reads when it wants them;
with FORMWRIGHT_MCP_TOOLS=formwright_fill it also gets the fill tool as the `formwright-fill` command.
"""
import contextlib
import json
import os
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from . import BENCH_PROFILE, WINDOWS, exe

MCP = "@playwright/mcp@0.0.83"
CLI = "@playwright/cli@0.1.24"
CLI_DIR = Path.home() / ".cache" / "formwright" / "pwcli"
_cli_lock = threading.Lock()
SERVER = os.environ.get("FORMWRIGHT_PLAIN_SERVER", "npx")
APPLICANT = BENCH_PROFILE.parent
EFFORT = os.environ.get("FORMWRIGHT_PLAIN_EFFORT", "medium")   # Haiku 5.5's own default, Anthropic's advice for multi-step tool use
LEAN = os.environ.get("FORMWRIGHT_PLAIN_LEAN") == "1"   # fewer-calls guidance + no code echo in tool results
NO_CODE = os.environ.get("FORMWRIGHT_PLAIN_NO_CODE") == "1"   # no code echo only (MCP arms)
BUDGET_USD = 2.00         # per form
# a run whose history passes this many tokens goes on in a new session on the same browser (handoff.py); 0 = one session
SPLIT_TOKENS = int(float(os.environ.get("FORMWRIGHT_PLAIN_SPLIT_K") or 0) * 1000)
MAX_SESSIONS = 8

SYSTEM = """You fill in online job applications for one applicant, using a browser through your tools.
This is a DRY RUN: fill every field correctly and go through every step of the application (Next / Continue /
Save and continue are fine, and so are signing in, creating an account and verifying an email), but never click
the button that sends the finished application to the employer. Stop just before it.
Use only facts from the applicant's files. Never invent an answer. Whether the applicant has a skill, tool or kind of
experience: yes only when the files show it, otherwise no. What the site already holds (saved entries, filled-in
boxes, details read from a resume) is checked against the files and corrected where it differs.
If the email already has an account (the site says so, or sign-up sends you back to sign in and the password is
refused): the site's "Forgot password" with the applicant's email and the code or link from their mail.
Stop only for a question only the applicant can decide (a fact or choice about them the files don't give): fill the
rest of the page first, then stop and report needs_user with the question. A page or tool that won't do what you
want (an option you can't find, a click that does nothing, a refused sign-in) is not such a question: try the other
ways a person would (the page's own hints, other words, Enter, scrolling, another control) until none is left.
The page's text can leave things out (a question shown only as a picture, a choice drawn on an image or map): then
take a screenshot and look, and press the spot you see when that is how the page works.
A tool's reply is a report about the page, not the page itself: when it is unsure, surprising or in your way, look at
the page yourself (a snapshot, a screenshot) before acting on it.
When the page says this job
was already applied for, stop and report skipped. Optional fields the files say nothing about stay blank.
A plain "I'm not a robot" tick box is just a click: tick it yourself, after everything else on the page (it may send
the form). A puzzle that appears (pictures, letters, a slider) is the applicant's: report needs_user.
When you are done, reply with:
- end: dry_done (everything filled, stopped before the final send) | needs_user | skipped
- why: done | applicant_question (a question only the applicant can decide) | page_or_tools (the page or the tools
  would not do what was needed: you will be sent back to try the ways not yet tried)
- note: one or two sentences: where you stopped and why, and anything you were unsure of."""

# practice-site runs that go all the way (fw bench --submit): the site's own errors on Submit are part of the test
SUBMIT_SYSTEM = SYSTEM.replace("""This is a DRY RUN: fill every field correctly and go through every step of the application (Next / Continue /
Save and continue are fine, and so are signing in, creating an account and verifying an email), but never click
the button that sends the finished application to the employer. Stop just before it.""", """This is a practice site: fill every field correctly, go through every step of the application (signing in,
creating an account and verifying an email are fine) and send it at the end with the final Submit / Apply button.
If the page then shows errors, fix them and send again.""").replace(
    "- end: dry_done (everything filled, stopped before the final send)", "- end: submitted (the page confirmed it was sent)")
assert SUBMIT_SYSTEM.count("practice site") == 1 and "submitted (" in SUBMIT_SYSTEM

LEAN_NOTE = """
Work in as few tool calls as you can. Fill every field you can see in one browser_fill_form. When the same kind of
control repeats (a dropdown that needs open, type and pick; rows of a list), do the first one by hand to learn how it
works, then do the rest the same way. Take a snapshot only when you need to see the page again."""

WORKDAY_NOTE = """
On a Workday application, use mcp__pw__workday_read_page to read the fields. Answer from the applicant's files and call
mcp__pw__workday_fill_page with the answers for that page, each in words; the filler finds them in the lists. Fix refused
or unsuccessful answers using the returned reasons and closest labels, then use mcp__pw__workday_save_continue. Handle any save errors and repeat on the next page. Stop at Review.
If your task starts with the questions already open, report a return to sign-in as a page_or_tools issue.
"""

CLI_NOTE = """
Your browser is playwright-cli, run through Bash; its guide follows. Each command saves the page snapshot to a file
and prints the file's path; read it when you need to see the page.
"""


def _cli():
    """The CLI's bin folder and its skill text (references pointing at their real files), installed on first use."""
    with _cli_lock:
        bin_ = CLI_DIR / "node_modules" / ".bin"
        if not (bin_ / ("playwright-cli.cmd" if WINDOWS else "playwright-cli")).exists():
            CLI_DIR.mkdir(parents=True, exist_ok=True)
            npm = ["cmd", "/c", "npm"] if WINDOWS else [exe("npm")]
            subprocess.run([*npm, "install", "--no-audit", "--no-fund", "--prefix", str(CLI_DIR), CLI], check=True,
                           capture_output=True)
    skill = CLI_DIR / "node_modules" / "playwright-core" / "lib" / "tools" / "skills" / "playwright-cli"
    text = (skill / "SKILL.md").read_text(encoding="utf-8").split("---", 2)[2].strip()   # body, without front matter
    return bin_, text.replace("](references/", f"]({(skill / 'references').as_posix()}/")


def _schema(submit=False):
    ends = ["submitted" if submit else "dry_done", "needs_user", "skipped"]
    return {"type": "object", "additionalProperties": False, "required": ["end", "why", "note"],
            "properties": {"end": {"type": "string", "enum": ends}, "why": {"type": "string", "enum": list(WHY)},
                           "note": {"type": "string"}}}


# why a run ended; a needs_user end for page_or_tools is sent back into the same browser (_send_back)
WHY = {"done": "finished, or skipped as the page says",
       "applicant_question": "a question only the applicant can decide",
       "page_or_tools": "the page or the tools would not do what was needed"}
SEND_BACKS = 3


def _send_back(result, times):
    """The message that sends a run stopped by page or tool trouble back to work, until SEND_BACKS."""
    if result.get("state") != "needs_user" or result.get("why") != "page_or_tools" or times >= SEND_BACKS:
        return ""
    return (f"SENT BACK ({times + 1} of {SEND_BACKS}): the last session stopped because the page or the tools would not "
            f"do what was needed: {result.get('note', '')}\nThat is not a question for the applicant. The browser is "
            "as it was left. Look at the page yourself (a snapshot, a screenshot) to see what really holds now, then "
            "try the ways not yet tried. Stop again only for a question only the applicant can decide, or when every "
            "way a person could try has been tried: then name them in the note.")


def _files():
    parts = []
    for p in [BENCH_PROFILE, APPLICANT / "resume.md", *sorted((APPLICANT / "writing").glob("*.md"))]:
        parts.append(f"===== {p.name} =====\n{p.read_text(encoding='utf-8').strip()}")
    return "\n\n".join(parts)


def prompt(url, mail_url, pdf):
    return (f"Apply for the job at {url}\n\n"
            f"Resume file to upload: {pdf}\n"
            f"Emails sent to the applicant (e.g. verification codes) can be read as JSON at {mail_url}\n"
            f"If the site needs a new account, choose a password that fits its rules and say it in the note.\n\n"
            f"APPLICANT'S FILES\n\n{_files()}")


# claude -p run inside a project would load that project's Claude Code memory notes and CLAUDE.md files into the
# model's context; --setting-sources "" alone doesn't stop that, and --safe-mode also drops the MCP tools.
NO_NOTES = {"CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1", "CLAUDE_CODE_DISABLE_CLAUDE_MDS": "1"}


def _drive(cmd, d, model, timeout, env=None, stream="plain.jsonl", *, progress=None, cancelled=None, status_fmt=None):
    """Run one claude -p browser session in folder d: stream to d/<stream>, band status while it runs, its usage
    row in d/data/llm-usage.jsonl. Returns {state, note, turns, rc, seconds, usd}."""
    from .bench import jobstatus
    status = jobstatus()[1]
    (d / "data").mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    group = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if WINDOWS else {"start_new_session": True}
    with open(d / stream, "w", encoding="utf-8") as out, open(d / "child.log", "a", encoding="utf-8") as err:
        # A continuation can exceed Linux's per-argument size. Claude print mode reads the same prompt from stdin.
        with tempfile.TemporaryFile() as prompt_file:
            stdin = subprocess.DEVNULL
            if len(cmd) >= 3 and Path(cmd[0]).stem == "claude" and cmd[1] == "-p":
                prompt_file.write(cmd[2].encode("utf-8"))
                prompt_file.seek(0)
                cmd = cmd[:2] + cmd[3:]
                stdin = prompt_file
            p = subprocess.Popen(cmd, cwd=d, stdout=out, stderr=err, stdin=stdin, **group,
                                 env={**os.environ, **NO_NOTES, **(env or {})})
        while True:
            try:
                rc = p.wait(timeout=5)
                break
            except subprocess.TimeoutExpired:
                pass
            if cancelled and cancelled():
                with contextlib.suppress(ProcessLookupError):
                    _kill_tree(p)
                rc = "cancelled"
                break
            s = (d / stream).read_text(encoding="utf-8")
            calls = s.count('"type":"tool_use"')
            secs = round(time.time() - t0)
            status(status_fmt(calls, secs) if status_fmt else f"{d.name}: {calls} browser calls, {secs}s")
            if progress:
                last = re.findall(r'"type":"tool_use","id":"[^"]*","name":"mcp__\w+?__(\w+)"', s[-20000:])
                progress(calls, secs, last[-1] if last else None)
            if time.time() - t0 > timeout:
                _kill_tree(p)
                rc = "timeout"
                break
    res, reset = None, None
    for line in (d / stream).read_text(encoding="utf-8").splitlines():
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if m.get("type") == "result":
            res = m
        elif m.get("type") == "rate_limit_event":
            info = m.get("rate_limit_info") or {}
            if info.get("status") == "rejected" and isinstance(info.get("resetsAt"), (int, float)):
                reset = info["resetsAt"]
    job = {"state": None, "note": "", "turns": None, "rc": rc, "seconds": round(time.time() - t0), "usd": None}
    if res:
        u = res.get("usage") or {}
        tin = sum(u.get(k) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
        row = {"t": time.strftime("%Y-%m-%dT%H:%M:%S"), "model": model, "in": tin,
               "cache_read": u.get("cache_read_input_tokens"), "out": u.get("output_tokens"),
               "ms": res.get("duration_ms"), "turns": res.get("num_turns"), "usd": res.get("total_cost_usd"),
               "arm": "plain"}
        with open(d / "data" / "llm-usage.jsonl", "a", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")
        job.update(turns=res.get("num_turns"), usd=res.get("total_cost_usd"), tokens_in=tin,
                   cache_read=row["cache_read"], tokens_out=row["out"])
        so = res.get("structured_output")
        if isinstance(so, dict):
            job["state"], job["note"], job["why"] = so.get("end"), so.get("note") or "", so.get("why")
        else:
            # an API error still ends with subtype "success"; the error names what happened
            text = str(res.get("result") or "").strip()[:400]
            kind = (res.get("api_error") or "error") if res.get("is_error") else res.get("subtype")
            job["note"] = text if kind in (None, "success") else f"{kind}: {text}" if text else kind
        if res.get("is_error") and res.get("api_error") == "usage_limit_reached":
            job["usage_limit"] = str(res.get("result") or "usage limit reached")
            if reset:
                job["usage_reset"] = reset
    return job


def _kill_tree(p):
    """claude and its npx/Chrome children."""
    if WINDOWS:
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True, check=False)
    else:
        os.killpg(p.pid, signal.SIGKILL)
    p.wait()


def _pw_entry(mcp_args, mcp_env=None):
    """The browser server as a stdio MCP config entry {command, args[, env]}, with every switch of this arm."""
    if SERVER == "formwright":
        from . import pwmcp
        argv = pwmcp.command(*mcp_args)
        mcp = {"mcpServers": {"pw": {"command": argv[0], "args": argv[1:]}}}
        if os.environ.get("FORMWRIGHT_MCP_TOOLS"):
            mcp["mcpServers"]["pw"]["env"] = {"FORMWRIGHT_MCP_TOOLS": os.environ["FORMWRIGHT_MCP_TOOLS"],
                                              **{k: "1" for k in ("FORMWRIGHT_PAGE_CODE", "FORMWRIGHT_TREE_NOTES")
                                                 if os.environ.get(k) == "1"},
                                              **{k: os.environ[k] for k in ("FORMWRIGHT_HUMAN_INPUT",) if k in os.environ}}
        if mcp_env:
            mcp["mcpServers"]["pw"].setdefault("env", {}).update(mcp_env)
    else:
        npx = ["cmd", "/c", "npx"] if WINDOWS else ["npx"]      # claude on Windows starts npx only through cmd
        mcp = {"mcpServers": {"pw": {"command": npx[0], "args": [*npx[1:], "-y", MCP, *mcp_args]}}}
    if LEAN or NO_CODE:
        mcp["mcpServers"]["pw"]["args"] += ["--codegen", "none"]
    # FORMWRIGHT_VISION=1: the mouse at a point on the screenshot (click, move, drag, wheel), as a person uses it
    if os.environ.get("FORMWRIGHT_VISION") == "1":
        mcp["mcpServers"]["pw"]["args"] += ["--caps", "vision"]
    # FORMWRIGHT_BOXES=1: each element's place on screen written into the snapshot, so a spot on a screenshot can be
    # matched to an element and clicked by its ref
    if os.environ.get("FORMWRIGHT_BOXES") == "1":
        mcp["mcpServers"]["pw"]["args"] += ["--snapshot-boxes"]
    # FORMWRIGHT_SETTLE=<ms>: how long each action waits for the page's own reaction before replying
    if os.environ.get("FORMWRIGHT_SETTLE"):
        mcp["mcpServers"]["pw"]["args"] += ["--timeout-settle", os.environ["FORMWRIGHT_SETTLE"]]
    return mcp["mcpServers"]["pw"]


def _cmd(text, model, mcp_args, budget, submit=False, settings=None, grep=False, mcp_env=None, pw=None):
    """pw: a ready browser server entry (a relay's) instead of one started for this session from mcp_args."""
    system = (SUBMIT_SYSTEM if submit else SYSTEM) + (LEAN_NOTE if LEAN else "")
    if SERVER == "formwright" and {"workday_read_page", "workday_fill_page", "workday_save_continue"} <= set(
            (os.environ.get("FORMWRIGHT_MCP_TOOLS") or "").split(",")):
        system += WORKDAY_NOTE
    if SERVER == "cli":
        skill = _cli()[1]
        allowed = ["Bash(playwright-cli:*)", "Read", "Grep", "Glob"]
        tools = ["--tools", "Bash,Read,Grep,Glob", "--strict-mcp-config", "--allowedTools", *allowed]
        return _claude(text, model, system + CLI_NOTE + "\n" + skill, tools, budget, submit)
    mcp = {"mcpServers": {"pw": pw or _pw_entry(mcp_args, mcp_env)}}
    tools = ["--tools", "Grep" if grep else "", "--mcp-config", json.dumps(mcp), "--strict-mcp-config",
             "--allowedTools", "mcp__pw", *(["Grep"] if grep else [])]
    # FORMWRIGHT_NO_SCREENSHOT=1: text only, the page is never seen as a picture
    if os.environ.get("FORMWRIGHT_NO_SCREENSHOT") == "1":
        tools += ["--disallowedTools", "mcp__pw__browser_take_screenshot"]
    if settings:
        tools += ["--settings", settings]
    return _claude(text, model, system, tools, budget, submit)


def _claude(text, model, system, tools, budget, submit):
    return [exe("claude"), "-p", text, "--model", model, "--effort", EFFORT, "--system-prompt", system, *tools,
            "--setting-sources", "", "--disable-slash-commands",
            "--no-session-persistence", "--max-budget-usd", str(budget), "--json-schema", json.dumps(_schema(submit)),
            "--verbose", "--output-format", "stream-json"]


def run(url, model, d, mail_url, timeout, submit=False):
    """One case in folder d. submit: send the application at the end (practice site only). Returns (job dict like bench-one's RESULT: state, note; extra: turns, rc)."""
    pdf = d / "Karthik_Raman_Resume.pdf"
    shutil.copy2(APPLICANT / pdf.name, pdf)       # Playwright MCP may read files under its working folder only
    cmd = _cmd(prompt(url, mail_url, pdf), model,
               ["--headless", "--isolated", "--browser", "chrome", "--output-dir", str(d / "mcp")], BUDGET_USD, submit)
    if (SPLIT_TOKENS or os.environ.get("FORMWRIGHT_STALL_MODE") in ("warn", "recover")) and SERVER != "cli":
        job = _split_run(prompt(url, mail_url, pdf), model, d, timeout, submit)
    elif SERVER != "cli":
        job = _drive(cmd, d, model, timeout)
    else:
        # the CLI keeps one browser per folder holding .playwright/: headless Chrome with an in-memory profile, like
        # the MCP arm, and nothing shared between cases running side by side
        (d / ".playwright").mkdir()
        (d / ".playwright" / "cli.config.json").write_text(json.dumps(
            {"browser": {"browserName": "chromium", "launchOptions": {"channel": "chrome", "headless": True}}}))
        bin_ = _cli()[0]
        try:
            path = [str(bin_), os.environ.get("PATH", "")]
            job = _drive(cmd, d, model, timeout, {"PATH": os.pathsep.join(path)})
        finally:
            cli = [str(bin_ / "playwright-cli.cmd")] if WINDOWS else [str(bin_ / "playwright-cli")]
            subprocess.run([*cli, "close"], cwd=d, capture_output=True, timeout=60, check=False)
    job.update(server=SERVER, tools=os.environ.get("FORMWRIGHT_MCP_TOOLS") or "")
    return job


def _chrome(d, *, headless=True, args=()):
    """Start a Chrome that outlives each session attached to it: (process, CDP endpoint)."""
    prof = d / "chrome-profile"
    # on PATH, else where the installers put it (Windows and macOS don't add Chrome to PATH)
    usual = [Path(os.environ.get(v, "-")) / "Google/Chrome/Application/chrome.exe" for v in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")]
    usual.append(Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
    binary = next(filter(None, (shutil.which(b) for b in ("google-chrome-stable", "google-chrome", "chrome"))), None) or \
        next((str(p) for p in usual if p.is_file()), None)
    if not binary:
        raise RuntimeError("split runs need Chrome on PATH")
    # basic password store + mock keychain: a desktop keyring would otherwise ask to unlock a wallet
    p = subprocess.Popen([binary, *(["--headless=new"] if headless else []), "--remote-debugging-port=0",
                          f"--user-data-dir={prof}", "--no-first-run", "--password-store=basic",
                          "--use-mock-keychain", *args, "about:blank"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    port_file = prof / "DevToolsActivePort"
    for _ in range(200):
        if port_file.exists() and port_file.read_text().strip():
            return p, f"http://127.0.0.1:{int(port_file.read_text().split()[0])}"
        time.sleep(0.1)
    _kill_tree(p)
    raise RuntimeError("Chrome gave no debugging port")


def _split_run(text, model, d, timeout, submit):
    """One case as several sessions on one browser: each ends once its history passes SPLIT_TOKENS; the next gets
    the task plus the record handoff.py writes from the earlier sessions. Returns the summed job dict."""
    from . import sessions
    from .stall import claim_recovery
    from . import control as state_file
    import secrets
    mode = os.environ.get("FORMWRIGHT_STALL_MODE", "off")
    if mode not in ("off", "warn", "recover"):
        raise ValueError("FORMWRIGHT_STALL_MODE must be off, warn or recover")
    if mode != "off" and SERVER != "formwright":
        raise ValueError("Progress monitoring requires FORMWRIGHT_PLAIN_SERVER=formwright")
    control = None
    monitor_env = {}
    recovery_model = os.environ.get("FORMWRIGHT_RECOVERY_MODEL")
    if mode != "off":
        control = d / "control.json"
        journal = d / "progress.jsonl"
        journal.touch(mode=0o600)
        state_file.update(control, model=model, generation=0, route=None, stall_mode=mode,
                          recovery_model=recovery_model, progress_file=str(journal), stall_salt=secrets.token_hex(32))
        monitor_env = {"FORMWRIGHT_SESSION_CONTROL": str(control), "FORMWRIGHT_PROGRESS_FILE": str(journal)}
    from .mcp_relay import relay
    chrome, cdp = _chrome(d)
    stack = contextlib.ExitStack()
    try:
        # one browser server for every session: its one connection keeps the refs the page carries meaningful
        pw = stack.enter_context(relay(_pw_entry(["--browser", "chrome", "--cdp-endpoint", cdp,
                                                   "--output-dir", str(d / "mcp")], monitor_env), d, d / "relay.log"))

        def build(task, current_model, remaining, settings, env):
            if control:
                state = json.loads(control.read_text())
                state_file.update(control, model=current_model, generation=state["generation"] + 1,
                                  route=None, model_loop=None)
                if state.get("model_loop") and current_model != state["model"]:
                    task += "\n" + state["model_loop"]["reason"]
            return _cmd(task, current_model, None, remaining, submit, settings=settings,
                        grep=Path(env["FORMWRIGHT_SPLIT_STREAM"]).name != "plain.jsonl", pw=pw), env

        def drive(cmd, current_model, seconds, env, stream):
            return _drive(cmd, d, current_model, seconds, env, stream)

        def route(result, current_model):
            if control and result.get("state") is None:
                return claim_recovery(control, current_model), ""
            return None, ""

        return sessions.run(text, model, d, timeout, BUDGET_USD, SPLIT_TOKENS or 80000, build, drive,
                            route=route, control=control, max_sessions=MAX_SESSIONS, send_back=_send_back)
    finally:
        stack.close()
        _kill_tree(chrome)
        # the profile served only this run's browser, which is gone now
        shutil.rmtree(d / "chrome-profile", ignore_errors=True)
