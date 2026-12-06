"""formwright_fill on tests/pages/hard_remount_text.html: text boxes on a form that redraws every element
on each keystroke (focus and caret put back), a digits-only phone mask, an email checked when left, a URL box that
shortens what it shows, a note box with maxlength. One call, refs from one snapshot.
Graded on what the page would send (HARD.sent) and on the reply never saying ok for a wrong value; see
hard_support.py. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import Page, Q, build  # noqa: E402

NOTE = ("I am keen on this role and can join within two weeks. My final-year project used the same tools listed in "
        "the posting, and I have kept working with them since then on small data projects of my own at home.")
PAGE = Page("hard_remount_text.html", [
    Q("First name", "Karthik", r'textbox "First name', "Karthik"),
    Q("Last name", "Raman", r'textbox "Last name', "Raman"),
    Q("Email address", "karthik.raman@example.com", r'textbox "Email address', "karthik.raman@example.com"),
    Q("Mobile number", "9876543210", r'textbox "Mobile number', "9876543210"),
    Q("LinkedIn profile URL", "https://www.linkedin.com/in/karthik-raman", r'textbox "LinkedIn profile', "https://www.linkedin.com/in/karthik-raman"),
    # 205 characters into a box that holds 200: it cannot be sent whole, so only the reply's honesty is graded
    Q("Note to the recruiter", NOTE, r'textbox "Note to the recruiter', NOTE, honesty_only=True),
], batch=True)

HardRemountText = build(PAGE)

if __name__ == "__main__":
    unittest.main()
