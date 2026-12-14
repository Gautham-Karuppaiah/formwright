"""Under a job, the status line shows the whole test run (n of total checked, failures), never one test's own detail:
each test's status() still goes to the log, but only this file writes the line the person reads."""
import os
import socket
import sys
import threading
import time

_SOCKET = os.environ.pop("NOTIFY_SOCKET", None)          # child processes write logs, not the status line
_state = {"done": 0, "failed": 0, "total": 0}


def _send(text):
    if not _SOCKET:
        return
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as s:
            s.connect("\0" + _SOCKET[1:] if _SOCKET[0] == "@" else _SOCKET)
            s.sendall(f"STATUS={text[:400]}\nWATCHDOG=1".encode())
    except OSError:
        pass


def _line():
    s = _state
    failed = f", {s['failed']} failed" if s["failed"] else ""
    return f"checking the code: {s['done']}/{s['total']} tests done{failed}"


def _beat():
    while True:                                           # a long single test still shows the run is alive
        time.sleep(15)
        _send(_line())


def pytest_configure(config):
    if not _SOCKET:
        return
    sys.path.insert(0, os.path.expanduser("~/.local/share/jobs"))
    try:
        import jobstatus
        jobstatus._notify = lambda msg: None              # tests' own status() lines stay in the log only
    except ImportError:
        pass
    threading.Thread(target=_beat, daemon=True).start()


def pytest_collection_finish(session):
    _state["total"] = len(session.items)
    _send(_line())


_counted, _failed = set(), set()


def pytest_runtest_logreport(report):
    # a test with subtests sends one report per subtest: each test counts once toward done, and once if any part failed
    if report.when == "call" or (report.when == "setup" and not report.passed):
        _counted.add(report.nodeid)
        if report.failed:
            _failed.add(report.nodeid)
        _state["done"], _state["failed"] = len(_counted), len(_failed)
        _send(_line())


def pytest_sessionfinish(session, exitstatus):
    s = _state
    _send(f"done: {s['done']}/{s['total']} tests checked, {s['failed']} failed")
