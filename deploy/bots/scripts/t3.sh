#!/usr/bin/env bash
# Runs one of the server's own commands, such as `t3.sh owner-login set`.
# It gets a container of its own on the same data. In the bots' container (`docker exec -it`) a bot
# could read the terminal, and with it a password you type.
. "$(dirname "$0")/lib.sh"
[ $# -gt 0 ] || fail "usage: t3.sh COMMAND [ARG]..."
[ -n "$(current_image)" ] || fail "BotDeck is not installed here"
terminal=(-i)
[ -t 0 ] && [ -t 1 ] && terminal=(-it)
exec docker run --rm "${terminal[@]}" --network none --user 10001:10001 --cap-drop ALL \
  --security-opt no-new-privileges --security-opt "seccomp=$DEPLOY_DIR/seccomp.json" \
  --memory 1g --pids-limit 256 -v "$VOLUME:/home/bot" \
  --entrypoint /opt/botdeck/t3 "$(current_image)" "$@"
