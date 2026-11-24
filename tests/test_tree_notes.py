"""The snapshot's notes (formwright/pwmcp/notes.js): facts a page states that Playwright's snapshot has no slot for,
on tests/pages/tree_gaps.html, read from the snapshot Playwright MCP replies with, the one the model reads.

FORMWRIGHT_TREE_NOTES (default 1) is passed to the server: with 0 every note test fails because the note is
missing, which is the reason the notes exist. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402

try:
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status
except ImportError:
    def status(_):
        pass

NOTES = os.environ.get("FORMWRIGHT_TREE_NOTES", "1")


def line(snap, role, name, nth=0):
    ms = [l for l in snap.splitlines() if re.search(rf"- {role} \"{re.escape(name)}\"", l)]
    if len(ms) <= nth:
        raise AssertionError(f"no {role} {name!r} #{nth} in the snapshot:\n{snap}")
    return ms[nth]


def ref(snap, role, name):
    return re.search(r"\[ref=((?:f\d+)?e\d+)\]", line(snap, role, name)).group(1)


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class TreeNotes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        status(f"snapshot of the gaps page, notes={NOTES}")
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/tree_gaps.html"
        with tempfile.TemporaryDirectory() as tmp:
            cv = os.path.join(tmp, "Zanzibar-cv.pdf")
            open(cv, "wb").write(b"%PDF-1.4\n")
            out = asyncio.run(session([
                ("browser_navigate", {"url": url}),
                ("browser_snapshot", {}),
                ("browser_click", lambda snap: {"target": ref(snap, "button", "Résumé"), "element": "Résumé"}),
                ("browser_file_upload", {"paths": [cv]}),
                ("browser_snapshot", {}),
            ], tmp, env={"FORMWRIGHT_TREE_NOTES": NOTES}))
        srv.shutdown()
        cls.before_upload, cls.snap = out[1], out[4]

    def has(self, role, name, *notes, nth=0):
        got = line(self.snap, role, name, nth)
        for n in notes:
            self.assertIn(n, got, f"{role} {name!r} lacks {n}")

    # values and limits
    def test_plain_element_slider_value_and_range(self):
        self.has("slider", "Weight", '[value="37 kilos"]', "[range=11..88]")

    def test_plain_element_spin_box_value(self):
        self.has("spinbutton", "Start month", '[value="Quintilis"]')

    def test_number_box_limits(self):
        self.has("spinbutton", "Years of experience", '[min="3"]', '[max="91"]', '[step="0.25"]')

    def test_text_box_length_and_pattern(self):
        self.has("textbox", "Code", "[maxlength=17]", '[pattern="[QZ]{4}"]')

    def test_hover_shown_buttons_named_on_their_card(self):
        self.assertNotIn('- button "Zedit"', self.snap, "the hidden button itself is not in the snapshot")
        self.assertIn('[on hover shows: button "Zedit", button "Zdelete"]', self.snap)

    def test_hidden_without_a_hover_rule_gets_no_note(self):
        self.assertNotIn("Zhiddenmenu", self.snap)

    def test_file_box_says_its_file(self):
        self.assertIn("[no file chosen]", line(self.before_upload, "button", "Résumé"))
        self.has("button", "Résumé", '[file="Zanzibar-cv.pdf"]')

    def test_text_typed_directly_in_a_text_box_element(self):
        self.has("textbox", "Cover letter", '[text="Zephyrtyped words"]')

    def test_option_group_heading_of_a_native_select(self):
        self.has("combobox", "Course", '[groups="Electronics: B.E. | Computer Science: B.E."]')

    # what a control is or must have
    def test_required(self):
        self.has("textbox", "City", "[required]")
        self.has("textbox", "Town", "[required]")

    def test_readonly(self):
        self.has("textbox", "Employee number", "[readonly]")
        self.has("textbox", "Grade", "[readonly]")

    def test_popup_autocomplete_multiselect_placeholder(self):
        self.has("button", "Country", "[haspopup=listbox]")
        self.has("combobox", "School", "[autocomplete=list]", "[expanded=false]")
        self.has("listbox", "Skills", "[multiselectable]")
        self.has("textbox", "Notes", '[placeholder="Quokkahint"]')

    # states the snapshot prints only when on
    def test_off_toggle_and_closed_button_differ_from_a_plain_button(self):
        self.has("button", "Relocate", "[pressed=false]", nth=0)
        self.has("button", "Relocate", "[expanded=false]", nth=2)
        self.assertNotIn("=false]", line(self.snap, "button", "Relocate", 1))

    def test_busy_highlighted_current_modal(self):
        self.has("listbox", "Cities", "[busy]")
        self.has("option", "Science", "[highlighted]")
        self.assertNotIn("[highlighted]", line(self.snap, "option", "Arts"))
        self.has("link", "Step two", "[current=step]")
        self.has("dialog", "Confirm", "[modal]")

    # links between elements
    def test_description_and_error_message_tied_to_the_field(self):
        self.has("textbox", "Phone", '[description="Zebradesc include the country code"]')
        self.has("textbox", "Email", '[error="Zebraerr enter a real address"]')

    # counts and the browser's own checks
    def test_counts(self):
        self.has("option", "India", "[item 41 of 203]")
        self.has("grid", "Jobs", "[rows=977]")

    def test_browser_validity_message_on_a_filled_field(self):
        self.has("textbox", "Work email", "[browser says=")
        self.assertNotIn("[browser says=", line(self.snap, "textbox", "Postcode"))

    # nothing printed twice or invented: controls the snapshot already reads carry no notes
    def test_no_notes_on_fields_without_gaps(self):
        for role, name in [("textbox", "First name"), ("button", "Remote"), ("button", "Menu"), ("checkbox", "Agree")]:
            self.assertNotRegex(line(self.snap, role, name), r"\] \[(?!ref=|cursor=|checked|pressed|expanded|active|invalid)",
                                f"{role} {name!r} got a note")


if __name__ == "__main__":
    unittest.main()
