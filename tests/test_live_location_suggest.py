"""formwright_fill on tests/pages/live_location_suggest.html. Live failure (traced): a plain labelled box whose
suggestions are role-less divs from a server search run half a second after the last key; leaving it while they show
empties it. The search for the whole answer did return places (the first "Chennai, Tamil Nadu, IND"), but the reply
was "NOT DONE Current location [text] (found by its label): typed "Chennai, Tamil Nadu, India"; it showed ... until
the tool left it; the box did not keep the text; tried it as a list; opened its list: no options; ... no option list
appeared; now is empty": the tool left before looking at what the box drew, and then retried on an empty box.
Right outcome: the closest suggestion is taken (the form stores the server's place), the neighbours are filled, and
no ok for an empty box. Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from live_support import LiveCase, Q  # noqa: E402

NAME = Q("Full name", "Asha Raman", None, "Asha Raman")
LOCATION = Q("Current location", "Chennai, Tamil Nadu, India", None, "Chennai, Tamil Nadu, IND")
ORG = Q("Current company", "Northwind Labs", None, "Northwind Labs")


class LiveLocationSuggest(LiveCase):
    FILE = "live_location_suggest.html"
    QUESTIONS = [NAME, LOCATION, ORG]
    SEEDS = (1, 2)

    def test_location_sends_closest_place(self):
        self.assert_sends(LOCATION)

    def test_neighbours_send(self):
        self.assert_sends(NAME)
        self.assert_sends(ORG)


if __name__ == "__main__":
    unittest.main()
