"""Replay expensive in-browser pointer events through the actual MCP tool wrappers."""
import asyncio
import json
import tempfile
import unittest

from hard_support import BROWSER
from probe_tree_gaps import serve
from test_fill import ref, session
from test_pwmcp import COVERED


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class InputPacing(unittest.TestCase):
    def test_slow_pointer_still_types_and_clicks(self):
        srv = serve()
        answers = [("Full name", "Ada Lovelace"), ("Email", "Ada@example.test"), ("Phone", "+1 212 555 0100")]
        try:
            with tempfile.TemporaryDirectory() as tmp:
                out = asyncio.run(session([
                    ("browser_navigate", {"url": f"http://127.0.0.1:{srv.server_port}/slow_pointer.html"}),
                    ("browser_snapshot", {}),
                    *[("browser_type", lambda snap, label=label, value=value:
                       {"target": ref(snap, "textbox", label), "text": value}) for label, value in answers],
                    ("browser_click", lambda snap: {"target": ref(snap, "button", "Continue")}),
                    ("browser_evaluate", {"function": "() => JSON.stringify({"
                     "values: [...document.querySelectorAll('input')].map(e => e.value), "
                     "status: document.querySelector('#status').textContent, "
                     "moves: Number(document.documentElement.dataset.moves)})"}),
                ], tmp, {"PLAYWRIGHT_MCP_TIMEOUT_ACTION": "3000"}))
        finally:
            srv.shutdown()
            srv.server_close()

        for reply in out[2:6]:
            print(reply.split("### Snapshot", 1)[0].strip())
        observed = json.loads(json.loads(out[-1].split("### Result", 1)[1].strip().splitlines()[0]))
        print(f"Page read-back: {observed}")
        self.assertEqual(observed["values"], [value for _, value in answers])
        self.assertEqual(observed["status"], "Contact details recorded")
        self.assertGreater(observed["moves"], 0)

    def test_actionability_timeout_names_the_step_and_effect(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = asyncio.run(session([
                ("browser_navigate", {"url": COVERED}),
                ("browser_snapshot", {}),
                ("browser_click", lambda snap: {"target": ref(snap, "button", "Create Account")}),
            ], tmp, {"PLAYWRIGHT_MCP_TIMEOUT_ACTION": "1500"}))
        print(out[-1])
        self.assertIn("Time ran out while waiting for the element to be ready", out[-1])
        self.assertIn("No button or key press was confirmed", out[-1])
        self.assertIn("put the text in whole", out[-1])

    def test_whole_text_skips_pointer_with_a_short_tool_budget(self):
        text = "A sentence too long to type one character at a time in the available tool-call budget"
        srv = serve()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                out = asyncio.run(session([
                    ("browser_navigate", {"url": f"http://127.0.0.1:{srv.server_port}/slow_pointer.html"}),
                    ("browser_snapshot", {}),
                    ("formwright_fill", lambda snap: {"fields": [{
                        "target": ref(snap, "textbox", "Full name"), "name": "Full name", "value": text,
                    }]}),
                    ("browser_evaluate", {"function": "() => JSON.stringify(["
                     "document.querySelector('#name').value, Number(document.documentElement.dataset.moves)])"}),
                ], tmp, {"TOOL_LIMIT_MS": "6000"}))
        finally:
            srv.shutdown()
            srv.server_close()
        observed = json.loads(json.loads(out[-1].split("### Result", 1)[1].strip().splitlines()[0]))
        self.assertEqual(observed, [text, 0], out[-2])

    def test_normal_pointer_reaches_three_distances(self):
        srv = serve()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                out = asyncio.run(session([
                    ("browser_navigate", {"url": f"http://127.0.0.1:{srv.server_port}/slow_pointer.html?mouse=0"}),
                    ("browser_snapshot", {}),
                    ("browser_click", lambda snap: {"target": ref(snap, "textbox", "Full name")}),
                    ("browser_click", lambda snap: {"target": ref(snap, "button", "Continue")}),
                    ("browser_click", lambda snap: {"target": ref(snap, "textbox", "Phone")}),
                    ("browser_evaluate", {"function": "() => document.activeElement.id"}),
                ], tmp))
        finally:
            srv.shutdown()
            srv.server_close()
        self.assertIn('"phone"', out[-1])

