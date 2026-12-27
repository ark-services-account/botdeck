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
  context() { tar -C "$SOURCE_DIR" --exclude=./deploy/bots/backups --exclude=./deploy/bots/.env --exclude=./deploy/bots/.lock -cf - .; }
else
  fail "$SOURCE_DIR is neither a Git checkout nor an archive with a REVISION file"
fi
tag="botdeck:$revision"

# The classic builder honours these limits, so a build cannot starve the host. BuildKit ignores them.
memory="${BOTDECK_BUILD_MEMORY:-4g}"
swap="${BOTDECK_BUILD_MEMORY_AND_SWAP:-7g}"
cpus="${BOTDECK_BUILD_CPUS:-3}"
args=()
for name in CLAUDE_CODE_VERSION CODEX_VERSION EXTRA_PACKAGES BUILD_HEAP_MB; do
  [ -z "${!name:-}" ] || args+=(--build-arg "$name=${!name}")
done

say "Building $tag (up to $memory of memory and $cpus CPUs)"
build() {
  context | DOCKER_BUILDKIT=0 nice -n 10 docker build \
    --memory "$memory" --memory-swap "$swap" --cpu-period 100000 --cpu-quota "$((cpus * 100000))" --cpu-shares 256 \
    --label org.opencontainers.image.revision="$revision" \
    "${args[@]}" -t "$tag" -f deploy/bots/Dockerfile - 2>&1 | tee "$log" >&2
}
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
# The classic builder keeps its unfinished work as untagged images. If something else on the host
# runs `docker image prune` at that moment, such as an auto-updater, Docker loses a layer. On a busy
# host that can happen more than once.
attempt=1
until build; do
  tail -n 5 "$log" | grep -qiE 'failed to export layer|no such image|layer does not exist' || fail "the build failed"
  [ "$attempt" -lt 4 ] || fail "something keeps removing layers during the build. Stop whatever runs docker image prune, then try again"
  attempt=$((attempt + 1))
  say "Something removed a layer during the build, most likely a docker image prune. Attempt $attempt of 4"
done
# The build stages are several GB. Keep them only when you are working on the image.
[ -n "${BOTDECK_KEEP_BUILD_CACHE:-}" ] || docker image prune -f --filter label=botdeck.stage >&2
printf '%s\n' "$tag"
