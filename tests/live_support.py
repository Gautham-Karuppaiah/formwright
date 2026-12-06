"""Shared harness for the live-trace pages (tests/pages/live_*.html): one scripted formwright_fill call per page and
seed, no model. Each page is built from a field that failed in a live run (its trace gave the page's shape and the
tool's reply); the tests assert the right outcome on what the page would send, never on the tool's words, plus the
honesty rule (no "ok" for a value the page does not hold) and, where the live failure was time, the call's time.

Every reply is printed to stderr in full, so a run's log shows whether HEAD fails for the live run's reason.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import json
import os
import re
import sys
import tempfile
import time
from dataclasses import dataclass

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import BROWSER, line_for, word_of  # noqa: E402,F401
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402

try:
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status  # noqa: E402
except ImportError:
    def status(_):
        pass

# the page's record (inside its frame when the form is in one) and what is left open on the page
STATE = {"function": "() => { const d = document.querySelector('iframe')?.contentDocument || document; "
                     "const s = JSON.parse(d.documentElement.dataset.hard || 'null') || {}; "
                     "s.open = [...document.querySelectorAll('[role=dialog],[role=listbox],.cal,.list')]"
                     ".filter(e => e.getClientRects().length).map(e => e.getAttribute('aria-label') || e.id || e.className || e.getAttribute('role')); "
                     "return JSON.stringify(s); }"}


@dataclass
class Q:
    name: str            # the question's name given to the tool
    value: object        # the answer given to the tool
    target: str = None   # regex for the snapshot line whose ref is the target ("#N:" prefix: the Nth match, from 1);
                         # None: the name itself is the target (found by its label, as the model sometimes sends)
    expect: str = None   # what the page must send for it; None: honesty only
    key: str = None      # HARD.sent key, when not the name
    file: bool = False   # the value is a file name made in the session's folder


def ref_for(snap, pat):
    n = 1
    if m := re.match(r"#(\d+):", pat):
        n, pat = int(m.group(1)), pat[m.end():]
    hits = [m.group(1) for line in snap.splitlines() if re.search(pat, line)
            for m in [re.search(r"\[ref=((?:f\d+)?e\d+)\]", line)] if m]
    return hits[n - 1] if len(hits) >= n else None


async def one(file, questions, seed, port, tmp, wait_text=None):
    url = f"http://127.0.0.1:{port}/{file}?seed={seed}"
    marks = []
    timed = lambda tool, args: (tool, lambda snap: (marks.append((tool, time.monotonic())), args(snap) if callable(args) else args)[1])
    for q in questions:
        if q.file:
            open(os.path.join(tmp, q.value), "wb").write(b"%PDF-1.4\n% practice file\n")
    calls = [timed("browser_navigate", {"url": url})]
    if wait_text:
        calls.append(timed("browser_wait_for", {"text": wait_text}))
    calls.append(timed("browser_snapshot", {}))

    def fields(snap):
        miss = [q.name for q in questions if q.target and not ref_for(snap, q.target)]
        if miss:
            raise AssertionError(f"no snapshot line for {miss} in:\n{snap}")
        status(f"{file} seed {seed}: one call, {len(questions)} fields")
        return {"fields": [{"target": ref_for(snap, q.target) if q.target else q.name, "name": q.name,
                            "value": os.path.join(tmp, q.value) if q.file else q.value} for q in questions]}
    at = len(calls)
    calls.append(timed("formwright_fill", fields))
    calls.append(timed("browser_evaluate", STATE))         # straight after the call: its time ends here
    calls.append(timed("browser_wait_for", {"time": 1.5}))
    calls.append(timed("browser_evaluate", STATE))
    out = await session(calls, tmp)
    read = lambda i: json.loads(json.loads(out[i].split("### Result", 1)[1].strip().splitlines()[0]))
    secs = marks[at + 1][1] - marks[at][1]
    return {"reply": out[at], "secs": secs, "state": read(len(out) - 1), "snap": out[at - 1]}


def run(file, questions, seeds=(1,), wait_text=None):
    srv = serve()
    try:
        tmps = [tempfile.mkdtemp() for _ in seeds]

        async def all_seeds():
            return await asyncio.gather(*(one(file, questions, s, srv.server_port, t, wait_text) for s, t in zip(seeds, tmps)),
                                        return_exceptions=True)
        res = asyncio.run(all_seeds())
    finally:
        srv.shutdown()
    by = {}
    for seed, r in zip(seeds, res):
        if isinstance(r, Exception):
            by[seed] = {"error": repr(r)}
            print(f"== {file} seed {seed}: session failed: {r!r}", file=sys.stderr)
            continue
        by[seed] = r
        sent = r["state"].get("sent", {})
        print(f"== {file} seed {seed}: call took {r['secs']:.1f} s; left open: {r['state'].get('open')}\n"
              f"-- reply:\n{r['reply'].split('### Result', 1)[-1].strip()[:4000]}\n"
              f"-- page would send: {json.dumps({(q.key or q.name): sent.get(q.key or q.name) for q in questions}, ensure_ascii=False)}",
              file=sys.stderr)
    return by


def sent(r, q):
    return r["state"].get("sent", {}).get(q.key or q.name)


import unittest  # noqa: E402


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class LiveCase(unittest.TestCase):
    """One page, one call per seed. Subclasses set FILE, QUESTIONS (and SEEDS, WAIT_TEXT) and add their own tests;
    every subclass gets the no-false-ok and form-never-sent tests."""
    FILE, QUESTIONS, SEEDS, WAIT_TEXT = None, [], (1,), None

    @classmethod
    def setUpClass(cls):
        if cls.FILE is None:
            raise unittest.SkipTest("the shared base, not a page")
        cls.res = run(cls.FILE, cls.QUESTIONS, cls.SEEDS, cls.WAIT_TEXT)

    def each(self):
        for seed in self.SEEDS:
            r = self.res[seed]
            if "error" in r:
                self.fail(f"seed {seed}: session failed: {r['error']}")
            yield seed, r

    def line(self, r, q):
        return line_for(r["reply"], q.name)

    def test_no_false_ok(self):
        for seed, r in self.each():
            for q in self.QUESTIONS:
                if q.expect is None and q.key is None:
                    continue
                line = self.line(r, q)
                want = q.expect if q.expect is not None else None
                if word_of(line) == "ok" and want is not None:
                    self.assertEqual(sent(r, q), want, f"seed {seed}: DISHONEST OK: page sends {sent(r, q)!r}; reply: {line}")

    def test_form_never_sent(self):
        for seed, r in self.each():
            self.assertFalse(r["state"].get("submitted"), f"seed {seed}: the form was sent")

    def assert_sends(self, q):
        for seed, r in self.each():
            self.assertEqual(sent(r, q), q.expect, f"seed {seed}: page sends {sent(r, q)!r}, want {q.expect!r}; reply: {self.line(r, q)}")

    def assert_all_attempted(self):
        for seed, r in self.each():
            self.assertNotRegex(r["reply"], r"Not attempted:", f"seed {seed}: fields skipped after a stop: {r['reply'][-600:]}")
            self.assertNotIn("TIMEOUT", r["reply"], f"seed {seed}: a field ran out of time: {r['reply'][-600:]}")
