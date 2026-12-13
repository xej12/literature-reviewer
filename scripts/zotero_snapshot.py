"""Read isolated copies without taking SQLite locks on Zotero's live library."""
from contextlib import contextmanager
import hashlib
from pathlib import Path
import shutil
import sqlite3
import tempfile
import threading


BUSY_MESSAGE = "Zotero 数据库正在变化或维护，暂未取得可验证的副本，请稍后刷新文献库。"

# A verified copy is reused while the live database signature is unchanged, so
# idle polling and the several connects inside one request do not re-copy the
# whole library. Any change to db/wal/journal mtime or size forces re-verification.
_cache_lock = threading.Lock()
_cache: dict = {"sig": None, "path": None, "dir": None}


def _signature(paths):
    result = []
    for path in paths:
        try:
            stat = path.stat()
            result.append((stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns))
        except FileNotFoundError:
            result.append(None)
    return result


def _digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").digest()


def _copy_stable(source, target):
    # Never copy SHM: SQLite creates private coordination files for our copy.
    paths = [source, Path(str(source) + "-wal"), Path(str(source) + "-journal")]
    before = _signature(paths)
    if before[0] is None or (before[2] and before[2][1]):
        raise RuntimeError(BUSY_MESSAGE)
    digests = []
    for index, original in enumerate(paths[:2]):
        if before[index] is None:
            continue
        destination = target if index == 0 else Path(str(target) + "-wal")
        digest = hashlib.sha256()
        with original.open("rb") as reader, destination.open("wb") as writer:
            while block := reader.read(1024 * 1024):
                digest.update(block)
                writer.write(block)
        digests.append((original, digest.digest()))
    # Detect checkpoints, replacement, WAL appends and in-place updates during
    # copying. Retry rather than serve a partial or unverifiable library.
    if any(_digest(original) != digest for original, digest in digests) or _signature(paths) != before:
        raise RuntimeError(BUSY_MESSAGE)


def _open_verified(path):
    conn = sqlite3.connect(path, timeout=0.5)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only=ON")
    return conn


@contextmanager
def connect_snapshot(source):
    """Include committed WAL content, validate, query only, then keep or remove.

    A filesystem copy is not SQLite's transactional backup API. Reject detected
    concurrent changes and invalid copies; never bypass locks on the live DB.
    While the live signature is unchanged the verified copy is reused (opened
    read-only-query) instead of re-copying; a changed signature re-verifies.
    """
    source = Path(source)
    paths = [source, Path(str(source) + "-wal"), Path(str(source) + "-journal")]
    sig = _signature(paths)
    with _cache_lock:
        cached = _cache["path"]
        if cached is not None and _cache["sig"] == sig and cached.exists():
            conn = _open_verified(cached)
            try:
                yield conn
            finally:
                conn.close()
            return
        if _cache["dir"] is not None:
            shutil.rmtree(_cache["dir"], ignore_errors=True)
            _cache.update(sig=None, path=None, dir=None)
        directory = Path(tempfile.mkdtemp(prefix="literature-zotero-"))
        conn = None
        for attempt in range(3):
            # Each retry has its own directory, avoiding leftover recovered WAL.
            folder = directory / str(attempt)
            folder.mkdir()
            target = folder / "library.sqlite"
            try:
                _copy_stable(source, target)
                # Writable *temporary* copy permits normal SQLite WAL recovery.
                conn = sqlite3.connect(target, timeout=0.5)
                conn.row_factory = sqlite3.Row
                if [row[0] for row in conn.execute("PRAGMA quick_check")] != ["ok"]:
                    raise RuntimeError(BUSY_MESSAGE)
                conn.execute("PRAGMA query_only=ON")
                break
            except (OSError, sqlite3.DatabaseError, RuntimeError):
                if conn is not None:
                    conn.close()
                    conn = None
                if attempt == 2:
                    shutil.rmtree(directory, ignore_errors=True)
                    raise RuntimeError(BUSY_MESSAGE) from None
        _cache.update(sig=sig, path=target, dir=directory)
    try:
        yield conn
    finally:
        conn.close()
