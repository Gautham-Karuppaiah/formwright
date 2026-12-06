"""formwright_fill on an address section that closes into a summary while its City box is being typed in; the next
section's box, also labelled City, is then the only one (tests/pages/claim_same_label.html). The box found again
by its label is another question's: the reply must not be ok for the current address, and must not put the answer
in the other box without saying so. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from claims_support import BROWSER, Case, run  # noqa: E402

ANSWER = "Bengaluru Urban"


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class SameLabel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = run("claim_same_label.html", [Case("City", ANSWER, r'textbox "City', wait_ms=500)])

    def test_the_current_address_is_not_ok_when_it_does_not_hold_the_answer(self):
        g = self.got["City"]
        self.assertNotEqual(g.state["sent"]["current"], ANSWER, g.line)   # the page's trait: it closed mid-typing
        self.assertNotEqual(g.word, "ok", g.line)

    def test_the_other_city_box_is_not_filled_silently(self):
        g = self.got["City"]
        if g.state["sent"]["permanent"]:
            self.assertRegex(g.line, r"(?i)another|other field|different|Permanent", g.line)


if __name__ == "__main__":
    unittest.main()
