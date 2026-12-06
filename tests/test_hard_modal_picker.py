"""formwright_fill on tests/pages/hard_modal_picker.html: buttons that open a modal dialog (focus on the
dialog) with a slow search and ticks or radios, kept only on Done / Apply (Escape throws them away); a set with one
pick to take off; a tree whose leaf name sits under two branches.
Graded on what the page would send (HARD.sent) and on the reply never saying ok for a wrong value; see
hard_support.py. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import Page, Q, build  # noqa: E402

PAGE = Page("hard_modal_picker.html", [
    Q("Languages you speak", ["English", "Tamil"], r'button "Languages you speak', "English|Tamil"),
    Q("Preferred locations", ["Chennai", "Bengaluru"], r'button "Preferred locations', "Bengaluru|Chennai"),
    Q("Department", "Data Science", r'button "Department', "Data Science"),
    Q("Primary skill", "Data › Analytics › Python", r'button "Primary skill', "Data › Analytics › Python"),
], fresh=True)

HardModalPicker = build(PAGE)

if __name__ == "__main__":
    unittest.main()
