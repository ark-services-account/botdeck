#!/usr/bin/env bash
# Installs each new version by itself once BotDeck says nobody needs it. update.sh does the switch,
# so a version that is not healthy goes back. It is not tried again unless the person asks.
# Usage: auto-update.sh            one look, which the timer does every minute
#        auto-update.sh --enable   start the timer
#        auto-update.sh --disable  remove it
#
# The two sides talk through two files in the server's own folder, which bots cannot reach:
# host.json, written here, and server.json, written by apps/server/src/hostUpdates. Nothing from
# either file is ever run.
. "$(dirname "$0")/lib.sh"

FEED="${BOTDECK_UPDATE_FEED:-https://github.com/ark-services-account/botdeck/releases/download/builds}"
WORK="$DEPLOY_DIR/.auto-update"
EXCHANGE=/home/bot/.t3/userdata/host-update
UNIT=botdeck-auto-update
case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64) ARCH=arm64 ;; *) fail "no builds for $(uname -m)" ;; esac

case "${1:-}" in
  --enable)
    command -v python3 >/dev/null || fail "python3 is not installed"
    [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null \
      || fail "this needs sudo without a password, because nobody is there to type it"
    docker info >/dev/null 2>&1 || fail "this user cannot use Docker"
    [ -n "$(current_image)" ] || fail "run install.sh first"
    as_root tee "/etc/systemd/system/$UNIT.service" >/dev/null <<UNIT_FILE
[Unit]
Description=Install new BotDeck versions when nobody needs it
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$(id -un)
ExecStart="$DEPLOY_DIR/scripts/auto-update.sh"
TimeoutStartSec=1h
UNIT_FILE
    as_root tee "/etc/systemd/system/$UNIT.timer" >/dev/null <<UNIT_FILE
[Unit]
Description=Look for a new BotDeck version

[Timer]
OnActiveSec=10s
OnBootSec=3min
OnUnitInactiveSec=1min
AccuracySec=10s

[Install]
WantedBy=timers.target
UNIT_FILE
    as_root systemctl daemon-reload
    as_root systemctl enable --quiet --now "$UNIT.timer"
    say "Automatic updates are on. Pause them in Settings, About, or remove them with --disable"
    exit 0
    ;;
  --disable)
    as_root systemctl disable --quiet --now "$UNIT.timer" || true
    as_root rm -f "/etc/systemd/system/$UNIT.service" "/etc/systemd/system/$UNIT.timer"
    as_root systemctl daemon-reload
    docker exec "$CONTAINER" rm -f "$EXCHANGE/host.json" || true
    say "Automatic updates are removed"
    exit 0
    ;;
  "") ;;
  *) fail "unknown option $1" ;;
esac

current="$(current_image)"
[ -n "$current" ] || fail "run install.sh first"
# Somebody stopped it on purpose, or it is restarting.
[ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" = true ] || exit 0
mkdir -p "$WORK"
exec 9>"$DEPLOY_DIR/.lock"
# An update, backup or restore by hand comes first.
flock -n 9 || exit 0
export BOTDECK_LOCKED=1

feed="$WORK/latest.json"
checked=""
if [ -z "$(find "$feed" -mmin -4 2>/dev/null)" ]; then
  # Offline, or the file is being replaced. The next look tries again.
  curl -fsSL --proto '=https' --max-time 30 -o "$feed.new" "$FEED/latest-$ARCH.json" || exit 0
  mv "$feed.new" "$feed"
  checked=1
fi
if ! fields="$(python3 -I - "$feed" <<'PYTHON'
import json, re, sys

with open(sys.argv[1], encoding="utf-8") as file:
    data = json.load(file)
shapes = {
    "revision": r"[0-9a-f]{12}",
    "version": r"\d+\.\d\d",
    "bundle": r"botdeck-[0-9a-f]{12}-(x64|arm64)\.tar\.gz",
    "sha256": r"[0-9a-f]{64}",
    "hostFiles": r"[0-9a-f]{64}",
}
for name, shape in shapes.items():
    if not isinstance(data.get(name), str) or not re.fullmatch(shape, data[name]):
        raise SystemExit(f"The update feed has no usable {name}")
print(*(data[name] for name in shapes))
PYTHON
)"; then
  rm -f "$feed"
  exit 1
fi
read -r revision version bundle sha256 host_files <<< "$fields"
image="botdeck:$revision"

