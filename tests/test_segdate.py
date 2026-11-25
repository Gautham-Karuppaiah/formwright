"""formwright_fill on a month/year date drawn as two spin boxes under one shown layer (tests/pages/segdate.html): the
widget keeps its own cursor, puts it back on month when the focus enters the group, moves it only on a press on the
shown layer, and throws away a value written without keys. Graded on what the page would send (#sent) and on the
reply's words: an "ok" for a part the page doesn't hold is the failure this guards against.

The tool presses where each part is drawn and types keys; a value written into the box without keys is thrown away by
the page, which is what these tests fail on. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import asyncio
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from probe_tree_gaps import serve  # noqa: E402
from test_fill import session  # noqa: E402
from test_tree_notes import ref  # noqa: E402

try:
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    from jobstatus import status
except ImportError:
    def status(_):
        pass

SENT = {"function": "() => document.getElementById('sent').textContent"}


def both(month, year):
    return ("formwright_fill", lambda s: {"fields": [
        {"target": ref(s, "spinbutton", "Month"), "name": "Month", "value": month},
        {"target": ref(s, "spinbutton", "Year"), "name": "Year", "value": year}]})


def result(text):
    return text.split("### Result", 1)[1].strip().splitlines()


@unittest.skipUnless(os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1", "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class SegmentedDate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        status("segmented date")
        srv = serve()
        url = f"http://127.0.0.1:{srv.server_port}/segdate.html"
        with tempfile.TemporaryDirectory() as tmp:
            cls.out = asyncio.run(session([
                ("browser_navigate", {"url": url}),
                ("browser_snapshot", {}),
                both("06", "2024"),                     # 2: an empty date
                ("browser_evaluate", SENT),             # 3
                ("browser_snapshot", {}),
                both("11", "2019"),                     # 5: over a date already there
                ("browser_evaluate", SENT),             # 6
                ("browser_snapshot", {}),
                ("formwright_fill", lambda s: {"fields": [   # 8: year before month
                    {"target": ref(s, "spinbutton", "Year"), "name": "Year", "value": "2021"},
                    {"target": ref(s, "spinbutton", "Month"), "name": "Month", "value": "3"}]}),
                ("browser_evaluate", SENT),             # 9
            ], tmp))
        srv.shutdown()

    def check(self, reply, sent, want):
        page = result(self.out[sent])[0].strip('"')
        lines = [l for l in result(self.out[reply]) if re.match(r"(ok|NOT DONE|UNSURE) ", l)]
        self.assertEqual(page, want, "the page holds another date\n" + "\n".join(lines))
        self.assertTrue(lines and all(l.startswith("ok ") for l in lines), "the reply doesn't say ok\n" + "\n".join(lines))

    def test_empty_date(self):
        self.check(2, 3, "06/2024")

    def test_over_a_date_already_there(self):
        self.check(5, 6, "11/2019")

    def test_year_before_month(self):
        self.check(8, 9, "03/2021")


if __name__ == "__main__":
    unittest.main()
