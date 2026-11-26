"""formwright_fill ticking a box that can't be clicked itself, through a label that holds links
(tests/pages/label_link.html): the click goes to the label's own words, never to a link in it; a label that is only a
link is not clicked. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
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

STATE = {"function": "() => JSON.stringify({notice: document.getElementById('notice').checked, "
                     "terms: document.getElementById('terms').checked, opened: +document.body.dataset.opened})"}


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class LabelLink(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/label_link.html"
        calls = [("browser_navigate", {"url": url}), ("browser_snapshot", {}),
                 ("formwright_fill", lambda s: {"fields": [{"target": ref(s, "checkbox", "I agree"), "name": "Notice", "value": True}]}),
                 ("browser_evaluate", STATE),
                 ("browser_snapshot", {}),
                 ("formwright_fill", lambda s: {"fields": [{"target": ref(s, "checkbox", "Terms"), "name": "Terms", "value": True}]}),
                 ("browser_evaluate", STATE)]
        try:
            with tempfile.TemporaryDirectory() as tmp:
                cls.out = asyncio.run(session(calls, tmp))
        finally:
            srv.shutdown()
        st = lambda t: json.loads(json.loads(t.split("### Result", 1)[1].strip().splitlines()[0]))
        cls.after_notice, cls.after_terms = st(cls.out[3]), st(cls.out[6])

    def line(self, i, q):
        return next((l for l in self.out[i].splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {q}", l)), self.out[i])

    def test_a_label_with_words_and_a_link_ticks_the_box_without_opening_the_link(self):
        line = self.line(2, "Notice")
        self.assertTrue(self.after_notice["notice"], line)
        self.assertEqual(self.after_notice["opened"], 0, line)
        self.assertTrue(line.startswith("ok "), line)

    def test_a_label_that_is_only_a_link_is_not_clicked(self):
        line = self.line(5, "Terms")
        self.assertFalse(self.after_terms["terms"], line)
        self.assertEqual(self.after_terms["opened"], self.after_notice["opened"], line)
        self.assertTrue(line.startswith("NOT DONE "), line)


if __name__ == "__main__":
    unittest.main()
