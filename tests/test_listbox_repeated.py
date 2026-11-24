"""formwright_fill on ARIA list boxes whose option text is shown more than once (tests/pages/listbox_repeated.html):
a bare repeated name picks none and says how to name one; "Heading › option" picks the one under that heading.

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
class ListboxRepeated(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = serve()
        cls.url = f"http://127.0.0.1:{cls.srv.server_address[1]}/listbox_repeated.html"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def fill(self, pattern, value):
        return asyncio.run(fill_one(self.url, pattern, value, asyncio.Semaphore(1)))

    def test_bare_name_under_two_headings_picks_none(self):
        line, truth = self.fill(r'listbox "Office city"', "Hyderabad")
        self.assertIsNone(truth["office"], line)
        self.assertFalse(line.startswith("ok"), line)
        self.assertIn('"Sindh › Hyderabad"', line)

    def test_name_with_its_heading_picks_that_one(self):
        line, truth = self.fill(r'listbox "Office city"', "Sindh › Hyderabad")
        self.assertEqual(truth["office"], "Hyderabad, Sindh", line)
        self.assertTrue(line.startswith("ok"), line)

    def test_same_name_twice_without_headings_picks_none(self):
        line, truth = self.fill(r'listbox "Team"', "Other")
        self.assertIsNone(truth["team"], line)
        self.assertFalse(line.startswith("ok"), line)

    def test_a_name_shown_once_is_still_picked(self):
        line, truth = self.fill(r'listbox "Office city"', "Karachi")
        self.assertEqual(truth["office"], "Karachi, Sindh", line)
        self.assertTrue(line.startswith("ok"), line)


if __name__ == "__main__":
    unittest.main()
