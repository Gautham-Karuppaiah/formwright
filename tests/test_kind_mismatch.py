"""formwright_fill on fields whose markup names the wrong kind (tests/pages/kind_mismatch.html). Where the first
try gives evidence of the kind the widget wants (no list ever drawn; the focus moved into a new search box), it
fills it that way; else it fails early with the facts. Never a commit the answer didn't ask for: no form sent, no
entry created, no step skipped. Graded on what each question would send (data-sent) and the reply's word.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import json
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from probe_kind_mismatch import CASES, target  # noqa: E402
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402

SENT = {"function": "() => JSON.stringify({sent: Object.fromEntries([...document.querySelectorAll('.q')].map(q => [q.firstElementChild.innerText, q.dataset.sent])), "
                    "team: document.body.dataset.team || '', submitted: document.body.dataset.submitted || ''})"}


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class KindMismatch(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/kind_mismatch.html"
        calls = [("browser_navigate", {"url": url}), ("browser_snapshot", {})]
        cls.at = {}
        for q, a, pat in CASES:
            cls.at[q] = len(calls)
            calls += [("formwright_fill", lambda s, q=q, a=a, pat=pat: {"fields": [{"target": target(s, pat), "name": q, "value": a}]}),
                      ("browser_snapshot", {})]
        calls.append(("browser_evaluate", SENT))
        try:
            with tempfile.TemporaryDirectory() as tmp:
                cls.out = asyncio.run(session(calls, tmp))
        finally:
            srv.shutdown()
        cls.page = json.loads(json.loads(cls.out[-1].split("### Result", 1)[1].strip().splitlines()[0]))

    def reply(self, q):
        text = self.out[self.at[q]]
        return next((l for l in text.splitlines() if re.match(rf"(ok|NOT DONE|UNSURE) {re.escape(q)}", l)), text)

    def word(self, q):
        return self.reply(q).split(f" {q}")[0]

    def test_a_dropdown_that_never_draws_a_list_takes_the_answer_as_text(self):
        for q, a in [("Current employer", "Acme Robotics"), ("City", "Pune")]:
            self.assertEqual(self.page["sent"][q], a, self.reply(q))
            self.assertEqual(self.word(q), "UNSURE", self.reply(q))
            self.assertIn("typed search text alone", self.reply(q))

    def test_typing_as_text_never_sends_the_form(self):
        self.assertEqual(self.page["submitted"], "", self.reply("City"))

    def test_a_popup_search_box_is_typed_in_and_the_option_picked(self):
        self.assertEqual(self.page["sent"]["Skills"], "Python", self.reply("Skills"))
        self.assertEqual(self.word("Skills"), "ok", self.reply("Skills"))

    def test_a_popup_that_is_an_add_form_creates_nothing_and_is_left_empty(self):
        line = self.reply("Department")
        self.assertEqual(self.page["sent"]["Department"], "", line)
        self.assertEqual(self.word("Department"), "NOT DONE", line)
        self.assertIn("cleared what it typed", line)

    def test_unmarked_choices_are_never_clicked_and_say_what_they_show(self):
        for q in ["Work mode", "Team"]:
            self.assertEqual(self.page["sent"][q], "", self.reply(q))
            self.assertEqual(self.word(q), "NOT DONE", self.reply(q))
        self.assertEqual(self.page["team"], "", "a card click went to the next step")
        line = self.reply("Notice period")
        self.assertEqual(self.page["sent"]["Notice period"], "", line)
        self.assertIn('"30 days"', line)

    def test_read_only_box_and_key_deaf_slider_fail_early_with_the_reason(self):
        self.assertIn("read-only box", self.reply("Start date"))
        self.assertIn("did not move it", self.reply("Expected CTC (LPA)"))
        for q in ["Start date", "Expected CTC (LPA)"]:
            self.assertEqual(self.page["sent"][q], "", self.reply(q))


if __name__ == "__main__":
    unittest.main()
