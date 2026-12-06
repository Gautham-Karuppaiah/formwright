"""Real-clock quiet waits: no fixed delay, replies and smooth scrolls awaited, unanswered requests and page timers
never hold it open. A field waits for its own result in the fill loop, not here."""
import importlib
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def run_cases():
    driver = Path(importlib.import_module('patchright').__file__).parent / 'driver'
    out = subprocess.run([str(driver / 'node'), str(ROOT / 'tests/workday_settle_check.js'), str(driver / 'package')],
                         capture_output=True, text=True, timeout=120, check=True).stdout
    return {row['name']: row for row in map(json.loads, out.splitlines())}


def test_real_clock_settle():
    cases = run_cases()
    assert cases['idle']['settled'] and cases['idle']['ms'] < 400
    assert cases['timer']['settled'] and cases['timer']['ms'] < 800
    assert cases['slow-request']['value'] == 'reply' and cases['slow-request']['ms'] < 1000
    assert cases['hung-request']['settled'] and cases['hung-request']['ms'] < 10000
    assert cases['hung-request']['stale'] and cases['hung-request']['stale'][0].endswith('/hang')
    assert cases['after-hung']['settled'] and cases['after-hung']['ms'] < 600
    assert cases['long-timer']['settled'] and cases['long-timer']['ms'] < 400
    assert cases['smooth-scroll']['settled'] and cases['smooth-scroll']['value'] == 'new'
