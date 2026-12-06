"""A frame the snapshot cannot read (inside a closed shadow root) is named after the snapshot with its place; a frame
the snapshot reads gets no note. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1."""
import asyncio
import os
import tempfile
import unittest
from urllib.parse import quote

from formwright import pwmcp

OPTS = ["--headless", "--isolated", "--browser", "chrome", "--output-dir", "mcp", "--snapshot-boxes"]
PAGE = "data:text/html," + quote(
    "<h1>Check</h1>"
    "<iframe srcdoc=\"<button>Readable inside</button>\" style='width:300px;height:80px'></iframe>"
    "<div id=host style='width:300px;height:70px'></div>"
    "<script>const r = document.getElementById('host').attachShadow({mode: 'closed'});"
    "r.innerHTML = \"<iframe srcdoc='<label><input type=checkbox> Verify you are human</label>' "
    "style='width:300px;height:65px;border:0'></iframe>\";</script>")


async def snapshot(argv, tmp):
    from mcp import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client
    async with stdio_client(StdioServerParameters(command=argv[0], args=argv[1:], cwd=tmp)) as (read, write):
        async with ClientSession(read, write) as client:
            await client.initialize()
            await client.call_tool("browser_navigate", {"url": PAGE})
            res = await client.call_tool("browser_snapshot", {})
            return "\n".join(c.text for c in res.content if c.type == "text")


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class UnreadFrames(unittest.TestCase):
    def test_only_the_unread_frame_is_named(self):
        with tempfile.TemporaryDirectory() as tmp:
            text = asyncio.run(snapshot(pwmcp.command(*OPTS), tmp))
        print(text)
        self.assertIn('Readable inside', text)
        self.assertNotIn('Verify you are human', text, 'the closed frame is unreadable to the snapshot')
        notes = [l for l in text.splitlines() if 'cannot read inside it' in l]
        self.assertEqual(len(notes), 1, notes)
        self.assertRegex(notes[0], r'\[box=\d+,\d+,300,65\]')


if __name__ == '__main__':
    unittest.main()
