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
    return json.loads(subprocess.run(["node", "-e", js], capture_output=True, text=True, encoding="utf-8", check=True).stdout)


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


PAGE = os.path.join(os.path.dirname(FILL), "page.js")


def text(fn, *args):
    """One of page.js's text helpers, as the tool runs it on its side."""
    js = (f"const {{defs, SEL}} = require({json.dumps(PAGE)}); const D = defs(SEL);"
          f"console.log(JSON.stringify(D[{json.dumps(fn)}](...{json.dumps(list(args))})))")
    return json.loads(subprocess.run(["node", "-e", js], capture_output=True, text=True, encoding="utf-8", check=True).stdout)


class SameText(unittest.TestCase):
    """Text is the same when a person reads it as the same: any case, any accent, letters a language writes two
    ways, curly or straight quotes; marks drawn around it (a caret, a required "*") are not part of it."""
    PAIRS = [("Tamil Nadu", "Tamil Nādu"), ("Lodz", "Łódź"), ("Kobenhavn", "København"), ("Strasse", "Straße"),
             ("I'm not sure", "I’m not sure")]

    def test_spellings_a_person_reads_as_the_same_pick_the_option(self):
        for want, shown in self.PAIRS:
            with self.subTest(want=want):
                m = match(want, ["Elsewhere", shown])
                self.assertEqual((m["pick"], m.get("exact")), (shown, True), m)

    def test_spellings_a_person_reads_as_the_same_are_the_same(self):
        for want, shown in self.PAIRS:
            with self.subTest(want=want):
                self.assertTrue(text("same", want, shown))

    def test_a_dropdown_caret_is_not_part_of_the_text(self):
        self.assertTrue(text("same", "India ▾", "India"))

    def test_an_option_shown_with_a_caret_is_the_answer_itself(self):
        m = match("India", ["Indonesia", "India ▾"])
        self.assertEqual((m["pick"], m.get("exact")), ("India ▾", True), m)

    def test_a_required_mark_is_not_part_of_the_text(self):
        self.assertTrue(text("same", "Country *", "Country"))


class WholeWords(unittest.TestCase):
    """Holding an answer as whole words means its words, in order, each a whole word of the text, whatever letters
    the words are written in."""

    def test_part_of_a_word_with_a_letter_outside_ascii_is_not_a_whole_word(self):
        self.assertFalse(text("holds", "Zürich", "rich"))
        self.assertFalse(text("holds", "Malé", "Mal"))

    def test_an_option_holding_the_answer_inside_a_word_is_not_picked(self):
        self.assertIsNone(match("rich", ["Zürich", "Geneva"])["pick"])
        self.assertIsNone(match("Mal", ["Malé", "Colombo"])["pick"])

    def test_whole_words_with_accents_are_held(self):
        self.assertTrue(text("holds", "Chennai, Tamil Nādu", "Tamil Nadu"))

    def test_an_answer_that_starts_with_an_option_inside_a_word_picks_it_only_as_closest(self):
        m = match("Indiana", ["India", "China"])
        self.assertEqual((m["pick"], m.get("exact")), ("India", False), m)

    def test_an_answer_starting_with_an_option_as_whole_words_picks_it_as_closest(self):
        m = match("Bangalore Karnataka", ["Bangalore", "Chennai"])
        self.assertEqual((m["pick"], m.get("exact")), ("Bangalore", False), m)


class Paths(unittest.TestCase):
    """A path through a list is written with "›" or ">" between its steps; each step is compared as text."""

    def test_both_separators_split_a_path(self):
        self.assertEqual(text("steps", "Referral > Employee Referral"), ["Referral", "Employee Referral"])
        self.assertEqual(text("steps", "Referral › Employee Referral"), ["Referral", "Employee Referral"])

    def test_a_mark_after_an_item_is_no_step(self):
        self.assertEqual(text("steps", "Job Board ›"), ["Job Board"])


class SpellingTies(unittest.TestCase):
    """Options that fit equally and read as the same text are told apart by their spelling against the answer's (accents,
    then case and other marks); options that differ as text are not, and fitting several still picks none."""

    def test_the_option_spelt_as_the_answer_wins_a_tie_with_one_spelt_otherwise(self):
        m = match("Chennai, Tamil Nadu, India", ["Chennai, Tamil Nādu, IND", "Chennai, Tamil Nadu, IND"])
        self.assertEqual((m["pick"], m.get("exact")), ("Chennai, Tamil Nadu, IND", False), m)
        m = match("Tamil Nadu", ["Tamil Nādu", "Tamil Nadu"])
        self.assertEqual((m["pick"], m.get("exact")), ("Tamil Nadu", True), m)

    def test_options_differing_as_text_are_no_tie_to_break(self):
        m = match("Indian", ["India", "British Indian Ocean Territory"])
        self.assertIsNone(m["pick"], m)

    def test_options_spelt_alike_at_every_level_stay_tied(self):
        m = match("Chennai", ["Chennai office", "Chennai office "])
        self.assertIsNone(m["pick"], m)
