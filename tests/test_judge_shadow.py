"""The shadow judge's eight ordered rows, using readings only (no browser)."""
import json
import os
import subprocess
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def judge(kind="choice", answer="Bangalore", before=None, after=None, facts=None, page=None):
    args = [kind, answer, before or {"status": "read", "value": ""},
            after or {"status": "read", "value": ""}, facts or {}, page or {}]
    script = r"""
const fs = require('fs'), Module = require('module');
const filename = require.resolve('./formwright/pwmcp/fill');
const m = new Module(filename, module);
m.filename = filename; m.paths = Module._nodeModulePaths(require('path').dirname(filename));
m._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports = { judge };', filename);
console.log(JSON.stringify(m.exports.judge(...JSON.parse(process.argv[1]))));
"""
    run = subprocess.run(["node", "-e", script, json.dumps(args)], cwd=ROOT,
                         capture_output=True, text=True, encoding="utf-8")
    if run.returncode:
        raise AssertionError(run.stderr)
    return json.loads(run.stdout)


class ShadowJudge(unittest.TestCase):
    def check(self, row, verdict, **kwargs):
        out = judge(**kwargs)
        self.assertEqual(out["row"], row)
        self.assertEqual(out["verdict"], verdict)
        if verdict != "yes":
            self.assertTrue(out["reason"])
        return out

    def test_row_1_unread_precedes_identity(self):
        self.check(1, "unknown", after={"status": "unread"}, page={"identity": ["name changed"]})

    def test_row_2_identity_precedes_page_and_answer(self):
        out = self.check(2, "unknown", after={"status": "read", "value": "Bangalore"},
                         page={"identity": ["heading changed"], "blocker": "dialog"})
        self.assertIn("heading changed", out["reason"])

    def test_row_3_page_precedes_answer(self):
        for page in ({"blocker": "dialog"}, {"opened": True}, {"fresh": ["invalid city"]},
                     {"invalid": True}, {"unread": True}):
            with self.subTest(page=page):
                self.check(3, "unknown", after={"status": "read", "value": "Bangalore"}, page=page)

    def test_row_4_comparisons_precede_errors_and_unchanged(self):
        cases = [
            ("text", "Bangalore", {"value": " Bangalore "}, {}),
            ("text", "https://www.example.com/a", {"value": "https://example.com/a"}, {}),
            ("text", "9876543210", {"value": "+91 98765 43210"}, {}),
            ("check", False, {"checked": False}, {}),
            ("group", ["Female"], {"selected": [{"text": "Female"}]}, {}),
            ("select", "+91", {"selected": [{"text": "India (+91)"}]}, {}),
            ("listbox", "India", {"selected": [{"text": "India"}]}, {}),
            ("choice", "India", {"query": "India"}, {"typed": "Ind"}),
            ("choice", "Asia › India", {"display": "Asia › India"}, {}),
            ("date", "2024-02-01", {"value": "2024-02-01"}, {}),
            ("datepart", "02", {"value": "2"}, {}),
            ("slider", "42", {"value": "42%"}, {}),
            ("file", ["/tmp/a.pdf", "/tmp/b.pdf"], {"value": "a.pdf, b.pdf"}, {}),
            ("text", "placeholder", {"value": "actual"}, {"secret": {"expected": "actual"}}),
        ]
        for kind, answer, reading, facts in cases:
            reading = {"status": "read", **reading}
            with self.subTest(kind=kind, answer=answer):
                self.check(4, "yes", kind=kind, answer=answer, before=reading, after=reading,
                           facts={**facts, "errors": ["earlier click failed"]})

    def test_row_5_only_typed_query(self):
        self.check(5, "unknown", after={"status": "read", "query": "Bangalore"},
                   facts={"typed": "Bangalore", "landed": True})

    def test_row_6_landed_but_unchanged(self):
        self.check(6, "unknown", facts={"landed": True, "picks": [{"name": "Bangalore", "path": []}]})

    def test_row_7_unchanged_without_landing(self):
        self.check(7, "no")

    def test_row_8_changed_to_something_else(self):
        for kind, reading, facts in (
            ("text", {"value": "Bangalore wrong"}, {}),
            ("choice", {"value": "Elsewhere"}, {}),
            ("choice", {"records": ["Bangalore"]}, {}),
            ("choice", {"query": "Other"}, {"typed": "Other"}),
            ("text", {"value": "wrong"}, {"secret": {"expected": "actual"}}),
        ):
            with self.subTest(kind=kind, reading=reading):
                self.check(8, "no", kind=kind, after={"status": "read", **reading}, facts=facts)


if __name__ == "__main__":
    unittest.main()
