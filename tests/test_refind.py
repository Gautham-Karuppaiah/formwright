"""A ref whose element the page has since redrawn (tests/pages/refind.html): the tool acts on the one element with the
same role, name and heading and says so; with several or none it acts on nothing and says which. FORMWRIGHT_REFIND=0 shows
the old reply ("Ref ... not found").

Scripted tool calls, no model. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import json
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from probe_choice_widgets import serve  # noqa: E402
from test_fill import ref, session  # noqa: E402


def run(calls_after, redraw="Redraw the form", env=None):
    """Snapshot, redraw the page, then calls_after(first snapshot) -> calls with the first snapshot's refs; the
    replies of those calls and the page's record."""
    srv = serve()
    first = {}
    try:
        url = f"http://127.0.0.1:{srv.server_address[1]}/refind.html"

        def keep(snap):
            first["snap"] = snap
            return {"target": ref(snap, "button", redraw)}
        later = [(tool, (lambda a: (lambda _s: a(first["snap"])))(args)) for tool, args in calls_after]
        with tempfile.TemporaryDirectory() as tmp:
            out = asyncio.run(session([
                ("browser_navigate", {"url": url}),
                ("browser_snapshot", {}),
                ("browser_click", keep),
                *later,
                ("browser_evaluate", {"function": "() => document.documentElement.dataset.truth"}),
            ], tmp, env=env))
    finally:
        srv.shutdown()
    truth = json.loads(json.loads(out[-1].split("### Result", 1)[1].strip().splitlines()[0]))
    return out[3:-1], truth


TYPE = ("browser_type", lambda s: {"target": ref(s, "textbox", "First name"), "text": "Asha"})
SAVE = ("browser_click", lambda s: {"target": ref(s, "button", "Save")})
DELETE = ("browser_click", lambda s: {"target": ref(s, "button", "Delete", 1)})
FILL = ("formwright_fill", lambda s: {"fields": [{"target": ref(s, "textbox", "First name"), "name": "Given", "value": "Asha"}]})


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class Refind(unittest.TestCase):
    def test_old_reply_without_it(self):
        replies, truth = run([TYPE, SAVE], env={"FORMWRIGHT_REFIND": "0"})
        self.assertTrue(all(re.search(r"Ref \S+ not found", r) for r in replies), replies)
        self.assertEqual((truth["name"], truth["saved"]), ("", 0))

    def test_one_match_is_used_and_named(self):
        replies, truth = run([TYPE, SAVE])
        self.assertEqual((truth["name"], truth["saved"]), ("Asha", 1), replies)
        for r in replies:
            self.assertRegex(r, r"was gone \(the page was redrawn\); used \S+, the only (textbox|button) \"", r)

    def test_fill_tool_gets_it_too(self):
        # the label given ("Given") is not the field's: only the ref's role and name can find it
        replies, truth = run([FILL])
        self.assertEqual(truth["name"], "Asha", replies)
        self.assertIn("was gone", replies[0])

    def test_several_matches_act_on_nothing(self):
        replies, truth = run([DELETE])
        self.assertEqual(truth["deleted"], 0, replies)
        self.assertRegex(replies[0], r'It was button "Delete" under the heading "Contact"; the page now has 2 of those .*none was used', replies[0])

    def test_no_match_acts_on_nothing(self):
        replies, truth = run([SAVE], redraw="Remove the save button")
        self.assertEqual(truth["saved"], 0, replies)
        self.assertRegex(replies[0], r'It was button "Save" under the heading "Contact"; the page now has none', replies[0])

    def test_next_step_button_is_not_this_steps(self):
        # "Next" took the form to step 2, whose own "Next" sits under another heading: the old ref must not click it
        replies, truth = run([("browser_click", lambda s: {"target": ref(s, "button", "Next")})], redraw="Next")
        self.assertEqual(truth["step"], 2, replies)
        self.assertRegex(replies[0], r'It was button "Next" under the heading "Step 1"; the page now has none', replies[0])


if __name__ == "__main__":
    unittest.main()
