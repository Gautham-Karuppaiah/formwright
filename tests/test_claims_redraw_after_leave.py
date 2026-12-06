"""formwright_fill on radio groups (fieldset + legend) in a section the page draws again, new nodes, about 0.7 s
after each change (tests/pages/claim_redraw_after_leave.html). The read after leaving the field finds the old nodes
gone; ok must rest on a read after leaving, so a choice the redraw threw away (Shift) is never ok, and a kept one
(Relocation) is ok only if the redrawn group was read. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from claims_support import BROWSER, Case, run  # noqa: E402

RELOCATE, SHIFT = "Are you willing to relocate?", "Can you work night shifts?"


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class RedrawAfterLeave(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = run("claim_redraw_after_leave.html", [
            Case(RELOCATE, "Yes", r'group "Are you willing to relocate', wait_ms=1500),
            Case(SHIFT, "No", r'group "Can you work night shifts', wait_ms=1500),
        ])

    def test_a_choice_the_redraw_dropped_is_not_ok(self):
        g = self.got[SHIFT]
        self.assertEqual(g.state["sent"][SHIFT], "", g.line)   # the page's trait: the redraw shows nothing chosen
        self.assertNotEqual(g.word, "ok", g.line)

    def test_a_choice_the_redraw_kept_is_not_called_wrong(self):
        g = self.got[RELOCATE]
        self.assertEqual(g.state["sent"][RELOCATE], "Yes", g.line)
        self.assertNotEqual(g.word, "NOT DONE", g.line)


if __name__ == "__main__":
    unittest.main()
