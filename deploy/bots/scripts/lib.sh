# Shared by the other scripts. Sourced, never run.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_DIR="$(cd "$DEPLOY_DIR/../.." && pwd)"
ENV_FILE="$DEPLOY_DIR/.env"
BACKUP_DIR="${BOTDECK_BACKUP_DIR:-$DEPLOY_DIR/backups}"
VOLUME=botdeck-home
CONTAINER=botdeck
HEALTH_TIMEOUT="${BOTDECK_HEALTH_TIMEOUT:-180}"

say() { printf '==> %s\n' "$*"; }
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
compose() { docker compose --project-directory "$DEPLOY_DIR" -f "$DEPLOY_DIR/compose.yaml" "$@"; }

# One change at a time: an update during a restore would lose data.
lock() {
  [ -n "${BOTDECK_LOCKED:-}" ] && return
  exec 9>"$DEPLOY_DIR/.lock"
  flock -n 9 || fail "another BotDeck install, update, backup or restore is running"
  export BOTDECK_LOCKED=1
}

current_image() { [ -f "$ENV_FILE" ] && sed -n 's/^BOTDECK_IMAGE=//p' "$ENV_FILE" | tail -n 1 || true; }

# set_env NAME [VALUE]: without a value the line goes.
set_env() {
  local rest=""
  [ -f "$ENV_FILE" ] && rest="$(grep -v "^$1=" "$ENV_FILE" || true)"
  { [ -z "$rest" ] || printf '%s\n' "$rest"; [ $# -lt 2 ] || printf '%s=%s\n' "$1" "$2"; } > "$ENV_FILE.new"
  mv "$ENV_FILE.new" "$ENV_FILE"
}
set_image() { set_env BOTDECK_IMAGE "$1"; }

wait_healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) status restarts
  while [ "$SECONDS" -lt "$deadline" ]; do
    status="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$CONTAINER" 2>/dev/null || true)"
    restarts="$(docker inspect -f '{{.RestartCount}}' "$CONTAINER" 2>/dev/null || echo 0)"
    case "$status" in
      "running healthy") return 0 ;;
      *unhealthy) return 1 ;;
    esac
    # A container that keeps dying will not get better by waiting.
    [ "$restarts" -ge 3 ] && return 1
    sleep 2
  done
  return 1
}

# Work on the home volume from a throwaway container: no network, same user, same limits.
in_volume() {
  docker run --rm -i --network none --user 10001:10001 --cap-drop ALL \
    --security-opt no-new-privileges --memory 512m --pids-limit 64 \
    -v "$VOLUME:/home/bot" --entrypoint /usr/bin/python3 "$(current_image)" -I "$@"
}

netguard_ok() { as_root /usr/local/lib/botdeck/botdeck-netguard.sh check; }

install_netguard() {
  say "Installing the firewall rules"
  as_root install -D -m 0755 "$DEPLOY_DIR/netguard/botdeck-netguard.sh" /usr/local/lib/botdeck/botdeck-netguard.sh
  local unit
  for unit in botdeck-netguard.service botdeck-netguard.timer; do
    as_root install -m 0644 "$DEPLOY_DIR/netguard/$unit" "/etc/systemd/system/$unit"
  done
  as_root systemctl daemon-reload
  as_root systemctl enable --quiet botdeck-netguard.service
  as_root systemctl start botdeck-netguard.service
  as_root systemctl enable --quiet --now botdeck-netguard.timer
}