clear_downloads() { rm -f "${WORK:?}"/botdeck-*.tar.gz; }

# report STATUS [PROBLEM]: tells the app, which has its own words for everything but the problem.
report() {
  local line="$revision $1 ${2:-}"
  [ -n "$checked" ] || [ "$(cat "$WORK/reported" 2>/dev/null)" != "$line" ] || return 0
  [ "$(cut -d' ' -f1 "$WORK/since" 2>/dev/null)" = "$revision" ] \
    || printf '%s %s\n' "$revision" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" > "$WORK/since"
  python3 -I -c 'import json, sys; print(json.dumps(dict(zip(sys.argv[1::2], sys.argv[2::2]))))' \
    status "$1" revision "$revision" version "$version" problem "${2:-}" \
    since "$(cut -d' ' -f2 "$WORK/since")" checkedAt "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" \
    | docker exec -i "$CONTAINER" sh -c \
      "umask 077; mkdir -p $EXCHANGE && cat > $EXCHANGE/.host && mv $EXCHANGE/.host $EXCHANGE/host.json" \
    || return 0
  printf '%s\n' "$line" > "$WORK/reported"
}

# Prints what lets this version in: "auto", or the time the person pressed the button. The server
# renews its answer every few seconds, so an old one means the server is not there.
allowed() {
  docker exec "$CONTAINER" cat "$EXCHANGE/server.json" 2>/dev/null | python3 -I -c '
import datetime, json, sys

try:
    data = json.load(sys.stdin)
    at = datetime.datetime.fromisoformat(data["at"])
    age = (datetime.datetime.now(datetime.timezone.utc) - at).total_seconds()
except (ValueError, KeyError, TypeError):
    raise SystemExit(1)
if data.get("go") != sys.argv[1] or not -60 < age < 90:
    raise SystemExit(1)
asked = data.get("requested") == sys.argv[1]
print(str(data.get("requestedAt")).split()[0] if asked else "auto")
' "$revision"
}

# give_up REQUEST LOG
give_up() {
  printf '%s %s\n' "$revision" "$1" > "$WORK/failed"
  sed -n 's/^error: //p' "$2" | tail -n 1 | cut -c1-300 > "$WORK/problem"
  clear_downloads
  report failed "$(cat "$WORK/problem")"
  exit 1
}

if [ "$image" = "$current" ]; then
  clear_downloads
  report current
  exit 0
fi
if [ "$host_files" != "$(host_files_hash)" ]; then
  report by-hand
  exit 0
fi
request=""
failed="$(cat "$WORK/failed" 2>/dev/null || true)"
if [ "${failed%% *}" = "$revision" ]; then
  report failed "$(cat "$WORK/problem" 2>/dev/null)"
  request="$(allowed)" || exit 0
  # Each press of the button is one more try.
  if [ "$request" = auto ] || [ "$request" = "${failed#* }" ]; then exit 0; fi
fi

log="$WORK/last.log"
if ! docker image inspect "$image" >/dev/null 2>&1; then
  # Made ready while the bots work, so the switch itself is short.
  report preparing
  if [ "$(df -Pk "$WORK" | awk 'NR == 2 { print $4 }')" -lt $((8 * 1024 * 1024)) ]; then
    echo "error: less than 8 GB of disk space is free" > "$log"
    give_up "${request:-auto}" "$log"
  fi
  clear_downloads
  curl -fsSL --proto '=https' --max-time 1800 -o "$WORK/$bundle" "$FEED/$bundle" || exit 0
  if [ "$(sha256sum "$WORK/$bundle" | cut -d' ' -f1)" != "$sha256" ]; then
    # Most likely replaced while it was downloading.
    clear_downloads
    rm -f "$feed"
    fail "the download does not match its checksum"
  fi
  "$DEPLOY_DIR/scripts/build-prebuilt.sh" "$WORK/$bundle" "$revision" > "$log" 2>&1 \
    || give_up "${request:-auto}" "$log"
  clear_downloads
fi

if [ -z "$request" ]; then
  report ready
  request="$(allowed)" || exit 0
fi
report installing
if "$DEPLOY_DIR/scripts/update.sh" --image "$image" > "$log" 2>&1; then
  rm -f "$WORK/failed" "$WORK/problem"
  report current
  say "Updated to $version ($revision)"
else
  tail -n 30 "$log" >&2
  give_up "$request" "$log"
fi
