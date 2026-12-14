"""Progress and recovery decisions without model calls or network access."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from formwright import control, handoff, stall


def observation(value="empty", target="field", scope="page", view="choices"):
    return {"scope": scope, "view": view, "choices": 2,
            "fields": [{"key": target, "value": value, "nonempty": value != "empty"}]}


def event(number, **changes):
    return {"id": str(number), "generation": 1, "tool": "browser_click", "mutation": True,
            "before": observation(), "after": observation(), "outcomes": [], **changes}


def cycle(start=0, **changes):
    for i in range(4):
        before, after = ("open", "closed") if i % 2 else ("closed", "open")
        yield event(start + i, before=observation(view=before), after=observation(view=after),
                    action=str(i % 2), **changes)


class Stall(unittest.TestCase):
    def setUp(self):
        self.state = {"model": "haiku", "generation": 1, "stall_mode": "recover", "recovery_model": "sonnet"}

    def test_varied_failed_inputs_never_request_recovery(self):
        for i in range(20):
            tool = ["formwright_fill", "browser_type", "browser_click"][i % 3]
            self.assertIsNone(stall.advance(self.state, event(i, tool=tool, action=tool, error=True)))
        self.assertFalse(self.state.get("route"))
        self.assertFalse(self.state.get("model_loop"))

    def test_unsure_fill_does_not_hide_a_changed_value(self):
        for i in range(13):
            stall.advance(self.state, event(i, tool="formwright_fill", after=observation(value=f"typed-{i}"),
                                            outcomes=[{"key": "field", "status": "unknown"}]))
        self.assertEqual(self.state["stall"]["value_changes"], {"formwright_fill": 13})
        self.assertFalse(self.state.get("model_loop"))

    def test_only_repeated_cycle_of_successful_view_changes_requests_recovery(self):
        for e in list(cycle(error=True)) + list(cycle(4, outcomes=["no"])):
            self.assertIsNone(stall.advance(self.state, e))
        genuine = list(cycle(8))
        for e in genuine[:-1]:
            self.assertIsNone(stall.advance(self.state, e))
        signal = stall.advance(self.state, genuine[-1])
        self.assertEqual(signal["event"], genuine[-1]["id"])
        self.assertFalse(self.state.get("route"))

    def test_new_options_are_exploration_and_reads_are_not_inputs(self):
        for i in range(40):
            stall.advance(self.state, event(i, before=observation(view=str(i)), after=observation(view=str(i + 1)),
                                            action="explore"))
            stall.advance(self.state, event(f"read{i}", mutation=False, after=observation(value="different")))
        self.assertNotIn("value_changes", self.state["stall"])
        self.assertFalse(self.state.get("model_loop"))

    def test_value_and_section_changes_clear_cycle(self):
        for e in list(cycle())[:2]:
            stall.advance(self.state, e)
        stall.advance(self.state, event(2, after=observation(value="selected")))
        self.assertNotIn("cycle", self.state["stall"])
        self.assertEqual(self.state["stall"]["value_changes"], {"browser_click": 1})
        for e in list(cycle(3))[:2]:
            stall.advance(self.state, e)
        stall.advance(self.state, event(5, after=observation(scope="next")))
        self.assertNotIn("cycle", self.state["stall"])
        self.assertFalse(self.state.get("model_loop"))

    def test_legacy_open_picker_display_compares_with_the_closed_value(self):
        before = observation(value=None)
        before["fields"][0]["display"] = "placeholder"
        stall.advance(self.state, event(1, before=before, after=observation(value="chosen-child")))
        self.assertEqual(self.state["stall"]["value_changes"], {"browser_click": 1})

    def test_saved_table_rows_and_reordering_are_progress_but_highlighting_is_not(self):
        for e in cycle():
            e["before"]["records"], e["after"]["records"] = e["before"]["view"], e["after"]["view"]
            self.assertIsNone(stall.advance(self.state, e))
        self.assertNotIn("cycle", self.state["stall"])
        self.assertFalse(self.state.get("model_loop"))
        for e in cycle(4):
            self.assertEqual(stall.advance(self.state, e) is not None, e["id"] == "7")
        self.assertNotIn("value_changes", self.state["stall"])

    def test_distinct_controls_are_not_merged_by_label(self):
        for i in range(30):
            key = f"field-{i}"
            stall.advance(self.state, event(i, before=observation(target=key),
                after=observation(target=key, value=f"answer-{i}"), outcomes=[{"key": key, "status": "yes"}]))
        self.assertEqual(self.state["stall"]["value_changes"], {"browser_click": 30})
        self.assertFalse(self.state.get("model_loop"))

    def test_unattempted_batch_fields_do_not_supply_loop_evidence(self):
        for e in cycle(outcomes=[{"key": "field", "status": "not_attempted"}]):
            self.assertIsNone(stall.advance(self.state, e))
        self.assertNotIn("cycle", self.state["stall"])

    def test_all_observed_field_changes_count_including_clears_and_invalid_values(self):
        for i in range(20):
            before, after = observation(value=str(i % 2)), observation(value=str((i + 1) % 2))
            after["fields"][0]["invalid"] = True
            stall.advance(self.state, event(i, tool="browser_press_key", before=before, after=after,
                                            outcomes=[{"key": "field", "status": "no"}]))
        stall.advance(self.state, event(20, tool="browser_mouse_click_xy", changed=["field"]))
        self.assertEqual(self.state["stall"]["value_changes"],
                         {"browser_press_key": 20, "browser_mouse_click_xy": 1})
        self.assertFalse(self.state.get("model_loop"))

    def test_holds_override_detection_and_do_not_accumulate_waiting_failures(self):
        for hold in ["send_pending", "approval_pending", "uncertain_delivery", "delivery_uncertain", "delivery_confirmed", "applicant_pending"]:
            with self.subTest(hold=hold):
                state = {**self.state, hold: True}
                for e in cycle():
                    self.assertIsNone(stall.advance(state, e))
                self.assertNotIn("stall", state)

    def test_missing_observation_does_not_invent_failed_progress(self):
        for i in range(40):
            stall.advance(self.state, event(i, after=None, error=True))
        self.assertFalse(self.state.get("model_loop"))
        self.assertEqual(self.state["stall"]["uncertain_observations"], 40)

    def test_partial_observations_count_known_values_but_cannot_trigger_recovery(self):
        for e in cycle():
            e["after"]["complete"] = False
            self.assertIsNone(stall.advance(self.state, e))
        partial = observation(value="typed")
        partial["complete"] = False
        stall.advance(self.state, event(4, after=partial))
        self.assertEqual(self.state["stall"]["value_changes"], {"browser_click": 1})
        self.assertFalse(self.state.get("model_loop"))

    def test_warn_mode_and_no_next_model_never_request_recovery(self):
        for settings in ({"stall_mode": "warn"}, {"recovery_model": None}, {"model": "sonnet"}):
            with self.subTest(settings=settings):
                state = {**self.state, **settings}
                for e in cycle():
                    self.assertIsNone(stall.advance(state, e))
                self.assertFalse(state.get("model_loop"))

    def test_journal_deduplicates_and_hook_requests_a_session_change_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path, journal, stream = root / "control.json", root / "events.jsonl", root / "plain.jsonl"
            stream.write_text('{}\n')
            journal.write_text("")
            control.update(path, **self.state, progress_file=str(journal))
            _, env = handoff.hook_settings(stream, 80000, path)

            def hook():
                return subprocess.run([sys.executable, handoff.__file__], input="{}", text=True, encoding="utf-8",
                                      capture_output=True, env={**os.environ, **env}, check=True).stdout

            for i, e in enumerate(cycle()):
                with journal.open("a") as out:
                    out.write((json.dumps(e) + "\n") * 2)
                result = hook()
                if i == 3:
                    self.assertIn("continues with the recovery model", json.loads(result)["stopReason"])
                else:
                    self.assertEqual(result, "")
            self.assertEqual(len(json.loads(path.read_text())["stall"]["seen"]), 4)
            self.assertEqual(stall.claim_recovery(path, "haiku"), "sonnet")
            self.assertIsNone(stall.claim_recovery(path, "haiku"))
            control.update(path, generation=2, model="sonnet", model_loop=None)
            with journal.open("a") as out:
                for e in cycle(4):
                    out.write(json.dumps({**e, "generation": 2}) + "\n")
            self.assertEqual(hook(), "")


if __name__ == "__main__":
    unittest.main()
