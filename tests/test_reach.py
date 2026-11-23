"""No tool types into a box no person can see even scrolled into view (formwright/pwmcp/reach.js, fill.js). On
tests/pages/reach.html: Zwebsite sits at left:-10000px, Zfaded is see-through (opacity 0), Zportfolio is on the page,
Zscrolled is at the bottom of a fixed dialog that scrolls on its own (a person scrolls the dialog to it), Zinline is
inside an inline element that claims overflow (it clips nothing).

FORMWRIGHT_REACH (default 1) is passed to the server: with 0 the refusal tests fail because the text went in,
which is what the check stops. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402
from test_tree_notes import line, ref  # noqa: E402

try:
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status
except ImportError:
    def status(_):
        pass

REACH = os.environ.get("FORMWRIGHT_REACH", "1")
WEB, PORT, SCR, INL = "https://zweb.example", "https://zport.example", "https://zscroll.example", "https://zinline.example"
FADE = "https://zfaded.example"
# the page's own record: both boxes' values, then the off-screen one emptied for the next step
TAKE = {"function": """() => { const b = ['web', 'port', 'scrolled'].map(id => document.getElementById(id));
  const got = JSON.stringify(b.map(x => x.value)); b.forEach(x => { x.value = ''; }); return got; }"""}


def web(snap):
    return ref(snap, "textbox", "Zwebsite")


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class OutsideThePage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        status(f"typing into a box outside the page, reach={REACH}")
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/reach.html"
        with tempfile.TemporaryDirectory() as tmp:
            out = asyncio.run(session([
                ("browser_navigate", {"url": url}),
                ("browser_snapshot", {}),
                ("browser_type", lambda s: {"target": web(s), "element": "Zwebsite", "text": WEB}),
                ("browser_evaluate", TAKE),
                ("browser_fill_form", lambda s: {"fields": [{"target": web(s), "element": "Zwebsite", "name": "Zwebsite",
                                                              "type": "textbox", "value": WEB}]}),
                ("browser_evaluate", TAKE),
                ("browser_evaluate", {"function": "() => document.getElementById('web').focus()"}),
                ("browser_press_key", {"key": "z"}),
                ("browser_evaluate", TAKE),
                ("browser_snapshot", {}),
                ("formwright_fill", lambda s: {"fields": [
                    {"target": web(s), "name": "Zwebsite", "value": WEB},
                    {"target": ref(s, "textbox", "Zportfolio"), "name": "Zportfolio", "value": PORT},
                    {"target": ref(s, "textbox", "Zscrolled"), "name": "Zscrolled", "value": SCR}]}),
                ("browser_evaluate", TAKE),
                ("browser_type", lambda s: {"target": ref(s, "textbox", "Zscrolled"), "element": "Zscrolled", "text": SCR}),
                ("browser_evaluate", TAKE),
                ("browser_snapshot", {}),
                ("browser_type", lambda s: {"target": ref(s, "textbox", "Zinline"), "element": "Zinline", "text": INL}),
                ("browser_evaluate", {"function": "() => document.getElementById('inline').value"}),
                ("browser_snapshot", {}),
                ("browser_type", lambda s: {"target": ref(s, "textbox", "Zfaded"), "element": "Zfaded", "text": FADE}),
                ("browser_evaluate", {"function": "() => document.getElementById('faded').value"}),
            ], tmp, env={"FORMWRIGHT_REACH": REACH}))
        srv.shutdown()
        cls.out = out

    def step(self, reply_at, page_at):
        """The reply of the typing call and the page's [Zwebsite, Zportfolio, Zscrolled] after it."""
        got = self.out[page_at]
        vals = got.split("### Result\n", 1)[1].split("\n", 1)[0]
        while isinstance(vals, str):
            vals = json.loads(vals)
        return self.out[reply_at], vals

    def refused(self, reply_at, page_at):
        reply, (w, _, _) = self.step(reply_at, page_at)
        self.assertNotIn("z", w, f"text went into the box outside the page; reply:\n{reply[:600]}")
        self.assertIn("outside the window even scrolled into view", reply)

    def test_type_refused(self):
        self.refused(2, 3)

    def test_fill_form_refused(self):
        self.refused(4, 5)

    def test_keys_into_focused_box_refused(self):
        self.refused(7, 8)

    def test_formwright_fill_refuses_that_field_only(self):
        reply, (w, p, sc) = self.step(10, 11)
        self.assertEqual(w, "", f"text went into the box outside the page; reply:\n{reply[:600]}")
        self.assertIn("NOT DONE Zwebsite: this box stays hidden or outside the window", reply)
        self.assertEqual(p, PORT, f"the box on the page was not filled; reply:\n{reply[:600]}")
        self.assertEqual(sc, SCR, f"the box a person scrolls the dialog to was not filled; reply:\n{reply[:600]}")

    def test_box_in_a_scrolling_dialog_is_typed_into(self):
        reply, (_, _, sc) = self.step(12, 13)
        self.assertEqual(sc, SCR, f"the box a person scrolls the dialog to was refused; reply:\n{reply[:600]}")

    def test_box_in_an_inline_box_claiming_overflow_is_typed_into(self):
        reply, got = self.out[15], self.out[16]
        self.assertIn(INL, got, f"a visible box inside an inline element was refused; reply:\n{reply[:600]}")

    def test_see_through_box_refused(self):
        reply, got = self.out[18], self.out[19]
        self.assertNotIn(FADE, got, f"text went into the see-through box; reply:\n{reply[:600]}")
        self.assertIn("outside the window even scrolled into view", reply)

if __name__ == "__main__":
    unittest.main()
