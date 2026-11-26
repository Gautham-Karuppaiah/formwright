"""Stall signals and durable warning delivery, without model calls or network access."""
import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from formwright import control, handoff, stall


def observation(value="empty", target="field", scope="page", view="choices"):
    return {"scope": scope, "view": view, "choices": 2, "targets": [target],
            "fields": [{"key": target, "kind": "combobox", "value": value, "nonempty": value != "empty"}]}


def event(number, **changes):
    result = {"id": str(number), "generation": 1, "tool": "browser_click", "mutation": True,
              "before": observation(), "after": observation(), "outcomes": []}
    result.update(changes)
    return result


class Stall(unittest.TestCase):
    def setUp(self):
        self.state = {"model": "haiku", "generation": 1, "stall_mode": "recover"}

    def test_varied_failed_field_warns_then_allows_four_more_attempts(self):
        warnings = []
        for i in range(1, 11):
            e = event(i, tool=["formwright_fill", "browser_type", "browser_click"][i % 3],
                      outcomes=[{"key": "field", "status": "no"}])
            warnings.append(stall.advance(self.state, e))
            self.assertEqual(bool(self.state.get("route")), i == 10)
        self.assertEqual([i + 1 for i, w in enumerate(warnings) if w], [6])
        self.assertEqual(self.state["route"], "stall")

    def test_unsure_fill_is_no_failure_and_does_not_hide_a_changed_value(self):
        # UNSURE asks the model to check the field, not to redo it: no failure evidence, and the page's own
        # changed value still counts.
        for i in range(1, 13):
            stall.advance(self.state, event(i, tool="formwright_fill", after=observation(value=f"typed-{i}"),
                                            outcomes=[{"key": "field", "status": "unknown"}]))
        self.assertNotIn("field", self.state["stall"]["goals"])
        self.assertFalse(self.state["stall"]["general"]["warned"])
        self.assertFalse(self.state.get("route"))

    def test_alternating_input_cycles_trigger_without_explicit_fill_failure(self):
        for i in range(1, 17):
            after = observation(view="open" if i % 2 else "closed")
            warning = stall.advance(self.state, event(i, after=after))
            if i == 12:
                self.assertIn("Controller progress warning", warning)
        self.assertEqual(self.state["route"], "stall")

    def test_new_option_sets_are_exploration_and_reads_waits_are_not_failed_input(self):
        for i in range(40):
            stall.advance(self.state, event(i, after=observation(view=str(i))))
            stall.advance(self.state, event(f"read{i}", mutation=False))
        self.assertFalse(self.state.get("route"))
        self.assertFalse(self.state["stall"]["general"]["warned"])

    def test_committed_value_and_section_progress_clear_failed_episode(self):
        for i in range(6):
            stall.advance(self.state, event(i, outcomes=[{"key": "field", "status": "no"}]))
        stall.advance(self.state, event(6, after=observation(value="selected")))
        self.assertNotIn("field", self.state["stall"]["goals"])
        self.assertFalse(self.state["stall"]["general"]["warned"])
        stall.advance(self.state, event(7, after=observation(scope="next")))
        self.assertEqual(self.state["stall"]["scope"], "next")
        self.assertFalse(self.state.get("route"))

    def test_open_picker_display_is_not_committed_but_closed_changed_display_is(self):
        for i in range(12):
            stall.advance(self.state, event(i, before=observation(value=None), after=observation(value=None)))
        before = observation(value=None)
        before["fields"][0]["display"] = "placeholder"
        after = observation(value="chosen-child")
        stall.advance(self.state, event(12, before=before, after=after))
        self.assertFalse(self.state["stall"]["general"]["warned"])

    def test_new_choices_after_warning_get_exploration_room(self):
        for i in range(12):
            stall.advance(self.state, event(i))
        for i in range(12, 19):
            stall.advance(self.state, event(i, after=observation(view=str(i))))
        self.assertFalse(self.state.get("route"))

    def test_saved_table_rows_and_reordering_are_progress_but_highlighting_is_not(self):
        for i in range(20):
            before, after = observation(), observation()
            before['records'], after['records'] = str(i), str(i + 1)
            stall.advance(self.state, event(i, before=before, after=after))
        self.assertFalse(self.state['stall']['general']['warned'])
        for i in range(20, 36):
            before, after = observation(), observation()
            before['records'] = after['records'] = '20'
            stall.advance(self.state, event(i, before=before, after=after))
        self.assertEqual(self.state['route'], 'stall')

    def test_query_highlight_and_changed_references_do_not_claim_progress(self):
        for i in range(16):
            # A query has no committed value; changing view alone does not clear history.
            after = observation(value=None, view=str(i % 2))
            stall.advance(self.state, event(i, before=observation(value=None), after=after))
        self.assertEqual(self.state["route"], "stall")

    def test_distinct_controls_are_not_merged_by_label(self):
        for i in range(30):
            key = f"field-{i}"
            stall.advance(self.state, event(i, before=observation(target=key),
                after=observation(target=key, value=f"answer-{i}"),
                outcomes=[{"key": key, "status": "yes"}]))
        self.assertFalse(self.state.get("route"))

    def test_unattempted_batch_fields_are_not_recorded_as_failed_goals(self):
        for i in range(6):
            stall.advance(self.state, event(i, outcomes=[{"key": "field", "status": "not_attempted"}]))
        self.assertNotIn("field", self.state["stall"]["goals"])
        self.assertFalse(self.state["stall"]["general"]["warned"])

    def test_model_handover_keeps_field_identity_and_prior_failure_evidence(self):
        for i in range(6):
            stall.advance(self.state, event(i, outcomes=[{"key": "field", "status": "no"}]))
        self.state['model'] = 'sonnet'
        stall.advance(self.state, event(6))
        episode = self.state['stall']['goals']['field']
        self.assertEqual(episode['prior_attempts'], 6)
        self.assertEqual(episode['prior_model'], 'haiku')
        self.assertFalse(episode['warned'])

    def test_alternating_values_cannot_reset_evidence_indefinitely(self):
        for i in range(20):
            stall.advance(self.state, event(i, before=observation(value=str(i % 2)),
                after=observation(value=str((i + 1) % 2))))
        self.assertEqual(self.state["route"], "stall")

    def test_changed_but_rejected_values_do_not_clear_failed_field(self):
        for i in range(10):
            after = observation(value=f"invalid-{i}")
            after['fields'][0]['invalid'] = True
            stall.advance(self.state, event(i, after=after,
                outcomes=[{'key': 'field', 'status': 'no'}]))
        self.assertEqual(self.state['route'], 'stall')

    def test_holds_override_detection_and_do_not_accumulate_waiting_failures(self):
        for hold in ["send_pending", "approval_pending", "uncertain_delivery", "delivery_uncertain", "delivery_confirmed", "applicant_pending"]:
            with self.subTest(hold=hold):
                state = {**self.state, hold: True}
                for i in range(30):
                    self.assertIsNone(stall.advance(state, event(i)))
                self.assertFalse(state.get("route"))

    def test_missing_observation_does_not_invent_failed_progress(self):
        for i in range(40):
            stall.advance(self.state, event(i, after=None, error=True))
        self.assertFalse(self.state.get("route"))
        self.assertEqual(self.state["stall"]["uncertain_observations"], 40)

    def test_partial_page_observations_do_not_assert_global_stagnation(self):
        for i in range(40):
            before, after = observation(), observation()
            before['complete'] = after['complete'] = False
            stall.advance(self.state, event(i, before=before, after=after))
        self.assertFalse(self.state.get('route'))

    def test_warning_only_does_not_route_and_handover_preserves_evidence(self):
        self.state["stall_mode"] = "warn"
        for i in range(16):
            stall.advance(self.state, event(i))
        self.assertFalse(self.state.get("route"))
        history = copy.deepcopy(self.state["stall"]["history"])
        self.state.update(model="sonnet", stall_mode="recover")
        for i in range(16, 32):
            stall.advance(self.state, event(i))
        self.assertEqual(self.state["route"], "stall")
        self.assertEqual(self.state["stall"]["history"][:len(history)], history)

    def test_journal_deduplicates_and_hook_delivers_warning_across_context_splits(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path, journal, stream = root / "control.json", root / "events.jsonl", root / "plain.jsonl"
            stream.write_text('{}\n')
            journal.write_text("")
            control.update(path, **self.state, progress_file=str(journal))
            _, env = handoff.hook_settings(stream, 80000, path)
            for i in range(1, 17):
                e = event(i)
                with journal.open("a") as out:
                    out.write(json.dumps(e) + "\n")
                    out.write(json.dumps(e) + "\n")
                payload = {"hook_event_name": "PostToolUseFailure" if i % 2 else "PostToolUse"}
                result = subprocess.run([sys.executable, handoff.__file__], input=json.dumps(payload),
                    text=True, capture_output=True, env={**os.environ, **env}, check=True)
                if i == 12:
                    output = json.loads(result.stdout)["hookSpecificOutput"]
                    self.assertIn("Controller progress warning", output["additionalContext"])
                elif i == 16:
                    self.assertFalse(json.loads(result.stdout)["continue"])
                else:
                    self.assertEqual(result.stdout, "")
            state = json.loads(path.read_text())
            self.assertEqual(state["stall"]["general"]["attempts"], 16)
            self.assertEqual(len(state["stall"]["history"]), 2)

    def test_batch_of_parallel_results_cannot_escalate_before_warning_is_delivered(self):
        with tempfile.TemporaryDirectory() as tmp:
            path, journal = Path(tmp) / "control.json", Path(tmp) / "events.jsonl"
            control.update(path, **self.state)
            journal.write_text("".join(json.dumps(event(i)) + "\n" for i in range(30)))
            self.assertIn("Controller progress warning", stall.poll(path, journal))
            self.assertFalse(json.loads(path.read_text()).get("route"))


if __name__ == "__main__":
    unittest.main()
