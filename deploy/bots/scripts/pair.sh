#!/usr/bin/env bash
# Prints a one-time link that signs a browser in. Usage: pair.sh https://your-address
. "$(dirname "$0")/lib.sh"
[ $# -eq 1 ] || fail "usage: pair.sh https://your-address"
docker exec "$CONTAINER" /opt/botdeck/t3 auth pairing create --ttl 15m --base-url "$1"
