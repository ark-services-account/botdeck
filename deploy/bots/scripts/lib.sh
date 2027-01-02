# Shared by the other scripts. Sourced, never run.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_DIR="$(cd "$DEPLOY_DIR/../.." && pwd)"
ENV_FILE="$DEPLOY_DIR/.env"
BACKUP_DIR="${BOTDECK_BACKUP_DIR:-$DEPLOY_DIR/backups}"
VOLUME=botdeck-home
CONTAINER=botdeck
HEALTH_TIMEOUT="${BOTDECK_HEALTH_TIMEOUT:-180}"

say() { printf '==> %s\n' "$*"; }
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
compose() { docker compose --project-directory "$DEPLOY_DIR" -f "$DEPLOY_DIR/compose.yaml" "$@"; }

# One change at a time: an update during a restore would lose data.
lock() {
  [ -n "${BOTDECK_LOCKED:-}" ] && return
  exec 9>"$DEPLOY_DIR/.lock"
  flock -n 9 || fail "another BotDeck install, update, backup or restore is running"
  export BOTDECK_LOCKED=1
}

current_image() { [ -f "$ENV_FILE" ] && sed -n 's/^BOTDECK_IMAGE=//p' "$ENV_FILE" | tail -n 1 || true; }

# The files here that run on the host, some of them as root. An automatic update never replaces them.
host_files_hash() {
  (cd "$DEPLOY_DIR" && find compose.yaml seccomp.json netguard scripts -type f -print0 \
    | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)
}

# docker_build TAG REVISION DOCKERFILE < CONTEXT.tar
# The classic builder honours these limits, so a build cannot starve the host. BuildKit ignores them.
docker_build() {
  local args=() name cpus="${BOTDECK_BUILD_CPUS:-3}" EXTRA_PACKAGES="${EXTRA_PACKAGES:-}"
  if [ -z "$EXTRA_PACKAGES" ] && [ -f "$ENV_FILE" ]; then
    EXTRA_PACKAGES="$(sed -n 's/^BOTDECK_EXTRA_PACKAGES=//p' "$ENV_FILE" | tail -n 1)"
  fi
  for name in CLAUDE_CODE_VERSION CODEX_VERSION EXTRA_PACKAGES BUILD_HEAP_MB; do
    [ -z "${!name:-}" ] || args+=(--build-arg "$name=${!name}")
  done
  DOCKER_BUILDKIT=0 nice -n 10 docker build \
    --memory "${BOTDECK_BUILD_MEMORY:-4g}" --memory-swap "${BOTDECK_BUILD_MEMORY_AND_SWAP:-7g}" \
    --cpu-period 100000 --cpu-quota "$((cpus * 100000))" --cpu-shares 256 \
    --label org.opencontainers.image.revision="$2" "${args[@]}" -t "$1" -f "$3" -
}

# build_with_retries COMMAND [ARG]...
# The classic builder keeps its unfinished work as untagged images. If something else on the host
# runs `docker image prune` at that moment, such as an auto-updater, Docker loses a layer. On a busy
# host that can happen more than once.
build_with_retries() {
  local log attempt=1 lost
  log="$(mktemp)"
  until "$@" 2>&1 | tee "$log" >&2; do
    lost="$(tail -n 5 "$log" | grep -iE 'failed to export layer|no such image|layer does not exist' || true)"
    if [ -z "$lost" ] || [ "$attempt" -ge 4 ]; then
      rm -f "${log:?}"
      [ -n "$lost" ] || fail "the build failed"
      fail "something keeps removing layers during the build. Stop whatever runs docker image prune, then try again"
    fi
    attempt=$((attempt + 1))
    say "Something removed a layer during the build, most likely a docker image prune. Attempt $attempt of 4" >&2
  done
  rm -f "${log:?}"
  # The build stages are several GB. Keep them only when you are working on the image.
  [ -n "${BOTDECK_KEEP_BUILD_CACHE:-}" ] || docker image prune -f --filter label=botdeck.stage >&2
}

# set_env NAME [VALUE]: without a value the line goes.
set_env() {
  local rest=""
  [ -f "$ENV_FILE" ] && rest="$(grep -v "^$1=" "$ENV_FILE" || true)"
  { [ -z "$rest" ] || printf '%s\n' "$rest"; [ $# -lt 2 ] || printf '%s=%s\n' "$1" "$2"; } > "$ENV_FILE.new"
  mv "$ENV_FILE.new" "$ENV_FILE"
}
set_image() { set_env BOTDECK_IMAGE "$1"; }

wait_healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) status restarts
  while [ "$SECONDS" -lt "$deadline" ]; do
    status="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$CONTAINER" 2>/dev/null || true)"
    restarts="$(docker inspect -f '{{.RestartCount}}' "$CONTAINER" 2>/dev/null || echo 0)"
    case "$status" in
      "running healthy") return 0 ;;
      *unhealthy) return 1 ;;
    esac
    # A container that keeps dying will not get better by waiting.
    [ "$restarts" -ge 3 ] && return 1
    sleep 2
  done
  return 1
}

# Work on the home volume from a throwaway container: no network, same user, same limits.
in_volume() {
  docker run --rm -i --network none --user 10001:10001 --cap-drop ALL \
    --security-opt no-new-privileges --memory 512m --pids-limit 64 \
    -v "$VOLUME:/home/bot" --entrypoint /usr/bin/python3 "$(current_image)" -I "$@"
}

netguard_ok() { as_root /usr/local/lib/botdeck/botdeck-netguard.sh check; }

install_netguard() {
  say "Installing the firewall rules"
  as_root install -D -m 0755 "$DEPLOY_DIR/netguard/botdeck-netguard.sh" /usr/local/lib/botdeck/botdeck-netguard.sh
  local unit
  for unit in botdeck-netguard.service botdeck-netguard.timer; do
    as_root install -m 0644 "$DEPLOY_DIR/netguard/$unit" "/etc/systemd/system/$unit"
  done
  as_root systemctl daemon-reload
  as_root systemctl enable --quiet botdeck-netguard.service
  as_root systemctl start botdeck-netguard.service
  as_root systemctl enable --quiet --now botdeck-netguard.timer
}
