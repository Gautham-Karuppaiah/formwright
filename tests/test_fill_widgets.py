"""formwright_fill on choice widgets a person can operate (tests/pages/choice_widgets.html), graded on the page's own
record (documentElement.dataset.truth) and on the words of the reply.

Scripted tool calls, no model. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import json
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from probe_choice_widgets import ref_of, serve  # noqa: E402
from test_fill import session  # noqa: E402

try:
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status
except ImportError:
    def status(_):
        pass


async def fill_one(url, pattern, value, sem):
    """One formwright_fill call on the field the snapshot pattern finds: (its reply line, the page's record after)."""
    async with sem:
        with tempfile.TemporaryDirectory() as tmp:
            out = await session([
                ("browser_navigate", {"url": url}),
                ("browser_snapshot", {}),
                ("formwright_fill", lambda snap: {"fields": [{"target": ref_of(snap, pattern), "name": "it", "value": value}]}),
                ("browser_wait_for", {"time": 1}),
                ("browser_evaluate", {"function": "() => document.documentElement.dataset.truth"}),
            ], tmp)
    line = next((l for l in out[2].splitlines() if re.match(r"(ok|NOT DONE|UNSURE) ", l)), out[2])
    truth = json.loads(json.loads(out[4].split("### Result", 1)[1].strip().splitlines()[0]))
    return line, truth


# a control the page doesn't mark as a form field: described, never clicked
UNKNOWN = {
    "chip": (r'generic \[ref=[^\]]+\] \[cursor=pointer\]: Python|: Python$', "Python", "skills"),
    "card": (r'generic \[ref=[^\]]+\] \[cursor=pointer\]: Platform|: Platform$', "Data", "team"),
    "star": (r'generic "1 star"', "4", "english"),
    "add another": (r'button "Add another"', "Yes", "rows"),
}


# widgets whose choice shows as their own text (a button's): the reply reads it as the model's snapshot does
READS = {
    "button kept, text changes": (r'button "Seniority', "Junior", "seniority", "Junior"),
    "button replaced after a pick": (r'button "Degree', "Bachelor's (B.A., B.S., B.B.A.)", "degree", "Bachelor's (B.A., B.S., B.B.A.)"),
    "div role=button replaced": (r'button "Shirt size', "M", "shirt", "M"),
    "virtualized list": (r'button "Country of residence|button "Choose a country', "India", "country", "India"),
}


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class Widgets(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = serve()
        cls.url = f"http://127.0.0.1:{cls.srv.server_address[1]}/choice_widgets.html"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def run_all(self, cases):
        async def go():
            sem = asyncio.Semaphore(4)
            return await asyncio.gather(*(fill_one(self.url, p, v, sem) for p, v in cases))
        return asyncio.run(go())

    def test_unknown_controls_are_described_never_clicked(self):
        status("fill widgets: controls with no form role")
        got = self.run_all([(p, v) for p, v, _ in UNKNOWN.values()])
        for (name, (_, _, key)), (line, truth) in zip(UNKNOWN.items(), got):
            with self.subTest(name):
                self.assertNotIn(key, truth, f"the tool clicked it: {line}")
                self.assertTrue(line.startswith("NOT DONE "), line)
                self.assertIn("touched nothing", line)
                self.assertNotIn("is empty", line)

    def test_toggle_button_is_pressed_and_read_back(self):
        status("fill widgets: aria-pressed toggle")
        (line, truth), = self.run_all([(r'button "Willing to relocate', "Yes")])
        self.assertIs(truth.get("relocate"), True, line)
        self.assertTrue(line.startswith("ok "), line)

    def test_widget_text_is_read_like_the_snapshot(self):
        status("fill widgets: choices shown as the widget's own text")
        got = self.run_all([(p, v) for p, v, _, _ in READS.values()])
        for (name, (_, _, key, want)), (line, truth) in zip(READS.items(), got):
            with self.subTest(name):
                self.assertEqual(truth.get(key), want, line)
                self.assertTrue(line.startswith("ok "), line)
                self.assertNotIn("is empty", line)
                self.assertNotIn("no longer on the page", line)

    def test_disagreeing_views_are_both_reported_never_ok(self):
        """The box drops the typed text when left; its accessibility value says "12" all along: the answer "12"
        is in one view only, so not ok, and the reply says what each view shows."""
        status("fill widgets: box and accessibility tree disagree")
        (line, truth), = self.run_all([(r'spinbutton "Month"', "12")])
        self.assertFalse(truth.get("month"), line)
        self.assertFalse(line.startswith("ok "), line)
        self.assertIn('"12"', line)
        self.assertIn("empty", line)

    def test_snapshot_refs_still_work_after_fill(self):
        """Reading fields the snapshot's way must not cost the model its refs: a ref from the snapshot taken before
        the fill still clicks its element afterwards."""
        status("fill widgets: refs after a fill")
        with tempfile.TemporaryDirectory() as tmp:
            out = asyncio.run(session([
                ("browser_navigate", {"url": self.url}),
                ("browser_snapshot", {}),
                ("formwright_fill", lambda s: {"fields": [{"target": ref_of(s, r'button "Seniority'), "name": "Seniority", "value": "Junior"}]}),
                ("browser_click", lambda s: {"target": ref_of(s, r'button "Willing to relocate'), "element": "Willing to relocate"}),
                ("browser_evaluate", {"function": "() => document.documentElement.dataset.truth"}),
            ], tmp))
        truth = json.loads(json.loads(out[4].split("### Result", 1)[1].strip().splitlines()[0]))
        self.assertIs(truth.get("relocate"), True, out[3][:600])
        self.assertEqual(truth.get("seniority"), "Junior", out[2][:600])


if __name__ == "__main__":
    unittest.main()
