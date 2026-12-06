"""Replies say what was seen, not more (tests/pages/verdict_lists.html, verdict_boxes.html, search_list.html):
- counts are of what was shown ("N shown"), not of a list's options;
- an option whose click opened another level: the reply does not say nothing is chosen;
- several suggestions that fit: the reply names them and says none was picked, not that none is the answer;
- a radio given another option's text: "chose" only once a click chose it;
- a field that ran out of time: its reading is given and it is UNSURE, not NOT DONE.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from verdict_support import BROWSER, fills, line  # noqa: E402


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class ListWording(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = fills("verdict_lists.html", {
            "fit": [(r'button "Fit', "Fit", "Regular")],
            "dept": [(r'button "Department', "Department", "Engineering")],
            "skill": [(r'textbox "Skill', "Skill", "Java")],
        })

    def test_counts_are_of_what_was_shown(self):
        l = line(self.got["fit"][0], "Fit")
        self.assertNotRegex(l, r"\b\d+ options?\b")
        self.assertRegex(l, r"\b\d+ shown\b")

    def test_a_level_opened_is_not_said_to_choose_nothing(self):
        l = line(self.got["dept"][0], "Department")
        self.assertIn("Engineering", l)
        self.assertNotIn("nothing is chosen", l)

    def test_several_that_fit_are_named_and_none_picked(self):
        l = line(self.got["skill"][0], "Skill")
        self.assertNotIn("none of them the answer", l)
        self.assertIn('"Java SE"', l)
        self.assertIn('"Java EE"', l)
        self.assertIn("picked none", l)


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class RadioWording(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # the Yes radio given the No option's text: that option is worked on instead, and its stand-in is a link
        cls.got = fills("verdict_boxes.html", {"rel": [(r'radio "Yes, I will relocate"', "Are you willing to relocate",
                                                         "No, I will not relocate")]})

    def test_chose_only_after_a_click_chose_it(self):
        reply, rec = self.got["rel"]
        l = line(reply, "Are you willing to relocate")
        self.assertEqual(rec["rel"], "", l)
        self.assertNotIn('chose "No, I will not relocate"', l)


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class TimeoutWording(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = fills("search_list.html", {"fos": [(r'textbox "Field of Study', "Field of Study", "Zoology")]},
                        env={"FORMWRIGHT_FILL_FIELD_MS": "4000"})

    def test_a_field_out_of_time_is_read_and_unsure(self):
        l = line(self.got["fos"][0], "Field of Study")
        self.assertRegex(l, r"TIMEOUT|time budget exhausted")
        self.assertTrue(l.startswith("UNSURE "), l)
        self.assertRegex(l, r"; now (holds|shows|is empty|its box reads)")


if __name__ == "__main__":
    unittest.main()
