"""A crashed tab costs that tab, never the run's browser.

The browser server replaces a crashed tab by closing it and then opening a new one; with the crashed tab the only
window, a browser that quits on its last window closing is gone before the new tab opens, and every later call of
the run is refused. Real MCP server on the caller-owned browser, as live runs use it; no models.
"""
import asyncio
import concurrent.futures
import contextlib
import http.server
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
import urllib.request

from formwright import pwmcp, sessions

PAGE = b"<!doctype html><title>Crash fixture</title><label>Name <input name=name></label>"
WINDOW = ["--ozone-platform=wayland", "--wayland-app-id=formwright", "--class=formwright"]


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs FORMWRIGHT_BROWSER_TESTS=1")
class TabCrash(unittest.TestCase):
    def setUp(self):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(PAGE)

            def log_message(self, *a):
                pass
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        self.addCleanup(srv.server_close)
        self.url = f"http://127.0.0.1:{srv.server_port}/"

    def exercise(self, headless, twice=False):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with sessions.browser(root, headless=headless, args=[] if headless else WINDOW) as (endpoint, context):
                async def client_calls(calls):
                    from mcp import ClientSession
                    from mcp.client.stdio import StdioServerParameters, stdio_client
                    argv = pwmcp.command("--browser", "chrome", "--cdp-endpoint", endpoint, "--output-dir", str(root / "mcp"))
                    params = StdioServerParameters(command=argv[0], args=argv[1:], cwd=tmp,
                                                    env={**os.environ, "FORMWRIGHT_CRASH_FILE": str(root / "browser-crashes.jsonl")})
                    replies = []
                    async with stdio_client(params) as (r, w), ClientSession(r, w) as client:
                        await client.initialize()
                        for name, values in calls:
                            if name == "crash":
                                await asyncio.to_thread(values)
                                continue
                            response = await client.call_tool(name, values)
                            replies.append((response.is_error, "\n".join(c.text for c in response.content if c.type == "text")))
                    return replies

                def crash():
                    # the page process dies as a renderer fault would kill it; the call itself never gets a reply
                    import json, websockets.sync.client as ws
                    tabs = json.loads(urllib.request.urlopen(endpoint + "/json/list", timeout=5).read())
                    page = next(t for t in tabs if t["type"] == "page" and t["url"].startswith(self.url))
                    with ws.connect(page["webSocketDebuggerUrl"], open_timeout=5, max_size=None) as c:
                        c.send(json.dumps({"id": 1, "method": "Page.crash"}))
                        with contextlib.suppress(Exception):
                            c.recv(timeout=3)

                log = root / "browser-crashes.jsonl"

                def crash_and_wait(n):
                    # a crash reaches the browser server only once the system has dealt with the dead process (a
                    # crash-dump handler can take a minute or more)
                    def go():
                        crash()
                        deadline = time.time() + 150
                        while time.time() < deadline and (not log.exists() or len(log.read_text().splitlines()) < n):
                            time.sleep(1)
                    return go
                calls = [("browser_navigate", {"url": self.url}), ("crash", crash_and_wait(1)), ("browser_snapshot", {}),
                         ("browser_navigate", {"url": self.url})]
                if twice:
                    calls = [("browser_navigate", {"url": self.url}), ("crash", crash_and_wait(1)), ("browser_snapshot", {}),
                             ("browser_navigate", {"url": self.url}), ("crash", crash_and_wait(2)),
                             ("browser_navigate", {"url": self.url})]
                with concurrent.futures.ThreadPoolExecutor(1) as pool:
                    replies = pool.submit(asyncio.run, client_calls(calls)).result(timeout=420)
                if twice:
                    self.assertEqual(len(log.read_text().splitlines()), 2, replies)
                    self.assertIn("crashed twice", replies[-1][1], replies)
                    self.assertNotIn("Crash fixture", replies[-1][1])
                    return
                first, after_crash, again = replies
                self.assertFalse(first[0], first[1])
                self.assertFalse(after_crash[0], after_crash[1])
                self.assertIn("Page crashed", after_crash[1])
                self.assertFalse(again[0], again[1])
                self.assertIn("Crash fixture", again[1])
                urllib.request.urlopen(endpoint + "/json/version", timeout=5).read()

    def test_headed_browser_outlives_its_only_tab_crashing(self):
        self.exercise(headless=False)

    def test_headless_browser_outlives_its_only_tab_crashing(self):
        self.exercise(headless=True)

    def test_a_second_crash_ends_browser_use_and_both_are_recorded(self):
        self.exercise(headless=True, twice=True)


if __name__ == "__main__":
    unittest.main()
