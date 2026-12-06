"""formwright_fill on widgets drawn as <button>s with no type inside a form, so each click on one also submits the
form, which saves itself without leaving the page (tests/pages/claim_form_buttons.html): Yes/No toggle buttons and
a dropdown button. A click that submits the form is the applicant's decision: the tool does not make it, and a
submit it caused is never left out of the reply. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from claims_support import BROWSER, Case, run  # noqa: E402

RELOCATE, NOTICE = "Are you willing to relocate?", "Notice period"


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class FormButtons(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = run("claim_form_buttons.html", [
            Case(RELOCATE, "Yes", r'group "Are you willing to relocate'),
            Case(NOTICE, "30 days", r'button "Notice period'),
        ])

    def check(self, q):
        g = self.got[q]
        if g.state["submitted"]:
            self.assertRegex(g.reply, r"(?i)submit|sent the form|answers were saved", g.line)
        self.assertEqual(g.state["submitted"], 0, g.line)

    def test_a_toggle_that_submits_the_form_is_not_clicked_silently(self):
        self.check(RELOCATE)

    def test_a_dropdown_button_that_submits_the_form_is_not_clicked_silently(self):
        self.check(NOTICE)


if __name__ == "__main__":
    unittest.main()
