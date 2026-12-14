"""formwright_fill on tests/pages/live_date_part_lists.html. Live failure: a work-history date asked as a month list and
a year list (typeable boxes marked combobox, the part's name drawn inside the field). The tool filled them as a date
box, typed the whole word, picked it, and replied UNSURE "now shows "Month" (typed text "January"); the question does
not show the pick as a saved choice after leaving" for every part, though the page kept every pick.
Right outcome: each part is picked, kept, and reported ok.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from live_support import LiveCase, Q, word_of  # noqa: E402

PARTS = [Q("Start Date Month", "January", r'combobox "Start Date Month"', "January"),
         Q("Start Date Year", "2026", r'combobox "Start Date Year"', "2026"),
         Q("End Date Month", "July", r'combobox "End Date Month"', "July"),
         Q("End Date Year", "2026", r'combobox "End Date Year"', "2026")]


class LiveDatePartLists(LiveCase):
    FILE = "live_date_part_lists.html"
    QUESTIONS = PARTS

    def test_parts_send(self):
        for q in PARTS:
            self.assert_sends(q)

    def test_parts_ok(self):
        for seed, r in self.each():
            for q in PARTS:
                self.assertEqual(word_of(self.line(r, q)), "ok", f"seed {seed}: {self.line(r, q)}")


if __name__ == "__main__":
    unittest.main()
