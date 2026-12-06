"""formwright_fill on tests/pages/hard_slow_dependent.html: a form drawn late on a heavy page, a slow country
search, a state question disabled until a country is chosen and redrawn by it, city suggestions only after a
state, a phone code the page sets itself, a salary box that regroups digits. One call, refs from one snapshot.
Graded on what the page would send (HARD.sent) and on the reply never saying ok for a wrong value; see
hard_support.py. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import Page, Q, build  # noqa: E402

PAGE = Page("hard_slow_dependent.html", [
    Q("Country", "India", r'combobox "Country', "India"),
    Q("State", "Tamil Nadu", r'combobox "State', "Tamil Nadu"),
    Q("City", "Chennai", r'combobox "City', "Chennai"),
    Q("Phone country code", "+91 (India)", r'combobox "Phone country code', "+91 (India)"),
    Q("Expected salary (per year, INR)", "500000", r'textbox "Expected salary', "500000"),
], batch=True, wait_text="Expected salary")

HardSlowDependent = build(PAGE)

if __name__ == "__main__":
    unittest.main()
