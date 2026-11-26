"""formwright_fill on text boxes that keep the typed text while the answer is a pick from a long list
(tests/pages/search_list.html): typing never filters and the answer is far down, past rows that load only once the
list is scrolled to its end. The tool scrolls the list and picks the answer; a box whose typed text is the answer
keeps it. Graded on what each question would send (data-sent) and the reply's word.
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
    ("Field of Study", "Computer Science", r'textbox "Field of Study'),
    ("Skill area", "Statistics", r'textbox "Skill area'),
    ("Preferred name", "Alex", r'textbox "Preferred name'),
]
SENT = {"function": "() => JSON.stringify(Object.fromEntries([...document.querySelectorAll('.q')].map(q => "
                    "[q.firstElementChild.innerText, q.dataset.sent])))"}


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class SearchList(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/search_list.html"
        calls = [("browser_navigate", {"url": url}), ("browser_snapshot", {})]
        cls.at = {}
        for q, a, pat in CASES:
            cls.at[q] = len(calls)
            calls += [("formwright_fill", lambda s, q=q, a=a, pat=pat: {"fields": [{"target": target(s, pat), "name": q, "value": a}]}),
                      ("browser_snapshot", {})]
        calls.append(("browser_evaluate", SENT))
        try:
            with tempfile.TemporaryDirectory() as tmp:
                cls.out = asyncio.run(session(calls, tmp))
        finally:
            srv.shutdown()
        cls.sent = json.loads(json.loads(cls.out[-1].split("### Result", 1)[1].strip().splitlines()[0]))

    def reply(self, q):
        text = self.out[self.at[q]]
        return next((l for l in text.splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {re.escape(q)}", l)), text)

    def word(self, q):
        return self.reply(q).split(f" {q}")[0]

    def test_a_search_box_whose_list_loads_more_on_scroll_gets_the_answer_picked(self):
        self.assertEqual(self.sent["Field of Study"], "Computer Science", self.reply("Field of Study"))
        self.assertEqual(self.word("Field of Study"), "ok", self.reply("Field of Study"))

    def test_a_plain_box_with_a_long_unfiltered_list_gets_the_answer_picked(self):
        self.assertEqual(self.sent["Skill area"], "Statistics", self.reply("Skill area"))
        self.assertEqual(self.word("Skill area"), "ok", self.reply("Skill area"))

    def test_a_box_whose_text_is_the_answer_keeps_it_when_no_option_fits_alone(self):
        self.assertEqual(self.sent["Preferred name"], "Alex", self.reply("Preferred name"))
        self.assertIn("typed the text back", self.reply("Preferred name"))


if __name__ == "__main__":
    unittest.main()
