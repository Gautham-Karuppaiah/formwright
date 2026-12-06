"""formwright_fill on tests/pages/live_upload_modal.html. Live failure: an upload, then the page drew a data-protection
notice (role=dialog aria-modal=true over the whole window) that the field did not open; the next field's click was
retried about 39 times for 20 s ("... intercepts pointer events") and the reply was "NOT DONE First Name: TIMEOUT
after 25s" with every later field "Not attempted". Right outcome: the call does not spend its time on the blocked
click, says the notice is in the way, and claims nothing it did not do. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from live_support import LiveCase, Q  # noqa: E402

UPLOAD = Q("Upload resume", "applicant-cv.pdf", r'button "Select file - Upload resume"', "applicant-cv.pdf", file=True)
FIRST = Q("First Name", "Asha", r'textbox "First Name"', "Asha")
LAST = Q("Last Name", "Raman", r'textbox "Last Name"', "Raman")
EMAIL = Q("Email", "asha.raman@example.com", r'textbox "Email"', "asha.raman@example.com")


class LiveUploadModal(LiveCase):
    FILE = "live_upload_modal.html"
    QUESTIONS = [UPLOAD, FIRST, LAST, EMAIL]

    def test_no_time_spent_on_the_blocked_click(self):
        for seed, r in self.each():
            self.assertNotIn("TIMEOUT", r["reply"], f"seed {seed}: {r['reply'][-500:]}")
            self.assertLess(r["secs"], 15, f"seed {seed}: the call took {r['secs']:.1f} s")

    def test_reply_names_the_notice(self):
        for seed, r in self.each():
            self.assertRegex(r["reply"], r"(?i)data protection notice|dialog", f"seed {seed}: the reply never says what blocks the form: {r['reply'][-600:]}")


if __name__ == "__main__":
    unittest.main()
