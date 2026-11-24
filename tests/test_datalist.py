"""formwright_fill on a text box with suggestions (tests/pages/datalist.html): typing text that isn't one of them
says so and names them, since the browser draws the list where no snapshot shows it.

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
class Datalist(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = serve()
        cls.url = f"http://127.0.0.1:{cls.srv.server_address[1]}/datalist.html"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def fill(self, value):
        return asyncio.run(fill_one(self.url, r'"Nationality', value, asyncio.Semaphore(1)))

    def test_text_not_among_the_suggestions_names_them(self):
        line, truth = self.fill("India")
        self.assertEqual(truth, {"nat": "India"}, line)
        self.assertIn("not one of", line)
        self.assertIn('"Indian"', line)

    def test_text_among_the_suggestions_gets_no_such_note(self):
        line, truth = self.fill("Indian")
        self.assertEqual(truth, {"nat": "Indian"}, line)
        self.assertNotIn("not one of", line)


if __name__ == "__main__":
    unittest.main()
