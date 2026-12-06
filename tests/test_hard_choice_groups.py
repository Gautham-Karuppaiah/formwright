"""formwright_fill on tests/pages/hard_choice_groups.html: one-of-many choices drawn as plain buttons with no
role, hidden radios with the role on a sibling, radios with no group and a hint naming an option, controlled radios
that undo a click and set themselves later, toggle buttons with one pressed, a consent box enabled by scrolling.
Graded on what the page would send (HARD.sent) and on the reply never saying ok for a wrong value; see
hard_support.py. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import Page, Q, build  # noqa: E402

PAGE = Page("hard_choice_groups.html", [
    Q("Are you legally authorised to work in India?", "Yes", r'Are you legally authorised', "Yes"),
    Q("Will you now or in the future require visa sponsorship?", "No", r'radiogroup "Will you now', "No"),
    Q("Are you willing to relocate?", "No", r'Are you willing to relocate', "No"),
    Q("Gender", "Female", r'group "Gender', "Female"),
    Q("Notice period", "Immediately", r'generic "Notice period', "Immediately"),
    Q("I have read the privacy notice", True, r'checkbox "I have read', "yes"),
], fresh=True)

HardChoiceGroups = build(PAGE)

# the same questions given as the question's whole box (label and choices), the other target a model may pick
WRAPPED = Page("hard_choice_groups.html", [
    Q("Are you legally authorised to work in India?", "Yes", r'^wrapper:generic \[ref=\w+\]: Are you legally authorised', "Yes"),
    Q("Are you willing to relocate?", "No", r'^wrapper:generic \[ref=\w+\]: Are you willing to relocate', "No"),
], fresh=True)

HardChoiceGroupsWrapped = build(WRAPPED)

if __name__ == "__main__":
    unittest.main()
