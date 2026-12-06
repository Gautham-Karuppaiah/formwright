"""formwright_fill on a search dropdown that draws no list for the answer and keeps typed text in its box, while
the form sends only a picked result (tests/pages/claim_typed_not_taken.html). Text the tool typed itself is no proof:
the reply must not be ok when nothing was picked. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from claims_support import BROWSER, Case, run  # noqa: E402

LOC = "Current location"


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class TypedNotTaken(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = run("claim_typed_not_taken.html", [
            Case(LOC, "Bengaluru", r'combobox "Current location'),
            Case(LOC, "Pune", r'combobox "Current location', key="found"),
        ])

    def test_typed_text_with_nothing_picked_is_not_ok(self):
        g = self.got[LOC]
        self.assertEqual(g.state["sent"][LOC], "", g.line)
        self.assertNotEqual(g.word, "ok", g.line)

    def test_a_found_result_is_still_picked(self):
        g = self.got["found"]
        self.assertEqual(g.state["sent"][LOC], "Pune", g.reply)


if __name__ == "__main__":
    unittest.main()
