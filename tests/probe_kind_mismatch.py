"""Probe: formwright_fill on fields whose markup names the wrong kind (tests/pages/kind_mismatch.html). Prints the
snapshot, then per question: the target used, the reply line, the seconds it took, and what the question would send.
Run as a job; opens a browser."""
import asyncio
import json
import os
import re
import sys
import tempfile

sys.path.insert(0, os.path.dirname(__file__))
try:  # progress for the local jobs band, when there is one
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status  # noqa: E402
except ImportError:
    def status(_):
        pass
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402

NOW = {"function": "() => String(Date.now())"}
SENT = {"function": "() => JSON.stringify({sent: [...document.querySelectorAll('[data-sent]')].map(q => [q.firstElementChild?.innerText || q.tagName, q.dataset.sent]), team: document.body.dataset.team || '', submitted: document.body.dataset.submitted || ''})"}
# question, answer, how to find the target in the snapshot: the first line matching this pattern
CASES = [
    ("Current employer", "Acme Robotics", r'combobox "Current employer'),
    ("Skills", "Python", r'button "Skills'),
    ("Work mode", "Hybrid", r'"Hybrid"|: Hybrid'),
    ("Notice period", "30 days", r'radiogroup "Notice period'),
    ("Start date", "15/12/2026", r'textbox "Start date'),
    ("Expected CTC (LPA)", "12", r'slider "Expected CTC'),
    ("City", "Pune", r'combobox "City'),
    ("Department", "Finance", r'button "Department'),
    ("Team", "Platform", r'"Platform"|: Platform'),
]
ONLY = sys.argv[1:]


def target(snap, pat):
    for line in snap.splitlines():
        if re.search(pat, line) and (m := re.search(r"\[ref=((?:f\d+)?e\d+)\]", line)):
            return m.group(1)
    return None


def main():
    srv = serve()
    url = f"http://127.0.0.1:{srv.server_port}/kind_mismatch.html"
    cases = [c for c in CASES if not ONLY or c[0] in ONLY]
    calls = [("browser_navigate", {"url": url}), ("browser_snapshot", {})]
    at, used = {}, {}
    for q, a, pat in cases:
        at[q] = len(calls)

        def args(s, q=q, a=a, pat=pat):
            used[q] = target(s, pat)
            return {"fields": [{"target": used[q] or q, "name": q, "value": a}]}
        calls += [("browser_evaluate", NOW), ("formwright_fill", args), ("browser_evaluate", NOW), ("browser_snapshot", {})]
    calls.append(("browser_evaluate", SENT))
    try:
        with tempfile.TemporaryDirectory() as tmp:
            out = asyncio.run(session(calls, tmp))
    finally:
        srv.shutdown()
    print("=== snapshot\n" + out[1])
    res = lambda t: t.split("### Result", 1)[1].strip().splitlines()[0].strip('"')
    sent = json.loads(json.loads(out[-1].split("### Result", 1)[1].strip().splitlines()[0]))
    for q, a, _ in cases:
        i = at[q]
        secs = (int(res(out[i + 2])) - int(res(out[i]))) / 1000
        reply = out[i + 1].split("### Ran Playwright code")[0].strip()
        print(f"\n=== {q} = {a!r}  target={used.get(q)}  {secs:.1f}s\n{reply}")
    print("\n=== sent", json.dumps(sent, indent=1))
    status(f"done: probed {len(cases)} mismatched fields")


if __name__ == "__main__":
    main()
