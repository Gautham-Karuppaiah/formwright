"""formwright_fill on a box taking several picks (tests/pages/search_chips.html): select-all in its empty box moves
the focus into its list, typing alone shows nothing and Enter shows results a moment later. Typing goes in without
select-all, Enter runs the search, an exact result is picked and shown as a chip, other results are named; a search box
inside a form never gets Enter (it would send the form). A pick is proven by one more whole-word showing of it in the
question (a chip whose name starts with it is not one), and only while the question still shows it once the box is left. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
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

STATE = {"function": "() => JSON.stringify({chips: [...document.querySelectorAll('#b-tools .chip')].map(c => c.textContent), "
                     "skills: [...document.querySelectorAll('#b-skills .chip')].map(c => c.textContent), "
                     "certs: [...document.querySelectorAll('#b-certs .chip')].map(c => c.textContent), "
                     "sent: +document.body.dataset.sent})"}


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class SearchChips(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/search_chips.html"
        tools = lambda v: lambda s: {"fields": [{"target": ref(s, "textbox", "Tools you use"), "name": "Tools you use", "value": v}]}
        calls = [("browser_navigate", {"url": url}), ("browser_snapshot", {}),
                 ("formwright_fill", tools("Python")),
                 ("browser_snapshot", {}),
                 ("formwright_fill", tools("Python (Programming Language)")),
                 ("browser_snapshot", {}),
                 ("formwright_fill", lambda s: {"fields": [{"target": ref(s, "textbox", "Languages you speak"),
                                                            "name": "Languages you speak", "value": "English"}]}),
                 ("browser_snapshot", {}),
                 ("formwright_fill", lambda s: {"fields": [{"target": ref(s, "textbox", "Skills"), "name": "Skills", "value": "Java"}]}),
                 ("browser_snapshot", {}),
                 ("formwright_fill", lambda s: {"fields": [{"target": ref(s, "textbox", "Certificates"), "name": "Certificates",
                                                            "value": "AWS Cloud Practitioner"}]}),
                 ("browser_evaluate", STATE)]
        try:
            with tempfile.TemporaryDirectory() as tmp:
                cls.out = asyncio.run(session(calls, tmp))
        finally:
            srv.shutdown()
        print("\n".join(o for o in cls.out if " not done, " in o), file=sys.stderr)
        cls.state = json.loads(json.loads(cls.out[11].split("### Result", 1)[1].strip().splitlines()[0]))

    def line(self, i, q):
        return next((l for l in self.out[i].splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {q}", l)), self.out[i])

    def test_typing_into_the_empty_box_keeps_the_focus_and_names_the_results(self):
        line = self.line(2, "Tools you use")
        self.assertNotIn("lost focus", line)
        self.assertIn("pressed Enter to search", line)
        self.assertIn('"Python (Programming Language)"', line)
        self.assertIn('"Maya Python"', line)

    def test_an_exact_result_is_picked_and_shown_as_a_chip(self):
        line = self.line(4, "Tools you use")
        self.assertIn("picked the result", line)
        self.assertEqual(self.state["chips"], ["Python (Programming Language)"], line)

    def test_a_search_box_inside_a_form_never_gets_enter(self):
        line = self.line(6, "Languages you speak")
        self.assertEqual(self.state["sent"], 0, line)
        self.assertNotIn("pressed Enter", line)

    def test_a_pick_is_proven_beside_a_chip_whose_name_starts_with_it(self):
        line = self.line(8, "Skills")
        self.assertEqual(self.state["skills"], ["JavaScript", "Java"], line)
        self.assertIn("picked the result", line)
        self.assertTrue(line.startswith("ok "), line)

    def test_a_pick_the_page_drops_once_the_box_is_left_is_not_ok(self):
        line = self.line(10, "Certificates")
        self.assertEqual(self.state["certs"], [], line)
        self.assertFalse(line.startswith("ok "), line)


if __name__ == "__main__":
    unittest.main()
