#!/usr/bin/env bash
# Lets the bots reach one T3 Code machine on your private network, and nothing else there.
# Usage: link-t3.sh https://machine.tailnet.ts.net[:port] | link-t3.sh --remove
. "$(dirname "$0")/lib.sh"
[ $# -eq 1 ] || fail "usage: link-t3.sh https://machine.tailnet.ts.net[:port] | --remove"
[ -n "$(current_image)" ] || fail "run install.sh first"
ALLOW_FILE=/etc/botdeck/netguard-allow

if [ "$1" = --remove ]; then
  lock
  as_root rm -f "$ALLOW_FILE"
  set_env BOTDECK_T3_HOST
  set_env BOTDECK_T3_IP
else
  [[ "$1" =~ ^https://([A-Za-z0-9.-]+)(:([0-9]{1,5}))?/?$ ]] || fail "give an https address with a name and no path"
  host="${BASH_REMATCH[1]}"
  port="${BASH_REMATCH[3]:-443}"
  ip="$(getent ahostsv4 "$host" | awk 'NR == 1 { print $1 }')"
  [ -n "$ip" ] || fail "this machine cannot look up $host"
  case "$ip" in 127.*|0.*) fail "$host is this machine itself, which the bots cannot reach" ;; esac
  curl -fsS --max-time 10 "https://$host:$port/.well-known/t3/environment" | grep -q '"environmentId"' \
    || fail "no T3 Code answers at $1"
  lock
  # Written whole and then moved into place, as the firewall timer may read it at any moment.
  as_root install -d -m 0755 "$(dirname "$ALLOW_FILE")"
  printf '%s %s\n' "$ip" "$port" | as_root tee "$ALLOW_FILE.new" >/dev/null
  as_root mv "$ALLOW_FILE.new" "$ALLOW_FILE"
  set_env BOTDECK_T3_HOST "$host"
  set_env BOTDECK_T3_IP "$ip"
fi

install_netguard
as_root systemctl restart botdeck-netguard.service
netguard_ok || fail "the firewall rules are not in force"
compose up -d
wait_healthy || fail "BotDeck did not become healthy"
if [ "$1" = --remove ]; then
  say "Bots can no longer reach T3 Code. Forget the link in Settings > Environments too."
  exit 0
fi
docker exec "$CONTAINER" curl -fsS --max-time 10 -o /dev/null "https://$host:$port/.well-known/t3/environment" \
  || fail "the container cannot reach $1"
say "The bots can reach $1. Next, link it in Settings > Environments > Linked environments."
