"""Continuation records and stop thresholds, using recorded-message shapes without model calls."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from formwright import handoff


class Handoff(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def stream(self, name, messages):
        p = self.root / name
        p.write_text("\n".join(json.dumps(m) for m in messages) + "\n", encoding="utf-8")
        return p

    def test_context_counts_cached_tokens_and_ignores_partial_tail(self):
        p = self.stream("session.jsonl", [
            {"type": "assistant", "message": {"usage": {"input_tokens": 10,
             "cache_creation_input_tokens": 20, "cache_read_input_tokens": 79970}}},
            {"type": "assistant", "message": {"usage": {}}},
        ])
        with p.open("a") as f:
            f.write('{"type":')
        self.assertEqual(handoff.last_request_tokens(p), 80000)

    def test_tool_results_stay_with_their_calls_when_replies_arrive_out_of_order(self):
        p = self.stream("session.jsonl", [
            {"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": "a", "name": "mcp__pw__browser_type", "input": {"text": "Ada"}},
                {"type": "tool_use", "id": "b", "name": "mcp__pw__browser_click", "input": {"target": "e8"}},
            ]}},
            {"type": "user", "message": {"content": [
                {"type": "tool_result", "tool_use_id": "b", "content": "clicked"},
                {"type": "tool_result", "tool_use_id": "a", "content": [{"type": "text", "text": "typed"}]},
            ]}},
        ])
        acts, _ = handoff.actions(p)
        self.assertEqual([(a[0], a[2]) for a in acts], [("browser_type", "typed"), ("browser_click", "clicked")])

    def test_next_session_gets_readbacks_last_page_and_searchable_full_history(self):
        p = self.stream("session.jsonl", [
            {"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": "a", "name": "mcp__pw__formwright_fill",
                 "input": {"fields": [{"name": "Email", "value": "ada@example.com"}]}}]}},
            {"type": "user", "message": {"content": [
                {"type": "tool_result", "tool_use_id": "a", "content":
                 "### Result\n1 ok\nok Email: now ada@example.com\nPage URL: http://localhost/step2"}]}},
        ])
        earlier = self.root / "earlier.log"
        note = handoff.note([p], earlier)
        self.assertIn("ok Email: now ada@example.com", note)
        self.assertIn("http://localhost/step2", note)
        self.assertIn(str(earlier), note)
        self.assertIn('"value": "ada@example.com"', handoff.log_text([p]))

    def test_hook_stops_at_threshold_and_continues_below_it(self):
        p = self.stream("session.jsonl", [{"type": "assistant", "message": {
            "usage": {"input_tokens": 80000}}}])
        for threshold, stop in [(80000, True), (80001, False)]:
            with self.subTest(threshold=threshold):
                _, env = handoff.hook_settings(p, threshold)
                r = subprocess.run([sys.executable, handoff.__file__], input="{}", text=True, encoding="utf-8",
                                   capture_output=True, env={**os.environ, **env}, check=True)
                self.assertEqual(bool(r.stdout), stop)
                if stop:
                    self.assertFalse(json.loads(r.stdout)["continue"])

    def test_checkpoint_and_receipts_survive_without_repeating_page_dumps(self):
        script_reply = "large page dump and echoed script"
        receipt = "Use SITE_PASSWORD_EXACT_NAME"
        p = self.stream("session.jsonl", [
            {"type": "assistant", "message": {"content": [
                {"type": "text", "text": "CHECKPOINT: The site confirmed a draft save."},
                {"type": "tool_use", "id": "code", "name": "mcp__pw__browser_evaluate"},
                {"type": "tool_use", "id": "login", "name": "mcp__applicant__site_login"},
                {"type": "tool_use", "id": "nav", "name": "mcp__pw__browser_navigate",
                 "input": {"url": "https://example.test/apply"}},
            ]}},
            {"type": "user", "message": {"content": [
                {"type": "tool_result", "tool_use_id": "code", "content": script_reply},
                {"type": "tool_result", "tool_use_id": "login", "content": receipt},
                {"type": "tool_result", "tool_use_id": "nav",
                 "content": "- Page URL: https://example.test/\n- Page Title: Careers"},
            ]}},
        ])
        p2 = self.stream("session-2.jsonl", [])
        note = handoff.note([p, p2], self.root / "full.log")
        self.assertIn("Session 1: The site confirmed a draft save.", note)
        self.assertIn(receipt, note)
        self.assertIn("https://example.test/apply → https://example.test/ (Careers)", note)
        self.assertNotIn(script_reply, note)
        self.assertIn(script_reply, handoff.log_text([p, p2]))

    def test_workday_handoff_preserves_field_results_and_archives_inventory(self):
        reply = "### Result\n" + json.dumps({
            "page": "information",
            "fields": {"address": {"status": "refused", "reason": "Choose a region", "options": ["One option"]}},
            "inventory": [{"label": "Full page inventory"}],
            "errors": ["Address needs attention"],
        })
        p = self.stream("workday.jsonl", [
            {"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": "fill", "name": "mcp__pw__workday_fill_page"},
            ]}},
            {"type": "user", "message": {"content": [
                {"type": "tool_result", "tool_use_id": "fill", "content": reply},
            ]}},
        ])
        note = handoff.note([p], self.root / "full.log")
        self.assertIn("Choose a region", note)
        self.assertIn("Address needs attention", note)
        self.assertNotIn("Full page inventory", note)
        self.assertNotIn("One option", note)
        self.assertIn(reply, handoff.log_text([p]))

    def test_help_request_stops_even_below_context_limit_and_send_pending_defers_split(self):
        p = self.stream("session.jsonl", [{"type": "assistant", "message": {"usage": {"input_tokens": 80000}}}])
        control = self.root / "control.json"
        for state, stop in [({"route": "sonnet"}, True), ({"send_pending": True}, False)]:
            control.write_text(json.dumps(state))
            _, env = handoff.hook_settings(p, 80000, control)
            r = subprocess.run([sys.executable, handoff.__file__], input="{}", text=True, encoding="utf-8", capture_output=True,
                               env={**os.environ, **env}, check=True)
            self.assertEqual(bool(r.stdout), stop)

    def test_clock_note_and_hook_additional_context(self):
        p = self.stream("clock.jsonl", [{"type": "assistant", "message": {"usage": {"input_tokens": 10000}}}])
        t0 = 1_000_000.0
        # Silent at 2m with low tokens
        self.assertEqual(handoff.clock_note(p, 90000, t0, 6000, now=t0 + 120), "")
        # Fires at 5m, then stays silent at 6m
        msg = handoff.clock_note(p, 90000, t0, 6000, now=t0 + 300)
        self.assertIn("5m/100m elapsed", msg)
        self.assertEqual(handoff.clock_note(p, 90000, t0, 6000, now=t0 + 360), "")
        # Fires via PostToolUse hook when crossing 75% token threshold
        p.write_text(json.dumps({"type": "assistant", "message": {"usage": {"input_tokens": 70000}}}) + "\n")
        _, env = handoff.hook_settings(p, 90000, started_at=t0, timeout=6000)
        r = subprocess.run([sys.executable, handoff.__file__],
                           input=json.dumps({"hook_event_name": "PostToolUse"}),
                           text=True, encoding="utf-8", capture_output=True, env={**os.environ, **env}, check=True)
        out = json.loads(r.stdout)
        ctx = out["hookSpecificOutput"]["additionalContext"]
        self.assertEqual(out["hookSpecificOutput"]["hookEventName"], "PostToolUse")
        self.assertIn("70k/90k tokens", ctx)
        self.assertIn("approaching automatic session split", ctx)
        self.assertIn("do not end the run", ctx)
