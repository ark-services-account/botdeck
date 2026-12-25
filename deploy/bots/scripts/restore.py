"""Steps of a restore, run inside a throwaway container on the home volume.

unpack   read a tar.gz from stdin into .restore-new and check every database in it
swap     move the current home aside and the unpacked one in
undo     put the previous home back
finish   delete the previous home
"""

import os
import shutil
import sqlite3
import sys
import tarfile

ROOT = "/home/bot"
NEW = os.path.join(ROOT, ".restore-new")
PREVIOUS = os.path.join(ROOT, ".restore-previous")
OURS = {".restore-new", ".restore-previous"}


def move(source, target):
    os.makedirs(target, exist_ok=True)
    for name in os.listdir(source):
        if name not in OURS:
            os.rename(os.path.join(source, name), os.path.join(target, name))


def unpack():
    shutil.rmtree(NEW, ignore_errors=True)
    os.makedirs(NEW)
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz") as archive:
        # The bots' own files may link anywhere. Only refuse entries that would land outside.
        for entry in archive:
            parts = entry.name.split("/")
            if entry.name.startswith("/") or ".." in parts:
                raise SystemExit(f"refusing {entry.name}")
            parent = os.path.realpath(os.path.join(NEW, *parts[:-1]))
            if parent != NEW and not parent.startswith(NEW + "/"):
                raise SystemExit(f"refusing {entry.name}")
            archive.extract(entry, NEW, filter="fully_trusted")
    checked = 0
    for directory, _, files in os.walk(NEW):
        for name in files:
            path = os.path.join(directory, name)
            if os.path.islink(path) or not os.path.isfile(path):
                continue
            with open(path, "rb") as file:
                if file.read(16) != b"SQLite format 3\0":
                    continue
            database = sqlite3.connect(path)
            result = database.execute("PRAGMA integrity_check").fetchone()[0]
            database.close()
            if result != "ok":
                raise SystemExit(f"{name} is damaged: {result}")
            checked += 1
    if not os.path.isdir(os.path.join(NEW, ".t3")):
        raise SystemExit("this is not a BotDeck backup: it has no .t3 folder")
    print(f"unpacked, {checked} databases passed their integrity check")


def swap():
    if os.path.exists(PREVIOUS):
        raise SystemExit("an earlier restore did not finish; run `restore.sh --undo` first")
    move(ROOT, PREVIOUS)
    move(NEW, ROOT)
    os.rmdir(NEW)


def undo():
    if not os.path.isdir(PREVIOUS):
        raise SystemExit("there is nothing to undo")
    shutil.rmtree(NEW, ignore_errors=True)
    move(ROOT, NEW)
    move(PREVIOUS, ROOT)
    os.rmdir(PREVIOUS)
    shutil.rmtree(NEW)


def finish():
    shutil.rmtree(PREVIOUS, ignore_errors=True)


{"unpack": unpack, "swap": swap, "undo": undo, "finish": finish}[sys.argv[1]]()
