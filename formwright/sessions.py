"""Run fresh model sessions against one caller-owned browser and one spending allowance."""
import contextlib
import json
from pathlib import Path
import shutil
import time

from . import handoff

UI_ONLY_FEATURES = ("Translate", "LensOverlay", "GlobalMediaControls", "DialMediaRouteProvider", "OptimizationHints",
                    "NetworkTimeServiceQuerying", "AimEnabled")
ALLOWANCE_STOP = "application allowance exhausted"
TIME_STOP = "application time limit reached"
UNPRICED_STOP = "session ended without final usage; further automated spending stopped"
SESSIONS_STOP = "session limit reached"
# An email link (mailto:) in the run browser must never reach the desktop's mail client: a mailto: "send" sends nothing
# and opens a draft on the user's screen. Chrome hands such links to a registered site handler before the desktop, so
# the profile registers this one; the tab then lands on its (unreachable) address with the whole link in the query,
# where the model and the applicant tools can read it.
EMAIL_LINK_HANDLER = "https://formwright.invalid/email-link?link="


def run(text, model, directory, timeout, budget, tokens, build, drive, route=None, control=None, max_sessions=8,
        budget_remaining=None, session_policy=None, send_back=None):
    """build(prompt, model, remaining, settings, hook_env) -> command, environment.

    drive(command, model, remaining_seconds, environment, stream_name) -> result dict.
    route(result, model) -> (next_model or None, stop_reason). Only the caller owns the browser's lifetime.
    send_back(result, times_sent_back) -> a message, or "": a session that stopped short is sent back into the same
    browser with that message (a stop is meant for what the tools can't do, not for what was not yet tried).
    """
    directory = Path(directory)
    wall_start = time.time()
    start, streams, models, segments = time.monotonic(), [], [], []
    total = dict.fromkeys(("usd", "turns", "tokens_in", "cache_read", "tokens_out"), 0)
    result, stop, unpriced, sent_back, message = {}, "", 0, 0, ""
    for number in range(1, max_sessions + 1):
        remaining, seconds = budget - total["usd"], timeout - (time.monotonic() - start)
        if budget_remaining:
            remaining = min(remaining, budget_remaining())
        if remaining <= .001 or seconds <= 0:
            stop = ALLOWANCE_STOP if remaining <= .001 else TIME_STOP
            break
        if session_policy:
            model, stop = session_policy(number, max_sessions, model)
            if stop:
                break
        name = "plain.jsonl" if number == 1 else f"plain-{number}.jsonl"
        stream = directory / name
        segments.append({"stream": name, "model": model, "remaining_usd": remaining})
        (directory / "sessions.json").write_text(json.dumps({"segments": segments}, indent=2), encoding="utf-8")
        settings, hook_env = handoff.hook_settings(stream, tokens, control=control,
                                                   started_at=wall_start, timeout=timeout)
        extra = ""
        if streams:
            log = directory / f"earlier-sessions-{number - 1}.log"
            log.write_text(handoff.log_text(streams), encoding="utf-8")
            extra = handoff.note(streams, log)
            (directory / f"handoff-{number}.txt").write_text(extra, encoding="utf-8")
        command, env = build(text + extra + message + "\n\n" + handoff.CHECKPOINT,
                             model, remaining, settings, hook_env)
        message = ""
        result = drive(command, model, seconds, env, name)
        streams.append(stream)
        models.append(model)
        if result.get("usd") is None:
            unpriced += 1
        for key in total:
            total[key] += result.get(key) or 0
        next_model, reason = route(result, model) if route else (None, "")
        if unpriced and result.get("state") != "submitted":
            stop = "session ended without final usage; further automated spending stopped"
            break
        if next_model:
            model = next_model
            continue
        if reason:
            stop = reason
            break
        if result.get("state") in ("submitted", "skipped", "dry_done", "filled"):
            break
        message = send_back(result, sent_back) if send_back else ""
        if message:
            sent_back += 1
            message = "\n\n" + message
            continue
        if result.get("state") is None and handoff.last_request_tokens(stream) >= tokens:
            continue
        break
    else:
        stop = SESSIONS_STOP
    if stop:
        result.update(state="needs_user", note=stop + (": " + result.get("note", "") if result.get("note") else ""),
                      recovery_stop=stop)
    result.update(total, sessions=len(streams), models=models, sent_back=sent_back, seconds=round(time.monotonic() - start),
                  unpriced_segments=unpriced, streams=[str(s) for s in streams])
    return result


@contextlib.contextmanager
def browser(directory, profile=None, headless=False, args=(), config=None):
    """A Patchright-owned persistent context that survives all model/MCP subprocesses."""
    from patchright.sync_api import sync_playwright
    directory = Path(directory)
    # a profile the caller hands in is kept (its sign-ins outlive the run); one made here serves only this run's
    # browser and is deleted once that browser is closed
    own = not profile
    profile = Path(profile) if profile else directory / "chrome-profile"
    profile.mkdir(parents=True, exist_ok=True)
    port_file = profile / "DevToolsActivePort"
    port_file.unlink(missing_ok=True)
    try:
        yield from _browser(sync_playwright, profile, port_file, headless, args, config)
    finally:
        if own:
            shutil.rmtree(profile, ignore_errors=True)


def email_link_handler(profile):
    """Register EMAIL_LINK_HANDLER as the profile's default mailto: handler (Chrome's own pref, as a site's
    navigator.registerProtocolHandler would store it)."""
    prefs_path = Path(profile) / "Default" / "Preferences"
    prefs_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        prefs = json.loads(prefs_path.read_text())
    except (OSError, ValueError):
        prefs = {}
    handlers = prefs.setdefault("custom_handlers", {})
    handlers["enabled"] = True
    kept = [h for h in handlers.get("registered_protocol_handlers", []) if h.get("protocol") != "mailto"]
    kept.append({"protocol": "mailto", "url": EMAIL_LINK_HANDLER + "%s", "default": True,
                 "last_modified": "13400000000000000"})
    handlers["registered_protocol_handlers"] = kept
    prefs_path.write_text(json.dumps(prefs))


def email_link(url):
    """The mailto: link a tab's address carries when the page opened one, else None."""
    from urllib.parse import parse_qs, urlsplit
    if not (url or "").startswith(EMAIL_LINK_HANDLER):
        return None
    return (parse_qs(urlsplit(url).query).get("link") or [None])[0]


def _browser(sync_playwright, profile, port_file, headless, args, config):
    email_link_handler(profile)
    with sync_playwright() as pw:
        options = {"channel": "chrome", "headless": headless, "no_viewport": True,
                   "chromium_sandbox": True, **(config or {})}
        # pages see the web platform of a normal Chrome: Playwright's own --disable-features also turns off features a
        # page can test for (third-party storage partitioning, HTTPS upgrades, paint holding); a later copy of the
        # switch replaces it and keeps off only browser-UI features no page can observe
        # --keep-alive-for-test: Chrome quits when its last window closes, and the browser server replaces a crashed
        # tab by closing it before opening the next, so a crash in the only tab would end the run's browser
        context = pw.chromium.launch_persistent_context(str(profile),
                    args=[*args, f"--disable-features={','.join(UI_ONLY_FEATURES)}", "--keep-alive-for-test",
                          "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1"], **options)
        try:
            if not port_file.exists():
                raise RuntimeError("Browser did not publish its local debugging endpoint")
            endpoint = f"http://127.0.0.1:{int(port_file.read_text().splitlines()[0])}"
            yield endpoint, context
        finally:
            with contextlib.suppress(Exception):
                context.close()
