"""formwright_fill on tests/pages/live_date_combobox.html. Live failure: an unnamed date box marked role=combobox in a
work-history row (a "select" button beside it opens a calendar); the reply was "NOT DONE Date to: TIMEOUT after 25s;
before that it typed "03/07/202": no options; opened the whole list: no options; no option list appeared; no list
appeared for it; typed the whole answer as text; ..." and the two questions after it "Not attempted". The trace shows
the box kept "03/07/2026" (the form was later sent with it): the time went on list moves for a box that has no list.
Right outcome: the date is typed whole and kept, the later questions are filled, all in a few seconds.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from live_support import LiveCase, Q  # noqa: E402

DATE_TO = Q("Date to", "03/07/2026", r"#2:- combobox \[", "03/07/2026")
RIGHT = Q("Please confirm your right to work in this country", "I do not have the right to work here",
          r'radio "I do not have the right to work here"', "I do not have the right to work here")
AGREE = Q("Do you agree to the above declaration?", "Yes, I agree", r'combobox "Do you agree', "Yes, I agree")


class LiveDateCombobox(LiveCase):
    FILE = "live_date_combobox.html"
    QUESTIONS = [DATE_TO, RIGHT, AGREE]

    def test_date_sends_answer(self):
        self.assert_sends(DATE_TO)

    def test_later_questions_send(self):
        self.assert_sends(RIGHT)
        self.assert_sends(AGREE)

    def test_every_field_attempted_in_time(self):
        self.assert_all_attempted()
        for seed, r in self.each():
            self.assertLess(r["secs"], 20, f"seed {seed}: the call took {r['secs']:.1f} s")


if __name__ == "__main__":
    unittest.main()
