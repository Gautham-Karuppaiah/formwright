"""formwright_fill on dropdowns under a plain hint line that names the answer words (tests/pages/claim_heading_answer.html):
no option is the answer ("No" among "Yes, now" / "Yes, in the future" / "Not required"; "Yes" fitting two options),
so nothing is chosen. The reply must not say ok because the hint beside the box reads "Yes/No": text the question
showed before the input is no proof of a choice. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from claims_support import BROWSER, Case, run  # noqa: E402

SPONSOR, RELOCATE = "Will you require visa sponsorship?", "Are you willing to relocate?"


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class HeadingAnswer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = run("claim_heading_answer.html", [
            Case(SPONSOR, "No", r'combobox "Will you require visa sponsorship'),
            Case(RELOCATE, "Yes", r'combobox "Are you willing to relocate'),
        ])

    def test_no_option_is_the_answer_so_nothing_is_chosen_and_not_ok(self):
        g = self.got[SPONSOR]
        self.assertEqual(g.state["sent"][SPONSOR], "", g.line)
        self.assertNotEqual(g.word, "ok", g.line)

    def test_an_answer_fitting_two_options_chooses_none_and_not_ok(self):
        g = self.got[RELOCATE]
        self.assertEqual(g.state["sent"][RELOCATE], "", g.line)
        self.assertNotEqual(g.word, "ok", g.line)


if __name__ == "__main__":
    unittest.main()
