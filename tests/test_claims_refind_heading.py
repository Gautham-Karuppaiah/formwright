"""A redrawn City box keeps its label and value but changes heading: UNSURE must name both headings."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from claims_support import BROWSER, Case, run  # noqa: E402


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class RefindHeading(unittest.TestCase):
    def test_same_label_under_another_heading_is_uncertain_and_explained(self):
        got = run("claim_refind_heading.html", [Case("City", "Pune", r'textbox "City')])["City"]
        self.assertTrue(got.state["redrawn"], got.line)
        self.assertEqual(got.state["sent"]["City"], "Pune", got.line)
        self.assertEqual(got.word, "UNSURE", got.line)
        self.assertIn('heading "Permanent address", was "Current address"', got.line)


if __name__ == "__main__":
    unittest.main()
