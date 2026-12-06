"""A run's own Chrome profile is deleted when its browser closes; a profile the caller hands in is kept.
Needs a browser: FORMWRIGHT_BROWSER_TESTS=1.
"""
import os
import tempfile
import unittest
from pathlib import Path

from formwright import sessions

BROWSER = os.environ.get("FORMWRIGHT_BROWSER_TESTS") == "1"


@unittest.skipUnless(BROWSER, "needs a browser: FORMWRIGHT_BROWSER_TESTS=1")
class ProfileCleanup(unittest.TestCase):
    def test_a_profile_made_for_the_run_is_deleted_after(self):
        with tempfile.TemporaryDirectory() as tmp:
            with sessions.browser(tmp, headless=True) as (_, context):
                context.new_page().goto("about:blank")
                self.assertTrue((Path(tmp) / "chrome-profile").is_dir())
            self.assertFalse((Path(tmp) / "chrome-profile").exists())

    def test_a_profile_handed_in_is_kept(self):
        with tempfile.TemporaryDirectory() as tmp:
            kept = Path(tmp) / "kept"
            with sessions.browser(Path(tmp) / "run", profile=kept, headless=True) as (_, context):
                context.new_page().goto("about:blank")
            self.assertTrue(kept.is_dir())
            self.assertTrue(any(kept.iterdir()))


if __name__ == "__main__":
    unittest.main()
