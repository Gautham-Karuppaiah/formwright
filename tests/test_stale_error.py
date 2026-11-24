"""formwright_fill on a box whose error message is left over from before the input (tests/pages/stale_error.html): the
reply must say the message was already there, so it is not read as the page refusing the new answer.

Scripted tool calls, no model. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from probe_choice_widgets import serve  # noqa: E402
from test_fill_widgets import fill_one  # noqa: E402


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class StaleError(unittest.TestCase):
    def test_message_from_before_the_input_is_named_as_such(self):
        srv = serve()
        try:
            line, truth = asyncio.run(fill_one(f"http://127.0.0.1:{srv.server_address[1]}/stale_error.html",
                                               r'textbox "Current CTC', "Fresher", asyncio.Semaphore(1)))
        finally:
            srv.shutdown()
        self.assertEqual(truth, {"ctc": "Fresher"}, line)
        self.assertIn("Enter your current CTC.", line)
        self.assertRegex(line, r"(already|before this input)", line)
