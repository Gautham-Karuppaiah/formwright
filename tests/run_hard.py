"""Run hard-page test modules with progress in the jobs band: python tests/run_hard.py tests.test_hard_X ..."""
import os
import sys
import unittest

sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
try:
    from jobstatus import result, status
except ImportError:
    def result(*_a, **_k):
        pass
    def status(_):
        pass


class Band(unittest.TextTestResult):
    def stopTest(self, test):
        super().stopTest(test)
        bad = len(self.failures) + len(self.errors)
        status(f"{self.testsRun}/{self.total} tests, {bad} failing; last {test.id().split('.')[-1][:60]}")


def main(names):
    suite = unittest.defaultTestLoader.loadTestsFromNames(names)
    Band.total = suite.countTestCases()
    status(f"0/{Band.total} tests: opening the first page")
    r = unittest.TextTestRunner(verbosity=2, resultclass=Band).run(suite)
    bad = len(r.failures) + len(r.errors)
    result("completed" if not bad else "partial", f"{r.testsRun - bad}/{r.testsRun} pass, {bad} fail (failures expected)")


if __name__ == "__main__":
    main([n for a in sys.argv[1:] for n in a.split()])
