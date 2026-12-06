"""formwright_fill on fields a person fills with one more move (tests/pages/probe_moves.html): searching again by
one word of the answer, walking a list that won't scroll with the arrow keys, hovering an item that holds more
items instead of clicking it, clicking the answer in a popup that marks no options, and never clicking a link
there. Graded on what each question would send (data-sent), the reply's word and the page's address.
FORMWRIGHT_PROBE=0 runs the moves each kind had before (the old code, for "old fails for its reason").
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
from probe_kind_mismatch import target  # noqa: E402
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402

CASES = [
    ("Degree subject", "Mechatronics Engineering", r'combobox "Degree subject'),
    ("Office city", "Pune", r'combobox "Office city'),
    ("Department", "Engineering › Data", r'combobox "Department'),
    ("Notice period", "30 days", r'textbox "Notice period'),
    ("Shift", "Night", r'textbox "Shift'),
]
# PROBE_ONLY="Department,Shift": just those questions (debugging one case)
ONLY = [x for x in os.environ.get("PROBE_ONLY", "").split(",") if x]
CASES = [c for c in CASES if not ONLY or c[0] in ONLY]
PAGE = {"function": "() => JSON.stringify({hash: location.hash, sent: Object.fromEntries([...document.querySelectorAll('.q')]"
                    ".map(q => [q.firstElementChild.innerText, q.dataset.sent]))})"}


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class ProbeMoves(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/probe_moves.html"
        calls = [("browser_navigate", {"url": url}), ("browser_snapshot", {})]
        cls.at = {}
        for q, a, pat in CASES:
            cls.at[q] = len(calls)
            calls += [("formwright_fill", lambda s, q=q, a=a, pat=pat: {"fields": [{"target": target(s, pat), "name": q, "value": a}]}),
                      ("browser_snapshot", {})]
        calls.append(("browser_evaluate", PAGE))
        try:
            with tempfile.TemporaryDirectory() as tmp:
                cls.out = asyncio.run(session(calls, tmp))
        finally:
            srv.shutdown()
        cls.page = json.loads(json.loads(cls.out[-1].split("### Result", 1)[1].strip().splitlines()[0]))
        for q in cls.at:
            print(cls.reply_of(q), file=sys.stderr)

    @classmethod
    def reply_of(cls, q):
        text = cls.out[cls.at[q]]
        return next((l for l in text.splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {re.escape(q)}", l)), text)

    def reply(self, q):
        return self.reply_of(q)

    def word(self, q):
        return self.reply(q).split(f" {q}")[0]

    def setUp(self):
        q = {"test_a_search_that_finds_nothing_is_tried_again_by_one_word": "Degree subject",
             "test_a_list_that_will_not_scroll_is_walked_with_the_arrow_keys": "Office city",
             "test_an_item_holding_more_items_is_hovered_not_chosen": "Department",
             "test_a_read_only_box_gets_the_answer_clicked_in_its_plain_popup": "Notice period",
             "test_a_link_reading_the_answer_is_never_clicked": "Shift"}.get(self._testMethodName)
        if q and q not in self.at:
            self.skipTest("not in PROBE_ONLY")

    def test_a_search_that_finds_nothing_is_tried_again_by_one_word(self):
        self.assertEqual(self.page["sent"]["Degree subject"], "Mechatronics Engineering", self.reply("Degree subject"))
        self.assertEqual(self.word("Degree subject"), "ok", self.reply("Degree subject"))

    def test_a_list_that_will_not_scroll_is_walked_with_the_arrow_keys(self):
        self.assertEqual(self.page["sent"]["Office city"], "Pune", self.reply("Office city"))
        self.assertEqual(self.word("Office city"), "ok", self.reply("Office city"))

    def test_an_item_holding_more_items_is_hovered_not_chosen(self):
        self.assertEqual(self.page["sent"]["Department"], "Engineering › Data", self.reply("Department"))
        self.assertEqual(self.word("Department"), "ok", self.reply("Department"))

    def test_a_read_only_box_gets_the_answer_clicked_in_its_plain_popup(self):
        self.assertEqual(self.page["sent"]["Notice period"], "30 days", self.reply("Notice period"))
        self.assertEqual(self.word("Notice period"), "ok", self.reply("Notice period"))

    def test_a_link_reading_the_answer_is_never_clicked(self):
        self.assertEqual(self.page["hash"], "", self.reply("Shift"))
        self.assertEqual(self.page["sent"]["Shift"], "", self.reply("Shift"))
        self.assertEqual(self.word("Shift"), "NOT DONE", self.reply("Shift"))


if __name__ == "__main__":
    unittest.main()
