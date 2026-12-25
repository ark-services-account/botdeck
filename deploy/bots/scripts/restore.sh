#!/usr/bin/env bash
# Replaces the home volume with a backup. Puts the old one back if the server will not start on it.
# Usage: restore.sh FILE | restore.sh --undo   (--undo: after a restore that was interrupted)
. "$(dirname "$0")/lib.sh"
[ $# -eq 1 ] || fail "usage: restore.sh FILE"
[ -n "$(current_image)" ] || fail "run install.sh first"
lock

# The script goes in as an argument because the backup itself uses stdin.
step() { in_volume -c "$(cat "$DEPLOY_DIR/scripts/restore.py")" "$1"; }

if [ "$1" = --undo ]; then
  compose stop
  step undo </dev/null
  compose up -d
  wait_healthy || fail "BotDeck did not become healthy"
  exit 0
fi

[ -r "$1" ] || fail "cannot read $1"
gzip -t "$1" || fail "$1 is damaged"
say "Unpacking and checking $1"
step unpack < "$1"
say "Swapping it in"
compose stop
step swap </dev/null
compose up -d
if wait_healthy; then
  step finish </dev/null
  say "Restored $1"
else
  compose logs --tail 40 >&2
  compose stop
  step undo </dev/null
  compose up -d
  wait_healthy || fail "the backup did not start, and neither did the previous data"
  fail "the server did not start on that backup, so the previous data is back"
fi
