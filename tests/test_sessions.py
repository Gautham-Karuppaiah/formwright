"""Session transitions and aggregate allowances, without models or browsers."""
import json
from pathlib import Path
import tempfile
import unittest

from formwright import sessions


class Sessions(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)
        self.calls = []

    def run_case(self, results, route=None, budget=2, send_back=None):
        remaining = iter(results)

        def build(prompt, model, allowance, settings, env):
            self.calls.append((prompt, model, allowance))
            return ["synthetic"], env

        def drive(command, model, timeout, env, stream):
            r = next(remaining)
            (self.directory / stream).write_text(json.dumps({"type": "assistant", "message": {
                "usage": {"input_tokens": r.pop("context", 80000)}}}) + "\n")
            return r

        if send_back:
            return sessions.run("Original task", "haiku", self.directory, 60, budget, 80000, build, drive, route,
                                send_back=send_back)
        return sessions.run("Original task", "haiku", self.directory, 60, budget, 80000, build, drive, route)

    def test_a_stop_for_page_trouble_is_sent_back_into_the_same_browser(self):
        back = lambda r, n: "SENT BACK: keep going" if r.get("why") == "page_or_tools" and n < 3 else ""
        r = self.run_case([{"state": "needs_user", "why": "page_or_tools", "note": "list empty", "usd": .1, "context": 10},
                           {"state": "submitted", "usd": .1, "context": 10}], send_back=back)
        self.assertEqual(r["state"], "submitted")
        self.assertEqual(r["sessions"], 2)
        self.assertIn("SENT BACK: keep going", self.calls[1][0])
        self.assertIn("CONTINUING AN EARLIER SESSION", self.calls[1][0])

    def test_sending_back_stops_after_its_limit(self):
        back = lambda r, n: "SENT BACK" if r.get("why") == "page_or_tools" and n < 3 else ""
        stuck = {"state": "needs_user", "why": "page_or_tools", "note": "still stuck", "usd": .1, "context": 10}
        r = self.run_case([dict(stuck) for _ in range(5)], send_back=back)
        self.assertEqual(r["sessions"], 4)
        self.assertEqual(r["state"], "needs_user")

    def test_an_applicant_question_is_not_sent_back(self):
        back = lambda r, n: "SENT BACK" if r.get("why") == "page_or_tools" and n < 3 else ""
        r = self.run_case([{"state": "needs_user", "why": "applicant_question", "note": "Aadhaar?", "usd": .1,
                            "context": 10}], send_back=back)
        self.assertEqual(r["sessions"], 1)
        self.assertEqual(r["note"], "Aadhaar?")

    def test_context_switch_reuses_same_model_and_carries_history(self):
        r = self.run_case([{"state": None, "usd": .3}, {"state": "submitted", "usd": .2}])
        self.assertEqual([c[1] for c in self.calls], ["haiku", "haiku"])
        self.assertAlmostEqual(self.calls[1][2], 1.7)
        self.assertIn("CONTINUING AN EARLIER SESSION", self.calls[1][0])
        self.assertEqual(r["sessions"], 2)
        self.assertAlmostEqual(r["usd"], .5)

    def test_help_routes_directly_to_sonnet_even_when_context_split_is_due(self):
        r = self.run_case([{"state": "needs_help", "usd": .2}, {"state": "submitted", "usd": .3}],
             route=lambda r, m: ("sonnet", "") if r["state"] == "needs_help" else (None, ""))
        self.assertEqual(r["models"], ["haiku", "sonnet"])
        self.assertAlmostEqual(self.calls[1][2], 1.8)

    def test_allowance_exhaustion_does_not_create_minimum_new_session_budget(self):
        r = self.run_case([{"state": None, "usd": .6}, {"state": None, "usd": .4}], budget=1)
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(r["state"], "needs_user")
        self.assertIn("allowance exhausted", r["note"])

    def test_unpriced_interruption_cannot_reset_allowance(self):
        r = self.run_case([{"state": None, "usd": None}])
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(r["unpriced_segments"], 1)
        self.assertIn("without final usage", r["note"])

    def test_sonnet_can_fail_without_another_model_cascade(self):
        def route(r, model):
            return ("sonnet", "") if model == "haiku" else (None, "Sonnet could not finish")
        r = self.run_case([{"state": "needs_help", "usd": .2}, {"state": "gave_up", "usd": .3}], route)
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(r["state"], "needs_user")
        self.assertEqual(r["recovery_stop"], "Sonnet could not finish")

    def test_a_controller_stop_wins_over_claimed_success(self):
        # what a stop means for delivery is the caller's decision, made after the run from its own records
        r = self.run_case([{"state": "submitted", "usd": .1}], route=lambda r, m: (None, "Applicant decision is still pending"))
        self.assertEqual(r["state"], "needs_user")
        self.assertEqual(len(self.calls), 1)

    def test_completed_work_does_not_split_merely_because_context_is_large(self):
        r = self.run_case([{"state": "submitted", "usd": .1}])
        self.assertEqual(r["sessions"], 1)
        self.assertEqual(r["state"], "submitted")

    def test_empty_allowance_starts_no_model(self):
        r = self.run_case([], budget=0)
        self.assertFalse(self.calls)
        self.assertEqual(r["state"], "needs_user")


if __name__ == "__main__":
    unittest.main()
