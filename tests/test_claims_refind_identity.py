"""A form drawn again after every change (claim_refind_identity.html): each field is found again as the one element
with its role, its accessible name without the value it shows, and its heading, and the reply says it was found
again. A dropdown button named only by what it shows ("Select…", then "India") is the same field after its choice;
a box named only by its title is found by that name."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from claims_support import BROWSER, Case, run  # noqa: E402

FOUND = r"found it again"


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class RefindIdentity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = run("claim_refind_identity.html", [
            Case("Country", "India", r'button "Select…"'),
            Case("Phone", "9876543210", r'textbox "Phone number"'),
            Case("City", "Pune", r'textbox "City"'),
        ])

    def check(self, name, value):
        got = self.got[name]
        self.assertGreater(got.state["drawn"], 1, got.line)
        self.assertEqual(got.state["sent"][name], value, got.line)
        self.assertEqual(got.word, "ok", got.line)
        self.assertRegex(got.reply, FOUND, got.reply)

    def test_dropdown_button_showing_its_choice_is_the_same_field(self):
        self.check("Country", "India")

    def test_box_named_by_its_title_is_found_again(self):
        self.check("Phone", "9876543210")

    def test_box_found_again_by_its_label_says_so(self):
        self.check("City", "Pune")


if __name__ == "__main__":
    unittest.main()
