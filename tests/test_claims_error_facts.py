"""formwright_fill on an Email box that draws a "Confirm email" box and moves the focus there once "@" is typed
(tests/pages/claim_error_facts.html). Its reply must say what it did and what the page did:
the focus jump, what the Email box holds, and the new field. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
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

    def test_the_focus_jump_is_reported_and_ok_only_when_the_box_holds_the_answer(self):
        g = self.got["Email"]
        self.assertIn("focus was on", g.line)
        if g.word == "ok":
            self.assertEqual(g.state["sent"]["Email"], ANSWER, g.line)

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
