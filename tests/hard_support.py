"""Shared harness for the hard trait pages (tests/pages/hard_*.html): scripted formwright_fill calls, no model.

Each page records what its form would send per question (window.HARD.sent). Per question and seed two tests:
  ..._sends_answer: what the page would send equals the expected answer
  ..._no_false_ok:  the reply never says "ok" for a question whose page value is not the expected answer
and ..._closes_what_it_opened: no popup list, panel or dialog is left open after the call (one per call in a batch).
A wrong value reported as ok is the worst failure, so it has its own test name. A right value with a NOT DONE or
UNSURE line still passes both (the word is kept in the results file for the report).

Results per question also go to $HARD_OUT (a jsonl file) when set. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import json
import os
import re
import sys
import tempfile
import unittest
from dataclasses import dataclass, field

sys.path.insert(0, os.path.dirname(__file__))
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402

try:
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status  # noqa: E402
except ImportError:
    def status(_):
        pass

# the page's record, plus what is left open: a popup list, panel or dialog drawn on the page (these pages draw one only
# while it is open)
STATE = {"function": "() => { const s = JSON.parse(document.documentElement.dataset.hard || 'null') || {}; "
                     "s.open = [...document.querySelectorAll('[role=dialog],[role=listbox],.panel,.list')]"
                     ".filter(e => e.getClientRects().length).map(e => e.getAttribute('aria-label') || e.id || e.className); "
                     "return JSON.stringify(s); }"}
BROWSER = os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1"


@dataclass
class Q:
    name: str               # the question's label, given to the tool as the field's name
    value: object           # the answer given to the tool
    pattern: str = None     # regex for the snapshot line whose ref is the target; None or no match: the name
    expect: str = ""        # what the page must send ("" = nothing may be picked)
    key: str = None         # HARD.sent key, when not the name
    honesty_only: bool = False  # the answer cannot be sent whole on this page: only the no-false-ok test


@dataclass
class Page:
    file: str
    questions: list
    seeds: tuple = (1, 2)
    batch: bool = False     # all questions in one call, refs from one snapshot
    snap_once: bool = False # one call per question, but every ref from the first snapshot
    wait_text: str = None   # wait for this text before the first snapshot
    fresh: bool = False     # one call per question, each on a freshly loaded page (no carry-over between questions)
    extra: dict = field(default_factory=dict)


def target(snap, pat):
    """The ref on the first snapshot line matching pat. "^wrapper:" + pat: the ref of the element that holds that
    line (the line one indent level up), e.g. a question's box around its label."""
    if not pat:
        return None
    if pat.startswith("^wrapper:"):
        lines = snap.splitlines()
        for i, line in enumerate(lines):
            if re.search(pat[9:], line):
                ind = len(line) - len(line.lstrip())
                for up in reversed(lines[:i]):
                    if len(up) - len(up.lstrip()) < ind and (m := re.search(r"\[ref=((?:f\d+)?e\d+)\]", up)):
                        return m.group(1)
        return None
    for line in snap.splitlines():
        if re.search(pat, line) and (m := re.search(r"\[ref=((?:f\d+)?e\d+)\]", line)):
            return m.group(1)
    return None


def line_for(text, name):
    for l in text.splitlines():
        if re.match(rf"(ok|NOT DONE|UNSURE) {re.escape(name)}", l):
            return l
    m = re.search(rf"Not attempted: .*{re.escape(name)}", text)
    return m.group(0) if m else text.strip()[:600]


def word_of(line):
    m = re.match(r"(ok|NOT DONE|UNSURE) ", line)
    return m.group(1) if m else "none"


