"""A list question where the tool picked no option is judged by what it shows (tests/pages/verdict_lists.html):
- Size already shows "Medium", the answer ("Medium" is listed twice, so the tool picks none): ok.
- Fit shows "Slim" ("Regular" is listed twice): NOT DONE, and the reply does not claim no selection was read.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from verdict_support import BROWSER, fills, line  # noqa: E402


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class NoPick(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = fills("verdict_lists.html", {
            "size": [(r'button "Size', "Size", "Medium")],
            "fit": [(r'button "Fit', "Fit", "Regular")],
        })

    def test_showing_the_answer_without_a_pick_is_ok(self):
        reply, rec = self.got["size"]
        l = line(reply, "Size")
        self.assertEqual(rec["size"], "Medium", l)
        self.assertTrue(l.startswith("ok "), l)

    def test_showing_another_answer_without_a_pick_says_what_it_shows(self):
        reply, rec = self.got["fit"]
        l = line(reply, "Fit")
        self.assertEqual(rec["fit"], "Slim", l)
        self.assertTrue(l.startswith("NOT DONE "), l)
        self.assertNotIn("no saved selection was read", l)
        self.assertIn('"Slim"', l)


if __name__ == "__main__":
    unittest.main()
