#!/usr/bin/env bash
# Builds what scripts/auto-update.sh downloads: the app for one commit, and a note of what it is.
# CI runs this for every commit on main. Usage: bundle.sh OUTPUT_DIRECTORY
. "$(dirname "$0")/lib.sh"
[ $# -eq 1 ] || fail "usage: bundle.sh OUTPUT_DIRECTORY"
mkdir -p "$1"
output="$(cd "$1" && pwd)"
case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) fail "no bundle for $(uname -m)" ;; esac
revision="$(git -C "$SOURCE_DIR" rev-parse --short=12 HEAD)"
version="$(grep -m 1 -oE 'version: "[0-9]+\.[0-9]{2}"' "$SOURCE_DIR/apps/web/src/whatsNew/releases.ts" | cut -d'"' -f2)"
[ -n "$version" ] || fail "found no version in releases.ts"

work="$(mktemp -d)"
trap 'rm -rf "${work:?}"' EXIT
git -C "$SOURCE_DIR" archive HEAD \
  | DOCKER_BUILDKIT=1 docker build --target bundle --build-arg "BUILD_HEAP_MB=${BUILD_HEAP_MB:-6144}" \
    -f deploy/bots/Dockerfile --output "type=local,dest=$work" -
git -C "$SOURCE_DIR" archive HEAD deploy/bots/Dockerfile deploy/bots/image \
  apps/server/src/preview/PreviewBrowser.ts | tar -x -C "$work"
bundle="botdeck-$revision-$arch.tar.gz"
tar -czf "$output/$bundle" -C "$work" app botdeck-confine deploy apps
printf '{"revision":"%s","version":"%s","bundle":"%s","sha256":"%s","hostFiles":"%s"}\n' \
  "$revision" "$version" "$bundle" "$(sha256sum "$output/$bundle" | cut -d' ' -f1)" "$(host_files_hash)" \
  > "$output/latest-$arch.json"
say "Made $output/$bundle"
