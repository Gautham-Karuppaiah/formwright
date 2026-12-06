"""formwright_fill given a question's group as the target (tests/pages/wrapped_controls.html): the group holds one
control, and the tool works that control as if it had been given it. Cards with no roles stay untouched.
Graded on the page's own record (documentElement.dataset.truth) and on the reply's first word.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import json
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402

try:
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status
except ImportError:
    def status(_):
        pass

# question (start of the group's name) -> (answer, key in the page's record, what the record must hold)
CASES = {
    "Are you legally permitted": ("Yes", "permit", "Yes"),
    "Work mode": ("Hybrid", "mode", "Hybrid"),
    "Years of experience": ("4", "years", 4),
    "Preferred shift": ("Night", "shift", "Night"),
    "Short bio": ("I build form tools.", "bio", "I build form tools."),
    "Declaration": (True, "confirm", True),
}
UNTOUCHED = ("Preferred team", "Data", "team")
TRUTH = {"function": "() => document.documentElement.dataset.truth"}


def group_of(snap, question):
    """The ref of the group whose first line is the question's paragraph (the snapshot gives such groups no name)."""
    m = re.search(rf"- group \[ref=((?:f\d+)?e\d+)\]:\n\s+- paragraph [^\n]*: {re.escape(question)}", snap)
    if not m:
        raise AssertionError(f"no group for {question!r} in:\n{snap}")
    return m.group(1)


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class WrappedControls(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        status("wrapped controls: one fill per question group")
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/wrapped_controls.html"
        calls = [("browser_navigate", {"url": url})]
        asks = list(CASES.items()) + [(UNTOUCHED[0], (UNTOUCHED[1], UNTOUCHED[2], ""))]
        for q, (value, _, _) in asks:
            calls += [("browser_snapshot", {}),
                      ("formwright_fill", lambda s, q=q, v=value: {"fields": [{"target": group_of(s, q), "name": q, "value": v}]})]
        calls.append(("browser_evaluate", TRUTH))
        try:
            with tempfile.TemporaryDirectory() as tmp:
                out = asyncio.run(session(calls, tmp))
        finally:
            srv.shutdown()
        cls.replies = {q: out[2 + 2 * k] for k, (q, _) in enumerate(asks)}
        cls.truth = json.loads(json.loads(out[-1].split("### Result", 1)[1].strip().splitlines()[0]))

    def line(self, q):
        r = self.replies[q]
        return next((l for l in r.splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {re.escape(q)}", l)), r)

    def test_a_group_holding_one_control_fills_that_control(self):
        for q, (_, key, want) in CASES.items():
            with self.subTest(q):
                line = self.line(q)
                self.assertEqual(self.truth[key], want, line)
                self.assertTrue(line.startswith("ok "), line)

    def test_cards_with_no_roles_are_not_clicked(self):
        line = self.line(UNTOUCHED[0])
        self.assertEqual(self.truth[UNTOUCHED[2]], "", line)
        self.assertTrue(line.startswith("NOT DONE "), line)
        self.assertIn("touched nothing", line)


if __name__ == "__main__":
    unittest.main()
