"""The end-of-call recheck of a field does not count lists that later fields drew (tests/pages/verdict_lists.html):
Team is picked (ok), then ticking Extras draws a list of extras. The recheck of Team, as the one judge sees it
(FORMWRIGHT_JUDGE_LOG), has no list left open by Team.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from verdict_support import BROWSER, fills, line  # noqa: E402


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class Recheck(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as tmp:
            log = os.path.join(tmp, "judge.jsonl")
            cls.got = fills("verdict_lists.html", {
                "team": [(r'button "Team', "Team", "Alpha"), (r'checkbox "Extras', "Extras", True)],
            }, env={"FORMWRIGHT_JUDGE_LOG": log})
            cls.rows = [json.loads(l) for l in open(log)] if os.path.exists(log) else []

    def test_page_smoke(self):
        reply, rec = self.got["team"]
        self.assertEqual(rec["team"], "Alpha", reply)
        self.assertTrue(line(reply, "Team").startswith("ok "), reply)

    def test_a_later_fields_list_is_not_left_open_by_an_earlier_one(self):
        rows = [r for r in self.rows if r["phase"] == "recheck" and r["field"].startswith("Team")]
        self.assertFalse([r for r in rows if r["page"].get("opened")], rows)


if __name__ == "__main__":
    unittest.main()
