#!/usr/bin/env bash
# Download the matching BotDeck release and install the isolated computer.
set -euo pipefail
release=v0.1.0
target="${BOTDECK_INSTALL_DIR:-$HOME/botdeck}"
fail() { printf 'BotDeck: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Linux ] || fail "Use a Linux host with systemd and Landlock."
[ -d /run/systemd/system ] || fail "Start a host with systemd."
[ "$(printf '%s\n' 6.12 "$(uname -r)" | sort -V | head -n1)" = 6.12 ] || fail "Linux 6.12 or newer is required."
for tool in git docker sudo iptables-restore; do
  command -v "$tool" >/dev/null || fail "Install $tool before running setup."
done
docker info >/dev/null 2>&1 || fail "Start Docker and give this user Docker access."
docker compose version >/dev/null || fail "Install the Docker Compose plugin."
sudo grep -qw landlock /sys/kernel/security/lsm || fail "Enable Landlock before running setup."
if docker inspect --type container botdeck >/dev/null 2>&1 || docker volume inspect botdeck-home >/dev/null 2>&1; then
  fail "This computer already has BotDeck data. Use deploy/bots/scripts/update.sh from the existing installation."
fi
[ ! -e "$target" ] || fail "Choose an empty path with BOTDECK_INSTALL_DIR."
printf '\n  BotDeck Computer  /  %s\n  Installing in %s\n\n' "$release" "$target"
git clone --depth 1 --branch "$release" https://github.com/ark-services-account/botdeck.git "$target"
cd "$target"
deploy/bots/scripts/install.sh
printf '\nKeep the host private. For HTTPS and pairing, see docs/bots/self-hosting.md.\n'
