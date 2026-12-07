"""formwright_fill on a tool call that reaches its limit (tests/pages/search_list.html with a 4 s tool-call limit): the reply
still says what the tool tried before it stopped, so the model does not start from nothing.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from probe_kind_mismatch import target  # noqa: E402
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class TimeoutFacts(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/search_list.html"
        calls = [("browser_navigate", {"url": url}), ("browser_snapshot", {}),
                 ("formwright_fill", lambda s: {"fields": [{"target": target(s, r'textbox "Field of Study'),
                                                            "name": "Field of Study", "value": "Zoology"}]})]
        try:
            with tempfile.TemporaryDirectory() as tmp:
                cls.out = asyncio.run(session(calls, tmp, env={"TOOL_LIMIT_MS": "4000"}))
        finally:
            srv.shutdown()
        cls.line = next((l for l in cls.out[-1].splitlines() if l.startswith("NOT DONE Field of Study")), cls.out[-1])
        print(cls.line, file=sys.stderr)

    def test_a_tool_call_limit_says_what_it_tried(self):
        self.assertRegex(self.line, r"per-call time limit|Time ran out")
        self.assertRegex(self.line, r"before that it .*typed")


if __name__ == "__main__":
    unittest.main()
