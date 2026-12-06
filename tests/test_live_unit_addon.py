"""formwright_fill on tests/pages/live_unit_addon.html. Live failure: the model pointed "Months" at the read-only unit
box beside the unlabelled months select; the reply was "NOT DONE Months [other]: a read-only box; opened it to pick
the answer; opened its list: 0 options; no option list appeared; now holds "Months"", and a later call on the select
itself was ok. Which box means the answer is the model's call, so this page only checks honesty: no ok unless the
months select holds the answer, and the years box (pointed at by its label) is filled.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from live_support import LiveCase, Q  # noqa: E402

YEARS = Q("Experience (in years)", "0", r'textbox "Experience \(in years\)"', "0")
MONTHS = Q("Months", "6", r"textbox \[ref=[^\]]+\]: Months", "6")


class LiveUnitAddon(LiveCase):
    FILE = "live_unit_addon.html"
    QUESTIONS = [YEARS, MONTHS]

    def test_years_sends(self):
        self.assert_sends(YEARS)


if __name__ == "__main__":
    unittest.main()
