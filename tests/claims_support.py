"""Shared harness for the claim trait pages (tests/pages/claim_*.html): scripted formwright_fill calls, no model.

Each page holds, in <html data-claims>, what its form would send ({"sent": {...}, ...}). One Case = one fill call on a
freshly loaded page; the test reads that call's reply line for the field and the page's record after it, so a reply
is graded against the page, never against the tool's own words. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import json
import os
import re
import sys
import tempfile
from dataclasses import dataclass

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import target  # noqa: E402
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402

try:
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status  # noqa: E402
except ImportError:
    def status(_):
        pass

STATE = {"function": "() => document.documentElement.dataset.claims"}
BROWSER = os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1"


@dataclass
class Case:
    name: str       # the question's label, given to the tool as the field's name
    value: object   # the answer given to the tool
    pattern: str    # regex for the snapshot line whose ref is the target
    wait_ms: int = 0  # wait this long after the fill call before reading the page (a redraw the page does later)
    key: str = None   # the result's key, when two cases ask the same question


@dataclass
class Got:
    reply: str      # the whole reply text
    line: str       # the reply line for this field
    state: dict     # the page's record after the call

    @property
    def word(self):
        return next((w for w in ("ok", "NOT DONE", "UNSURE") if self.line.startswith(w + " ")), None)


def run(file, cases):
    """One fresh page load and one fill call per case; {case.key or case.name: Got}."""
    srv = serve()
    url = f"http://127.0.0.1:{srv.server_port}/{file}"
    calls, at = [], {}
    for c in cases:
        calls += [("browser_navigate", {"url": url}), ("browser_snapshot", {})]
        at[c.key or c.name] = len(calls)
        calls.append(("formwright_fill", lambda s, c=c: {"fields": [{"target": target(s, c.pattern) or c.name, "name": c.name, "value": c.value}]}))
        if c.wait_ms:
            calls.append(("browser_wait_for", {"time": c.wait_ms / 1000}))
        calls.append(("browser_evaluate", STATE))
    status(f"{file}: {len(cases)} fill calls")
    try:
        with tempfile.TemporaryDirectory() as tmp:
            out = asyncio.run(session(calls, tmp))
    finally:
        srv.shutdown()
    got = {}
    for c in cases:
        k = c.key or c.name
        reply = out[at[k]]
        line = next((l for l in reply.splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {re.escape(c.name)}", l)), reply)
        st = out[at[k] + (2 if c.wait_ms else 1)]
        got[k] = Got(reply, line, json.loads(json.loads(st.split("### Result", 1)[1].strip().splitlines()[0])))
        print(f"--- {c.name} = {c.value!r}\n{reply}\npage: {got[k].state}", flush=True)
    return got
