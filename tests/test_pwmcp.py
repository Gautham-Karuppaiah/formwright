"""formwright's browser server (formwright/pwmcp) against the Playwright MCP the plain arm runs (npx @playwright/mcp).

The same scripted tool calls go to both; the replies must match once timestamps and ports are blanked. No model.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import functools
import http.server
import json
import os
import re
import tempfile
import threading
import unittest
from pathlib import Path

from formwright import exe, plain, pwmcp

try:                                        # the status band when run as a runjob job
    import sys
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status
except ImportError:
    def status(_):
        pass

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "bench" / "fixtures"
OPTS = ["--headless", "--isolated", "--browser", "chrome", "--output-dir", "mcp"]
DIALOG = "data:text/html,<button onclick=\"alert('Saved')\">Save</button>"


def ref(text, pattern):
    m = re.search(pattern + r".*?\[ref=((?:f\d+)?e\d+)\]", text)
    if not m:
        raise AssertionError(f"no {pattern!r} in:\n{text}")
    return m.group(1)


def script(base):
    """(tool, args or a function of the last snapshot text -> args). Covers every tool the plain arm used."""
    return [
        ("browser_navigate", {"url": f"{base}/everykind.html"}),
        ("browser_snapshot", {}),
        ("browser_find", {"text": "Karthik"}),
        ("browser_find", {"regex": "/check/i"}),
        ("browser_fill_form", lambda s: {"fields": [
            {"target": ref(s, r'textbox "[^"]*"'), "name": "first text box", "type": "textbox", "value": "Ravi"},
            {"target": ref(s, r"checkbox"), "name": "a checkbox", "type": "checkbox", "value": "false"}]}),
        ("browser_click", lambda s: {"target": ref(s, r"radio"), "element": "a radio"}),
        ("browser_type", lambda s: {"target": ref(s, r'textbox "[^"]*"'), "text": "Ravi K", "submit": True}),
        ("browser_press_key", {"key": "Tab"}),
        ("browser_evaluate", {"function": "() => document.querySelector('#t').value"}),
        ("browser_evaluate", lambda s: {"target": ref(s, r"combobox"), "element": "a select",
                                        "function": "(el) => el.tagName"}),
        ("browser_select_option", lambda s: {"target": ref(s, r"combobox"), "values": ["nonexistent option"]}),
        ("browser_hover", lambda s: {"target": ref(s, r"radio")}),
        ("browser_click", {"target": "e999"}),
        ("browser_click", {"target": "#t"}),
        ("browser_click", {"target": "getByRole('checkbox').first()"}),
        ("browser_wait_for", {"time": 0.2}),
        ("browser_wait_for", {"text": "Karthik"}),
        ("browser_console_messages", {"level": "info"}),
        ("browser_file_upload", {"paths": [str(FIXTURES / "frame.html")]}),
        ("browser_navigate", {"url": f"{base}/combo.html"}),
        ("browser_snapshot", {}),
        ("browser_click", lambda s: {"target": ref(s, r"combobox")}),
        ("browser_snapshot", {}),
        ("browser_navigate", {"url": f"{base}/frame.html"}),
        ("browser_snapshot", {}),
        ("browser_navigate", {"url": DIALOG}),
        ("browser_snapshot", {}),
        ("browser_click", lambda s: {"target": ref(s, r'button "Save"')}),
        ("browser_snapshot", {}),
        ("browser_handle_dialog", {"accept": True}),
        ("browser_tabs", {"action": "list"}),
        ("browser_navigate_back", {}),
        ("browser_snapshot", {"depth": 2}),
    ]


def normalize(text, port):
    text = re.sub(r"\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z", "TIME", text)
    text = re.sub(r"\[\s*\d+ms\]", "[Tms]", text)
    # a timeout names the function that called Playwright, which a wrapping layer changes; the rest must match
    text = re.sub(r"^(TimeoutError: )[\w.]+: ", r"\1", text, flags=re.M)
    return text.replace(str(port), "PORT")


async def run_server(argv, base, port, tmp, env=None):
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client
    server = StdioServerParameters(command=argv[0], args=argv[1:], cwd=tmp,
                                   env={**os.environ, "FORMWRIGHT_PAGE_CODE": "1", "FORMWRIGHT_TREE_NOTES": "0", **(env or {})})
    out, snap = [], ""
    async with stdio_client(server) as (read, write):
        async with ClientSession(read, write) as client:
            await client.initialize()
            names = [t.name for t in (await client.list_tools()).tools]
            calls = script(base)
            for i, (tool, args) in enumerate(calls):
                status(f"{argv[1].split('/')[-1]}: call {i + 1}/{len(calls)} {tool}")
                args = args(snap) if callable(args) else args
                res = await client.call_tool(tool, args)
                text = "\n".join(c.text for c in res.content if c.type == "text")
                if "### Snapshot\n```yaml" in text:
                    snap = text
                out.append((tool, bool(res.is_error), normalize(text, port)))
    return names, out


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class SameAsPlaywrightMCP(unittest.TestCase):
    """On plain Playwright's driver the replies are npx MCP's exactly. On Patchright's (what formwright uses) two are
    known to differ, both Patchright's doing: an alert() is gone a call or two after the click that opened it, so
    the next snapshot doesn't report it or handle_dialog finds no dialog; after going back to a page with an iframe, the iframe is empty."""

    @classmethod
    def setUpClass(cls):
        class Files(http.server.SimpleHTTPRequestHandler):
            def do_GET(self):
                # no favicon 404: its console error lands on whichever call is running, differently each time
                if self.path == "/favicon.ico":
                    self.send_response(204)
                    self.end_headers()
                    return
                super().do_GET()

            def log_message(self, *a):
                pass
        handler = functools.partial(Files, directory=str(FIXTURES))
        cls.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.port = cls.httpd.server_address[1]
        cls.base = f"http://127.0.0.1:{cls.port}"
        cls.theirs = cls.serve([exe("npx"), "-y", plain.MCP, *OPTS])

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    @classmethod
    def serve(cls, argv, env=None):
        with tempfile.TemporaryDirectory() as tmp:
            return asyncio.run(run_server(argv, cls.base, cls.port, tmp, env))

    def differing(self, ours):
        # raw Node code and WebMCP calls are never offered (server.js ALWAYS_UNSAFE); every other tool is the stock one
        stock = [n for n in self.theirs[0] if n not in ("browser_run_code_unsafe", "browser_webmcp_call")]
        self.assertEqual(stock, ours[0], "tool list")
        for i, (t, e, x) in enumerate(ours[1]):
            print(f"=== {i} {t} error={e}\n{x}\n")
        return {i: f"--- call {i} {t}\nNPX:\n{x}\nOURS:\n{y}"
                for i, ((t, ex, x), (_, ey, y)) in enumerate(zip(self.theirs[1], ours[1])) if (ex, x) != (ey, y)}

    def test_on_playwright_driver_replies_are_identical(self):
        diffs = self.differing(self.serve(pwmcp.command(*OPTS, driver="playwright")))
        self.assertFalse(diffs, "\n\n".join(diffs.values()))

    def test_on_patchright_driver_only_the_known_differences(self):
        calls = [t for t, _ in script(self.base)]
        # the alert is gone by the snapshot after the click or by handle_dialog, depending on timing
        dialog = calls.index("browser_handle_dialog")
        known = {dialog - 1, dialog, len(calls) - 1}
        diffs = self.differing(self.serve(pwmcp.command(*OPTS)))
        self.assertFalse(set(diffs) - known, "\n\n".join(v for i, v in diffs.items() if i not in known))

    def test_snapshot_notes_only_add(self):
        """With the snapshot notes on, every reply is the official one once the notes are taken out."""
        names = (r"value|range|min|max|step|maxlength|pattern|file|no file chosen|text|required|readonly|haspopup|"
                 r"autocomplete|multiselectable|placeholder|pressed=false|expanded=false|busy|highlighted|current|"
                 r"modal|description|error|browser says|item \d+ of|of \d|rows")
        note = re.compile(rf" \[(?:{names})(?:[=\]][^\]]*\]|\])(?= )")
        calls = [t for t, _ in script(self.base)]
        dialog = calls.index("browser_handle_dialog")
        known = {dialog - 1, dialog, len(calls) - 1}
        ours = self.serve(pwmcp.command(*OPTS), env={"FORMWRIGHT_TREE_NOTES": "1"})
        self.assertTrue(any(note.search(x) for _, _, x in ours[1]), "no notes at all")
        stripped = (ours[0], [(t, e, note.sub("", x)) for t, e, x in ours[1]])
        diffs = self.differing(stripped)
        self.assertFalse(set(diffs) - known, "\n\n".join(v for i, v in diffs.items() if i not in known))


