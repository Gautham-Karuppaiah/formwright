"""formwright_fill on tests/pages/hard_date_parts.html: month/year spinbuttons that take only real key
presses, keep their own cursor and move the focus themselves (one starts filled), a digits-only masked box, a box
that reformats a date when left, a native date box.
Graded on what the page would send (HARD.sent) and on the reply never saying ok for a wrong value; see
hard_support.py. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import Page, Q, build  # noqa: E402

PAGE = Page("hard_date_parts.html", [
    Q("Start date", "07/2021", r'group "Start date', "07/2021"),
    Q("From Month", "01", r'spinbutton "Month" \[ref=\w+\]: "03"', "01", key="From month"),
    Q("From Year", "2026", r'spinbutton "Year" \[ref=\w+\]: "2019"', "2026", key="From year"),
    Q("Graduation date", "05/2024", r'textbox "Graduation date', "05/2024"),
    Q("Date of birth", "14/10/2003", r'textbox "Date of birth', "2003-10-14"),
    Q("Available from", "2026-12-01", r'textbox "Available from', "2026-12-01"),
], fresh=True)

HardDateParts = build(PAGE)

if __name__ == "__main__":
    unittest.main()
