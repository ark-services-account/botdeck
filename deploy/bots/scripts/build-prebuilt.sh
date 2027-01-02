#!/usr/bin/env bash
# Builds the image from a bundle made by bundle.sh, without compiling anything, and prints its tag on
# the last line. What is in the bundle runs inside the build, never on this host.
# Usage: build-prebuilt.sh BUNDLE.tar.gz REVISION
. "$(dirname "$0")/lib.sh"
[ $# -eq 2 ] || fail "usage: build-prebuilt.sh BUNDLE.tar.gz REVISION"
context="$(mktemp -d "$(dirname "$1")/context.XXXXXX")"
trap 'rm -rf "${context:?}"' EXIT
tar -xzf "$1" -C "$context" --no-same-owner
sed -n '/ AS browser$/,$p' "$context/deploy/bots/Dockerfile" \
  | sed -e 's|^COPY --from=build /out/app |COPY app |' \
    -e 's|^COPY --from=confine /botdeck-confine |COPY botdeck-confine |' > "$context/Dockerfile"
if ! grep -q ' AS runtime$' "$context/Dockerfile" \
  || grep -qE 'from=(build|confine|monitor)' "$context/Dockerfile"; then
  fail "this bundle needs a newer build-prebuilt.sh"
fi
tag="botdeck:$2"
revision="$2"
say "Assembling $tag"
assemble() { tar -C "$context" -cf - . | docker_build "$tag" "$revision" Dockerfile; }
build_with_retries assemble
printf '%s\n' "$tag"
