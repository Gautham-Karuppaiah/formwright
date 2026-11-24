"""The fill tool's option matcher (fill.js match): an answer picks an option only when exactly one fits; several that
fit, in any way, pick none and are listed for the model. No browser.

    .venv/bin/python -m unittest tests.test_match -v
"""
import json
import os
import subprocess
import unittest

FILL = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "formwright", "pwmcp", "fill.js")


def match(want, options):
    js = f"const {{match}} = require({json.dumps(FILL)}); console.log(JSON.stringify(match({json.dumps(want)}, {json.dumps(options)})))"
    return json.loads(subprocess.run(["node", "-e", js], capture_output=True, text=True, check=True).stdout)


class Match(unittest.TestCase):
    def test_exact_text_wins(self):
        self.assertEqual(match("India", ["British Indian Ocean Territory", "India"])["pick"], "India")

    def test_one_option_holding_the_answer_is_picked(self):
        self.assertEqual(match("Chennai", ["Mumbai", "Chennai, Tamil Nadu"])["pick"], "Chennai, Tamil Nadu")

    def test_answer_starting_with_an_option_is_picked_when_alone(self):
        self.assertEqual(match("Indian", ["China", "India"])["pick"], "India")

    def test_one_holds_the_answer_another_starts_it_picks_none(self):
        m = match("Indian", ["India", "British Indian Ocean Territory"])
        self.assertIsNone(m["pick"])
        self.assertEqual(sorted(m["close"]), ["British Indian Ocean Territory", "India"])

    def test_two_options_holding_the_answer_pick_none(self):
        self.assertIsNone(match("Engineering", ["Engineering - Software", "Engineering - Civil"])["pick"])
