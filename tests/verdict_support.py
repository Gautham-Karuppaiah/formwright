"""Shared harness for the verdict tests (tests/test_verdict_*.py): each case is one formwright_fill call on a freshly
loaded practice page, followed by the page's own record of its answers (the oracle, never the reply).
"""
import asyncio
import json
import os
import re
import sys
import tempfile

sys.path.insert(0, os.path.dirname(__file__))
from probe_kind_mismatch import target  # noqa: E402
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402

BROWSER = os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1"
REC = {"function": "() => document.documentElement.dataset.rec || '{}'"}


def fills(page, cases, env=None):
    """cases: {key: [(snapshot line pattern, name, value), ...]}: each key's fields in one call on a fresh load of
    page. Returns {key: (reply, record)}."""
    srv = serve()
    url = f"http://127.0.0.1:{srv.server_port}/{page}"
    calls = []
    for fields in cases.values():
        calls += [("browser_navigate", {"url": url}), ("browser_snapshot", {}),
                  ("formwright_fill", lambda s, fs=fields: {"fields": [
                      {"target": target(s, pat) or pat, "name": name, "value": value} for pat, name, value in fs]}),
                  ("browser_evaluate", REC)]
    try:
        with tempfile.TemporaryDirectory() as tmp:
            out = asyncio.run(session(calls, tmp, env=env))
    finally:
        srv.shutdown()
    got = {}
    for k, key in enumerate(cases):
        reply, rec = out[4 * k + 2], out[4 * k + 3]
        got[key] = (reply, json.loads(json.loads(rec.split("### Result", 1)[1].strip().splitlines()[0])))
        print(f"--- {key}\n{reply.split('### ', 2)[1] if '### ' in reply else reply}", file=sys.stderr)
    return got


def line(reply, name):
    """The reply's line for the field named name (the whole reply when it has none)."""
    return next((l for l in reply.splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {re.escape(name)}\b", l)), reply)
