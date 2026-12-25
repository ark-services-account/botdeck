#!/bin/sh
# Point the server's managed browser at the copy in the image, then hand over to the server.
set -eu

for source in /opt/botdeck-browser/*/*; do
  platform="$(basename "$(dirname "$source")")"
  version="$(basename "$source")"
  root="$T3CODE_HOME/tools/chrome-headless-shell/$platform"
  mkdir -p "$root"
  # Links left by an older image point at nothing now.
  find "$root" -maxdepth 1 -xtype l -delete
  [ -e "$root/$version" ] || ln -s "$source" "$root/$version"
done

exec "$@"
