"""formwright_fill on tests/pages/hard_virtual_dropdown.html: div comboboxes over recycled-row lists, on a form
that redraws every element after each pick; every ref comes from the first snapshot (stale after the first pick).
Graded on what the page would send (HARD.sent) and on the reply never saying ok for a wrong value; see
hard_support.py. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import Page, Q, build  # noqa: E402

PAGE = Page("hard_virtual_dropdown.html", [
    Q("Country of residence", "India", r'combobox "Country of residence', "India"),
    Q("Nationality", "Zimbabwe", r'combobox "Nationality', "Zimbabwe"),
    Q("Phone country code", "India (+91)", r'combobox "Phone country code', "India (+91)"),
    Q("Country of birth", "Japan", r'combobox "Country of birth', "Japan"),
    # the only option naming Chennai is disabled
    Q("Preferred office", "Chennai", r'combobox "Preferred office', ""),
    Q("Years of experience", "Less than 1 year", r'combobox "Years of experience', "Less than 1 year"),
], snap_once=True)

HardVirtualDropdown = build(PAGE)

if __name__ == "__main__":
    unittest.main()
