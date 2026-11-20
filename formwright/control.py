"""Locked, atomic updates shared by controller subprocesses."""
import contextlib
import json
import os
from pathlib import Path
import tempfile


@contextlib.contextmanager
def locked(path):
    path = Path(path)
    with path.with_suffix(".lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            if lock.tell() == 0:
                lock.write(b"\0"); lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if os.name == "nt":
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def change(path, transform):
    path = Path(path)
    with locked(path):
        state = json.loads(path.read_text()) if path.exists() else {}
        result = transform(state)
        fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=".control-")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as out:
                json.dump(state, out)
            os.replace(temporary, path)
        finally:
            Path(temporary).unlink(missing_ok=True)
    return result


def update(path, **values):
    def apply(state):
        state.update(values)
        return state
    return change(path, apply)
