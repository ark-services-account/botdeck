#!/bin/sh
# Lay out the volume, point the server's managed browser at the copy in the image, then hand over
# to the server. Runs before any bot does, with nothing on PATH or in HOME that a bot can write.
set -eu

# Bots own only $BOTDECK_AGENT_HOME. Volumes from before that existed kept the bots' files beside
# the server's, so everything but the server's folders moves there once, planted or not.
agent="$BOTDECK_AGENT_HOME"
state="$T3CODE_HOME/userdata"
if [ ! -e "$T3CODE_HOME/.confined" ]; then
  # Bots could write everywhere before. A link here would hand them the folder it points at.
  for folder in "$agent" "$CLAUDE_CONFIG_DIR" "$CODEX_HOME" "$T3CODE_HOME" "$state" "$state/computer" \
    "$state/providers" "$state/server-browser" "$T3CODE_HOME/projects" "$T3CODE_HOME/scratch" \
    "$T3CODE_HOME/worktrees"; do
    [ ! -L "$folder" ] || rm "$folder"
  done
  # Code the server would load or run.
  rm -rf "$T3CODE_HOME/server-cache" "$T3CODE_HOME/tools" "$T3CODE_HOME/caches"
fi
mkdir -p "$agent" "$CLAUDE_CONFIG_DIR" "$CODEX_HOME"
# Claude Code keeps this file inside CLAUDE_CONFIG_DIR when that is set.
if [ -f "$HOME/.claude.json" ] && [ ! -L "$HOME/.claude.json" ] && [ ! -e "$CLAUDE_CONFIG_DIR/.claude.json" ]; then
  mv "$HOME/.claude.json" "$CLAUDE_CONFIG_DIR/.claude.json"
fi
for entry in "$HOME"/* "$HOME"/.[!.]* "$HOME"/..?*; do
  [ -e "$entry" ] || [ -L "$entry" ] || continue
  case "$entry" in
    "$agent" | "$T3CODE_HOME" | "$CLAUDE_CONFIG_DIR" | "$CODEX_HOME" | "$HOME"/.restore-*) continue ;;
  esac
  name="$(basename "$entry")"
  # Never over a file the bots already have in their own home.
  [ ! -e "$agent/$name" ] && [ ! -L "$agent/$name" ] || name="$name.before-$(date -u +%Y%m%dT%H%M%SZ)"
  mv "$entry" "$agent/$name"
done
# For a person who looks there. The server and the agents use the variables instead.
[ -e "$agent/.claude" ] || [ -L "$agent/.claude" ] || ln -s "$CLAUDE_CONFIG_DIR" "$agent/.claude"
[ -e "$agent/.codex" ] || [ -L "$agent/.codex" ] || ln -s "$CODEX_HOME" "$agent/.codex"

mkdir -p "$T3CODE_HOME"
touch "$T3CODE_HOME/.confined"
rm -rf "$T3CODE_HOME/server-tmp"

for source in /opt/botdeck-browser/*/*; do
  platform="$(basename "$(dirname "$source")")"
  version="$(basename "$source")"
  root="$T3CODE_HOME/tools/chrome-headless-shell/$platform"
  mkdir -p "$root"
  # Links left by an older image point at nothing now.
  find "$root" -maxdepth 1 -xtype l -delete
  [ -e "$root/$version" ] || ln -s "$source" "$root/$version"
done

export HOME="$agent"
cd "$agent"
exec "$@"
