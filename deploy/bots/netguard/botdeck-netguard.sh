#!/bin/sh
# Keeps the BotDeck container off private networks and off this host.
# Usage: botdeck-netguard.sh apply|check|remove
# Rules match only traffic that arrives from the bridge br-botdeck, so other containers are untouched.
set -eu

BRIDGE=br-botdeck
FORWARD_CHAIN=BOTDECK-FWD
INPUT_CHAIN=BOTDECK-IN
CONTAINER=botdeck
# There only while the rules are in force. compose.yaml mounts it into the container, so Docker
# cannot start the container without it. /run is empty after a boot.
READY=/run/botdeck-netguard
# One "<IPv4> <TCP port>" a line: what the bots may reach in spite of the list below. Written by
# scripts/link-t3.sh. A line that is not exactly that stops the rules from being applied.
ALLOW_FILE=/etc/botdeck/netguard-allow
# Tailscale and carrier NAT, private ranges, loopback, link-local (cloud metadata), and other
# addresses that are never the public internet. 168.63.129.16 is Azure's host agent.
BLOCKED="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12
192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4 168.63.129.16/32"

ipt() { iptables -w 10 "$@"; }
ip6t() { ip6tables -w 10 "$@"; }
has_ipv6() { command -v ip6tables >/dev/null && ip6tables -w 10 -S INPUT >/dev/null 2>&1; }

# The allowed places, checked. Fails on anything else, so a typo cannot open more than it says.
allowed() {
  [ -e "$ALLOW_FILE" ] || return 0
  awk '
    /^[[:space:]]*(#|$)/ { next }
    {
      ok = NF == 2 && $1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ && $2 ~ /^[0-9]+$/ && $2 > 0 && $2 < 65536
      if (ok) { split($1, part, "."); for (i = 1; i <= 4; i++) if (part[i] > 255) ok = 0 }
      if (!ok) { print "botdeck-netguard: bad line in the allow file: " $0 > "/dev/stderr"; exit 1 }
      print $1, $2
    }' "$ALLOW_FILE"
}

# Put the jump first in its parent chain. The new one goes in before any old one comes out.
jump_first() {
  first="$(ipt -S "$1" | grep '^-A' | head -n 1)"
  [ "$first" = "-A $1 -i $BRIDGE -j $2" ] && return 0
  ipt -I "$1" 1 -i "$BRIDGE" -j "$2"
  while [ "$(ipt -S "$1" | grep -cx -- "-A $1 -i $BRIDGE -j $2")" -gt 1 ]; do
    line="$(ipt -S "$1" | grep '^-A' | grep -nx -- "-A $1 -i $BRIDGE -j $2" | tail -n 1 | cut -d: -f1)"
    ipt -D "$1" "$line"
  done
}

apply() {
  places="$(allowed)" || return 1
  # Before Docker's first start the chain does not exist yet. Docker keeps one it finds.
  ipt -S DOCKER-USER >/dev/null 2>&1 || ipt -N DOCKER-USER
  {
    echo '*filter'
    echo ":$FORWARD_CHAIN - [0:0]"
    echo ":$INPUT_CHAIN - [0:0]"
    echo "-A $FORWARD_CHAIN -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN"
    [ -z "$places" ] || echo "$places" | while read -r address port; do
      echo "-A $FORWARD_CHAIN -d $address/32 -p tcp -m tcp --dport $port -j RETURN"
    done
    for range in $BLOCKED; do
      echo "-A $FORWARD_CHAIN -d $range -j REJECT --reject-with icmp-admin-prohibited"
    done
    echo "-A $FORWARD_CHAIN -o tailscale+ -j REJECT --reject-with icmp-admin-prohibited"
    echo "-A $FORWARD_CHAIN -j RETURN"
    # Replies to the published port are the only thing this host accepts from the container.
    echo "-A $INPUT_CHAIN -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT"
    echo "-A $INPUT_CHAIN -j REJECT --reject-with icmp-admin-prohibited"
    echo COMMIT
  } | iptables-restore -w 10 --noflush
  jump_first DOCKER-USER "$FORWARD_CHAIN"
  jump_first INPUT "$INPUT_CHAIN"
  # The container has no IPv6. These hold even if somebody turns it on.
  if has_ipv6; then
    for chain in INPUT FORWARD; do
      ip6t -C "$chain" -i "$BRIDGE" -j DROP 2>/dev/null || ip6t -I "$chain" 1 -i "$BRIDGE" -j DROP
    done
  fi
}

check() {
  ipt -C INPUT -i "$BRIDGE" -j "$INPUT_CHAIN" &&
    ipt -C DOCKER-USER -i "$BRIDGE" -j "$FORWARD_CHAIN" &&
    ipt -C "$FORWARD_CHAIN" -d 100.64.0.0/10 -j REJECT --reject-with icmp-admin-prohibited &&
    ipt -C "$INPUT_CHAIN" -j REJECT --reject-with icmp-admin-prohibited || return 1
  # Exactly the allowed places, no more and no fewer.
  places="$(allowed)" || return 1
  want="$([ -z "$places" ] || echo "$places" | while read -r address port; do
    echo "-A $FORWARD_CHAIN -d $address/32 -p tcp -m tcp --dport $port -j RETURN"
  done)"
  [ "$(ipt -S "$FORWARD_CHAIN" | grep -- '--dport' || true)" = "$want" ] || return 1
  # Docker adds this jump. Without it nothing above is ever consulted.
  if [ -d "/sys/class/net/$BRIDGE" ]; then ipt -C FORWARD -j DOCKER-USER || return 1; fi
}

remove() {
  rmdir "$READY" 2>/dev/null || true
  ipt -D DOCKER-USER -i "$BRIDGE" -j "$FORWARD_CHAIN" 2>/dev/null || true
  ipt -D INPUT -i "$BRIDGE" -j "$INPUT_CHAIN" 2>/dev/null || true
  for chain in "$FORWARD_CHAIN" "$INPUT_CHAIN"; do
    ipt -F "$chain" 2>/dev/null || true
    ipt -X "$chain" 2>/dev/null || true
  done
  if has_ipv6; then
    for chain in INPUT FORWARD; do ip6t -D "$chain" -i "$BRIDGE" -j DROP 2>/dev/null || true; done
  fi
}

# At boot this runs before Docker, and asking Docker anything then would wait for Docker forever.
docker_runs() { systemctl is-active --quiet docker.service 2>/dev/null || pgrep -x dockerd >/dev/null; }

# Docker does not try again by itself after a start that failed for want of $READY.
start_held_back() {
  docker_runs || return 0
  case "$(timeout 20 docker inspect -f '{{.State.Running}} {{.State.Error}}' "$CONTAINER" 2>/dev/null)" in
    "false "*"$READY"*) timeout 60 docker start "$CONTAINER" >/dev/null ;;
  esac
}

case "${1:-}" in
  apply)
    # Docker restarting at the same moment can make one attempt fail, so try twice.
    if ! (apply && check) && ! { sleep 5; (apply && check); }; then
      echo "botdeck-netguard: the rules could not be applied, stopping the container" >&2
      rmdir "$READY" 2>/dev/null || true
      if docker_runs; then timeout 40 docker stop "$CONTAINER" >/dev/null 2>&1 || true; fi
      exit 1
    fi
    mkdir -p "$READY"
    start_held_back
    ;;
  check) check ;;
  remove) remove ;;
  *) echo "Usage: $0 apply|check|remove" >&2; exit 2 ;;
esac
