"""formwright_fill on questions whose box, after the tool leaves, visibly does not show the answer
(tests/pages/claim_visible_mismatch.html): a dead one-row suggestion that leaves the typed prefix and an open list,
and a text box rewritten to a different value on leave. Neither may be ok. Two working controls must stay ok.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from claims_support import BROWSER, Case, run  # noqa: E402

PAGE = "claim_visible_mismatch.html"


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class VisibleMismatch(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = run(PAGE, [
            Case("Home city", "Bangalore", r'combobox "Home city'),
            Case("Birth city", "Bangalore", r'textbox "Birth city'),
            Case("Work city", "Bangalore", r'combobox "Work city'),
            Case("Office city", "Bangalore", r'textbox "Office city'),
        ])

    def test_a_suggestion_that_was_not_taken_is_not_ok(self):
        g = self.got["Home city"]
        self.assertEqual(g.state["sent"]["Home city"], "", g.line)
        self.assertNotEqual(g.word, "ok", g.line)

    def test_a_box_rewritten_to_another_value_is_not_ok(self):
        g = self.got["Birth city"]
        self.assertEqual(g.state["sent"]["Birth city"], "Bangalore wrong", g.line)
        self.assertNotEqual(g.word, "ok", g.line)
        self.assertIn("Bangalore wrong", g.line)

    def test_a_working_one_row_suggestion_is_ok(self):
        g = self.got["Work city"]
        self.assertEqual(g.state["sent"]["Work city"], "Bangalore", g.line)
        self.assertEqual(g.word, "ok", g.line)

    def test_a_plain_box_that_keeps_the_text_is_ok(self):
        g = self.got["Office city"]
        self.assertEqual(g.state["sent"]["Office city"], "Bangalore", g.line)
        self.assertEqual(g.word, "ok", g.line)


if __name__ == "__main__":
    unittest.main()
