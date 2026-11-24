"""The relay (formwright/mcp_relay.py): later sessions of a run use the refs and frames of the earlier ones.

A page whose form sits in a cross-origin frame, reached after a page with more frames, so the frame numbers of the
first connection differ from those a new connection would give. Session one takes the refs; session two, a new client
of the same relay, must see the same refs and frame content and act through them. No model.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import http.server
import os
import re
import tempfile
import threading
import unittest
from pathlib import Path

from formwright import plain, pwmcp
from formwright.mcp_relay import relay


class Pages(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        port = self.server.server_address[1]
        if self.path.startswith("/three"):
            body = "".join(f'<iframe src="http://localhost:{port}/inner"></iframe>' for _ in range(3))
        elif self.path.startswith("/inner"):
            body = '<label>Month <input value="12"></label> <button onclick="document.title=\'pressed\'">Next</button>'
        else:
            body = f'<button>Main button</button><iframe src="http://localhost:{port}/inner"></iframe>'
        self.send_response(200)
        self.send_header("content-type", "text/html")
        self.end_headers()
        self.wfile.write(body.encode())


def refs(text):
    return {m[1]: m[2] for m in re.finditer(r'(button "[^"]+"|textbox "[^"]+")[^\n]*\[ref=((?:f\d+)?e\d+)\]', text)}


async def session(url, calls):
    """One client session; calls: (tool, args or a function of the last snapshot's refs). Replies' texts and errors."""
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client
    out, seen = [], {}
    async with streamable_http_client(url) as (r, w, *_):
        async with ClientSession(r, w) as client:
            await client.initialize()
            for tool, args in calls:
                res = await client.call_tool(tool, args(seen) if callable(args) else args)
                text = "\n".join(c.text for c in res.content if c.type == "text")
                if "[ref=" in text:
                    seen = refs(text)
                out.append((tool, bool(res.is_error) or "### Error" in text, text, dict(seen)))
    return out


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser")
class RefsAcrossSessions(unittest.TestCase):
    def test_second_session_acts_on_first_sessions_refs(self):
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.shutdown)
        base = f"http://127.0.0.1:{httpd.server_address[1]}/"
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            chrome, cdp = plain._chrome(tmp)
            try:
                argv = pwmcp.command("--browser", "chrome", "--cdp-endpoint", cdp, "--output-dir", str(tmp / "mcp"))
                with relay({"command": argv[0], "args": argv[1:], "env": {"FORMWRIGHT_MCP_TOOLS": "formwright_fill"}},
                           tmp, tmp / "relay.log") as entry:
                    first = asyncio.run(session(entry["url"], [
                        ("browser_navigate", {"url": base + "three"}),
                        ("browser_navigate", {"url": base}),
                        ("browser_snapshot", {})]))
                    before = first[-1][3]
                    self.assertEqual(set(before), {'button "Main button"', 'textbox "Month"', 'button "Next"'})
                    second = asyncio.run(session(entry["url"], [
                        ("browser_snapshot", {}),
                        ("browser_click", {"target": before['button "Main button"'], "element": "main"}),
                        ("browser_click", {"target": before['button "Next"'], "element": "frame button"}),
                        ("browser_type", {"target": before['textbox "Month"'], "text": "01", "element": "frame box"})]))
                    self.assertEqual(second[0][3], before, "the same elements, the same refs, frame content included")
                    for tool, failed, text, _ in second[1:]:
                        self.assertFalse(failed, f"{tool}: {text[:300]}")
            finally:
                plain._kill_tree(chrome)


if __name__ == "__main__":
    unittest.main()
