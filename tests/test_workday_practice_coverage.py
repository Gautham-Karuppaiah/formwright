import random
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / 'docs/workday/local'
sys.path.insert(0, str(LOCAL))

from practice_coverage import (COVERAGE, GENERATION_CASES, KNOWN_GAPS, assert_outcomes, documented_rows, fresh_seeds,
                               generated_cases)
from made_up import from_seed


def test_every_documented_case_has_a_filler_path():
    assert set(documented_rows()) == COVERAGE.keys()
    source = (LOCAL / 'fill/direct.js').read_text()
    routines = source.split('const ROUTINES = {', 1)[1].split('};', 1)[0]
    names = set(re.findall(r"([\w-]+)'?:\s*(?:fill\w+|async\b)", routines))
    names |= {'addRow'} if 'async function addRow(' in source else set()
    names |= {'pages'} if 'applyFlowReviewPage' in source else set()
    names |= {'account', 'read-only'}
    steps = source.split('const OTHER_STEPS = {', 1)[1].split('};', 1)[0]
    names |= {name for name, marker in {'autofill': 'applyFlowAutoFillPage', 'assessment': 'takeAssessmentPage',
                                        'unknown-page': 'applyFlowUnknownPage'}.items() if marker + ':' in steps}
    assert {routine for _, routine in COVERAGE.values()} <= names | {'unknown'} | KNOWN_GAPS.keys()
    assert 'unknown-field' in KNOWN_GAPS or 'unknown' in names


def test_eight_fresh_seeds_cover_generated_cases(tmp_path):
    seeds = fresh_seeds(random.Random(48151))
    assert len(set(seeds)) == 8
    seen = set()
    for seed in seeds:
        site = from_seed(seed, tmp_path)
        with site.writes:
            seen.update(generated_cases(site))
    assert GENERATION_CASES <= seen


def test_gap_passing_is_an_error():
    for name in KNOWN_GAPS:
        assert not assert_outcomes({name: False})
        assert assert_outcomes({name: True})
    assert assert_outcomes({'normal-check': False})
    assert not assert_outcomes({'normal-check': True})
