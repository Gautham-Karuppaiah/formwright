"""formwright_fill on tests/pages/live_slow_keys.html (form in a frame, a page busy nine tenths of the time, boxes
prefilled from a file). Live failure: about 0.33-0.4 s per key (a focus check and ~0.06 s Playwright calls per key,
not the 230 ms the typing plan assumes) and 12-16 s of reads before the first key; the replies were "NOT DONE Address:
TIMEOUT after 25s" (69 characters, about 27 landed) and "NOT DONE School name: TIMEOUT after 25s", each followed by
"Not attempted: ..." for the rest of the call. Right outcome, graded on what the form would send: every answer
lands whole, no field runs out of time, nothing is skipped. Typing stays person-like, so total time is not graded.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from live_support import LiveCase, Q, sent  # noqa: E402

ADDRESS = Q("Address", "Flat 1704, Lakeshore Residency, Park School Road Extension, Ambattur", r'textbox "Address"',
            "Flat 1704, Lakeshore Residency, Park School Road Extension, Ambattur")
SCHOOL = Q("School name", "Institute of Technology and Science, Northfield - Coastal Campus", r'combobox "School name"',
           "Institute of Technology and Science, Northfield - Coastal Campus")
TITLE = Q("Job title", "Software Developer Intern", r'textbox "Job title"', "Software Developer Intern")
MAJOR = Q("Major / area of study", "Computer Science", r'textbox "Major / area of study"', "Computer Science")
SITE = Q("Website", "https://example.com/asha", r'textbox "Website"', "https://example.com/asha")
ALL = [ADDRESS, SCHOOL, TITLE, MAJOR, SITE]


class LiveSlowKeys(LiveCase):
    FILE = "live_slow_keys.html"
    QUESTIONS = ALL
    WAIT_TEXT = "Website"

    def test_every_answer_lands_whole(self):
        for seed, r in self.each():
            got = {q.name: f"{len(sent(r, q) or '')}/{len(q.expect)} chars" for q in ALL if sent(r, q) != q.expect}
            self.assertFalse(got, f"seed {seed}: not landed whole (characters the form holds / answer): {got}; call {r['secs']:.1f} s")

    def test_every_field_attempted_in_time(self):
        self.assert_all_attempted()


if __name__ == "__main__":
    unittest.main()
