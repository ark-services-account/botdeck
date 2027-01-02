#!/usr/bin/env bash
# Builds the image and prints its tag on the last line.
# Uses committed files only, so nothing untracked (such as an .env) can end up in a layer.
. "$(dirname "$0")/lib.sh"

if git -C "$SOURCE_DIR" rev-parse --show-toplevel >/dev/null 2>&1; then
  revision="$(git -C "$SOURCE_DIR" rev-parse --short=12 HEAD)"
  context() { git -C "$SOURCE_DIR" archive HEAD; }
elif [ -f "$SOURCE_DIR/REVISION" ]; then
  # An unpacked `git archive`, for a host without the repository.
  revision="$(cut -c1-12 "$SOURCE_DIR/REVISION")"
  context() { tar -C "$SOURCE_DIR" --exclude=./deploy/bots/backups --exclude=./deploy/bots/.env --exclude=./deploy/bots/.lock --exclude=./deploy/bots/.auto-update -cf - .; }
else
  fail "$SOURCE_DIR is neither a Git checkout nor an archive with a REVISION file"
fi
tag="botdeck:$revision"

say "Building $tag (up to ${BOTDECK_BUILD_MEMORY:-4g} of memory and ${BOTDECK_BUILD_CPUS:-3} CPUs)"
build() { context | docker_build "$tag" "$revision" deploy/bots/Dockerfile; }
build_with_retries build
printf '%s\n' "$tag"
