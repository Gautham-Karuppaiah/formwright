"""A date box holding the date as numbers (tests/pages/verdict_date.html). What the page states decides the order:
a number past 12 is the day; else the field's own stated format (placeholder, label, description). Only when neither
decides and the two readings differ does the reading prove neither: UNSURE naming both; NOT DONE when neither is
the answer.
- Start date "04/03/2025", End date "03/04/2025" (no format stated): UNSURE "reads as either ...".
- Joining date "03/14/2025": 14 can only be the day: ok.
- Arrival date "04/03/2025" with placeholder DD/MM/YYYY, Departure date "03/04/2025" described as mm/dd/yyyy: ok.
- Return date: the page wrote the day after ("05/03/2025"), neither reading is the answer: NOT DONE.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from verdict_support import BROWSER, fills, line  # noqa: E402

ANSWER = {"start": ("Start date", "March 4, 2025"), "end": ("End date", "March 4, 2025"),
          "join": ("Joining date", "March 14, 2025"), "arrive": ("Arrival date", "March 4, 2025"),
          "depart": ("Departure date", "March 4, 2025"), "return": ("Return date", "March 4, 2025")}


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class DateText(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = fills("verdict_date.html", {k: [(rf'textbox "{n}', n, v)] for k, (n, v) in ANSWER.items()})

    def reply(self, key):
        reply, rec = self.got[key]
        return line(reply, ANSWER[key][0]), rec[key]

    def check_either(self, key, text):
        l, rec = self.reply(key)
        self.assertEqual(rec, "2025-03-04", l)
        self.assertTrue(l.startswith("UNSURE "), l)
        self.assertIn(f'"{text}"', l)
        self.assertIn("reads as either", l)
        self.assertNotIn("did not keep that date", l)

    def check_ok(self, key, want):
        l, rec = self.reply(key)
        self.assertEqual(rec, want, l)
        self.assertTrue(l.startswith("ok "), l)

    def test_day_first_text_with_no_stated_order_is_unsure_and_named(self):
        self.check_either("start", "04/03/2025")

    def test_month_first_text_with_no_stated_order_is_unsure_and_named(self):
        self.check_either("end", "03/04/2025")

    def test_a_number_past_12_is_the_day(self):
        self.check_ok("join", "2025-03-14")

    def test_a_placeholder_format_decides_the_order(self):
        self.check_ok("arrive", "2025-03-04")

    def test_a_described_format_decides_the_order(self):
        self.check_ok("depart", "2025-03-04")

    def test_neither_reading_the_answer_is_not_done(self):
        l, rec = self.reply("return")
        self.assertEqual(rec, "2025-03-05", l)
        self.assertTrue(l.startswith("NOT DONE "), l)


if __name__ == "__main__":
    unittest.main()
