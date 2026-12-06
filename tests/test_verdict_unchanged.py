"""A reading that is the same after the fill as before it is NOT DONE only when no move landed: a pick that landed
but is not shown stays UNSURE, and either way the reply says the field reads the same as before the fill
(tests/pages/verdict_lists.html).
- Office: the click on "Chennai" is recorded by the page, the button still reads "Select…": UNSURE.
- Fit: "Regular" is listed twice, so nothing is picked and it still shows "Slim": NOT DONE.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from verdict_support import BROWSER, fills, line  # noqa: E402


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class Unchanged(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = fills("verdict_lists.html", {
            "office": [(r'button "Office', "Office", "Chennai")],
            "fit": [(r'button "Fit', "Fit", "Regular")],
        })

    def test_a_landed_pick_that_reads_the_same_is_unsure(self):
        reply, rec = self.got["office"]
        l = line(reply, "Office")
        self.assertEqual(rec["office"], "Chennai", l)
        self.assertTrue(l.startswith("UNSURE "), l)
        self.assertIn("reads the same as before the fill", l)

    def test_no_pick_and_the_same_reading_is_not_done(self):
        reply, rec = self.got["fit"]
        l = line(reply, "Fit")
        self.assertEqual(rec["fit"], "Slim", l)
        self.assertTrue(l.startswith("NOT DONE "), l)
        self.assertIn("reads the same as before the fill", l)


if __name__ == "__main__":
    unittest.main()
