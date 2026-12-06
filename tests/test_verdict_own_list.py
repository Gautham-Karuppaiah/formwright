"""Only the field's own list counts as still offering its pick (tests/pages/verdict_lists.html):
- Colour: "Red" is picked and shown on the button; another question (Shade) always lists "Red": ok.
- City: the click on "Chennai" empties the box and records nothing; the field's own list stays drawn with that one
  item. That item is the field's open list, not a saved record: not ok.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from verdict_support import BROWSER, fills, line  # noqa: E402


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class OwnList(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = fills("verdict_lists.html", {
            "colour": [(r'button "Colour', "Colour", "Red")],
            "city": [(r'combobox "City', "City", "Chennai")],
        })

    def test_the_same_option_in_another_questions_list_does_not_count(self):
        reply, rec = self.got["colour"]
        l = line(reply, "Colour")
        self.assertEqual(rec["colour"], "Red", l)
        self.assertEqual(rec["shade"], "", l)
        self.assertTrue(l.startswith("ok "), l)

    def test_a_one_row_list_that_is_the_fields_own_is_no_record(self):
        reply, rec = self.got["city"]
        l = line(reply, "City")
        self.assertEqual(rec["city"], "", l)
        self.assertFalse(l.startswith("ok "), l)


if __name__ == "__main__":
    unittest.main()
