"""formwright_fill on list widgets whose habits break a reading or a key (tests/pages/list_traits.html, modal_list.html):
typing that loses its box to a focus move names where the focus went; a hint naming an option is not the field's answer; an
option already chosen in a list taking several picks is not clicked (a click would undo it); a list that says it is busy
is waited for; Escape is not pressed inside a dialog (it would close the dialog). Needs a browser:
FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import json
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from probe_tree_gaps import serve  # noqa: E402
from test_fill import ref, session  # noqa: E402

TRAITS = {"function": "() => JSON.stringify({permit: document.getElementById('permit').value, skills: (document.body.dataset.skills || '').split(',').filter(Boolean), "
                      "study: document.getElementById('study').value})"}
MODAL = {"function": "() => JSON.stringify({dialog: !!document.getElementById('dlg'), closed: document.body.dataset.closed || '', "
                     "title: document.getElementById('title')?.value, dept: document.getElementById('dept')?.value})"}


def one(field):
    return lambda s: {"fields": [{"target": ref(s, field[0], field[1]), "name": field[1], "value": field[2]}]}


def result(text):
    return json.loads(json.loads(text.split("### Result", 1)[1].strip().splitlines()[0]))


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class ListTraits(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = serve()
        base = f"http://127.0.0.1:{srv.server_port}"
        fields = [("textbox", "Your city", "Bengaluru"), ("combobox", "Do you need a work permit?", "Yes"),
                  ("combobox", "Skills used daily", "Python"), ("combobox", "Field of study", "Mechanical Engineering")]
        calls = [("browser_navigate", {"url": f"{base}/list_traits.html"})]
        for f in fields:
            calls += [("browser_snapshot", {}), ("formwright_fill", one(f))]
        calls.append(("browser_evaluate", TRAITS))
        modal = [("browser_navigate", {"url": f"{base}/modal_list.html"}), ("browser_snapshot", {}),
                 ("formwright_fill", lambda s: {"fields": [
                     {"target": ref(s, "textbox", "Job title"), "name": "Job title", "value": "Data Analyst"},
                     {"target": ref(s, "combobox", "Department"), "name": "Department", "value": "Engineering"}]}),
                 ("browser_evaluate", MODAL)]
        try:
            with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as tmp2:
                async def both():
                    return await asyncio.gather(session(calls, tmp), session(modal, tmp2))
                cls.out, cls.mout = asyncio.run(both())
        finally:
            srv.shutdown()
        print("\n".join(o for o in cls.out + cls.mout if " not done, " in o), file=sys.stderr)
        cls.state, cls.mstate = result(cls.out[-1]), result(cls.mout[-1])

    @staticmethod
    def line(text, q):
        return next((l for l in text.splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {q}", l)), text)

    def test_typing_stopped_by_a_focus_move_names_where_the_focus_went(self):
        line = self.line(self.out[2], "Your city")
        self.assertIn("focus", line)
        self.assertIn("map-picker", line)
        self.assertIn("Pick on the map", line)

    def test_a_hint_naming_an_option_is_not_the_answer(self):
        line = self.line(self.out[4], "Do you need a work permit")
        self.assertNotEqual(self.state["permit"], "Yes", line)
        self.assertFalse(line.startswith("ok "), line)

    def test_an_option_already_chosen_is_not_clicked_off(self):
        line = self.line(self.out[6], "Skills used daily")
        self.assertEqual(sorted(self.state["skills"]), ["Python", "SQL"], line)
        self.assertTrue(line.startswith("ok "), line)

    def test_a_busy_list_is_waited_for(self):
        line = self.line(self.out[8], "Field of study")
        self.assertEqual(self.state["study"], "Mechanical Engineering", line)
        self.assertTrue(line.startswith("ok "), line)

    def test_escape_is_not_pressed_inside_a_dialog(self):
        line = self.line(self.mout[2], "Department")
        self.assertTrue(self.mstate["dialog"], line)
        self.assertEqual((self.mstate["title"], self.mstate["dept"]), ("Data Analyst", "Engineering"), line)
        self.assertTrue(line.startswith("ok "), line)


if __name__ == "__main__":
    unittest.main()
