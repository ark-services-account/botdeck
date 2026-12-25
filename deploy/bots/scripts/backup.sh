#!/usr/bin/env bash
# Saves the whole home volume to one file. The server keeps running.
# Usage: backup.sh [FILE]   Set BOTDECK_KEEP_BACKUPS to change how many are kept (7).
. "$(dirname "$0")/lib.sh"
umask 077
[ -n "$(current_image)" ] || fail "BotDeck is not installed here"
docker volume inspect "$VOLUME" >/dev/null 2>&1 || fail "there is no volume $VOLUME"
lock

mkdir -p "$BACKUP_DIR"
file="${1:-$BACKUP_DIR/botdeck-$(date -u +%Y%m%dT%H%M%SZ).tar.gz}"
trap 'rm -f "$file.part"' EXIT
in_volume - < "$DEPLOY_DIR/scripts/backup.py" > "$file.part"
gzip -t "$file.part"
mv "$file.part" "$file"

find "$BACKUP_DIR" -maxdepth 1 -name 'botdeck-*.tar.gz' -printf '%T@ %p\n' | sort -rn \
  | tail -n "+$((${BOTDECK_KEEP_BACKUPS:-7} + 1))" | cut -d' ' -f2- | xargs -r -d '\n' rm -f
say "Saved $(du -h "$file" | cut -f1) to $file. It holds your provider sign-ins: keep it private." >&2
printf '%s\n' "$file"
