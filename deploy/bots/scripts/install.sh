#!/usr/bin/env bash
# Installs BotDeck on this machine, or repairs an install. Safe to run again.
# Usage: install.sh [--image TAG]   (--image skips the build)
. "$(dirname "$0")/lib.sh"

image=""
while [ $# -gt 0 ]; do
  case "$1" in
    --image) image="${2:?--image needs a tag}"; shift 2 ;;
    *) fail "unknown option $1" ;;
  esac
done

command -v docker >/dev/null || fail "Docker is not installed"
docker info >/dev/null 2>&1 || fail "this user cannot use Docker"
docker compose version >/dev/null 2>&1 || fail "the Docker Compose plugin is not installed"
command -v iptables-restore >/dev/null || fail "iptables is not installed"
command -v systemctl >/dev/null || fail "systemd is needed for the firewall unit"
lock

if [ -z "$image" ]; then
  image="$(BOTDECK_LOCKED=1 "$DEPLOY_DIR/scripts/build.sh" | tail -n 1)"
fi
docker image inspect "$image" >/dev/null 2>&1 || fail "there is no image $image"

install_netguard
set_image "$image"
if ! grep -q '^BOTDECK_TIMEZONE=' "$ENV_FILE"; then
  timezone="$(timedatectl show -p Timezone --value 2>/dev/null || true)"
  [ -z "$timezone" ] || set_env BOTDECK_TIMEZONE "$timezone"
fi
say "Starting $image"
compose up -d
if ! wait_healthy; then
  compose logs --tail 40 >&2
  fail "BotDeck did not become healthy"
fi
if ! netguard_ok; then
  compose stop
  fail "the firewall rules are not in force, so the container was stopped"
fi
say "BotDeck is healthy on http://127.0.0.1:$(sed -n 's/^BOTDECK_PORT=//p' "$ENV_FILE" | tail -n 1 | grep . || echo 3210)"
say "Next: put HTTPS in front, then run scripts/pair.sh https://your-address"