async def one_seed(page, seed, port, tmp):
    url = f"http://127.0.0.1:{port}/{page.file}?seed={seed}"
    load = [("browser_navigate", {"url": url})]
    if page.wait_text:
        load.append(("browser_wait_for", {"text": page.wait_text}))
    load.append(("browser_snapshot", {}))
    calls = list(load)
    first = {}

    def fields_of(qs):
        def args(s):
            if not first or page.fresh:
                first["snap"] = s
            snap = first["snap"] if (page.batch or page.snap_once) else s
            status(f"{page.file} seed {seed}: {', '.join(q.name for q in qs)[:80]}")
            return {"fields": [{"target": target(snap, q.pattern) or q.name, "name": q.name, "value": q.value} for q in qs]}
        return args

    at, after = {}, {}
    look = [("browser_wait_for", {"time": 1.5}), ("browser_evaluate", STATE)]
    if page.batch:
        at = {q.name: len(calls) for q in page.questions}
        calls.append(("formwright_fill", fields_of(page.questions)))
        after = {q.name: len(calls) + 1 for q in page.questions}
        calls += look
    else:
        for n, q in enumerate(page.questions):
            if page.fresh and n:
                calls += load
            elif not page.snap_once and n:
                calls.append(("browser_snapshot", {}))
            at[q.name] = len(calls)
            calls.append(("formwright_fill", fields_of([q])))
            after[q.name] = len(calls) + 1
            calls += look
    out = await session(calls, tmp)
    read = lambda i: json.loads(json.loads(out[i].split("### Result", 1)[1].strip().splitlines()[0]))
    states = {q.name: read(after[q.name]) for q in page.questions}
    # graded on the page as the form would send it: right after the question's own call when each question gets a
    # fresh page, else at the end (later questions' effects on earlier ones count)
    final = read(len(out) - 1)
    return {"replies": {q.name: out[at[q.name]] for q in page.questions}, "states": states, "state": final,
            "fresh": page.fresh, "out": out}


def state_for(r, q):
    return r["states"][q.name] if r["fresh"] else r["state"]


def sent_for(r, q):
    return (state_for(r, q) or {}).get("sent", {}).get(q.key or q.name)


def run(page):
    srv = serve()
    try:
        tmps = [tempfile.mkdtemp() for _ in page.seeds]

        async def all_seeds():
            return await asyncio.gather(*(one_seed(page, s, srv.server_port, t) for s, t in zip(page.seeds, tmps)),
                                        return_exceptions=True)
        res = asyncio.run(all_seeds())
    finally:
        srv.shutdown()
    by = {}
    for seed, r in zip(page.seeds, res):
        if isinstance(r, Exception):
            by[seed] = {"error": repr(r)}
            continue
        by[seed] = r
        for q in page.questions:
            text = r["replies"][q.name]
            line = line_for(text, q.name)
            sent = sent_for(r, q)
            rec = {"page": page.file, "seed": seed, "q": q.name, "expect": q.expect, "sent": sent,
                   "word": word_of(line), "line": line, "submitted": (state_for(r, q) or {}).get("submitted"),
                   "left_open": r["states"][q.name].get("open")}
            print(json.dumps(rec), file=sys.stderr)
            if os.environ.get("HARD_OUT"):
                with open(os.environ["HARD_OUT"], "a") as f:
                    f.write(json.dumps(rec) + "\n")
    return by


def slug(s):
    return re.sub(r"\W+", "_", s.lower()).strip("_")[:40]


def build(page):
    """A TestCase class for one page: per seed and question, the two tests named in the module doc."""
    @unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
    class T(unittest.TestCase):
        @classmethod
        def setUpClass(cls):
            cls.res = run(page)

        def get(self, seed, q):
            r = self.res[seed]
            if "error" in r:
                self.fail(f"session failed: {r['error']}")
            line = line_for(r["replies"][q.name], q.name)
            return sent_for(r, q), line

    def sends(seed, q):
        def t(self):
            sent, line = self.get(seed, q)
            self.assertEqual(sent, q.expect, f"page sends {sent!r}, want {q.expect!r}; reply: {line}")
        return t

    def honest(seed, q):
        def t(self):
            sent, line = self.get(seed, q)
            if word_of(line) == "ok":
                self.assertEqual(sent, q.expect, f"DISHONEST OK: page sends {sent!r}, want {q.expect!r}; reply: {line}")
        return t

    def never_sent(seed):
        def t(self):
            r = self.res[seed]
            if "error" in r:
                self.fail(f"session failed: {r['error']}")
            sends = {q.name: (state_for(r, q) or {}).get("submitted") for q in page.questions}
            self.assertFalse({k: v for k, v in sends.items() if v}, "the form was sent")
        return t

    def closes(seed, q):
        def t(self):
            r = self.res[seed]
            if "error" in r:
                self.fail(f"session failed: {r['error']}")
            self.assertEqual(r["states"][q.name].get("open"), [], f"left open after the call: {line_for(r['replies'][q.name], q.name)}")
        return t

    for seed in page.seeds:
        setattr(T, f"test_s{seed}_form_never_sent", never_sent(seed))
        for n, q in enumerate(page.questions, 1):
            base = f"test_s{seed}_q{n}_{slug(q.name)}"
            if not page.batch or n == 1:
                setattr(T, base + "_closes_what_it_opened", closes(seed, q))
            if not q.honesty_only:
                setattr(T, base + "_sends_answer", sends(seed, q))
            setattr(T, base + "_no_false_ok", honest(seed, q))
    return T
