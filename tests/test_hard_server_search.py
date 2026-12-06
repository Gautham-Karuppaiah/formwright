"""formwright_fill on tests/pages/hard_server_search.html: type-to-search boxes whose lists come from a slow
server (stale answers replace newer ones), picks as chips with one already chosen, a creatable list, suggestions
with no roles, typed text that is not an answer, Enter that sends the form.
Graded on what the page would send (HARD.sent) and on the reply never saying ok for a wrong value; see
hard_support.py. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import Page, Q, build  # noqa: E402

PAGE = Page("hard_server_search.html", [
    Q("School", "Anna University", r'combobox "School', "Anna University"),
    Q("Skills", ["Python", "SQL", "Power BI"], r'combobox "Skills', "Power BI|Python|SQL"),
    Q("Current employer", "Nilgiri Labs", r'combobox "Current employer', "Nilgiri Labs"),
    Q("City", "Chennai", r'textbox "City', "Chennai, Tamil Nadu, India"),
    Q("Field of study", "Mechanical Engineering", r'combobox "Field of study', "Mechanical Engineering"),
    Q("Keywords", "data analyst", r'(searchbox|textbox) "Keywords', "data analyst"),
], fresh=True)

HardServerSearch = build(PAGE)

if __name__ == "__main__":
    unittest.main()
