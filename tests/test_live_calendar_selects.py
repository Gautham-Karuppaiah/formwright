"""formwright_fill on tests/pages/live_calendar_selects.html. Live failure: a read-only date box that shows a calendar
as soon as it takes the focus, with month and year lists, Prev/Next links and a table of bare day numbers. The tool
tried it as a dropdown and replied NOT DONE "a read-only box; opened it to pick the answer; stopped: the page changed
elsewhere: new fields appeared: "select", "select (#2)"" (the calendar's own lists, drawn by the focus).
Right outcome: each date ends up set through the calendar, the calendar is closed, nothing runs out of time.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from live_support import LiveCase, Q, word_of  # noqa: E402

BIRTH = Q("Date of Birth", "20/11/2004", r'textbox "Date of Birth"', "2004-11-20")
COURSE = Q("Start of Course", "2022-08-01", r'textbox "Start of Course"', "2022-08-01")


class LiveCalendarSelects(LiveCase):
    FILE = "live_calendar_selects.html"
    QUESTIONS = [BIRTH, COURSE]

    def test_birth_date_sends_answer(self):
        self.assert_sends(BIRTH)

    def test_course_date_sends_answer(self):
        self.assert_sends(COURSE)

    def test_reported_ok(self):
        for seed, r in self.each():
            for q in self.QUESTIONS:
                self.assertEqual(word_of(self.line(r, q)), "ok", f"seed {seed}: {self.line(r, q)}")

    def test_every_field_attempted_in_time(self):
        self.assert_all_attempted()

    def test_calendar_closed_after(self):
        for seed, r in self.each():
            self.assertEqual(r["state"].get("open"), [], f"seed {seed}: left open")


if __name__ == "__main__":
    unittest.main()
