"""formwright_fill on a plain description box (tests/pages/longtext.html) with person-like input on: one sentence is
typed key by key; anything longer than one sentence goes in whole at once, and the reply says so. Graded on the
keys the page received and the text it holds. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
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

STATE = {"function": "() => { const d = document.getElementById('d'); return JSON.stringify({ keys: +d.dataset.keys, value: d.value }); }"}
ONE = "Worked on AWS infrastructure."
TWO = "Built a symbol counter for construction drawings. It cut each drawing from an hour to five minutes."


def fill(value):
    return ("formwright_fill", lambda s: {"fields": [{"target": ref(s, "textbox", "Role Description"),
                                                      "name": "Role Description", "value": value}]})


def page_state(text):
    return json.loads(json.loads(text.split("### Result", 1)[1].strip().splitlines()[0]))


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class LongText(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/longtext.html"
        with tempfile.TemporaryDirectory() as tmp:
            cls.out = asyncio.run(session([
                ("browser_navigate", {"url": url}),     # 0
                ("browser_snapshot", {}),               # 1
                ("browser_click", lambda s: {"target": ref(s, "textbox", "Role Description"), "element": "Role Description"}),
                ("browser_press_key", {"key": "a"}),
                ("browser_press_key", {"key": "b"}),
                ("browser_evaluate", STATE),            # 5: page check, two keys a person pressed
                fill(ONE),                              # 6
                ("browser_evaluate", STATE),            # 7
                fill(TWO),                              # 8
                ("browser_evaluate", STATE),            # 9
            ], tmp, env={"FORMWRIGHT_HUMAN_INPUT": "1"}))
        srv.shutdown()

    def line(self, i):
        return next((l for l in self.out[i].splitlines() if re.match(r"(ok|NOT DONE|UNSURE) Role", l)), self.out[i])

    def test_page_counts_keys(self):
        s = page_state(self.out[5])
        self.assertEqual((s["keys"], s["value"]), (2, "ab"), self.out[5])

    def test_one_sentence_is_typed(self):
        s, before = page_state(self.out[7]), page_state(self.out[5])["keys"]
        self.assertEqual(s["value"], ONE, self.line(6))
        self.assertGreaterEqual(s["keys"] - before, len(ONE), self.line(6))
        self.assertTrue(self.line(6).startswith("ok"), self.line(6))

    def test_more_than_one_sentence_goes_in_whole(self):
        s, before = page_state(self.out[9]), page_state(self.out[7])["keys"]
        self.assertEqual(s["value"], TWO, self.line(8))
        self.assertLess(s["keys"] - before, 5, "typed key by key: " + self.line(8))
        self.assertIn("longer than one sentence", self.line(8))
        self.assertTrue(self.line(8).startswith("ok"), self.line(8))


if __name__ == "__main__":
    unittest.main()
