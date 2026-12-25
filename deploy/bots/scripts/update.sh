#!/usr/bin/env bash
# Moves to the version in this folder (or --image TAG) and goes back if it is not healthy.
# Run it after `git pull`. Usage: update.sh [--image TAG]
. "$(dirname "$0")/lib.sh"

image=""
while [ $# -gt 0 ]; do
  case "$1" in
    --image) image="${2:?--image needs a tag}"; shift 2 ;;
    *) fail "unknown option $1" ;;
  esac
done
previous="$(current_image)"
[ -n "$previous" ] || fail "run install.sh first"
lock

[ -n "$image" ] || image="$("$DEPLOY_DIR/scripts/build.sh" | tail -n 1)"
docker image inspect "$image" >/dev/null 2>&1 || fail "there is no image $image"

install_netguard

# A new version may change the database so that the old one cannot read it. The copy is taken
# while the server is stopped, so going back loses nothing.
say "Stopping the server and saving its data"
compose stop
if ! backup="$("$DEPLOY_DIR/scripts/backup.sh" | tail -n 1)"; then
  compose up -d
  fail "the backup failed, so nothing was changed"
fi

say "Starting $image"
set_image "$image"
if compose up -d && wait_healthy && netguard_ok; then
  # Keep this version and the one before it.
  docker images botdeck --format '{{.Repository}}:{{.Tag}}' \
    | grep -vxF -e "$image" -e "$previous" | xargs -r docker rmi >/dev/null 2>&1 || true
  say "Updated from $previous to $image"
  exit 0
fi

say "$image is not healthy. Its last lines:"
compose logs --tail 20 >&2 || true
say "Going back to $previous"
compose stop || true
set_image "$previous"
compose create >/dev/null
"$DEPLOY_DIR/scripts/restore.sh" "$backup"
fail "the update failed; $previous is running again with the data from just before it"
