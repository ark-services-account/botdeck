"""Writes the home directory to stdout as a tar.gz. Safe while the server runs.

Every SQLite database is copied through SQLite's own backup call, so each copy is consistent even
in the middle of a write. Runs inside a throwaway container: python3 - < backup.py
"""

import os
import sqlite3
import stat
import sys
import tarfile
import tempfile

ROOT = "/home/bot"
SKIP = {
    ".cache",
    ".npm/_cacache",
    "home/.cache",
    "home/.npm/_cacache",
    ".t3/server-cache",
    ".t3/server-tmp",
    ".t3/tools/chrome-headless-shell",
    ".restore-new",
    ".restore-previous",
}


def is_database(path):
    try:
        with open(path, "rb") as file:
            return file.read(16) == b"SQLite format 3\0"
    except OSError:
        return False


class Exactly:
    """A file that is being written can shrink. Tar needs the size it was promised."""

    def __init__(self, file, size):
        self.file = file
        self.left = size

    def read(self, count=-1):
        count = self.left if count < 0 else min(count, self.left)
        data = self.file.read(count)
        self.left -= count
        return data + b"\0" * (count - len(data))


def add(archive, path, name):
    try:
        info = archive.gettarinfo(path, name)
        if info is None:  # sockets
            return
        if not info.isreg():
            archive.addfile(info)
            return
        with open(path, "rb") as file:
            archive.addfile(info, Exactly(file, info.size))
    except FileNotFoundError:
        pass  # deleted since it was listed


def add_database(archive, path, name, scratch):
    copy = os.path.join(scratch, "copy.sqlite")
    source = sqlite3.connect(path, timeout=30)
    target = sqlite3.connect(copy)
    try:
        source.backup(target)
        # The copy keeps WAL mode; fold everything into the one file that is archived.
        target.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    finally:
        target.close()
        source.close()
    info = archive.gettarinfo(copy, name)
    original = os.stat(path)
    info.mode, info.mtime = stat.S_IMODE(original.st_mode), original.st_mtime
    with open(copy, "rb") as file:
        archive.addfile(info, file)
    for suffix in ("", "-wal", "-shm"):
        if os.path.exists(copy + suffix):
            os.remove(copy + suffix)
    print(f"database {name}", file=sys.stderr)


def main():
    scratch = tempfile.mkdtemp()
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz", compresslevel=3) as archive:
        for directory, folders, files in os.walk(ROOT):
            relative = os.path.relpath(directory, ROOT)
            prefix = "" if relative == "." else relative + "/"
            folders[:] = sorted(name for name in folders if prefix + name not in SKIP)
            for name in folders:
                add(archive, os.path.join(directory, name), prefix + name)
            databases = {
                name
                for name in files
                if not os.path.islink(os.path.join(directory, name))
                and is_database(os.path.join(directory, name))
            }
            for name in sorted(files):
                path = os.path.join(directory, name)
                if name in databases:
                    add_database(archive, path, prefix + name, scratch)
                    continue
                # A database's side files are already folded into its copy.
                if any(name in (db + "-wal", db + "-shm", db + "-journal") for db in databases):
                    continue
                add(archive, path, prefix + name)
    os.rmdir(scratch)


main()
