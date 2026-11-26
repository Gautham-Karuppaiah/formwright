"""formwright_fill on choices drawn as plain search boxes (tests/pages/picker_portal.html, picker_inline.html: the same
behaviour built two ways). Typing does nothing there; a press opens the list; an item may hold more items; a pick shows
beside the box, which empties. Graded on what each question would send (data-sent) and on the reply's word: ok only for
a choice the page holds, NOT DONE and nothing chosen when no option fits on its own.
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
from test_fill import ref, session  # noqa: E402

try:
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status
except ImportError:
    def status(_):
        pass

SENT = {"function": "() => JSON.stringify([...document.querySelectorAll('[data-sent]')].map(q => q.dataset.sent))"}
QUESTIONS = ["How Did You Hear About Us?", "Source of application", "Who referred you?", "Preferred city"]


def fill(role, i, value):
    return ("formwright_fill", lambda s: {"fields": [{"target": ref(s, role, QUESTIONS[i]), "name": QUESTIONS[i],
                                                      "value": value}]})


def run(page, role):
    srv = serve()
    url = f"http://127.0.0.1:{srv.server_port}/{page}"
    try:
        with tempfile.TemporaryDirectory() as tmp:
            return asyncio.run(session([
                ("browser_navigate", {"url": url}),           # 0
                ("browser_snapshot", {}),                     # 1
                fill(role, 0, "Indeed"),                      # 2: one option holds the answer
                ("browser_snapshot", {}),
                fill(role, 1, "Employee Referral"),           # 4: only inside another item: the model's call
                ("browser_snapshot", {}),
                fill(role, 2, "Referral › Employee Referral"),  # 6: the item that holds it, named
                ("browser_snapshot", {}),
                fill(role, 3, "Chennai"),                     # 8: a plain box that keeps its text
                ("browser_evaluate", SENT),                   # 9
            ], tmp))
    finally:
        srv.shutdown()


class Picker:
    page = role = None

    @classmethod
    def setUpClass(cls):
        status(f"picker drawn as a search box: {cls.page}")
        cls.out = run(cls.page, cls.role)
        cls.sent = json.loads(json.loads(cls.out[9].split("### Result", 1)[1].strip().splitlines()[0]))

    def line(self, i, name):
        return next((l for l in self.out[i].splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {re.escape(name)}", l)),
                    self.out[i])

    def test_one_fitting_option_is_picked(self):
        self.assertEqual(self.sent[0], "Indeed Job Posting", self.line(2, QUESTIONS[0]))
        self.assertTrue(self.line(2, QUESTIONS[0]).startswith("ok "), self.line(2, QUESTIONS[0]))

    def test_an_answer_only_inside_another_item_is_left_to_the_model(self):
        self.assertEqual(self.sent[1], "", self.line(4, QUESTIONS[1]))
        self.assertTrue(self.line(4, QUESTIONS[1]).startswith("NOT DONE "), self.line(4, QUESTIONS[1]))
        self.assertIn("Referral", self.line(4, QUESTIONS[1]))

    def test_the_item_holding_it_named_opens_it(self):
        self.assertEqual(self.sent[2], "Employee Referral", self.line(6, QUESTIONS[2]))
        self.assertTrue(self.line(6, QUESTIONS[2]).startswith("ok "), self.line(6, QUESTIONS[2]))

    def test_a_plain_box_keeps_its_text(self):
        # a box that may want a pick is probed; with no list to pick from, it ends holding the text it was given.
        # Whether a kept search text counts as the answer is the text path's own call.
        line = self.line(8, QUESTIONS[3])
        self.assertEqual(self.sent[3], "Chennai", line)
        self.assertFalse(line.startswith("NOT DONE "), line)
        if "as a list" in line:
            self.assertIn("typed the text back", line)


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class PortalPicker(Picker, unittest.TestCase):
    page, role = "picker_portal.html", "textbox"


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class InlinePicker(Picker, unittest.TestCase):
    page, role = "picker_inline.html", "searchbox"


if __name__ == "__main__":
    unittest.main()
