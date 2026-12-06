"""formwright_fill on lists whose items open more lists (tests/pages/category_list.html): a click on a category is
not a choice; its items replace the list, drawn only while in view. The tool says a category is not an answer and
names every item it holds (read to the end, with the true count); a path "A › B" (any depth) is followed and the
last item picked; a plain item is picked as before. Graded on what each question would send (data-sent) and the
reply. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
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
    ("Source A", "Job Boards", r'textbox "Source A'),
    ("Source B", "Job Boards › Indeed Job Board", r'textbox "Source B'),
    ("Source C", "Website", r'textbox "Source C'),
    ("Location", "Asia › India › Chennai", r'textbox "Location'),
]
SENT = {"function": "() => JSON.stringify(Object.fromEntries([...document.querySelectorAll('.q')].map(q => "
                    "[q.firstElementChild.innerText, q.dataset.sent])))"}


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class CategoryList(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/category_list.html"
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

    def test_a_category_is_not_reported_as_the_answer(self):
        line = self.reply("Source A")
        self.assertEqual(self.sent["Source A"], "", line)
        self.assertNotEqual(self.word("Source A"), "ok", line)

    def test_a_category_reply_names_all_it_holds_with_the_true_count_and_how_to_pick(self):
        line = self.reply("Source A")
        self.assertIn('"Indeed Job Board"', line)
        self.assertIn("104", line)
        self.assertIn("Job Boards › ", line)

    def test_a_path_is_followed_into_a_long_list_drawn_only_in_view(self):
        self.assertEqual(self.sent["Source B"], "Indeed Job Board", self.reply("Source B"))
        self.assertEqual(self.word("Source B"), "ok", self.reply("Source B"))

    def test_an_item_that_opens_nothing_is_still_picked(self):
        self.assertEqual(self.sent["Source C"], "Website", self.reply("Source C"))
        self.assertEqual(self.word("Source C"), "ok", self.reply("Source C"))

    def test_a_path_three_levels_deep_is_followed(self):
        self.assertEqual(self.sent["Location"], "Chennai", self.reply("Location"))
        self.assertEqual(self.word("Location"), "ok", self.reply("Location"))


if __name__ == "__main__":
    unittest.main()