# a page that mirrors what is typed into the value attribute, with the password box lying over the button
COVERED = ("data:text/html,<div style='position:relative'><button>Create Account</button>"
           "<input type=password aria-label=Password oninput=\"this.setAttribute('value',this.value)\" "
           "style='position:absolute;inset:0'></div>")


async def secret_in_failed_click(argv, tmp):
    """Types the secret into a password box, then clicks a covered button until it times out; the error's reply."""
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client
    async with stdio_client(StdioServerParameters(command=argv[0], args=argv[1:], cwd=tmp)) as (read, write):
        async with ClientSession(read, write) as client:
            await client.initialize()
            await client.call_tool("browser_navigate", {"url": COVERED})
            snap = "\n".join(c.text for c in (await client.call_tool("browser_snapshot", {})).content if c.type == "text")
            await client.call_tool("browser_type", {"target": ref(snap, r'textbox "Password"'), "text": "SITE_PASSWORD"})
            res = await client.call_tool("browser_click", {"target": ref(snap, r'button "Create Account"')})
            return bool(res.is_error), "\n".join(c.text for c in res.content if c.type == "text")


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class SecretsStayHidden(unittest.TestCase):
    def test_failed_action_reply_hides_typed_secret(self):
        pw = 'Zq7&"secret<x>'
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "secrets.env").write_text(f"SITE_PASSWORD='{pw}'\n")
            argv = pwmcp.command(*OPTS, "--secrets", "secrets.env", "--timeout-action", "1500")
            err, text = asyncio.run(secret_in_failed_click(argv, tmp))
        print(text)
        self.assertTrue(err, "the covered click should fail")
        for form in (pw, 'Zq7&amp;&quot;secret&lt;x&gt;', 'Zq7&amp;"secret&lt;x&gt;', 'Zq7&\\"secret<x>', 'Zq7'):
            self.assertNotIn(form, text)


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class DynamicSecrets(unittest.TestCase):
    def test_shared_file_refreshes_before_input_and_preserves_old_redaction(self):
        from mcp import ClientSession, StdioServerParameters
        from mcp.client.stdio import stdio_client

        async def run(tmp):
            shared = Path(tmp) / "secrets.json"
            shared.write_text(json.dumps({"secrets": {}}))
            argv = pwmcp.command(*OPTS, "--timeout-action", "800")
            params = StdioServerParameters(command=argv[0], args=argv[1:], cwd=tmp,
                                          env={**os.environ, "FORMWRIGHT_PAGE_CODE": "1",
                                               "FORMWRIGHT_MCP_TOOLS": "formwright_fill",
                                               "FORMWRIGHT_SECRETS_FILE": str(shared)})
            async with stdio_client(params) as (r, w), ClientSession(r, w) as session:
                await session.initialize()
                async def call(name, args):
                    result = await session.call_tool(name, args)
                    return bool(result.is_error), "\n".join(c.text for c in result.content if c.type == "text")
                await call("browser_navigate", {"url": COVERED})
                _, snap = await call("browser_snapshot", {})
                target = ref(snap, r'textbox "Password"')
                pw = 'Dynamic9!with\'"&<secret>'
                shared.write_text(json.dumps({"secrets": {"FIRST_PASSWORD": pw}}))
                error, reply = await call("formwright_fill", {"fields": [
                    {"target": target, "name": "Password", "value": "FIRST_PASSWORD"}]})
                self.assertFalse(error, reply)
                _, check = await call("browser_evaluate", {"function": "() => document.querySelector('input').value === " + json.dumps(pw)})
                self.assertIn("true", check)
                self.assertNotIn(pw, reply)
                # Replacing the file must retain redaction for values already on the page.
                shared.write_text(json.dumps({"secrets": {"SECOND_PASSWORD": "Another8!Value"}}))
                error, reply = await call("browser_click", {"target": ref(snap, r'button "Create Account"')})
                self.assertTrue(error)
                self.assertNotIn(pw, reply)
                self.assertNotIn("Dynamic9", reply)
                self.assertIn("FIRST_PASSWORD", reply)
                # A broken file must stop an input, rather than typing a placeholder literally.
                shared.write_text("{broken-json")
                error, reply = await call("browser_type", {"target": target, "text": "SECOND_PASSWORD"})
                self.assertTrue(error)
                self.assertIn("No browser action", reply)
                shared.write_text(json.dumps({"secrets": {"SECOND_PASSWORD": "Another8!Value"}}))
                _, check = await call("browser_evaluate", {"function": "() => document.querySelector('input').value === " + json.dumps(pw)})
                self.assertIn("true", check)
                # Standard browser input uses the same freshly loaded secret map as the fill tool.
                error, reply = await call("browser_type", {"target": target, "text": "SECOND_PASSWORD"})
                self.assertFalse(error, reply)
                _, check = await call("browser_evaluate", {"function": "() => document.querySelector('input').value === 'Another8!Value'"})
                self.assertIn("true", check)

        with tempfile.TemporaryDirectory() as tmp:
            asyncio.run(run(tmp))


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class OnlyPersonTools(unittest.TestCase):
    def test_no_tool_runs_code_in_the_page(self):
        """No tool whose clicks and events no person could make."""
        async def names(tmp):
            from mcp import ClientSession
            from mcp.client.stdio import StdioServerParameters, stdio_client
            argv = pwmcp.command(*OPTS)
            env = {k: v for k, v in os.environ.items() if k != "FORMWRIGHT_PAGE_CODE"}
            async with stdio_client(StdioServerParameters(command=argv[0], args=argv[1:], cwd=tmp, env=env)) as (r, w):
                async with ClientSession(r, w) as c:
                    await c.initialize()
                    return [t.name for t in (await c.list_tools()).tools]
        with tempfile.TemporaryDirectory() as tmp:
            got = asyncio.run(names(tmp))
        self.assertIn("browser_click", got)
        for name in ("browser_evaluate", "browser_run_code_unsafe", "browser_webmcp_call"):
            self.assertNotIn(name, got)

if __name__ == "__main__":
    unittest.main()
