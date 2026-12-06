"""Boxes the tool can't click itself nor through their label's words (tests/pages/verdict_boxes.html): the reply
states what was tried and why it did not land, never "touched nothing" after a try, never "no visible label" for a
label that shows; a radio is then chosen by a click on what is drawn at its own place, unless that is a link.
- Employed, "No": the drawn stand-in chooses it: ok, and No is chosen.
- Relocate, "Yes, I will relocate": the stand-in is a link: not clicked, nothing opened, UNSURE with the facts.
- Updates, true: a checkbox whose label can't be clicked: NOT DONE, naming the tick's own error.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from verdict_support import BROWSER, fills, line  # noqa: E402

NO_POINT = ("found no point on its label's text a click reaches without hitting a link, a button or something "
            "drawn over it")


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class DrawnBox(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = fills("verdict_boxes.html", {
            "emp": [(r'radio "No"', "Have you ever been employed by Acme", "No")],
            "rel": [(r'radio "Yes, I will relocate"', "Are you willing to relocate", "Yes, I will relocate")],
            "upd": [(r'checkbox "Send me updates', "Updates", True)],
        })

    def check_wording(self, l):
        self.assertNotIn("touched nothing", l)
        self.assertNotIn("no visible label", l)
        self.assertNotIn("holds only links or buttons", l)

    def test_a_radio_is_chosen_by_what_is_drawn_at_its_place(self):
        reply, rec = self.got["emp"]
        l = line(reply, "Have you ever been employed by Acme")
        self.assertEqual(rec["emp"], "No", l)
        self.assertTrue(l.startswith("ok "), l)
        self.check_wording(l)

    def test_a_link_drawn_at_a_radios_place_is_not_clicked(self):
        reply, rec = self.got["rel"]
        l = line(reply, "Are you willing to relocate")
        self.assertEqual(rec["rel"], "", l)
        self.assertEqual(rec["opened"], 0, l)
        self.assertTrue(l.startswith("UNSURE "), l)
        self.assertIn(NO_POINT, l)
        self.check_wording(l)

    def test_a_checkbox_whose_label_cant_be_clicked_names_the_ticks_error(self):
        reply, rec = self.got["upd"]
        l = line(reply, "Updates")
        self.assertFalse(rec["upd"], l)
        self.assertTrue(l.startswith("NOT DONE "), l)
        self.assertIn("setChecked", l)
        self.assertIn(NO_POINT, l)
        self.check_wording(l)


if __name__ == "__main__":
    unittest.main()
