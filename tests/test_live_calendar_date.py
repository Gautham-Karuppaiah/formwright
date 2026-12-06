"""formwright_fill on tests/pages/live_calendar_date.html. Live failure: a date box marked role=combobox that opens a
calendar of day buttons; the reply was "NOT DONE Preferred Start Date: TIMEOUT after 25s; before that it typed
"30/11/202": 30 options ("1", "2", "3", ...); opened the whole list: 30 options (...); no option for "30/11/2026""
(the day grid read as a list, the answer typed minus its last character) and the next date question "Not attempted".
Right outcome: each date ends up set (typed text in another pattern is thrown away, so the calendar is the way),
the calendar is closed, nothing runs out of time. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from live_support import LiveCase, Q  # noqa: E402

START = Q("Preferred Start Date", "30/11/2026", r'combobox "Preferred Start Date"', "2026-11-30")
GRAD = Q("When are you graduating?", "15/07/2026", r'combobox "When are you graduating\?"', "2026-07-15")


class LiveCalendarDate(LiveCase):
    FILE = "live_calendar_date.html"
    QUESTIONS = [START, GRAD]

    def test_start_date_sends_answer(self):
        self.assert_sends(START)

    def test_graduation_date_sends_answer(self):
        self.assert_sends(GRAD)

    def test_every_field_attempted_in_time(self):
        self.assert_all_attempted()

    def test_calendar_closed_after(self):
        for seed, r in self.each():
            self.assertEqual(r["state"].get("open"), [], f"seed {seed}: left open")


if __name__ == "__main__":
    unittest.main()
