"""formwright_fill trying a box that dropped its text as a list, on boxes that do something else when pressed
(tests/pages/picker_hostile.html). Whatever happens it must fail safe: stop when the page changes elsewhere, give up
within a few seconds, never say NOT DONE after it picked something, and never say ok without proof. Graded on what
each question would send (data-sent), the reply's word, and the time each fill took (read in the page).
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

NOW = {"function": "() => String(Date.now())"}
SENT = {"function": "() => JSON.stringify([...document.querySelectorAll('[data-sent]')].map(q => q.dataset.sent))"}
QUESTIONS = ["Referral source", "Campaign", "Office"]
ANSWERS = ["LinkedIn", "Spring hiring", "Chennai"]
# one field: typing it (person-like), leaving it, and the bounded try as a list, with room for a slow machine
MOST_S = 20


def result(text):
    return text.split("### Result", 1)[1].strip().splitlines()[0].strip('"')


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class HostilePicker(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/picker_hostile.html"
        calls = [("browser_navigate", {"url": url}), ("browser_snapshot", {})]
        cls.at = {}
        for i, (q, a) in enumerate(zip(QUESTIONS, ANSWERS)):
            cls.at[q] = len(calls)
            calls += [("browser_evaluate", NOW),
                      ("formwright_fill", lambda s, q=q, a=a: {"fields": [{"target": ref(s, "textbox", q), "name": q, "value": a}]}),
                      ("browser_evaluate", NOW),
                      ("browser_snapshot", {})]
        calls.append(("browser_evaluate", SENT))
        try:
            with tempfile.TemporaryDirectory() as tmp:
                cls.out = asyncio.run(session(calls, tmp))
        finally:
            srv.shutdown()
        cls.sent = json.loads(json.loads(cls.out[-1].split("### Result", 1)[1].strip().splitlines()[0]))

    def reply(self, q):
        text = self.out[self.at[q] + 1]
        return next((l for l in text.splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {re.escape(q)}", l)), text)

    def seconds(self, q):
        i = self.at[q]
        return (int(result(self.out[i + 2])) - int(result(self.out[i]))) / 1000

    def test_every_field_is_bounded_in_time(self):
        for q in QUESTIONS:
            self.assertLess(self.seconds(q), MOST_S, f"{q} took {self.seconds(q):.1f}s: {self.reply(q)}")

    def test_a_press_that_opens_a_dialog_stops_and_says_so(self):
        line = self.reply("Referral source")
        self.assertEqual(self.sent[0], "", line)
        self.assertFalse(line.startswith("ok "), line)
        self.assertRegex(line, r"stopped: the page changed elsewhere|new fields appeared", line)

    def test_a_list_that_never_loads_is_never_reported_filled(self):
        line = self.reply("Campaign")
        self.assertEqual(self.sent[1], "", line)
        self.assertRegex(line, r"^(NOT DONE|UNSURE) ")
        self.assertIn("loading", line)

    def test_a_pick_kept_but_shown_nowhere_is_unsure_not_not_done(self):
        line = self.reply("Office")
        self.assertEqual(self.sent[2], "Chennai office", line)
        self.assertTrue(line.startswith("UNSURE "), line)
        self.assertRegex(line, r'picked (?:the suggestion )?"Chennai office"')


if __name__ == "__main__":
    unittest.main()
