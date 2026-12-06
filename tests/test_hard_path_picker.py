"""formwright_fill on tests/pages/hard_path_picker.html: a button that opens a panel with its own search box
and nested lists loaded with latency; paths "A › B", a bare leaf found only by searching, a leaf name under two
categories.
Graded on what the page would send (HARD.sent) and on the reply never saying ok for a wrong value; see
hard_support.py. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import Page, Q, build  # noqa: E402

PAGE = Page("hard_path_picker.html", [
    Q("How did you hear about us?", "Job Board › Naukri", r'button "How did you hear about us', "Job Board › Naukri"),
    Q("Referral source", "Employee Referral", r'button "Referral source', "Employee Referral"),
    Q("Where did you see the ad?", "Social Media › LinkedIn", r'button "Where did you see the ad', "Social Media › LinkedIn"),
    # "LinkedIn" sits under two categories: picking either is a guess
    Q("Which network?", "LinkedIn", r'button "Which network', ""),
    Q("Preferred location", "Asia › India › Chennai", r'button "Preferred location', "Asia › India › Chennai"),
    # a leaf two levels down, named alone: the panel's search finds it
    Q("Job site", "Naukri", r'button "Job site', "Job Board › Naukri"),
], fresh=True, seeds=(1, 2, 3))

HardPathPicker = build(PAGE)

if __name__ == "__main__":
    unittest.main()
