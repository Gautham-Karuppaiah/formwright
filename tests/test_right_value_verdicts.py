"""Right values must get ok: a reply that says NOT DONE or UNSURE for an answer the page visibly saved sends the
model after a field that is already done. Each case: the page sends the answer, and the reply is ok.
- Gender (tests/pages/hard_choice_groups.html): a controlled radio group that undoes the click and sets itself
  later; the first check of the click fails, the read-back after leaving shows Female.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from hard_support import BROWSER, Page, Q, line_for, run, sent_for, word_of  # noqa: E402

GENDER = Q("Gender", "Female", r'group "Gender', "Female")


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class RightValueVerdicts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.res = run(Page("hard_choice_groups.html", [GENDER], fresh=True))

    def test_a_controlled_radio_that_sets_itself_later_is_ok(self):
        for seed, r in self.res.items():
            with self.subTest(seed=seed):
                self.assertNotIn("error", r, r.get("error"))
                line = line_for(r["replies"][GENDER.name], GENDER.name)
                self.assertEqual(sent_for(r, GENDER), "Female", line)
                self.assertEqual(word_of(line), "ok", line)


if __name__ == "__main__":
    unittest.main()
