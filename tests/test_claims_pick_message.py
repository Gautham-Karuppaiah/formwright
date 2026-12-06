"""formwright_fill on a city box (no combobox role) whose picked suggestion the server turns down: the box empties
and a plain line in the question says "We couldn't verify Bangalore..." (tests/pages/claim_pick_message.html).
The answer's word shown in a message is no proof of a choice: the reply must not be ok. A city that verifies is
still picked. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from claims_support import BROWSER, Case, run  # noqa: E402

@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class PickMessage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = run("claim_pick_message.html", [
            Case("City", "Bangalore", r'textbox "City'),
            Case("City", "Chennai", r'textbox "City', key="verifies"),
        ])

    def test_a_turned_down_pick_named_in_a_message_is_not_ok(self):
        g = self.got["City"]
        self.assertEqual(g.state["sent"]["City"], "", g.line)
        self.assertNotEqual(g.word, "ok", g.line)

    def test_a_pick_that_verifies_is_sent(self):
        g = self.got["verifies"]
        self.assertEqual(g.state["sent"]["City"], "Chennai", g.reply)


if __name__ == "__main__":
    unittest.main()
