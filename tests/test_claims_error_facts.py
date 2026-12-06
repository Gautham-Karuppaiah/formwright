"""formwright_fill on an Email box that draws a "Confirm email" box and moves the focus there once "@" is typed
(tests/pages/claim_error_facts.html). The tool stops part way; its reply must still say what it did and what is
left: the Email box holds part of the address, and a new field appeared. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from claims_support import BROWSER, Case, run  # noqa: E402

ANSWER = "karthik.raman@example.com"


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class ErrorFacts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = run("claim_error_facts.html", [Case("Email", ANSWER, r'textbox "Email')])

    def test_the_page_stopped_the_typing_part_way(self):
        g = self.got["Email"]
        self.assertNotEqual(g.state["sent"]["Email"], ANSWER, g.line)
        self.assertNotEqual(g.word, "ok", g.line)

    def test_the_reply_says_what_the_box_holds_now(self):
        g = self.got["Email"]
        held = g.state["sent"]["Email"]
        self.assertTrue(held, g.line)
        self.assertIn(held, g.line)

    def test_the_reply_names_the_field_that_appeared(self):
        g = self.got["Email"]
        self.assertIn("Confirm email", g.line)


if __name__ == "__main__":
    unittest.main()
