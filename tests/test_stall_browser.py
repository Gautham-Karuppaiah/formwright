"""Browser tool replies, field readbacks and session changes without model calls."""
import asyncio
import concurrent.futures
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import unittest

from formwright import control, handoff, pwmcp, sessions, stall
from tests.stall_support import Fixture


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs FORMWRIGHT_BROWSER_TESTS=1")
class StallBrowser(unittest.TestCase):
    def test_actual_mcp_splits_recovers_and_submits_once(self):
        self.exercise()

    def test_embedded_form_has_distinct_observed_fields_and_recovers(self):
        self.exercise(embedded=True)

    def test_twenty_verified_table_reorders_do_not_request_recovery(self):
        fixture = Fixture()
        self.addCleanup(fixture.close)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path, journal = root / 'control.json', root / 'progress.jsonl'
            journal.touch()
            control.update(path, model='haiku', generation=1, route=None, stall_mode='recover', stall_salt=secrets.token_hex(32))
            argv = pwmcp.command('--headless', '--isolated', '--browser', 'chrome', '--output-dir', str(root / 'mcp'))
            async def run():
                from mcp import ClientSession
                from mcp.client.stdio import StdioServerParameters, stdio_client
                params = StdioServerParameters(command=argv[0], args=argv[1:], cwd=tmp,
                    env={**os.environ, 'FORMWRIGHT_SESSION_CONTROL':str(path), 'FORMWRIGHT_PROGRESS_FILE':str(journal)})
                async with stdio_client(params) as (r,w), ClientSession(r,w) as client:
                    await client.initialize()
                    url = fixture.url().replace('/?', '/grid?')
                    response = await client.call_tool('browser_navigate', {'url':url})
                    text = '\n'.join(c.text for c in response.content if c.type=='text')
                    saved = re.search(r'\[Snapshot\]\(([^)]+)\)', text)
                    if saved:
                        text += '\n' + (root / saved[1]).read_text()
                    matched = re.search(r'button "Move row up"[^\n]*?\[ref=([^\]]+)',text)
                    self.assertIsNotNone(matched, text)
                    target = matched[1]
                    stall.poll(path,journal)
                    for _ in range(20):
                        response = await client.call_tool('browser_click', {'target':target})
                        self.assertFalse(response.is_error)
                        self.assertIsNone(stall.poll(path,journal))
            asyncio.run(run())
            self.assertFalse(json.loads(path.read_text()).get('model_loop'))
            events=[json.loads(line) for line in journal.read_text().splitlines()]
            self.assertEqual(len({e['after']['records'] for e in events if e.get('after')}),21)

    def test_key_by_key_typing_into_a_plain_box_is_progress(self):
        fixture = Fixture()
        self.addCleanup(fixture.close)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path, journal = root / 'control.json', root / 'progress.jsonl'
            journal.touch()
            control.update(path, model='haiku', generation=1, route=None, stall_mode='recover', stall_salt=secrets.token_hex(32))
            argv = pwmcp.command('--headless', '--isolated', '--browser', 'chrome', '--output-dir', str(root / 'mcp'))
            async def run():
                from mcp import ClientSession
                from mcp.client.stdio import StdioServerParameters, stdio_client
                params = StdioServerParameters(command=argv[0], args=argv[1:], cwd=tmp,
                    env={**os.environ, 'FORMWRIGHT_SESSION_CONTROL':str(path), 'FORMWRIGHT_PROGRESS_FILE':str(journal)})
                async with stdio_client(params) as (r,w), ClientSession(r,w) as client:
                    await client.initialize()
                    response = await client.call_tool('browser_navigate', {'url':fixture.url().replace('/?', '/typing?')})
                    text = '\n'.join(c.text for c in response.content if c.type=='text')
                    saved = re.search(r'\[Snapshot\]\(([^)]+)\)', text)
                    if saved:
                        text += '\n' + (root / saved[1]).read_text()
                    matched = re.search(r'textbox "Full name"[^\n]*?\[ref=([^\]]+)',text)
                    self.assertIsNotNone(matched, text)
                    self.assertFalse((await client.call_tool('browser_click', {'target':matched[1]})).is_error)
                    stall.poll(path,journal)
                    # A person typing one key at a time: every press changes the focused box.
                    for key in 'Synthetic Applicant':
                        response = await client.call_tool('browser_press_key', {'key':'Space' if key == ' ' else key})
                        self.assertFalse(response.is_error)
                        self.assertIsNone(stall.poll(path,journal))
            asyncio.run(run())
            self.assertFalse(json.loads(path.read_text()).get('model_loop'))
            state = json.loads(path.read_text())
            self.assertEqual(state['stall']['value_changes']['browser_press_key'], len('Synthetic Applicant'))
            self.assertNotIn('Synthetic', journal.read_text())

    def test_cross_origin_frame_tracks_keyboard_and_coordinate_input_without_refs(self):
        fixture = Fixture()
        self.addCleanup(fixture.close)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path, journal = root / "control.json", root / "progress.jsonl"
            journal.touch()
            control.update(path, model="haiku", generation=1, stall_mode="warn", stall_salt=secrets.token_hex(32))
            with sessions.browser(root, headless=True) as (endpoint, context):
                argv = pwmcp.command("--browser", "chrome", "--cdp-endpoint", endpoint, "--caps", "vision")

                async def script(commands, *, navigate=False):
                    from mcp import ClientSession
                    from mcp.client.stdio import StdioServerParameters, stdio_client

                    params = StdioServerParameters(command=argv[0], args=argv[1:], cwd=tmp,
                        env={**os.environ, "FORMWRIGHT_SESSION_CONTROL": str(path),
                             "FORMWRIGHT_PROGRESS_FILE": str(journal)})
                    async with stdio_client(params) as (reader, writer), ClientSession(reader, writer) as client:
                        await client.initialize()
                        if navigate:
                            url = fixture.url().replace('/?', '/embedded-typing?')
                            await client.call_tool("browser_navigate", {"url": url})
                            return
                        for args in commands:
                            response = await client.call_tool("browser_mouse_click_xy", args)
                            self.assertFalse(response.is_error, self.text(response))
                        for key in "Ab":
                            response = await client.call_tool("browser_press_key", {"key": key})
                            self.assertFalse(response.is_error, self.text(response))
                        stale = {"target": "f999e999999", "element": "Full name", "text": "Unused"}
                        first = await client.call_tool("browser_type", stale)
                        other = await client.call_tool("browser_type", {**stale, "target": "f999e999998"})
                        second = await client.call_tool("browser_type", stale)
                        self.assertTrue(first.is_error and other.is_error and second.is_error)
                        self.assertNotIn("failed with the same error", self.text(first))
                        self.assertNotIn("failed with the same error", self.text(other))
                        self.assertIn("failed with the same error twice.", self.text(second))
                        self.assertIn("key presses changed Full name", self.text(second))
                        self.assertIn("coordinate clicks changed Contact allowed", self.text(second))

                with concurrent.futures.ThreadPoolExecutor(1) as pool:
                    pool.submit(asyncio.run, script([], navigate=True)).result()
                    frame = context.pages[0].frame_locator("iframe")
                    self.assertNotIn("textbox", frame.locator("body").aria_snapshot())
                    checkbox = frame.locator('input[type="checkbox"]')
                    name = frame.locator('input[name="name"]')
                    coordinates = []
                    # Toggle the checkbox, then focus the text box using the MCP coordinate tool.
                    for element in (checkbox, name):
                        box = element.bounding_box()
                        coordinates.append({"x": box["x"] + box["width"] / 2, "y": box["y"] + box["height"] / 2})
                    pool.submit(asyncio.run, script(coordinates)).result()
                    self.assertEqual(name.input_value(), "Ab")
                    self.assertTrue(checkbox.is_checked())
            self.assertIsNone(stall.poll(path, journal))
            changes = json.loads(path.read_text())["stall"]["value_changes"]
            self.assertEqual(changes, {"browser_mouse_click_xy": 1, "browser_press_key": 2})
            self.assertNotIn("Contact allowed", journal.read_text())

    @staticmethod
    def text(response):
        return "\n".join(c.text for c in response.content if c.type == "text")

    def exercise(self, embedded=False):
        fixture = Fixture()
        self.addCleanup(fixture.close)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path, journal = root / "control.json", root / "progress.jsonl"
            journal.touch()
            control.update(path, model="haiku", generation=0, route=None, stall_mode="recover",
                           progress_file=str(journal), stall_salt=secrets.token_hex(32), recovery_model="sonnet")
            calls = []
            with sessions.browser(root, headless=True) as (endpoint, context):
                argv = pwmcp.command("--browser", "chrome", "--cdp-endpoint", endpoint,
                                      "--output-dir", str(root / "mcp"))
                env = {**os.environ, "FORMWRIGHT_SESSION_CONTROL": str(path),
                       "FORMWRIGHT_PROGRESS_FILE": str(journal), "FORMWRIGHT_MCP_TOOLS": "formwright_fill"}

                def build(prompt, model, allowance, settings, hook_env):
                    state = json.loads(path.read_text())
                    control.update(path, model=model, generation=state["generation"] + 1, route=None, model_loop=None)
                    calls.append(model)
                    return [], {**env, **hook_env, 'FORMWRIGHT_SESSION_GENERATION': str(state['generation'] + 1)}

                def drive(command, model, timeout, environment, stream):
                    file = root / stream
                    file.write_text('{}\n')

                    async def script():
                        from mcp import ClientSession
                        from mcp.client.stdio import StdioServerParameters, stdio_client
                        params = StdioServerParameters(command=argv[0], args=argv[1:], cwd=tmp, env=environment)
                        snapshot = ''

                        async def tool(name, args):
                            nonlocal snapshot
                            response = await client.call_tool(name, args)
                            text = '\n'.join(c.text for c in response.content if c.type == 'text')
                            saved = re.search(r'\[Snapshot\]\(([^)]+)\)', text)
                            if saved:
                                text += '\n' + (root / saved[1]).read_text()
                            if '[ref=' in text:
                                snapshot = text
                            return response

                        def ref(pattern):
                            match = re.search(pattern + r'[^\n]*?\[ref=([^\]]+)', snapshot)
                            self.assertIsNotNone(match, snapshot)
                            return match[1]

                        def hook():
                            result = subprocess.run([sys.executable, handoff.__file__], input='{}', text=True, encoding="utf-8",
                                capture_output=True, env=environment, check=True)
                            if result.stdout:
                                output = json.loads(result.stdout)
                                return output.get('continue') is False
                            return False

                        async with stdio_client(params) as (r, w), ClientSession(r, w) as client:
                            await client.initialize()
                            if len(calls) == 1:
                                await tool('browser_navigate', {'url': fixture.url(embedded=embedded)})
                                hook()
                            else:
                                await tool('browser_snapshot', {})
                            if len(calls) == 1:
                                file.write_text(json.dumps({'type': 'assistant', 'message': {'usage': {'input_tokens': 80000}}})+'\n')
                                self.assertTrue(hook())
                                return {'state': None, 'usd': .01}
                            # Use stable targets even when changing categories redraws the buttons.
                            frame = 'iframe >> internal:control=enter-frame >> ' if embedded else ''
                            categories = frame + 'button:has-text("Back to categories")'
                            directories = frame + '[role="option"]:has-text("Directories")'
                            if model == 'haiku':
                                for number, target in enumerate((categories, directories) * 2):
                                    response = await tool('browser_click', {'target': target})
                                    self.assertFalse(response.is_error, self.text(response))
                                    self.assertEqual(hook(), number == 3, journal.read_text())
                                # A request to switch models does not pause browser input.
                                response = await tool('browser_click', {'target': categories})
                                self.assertFalse(response.is_error, self.text(response))
                                return {'state': None, 'usd': .01}
                            # Work proceeds after recovery even when the same cycle happens again.
                            for target in (directories, categories) * 2:
                                response = await tool('browser_click', {'target': target})
                                self.assertFalse(response.is_error, self.text(response))
                                self.assertFalse(hook())
                            # Fresh MCP client, same browser and values, with no site-specific controller knowledge.
                            await tool('browser_click', {'target': ref(r'option "Community"')}); hook()
                            await tool('browser_click', {'target': ref(r'option "Orchid"')}); hook()
                            await tool('browser_click', {'target': ref(r'button "Next"')}); hook()
                            await tool('browser_click', {'target': ref(r'button "Submit"')}); hook()
                            return {'state': 'submitted', 'usd': .02}

                    with concurrent.futures.ThreadPoolExecutor(1) as pool:
                        return pool.submit(asyncio.run, script()).result()

                def route(result, model):
                    return stall.claim_recovery(path, model), ""

                result = sessions.run('Synthetic task', 'haiku', root, 120, .5, 80000, build, drive, route, path)
                self.assertEqual(result['models'], ['haiku', 'haiku', 'sonnet'])
                self.assertEqual(result['state'], 'submitted')
                self.assertTrue(json.loads(path.read_text())["recovery_used"])
                self.assertEqual(len(fixture.sends['manual']), 1)
                self.assertEqual(fixture.sends['manual'][0]['selected'], 'Orchid')
                if embedded:
                    self.assertEqual(context.pages[0].frame_locator('iframe').get_by_role('heading').inner_text(), 'Confirmed')
                else:
                    self.assertEqual(context.pages[0].get_by_role('heading').inner_text(), 'Confirmed')
                evidence = journal.read_text()
                self.assertNotIn('Synthetic Applicant', evidence)
                self.assertNotIn('Orchid', evidence)
                self.assertNotIn('Community', evidence)


if __name__ == '__main__':
    unittest.main()
