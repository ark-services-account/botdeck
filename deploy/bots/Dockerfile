# BotDeck in one container: the server, the web app and the bots' whole computer.
# Built by scripts/build.sh from a clean source archive. Works with BuildKit and the classic builder.

FROM rust:1-slim-trixie AS monitor
LABEL botdeck.stage=monitor
WORKDIR /src
COPY native/resource-monitor/ ./
RUN cargo build --locked --release && cp target/release/t3-resource-monitor /t3-resource-monitor

# Its own small stage: the launcher that keeps the bots out of the server's files.
FROM node:26.14.0-trixie AS confine
LABEL botdeck.stage=confine
COPY deploy/bots/image/confine.c /confine.c
RUN gcc -static -Os -Wall -Wextra -Werror -o /botdeck-confine /confine.c

FROM node:26.14.0-trixie AS build
LABEL botdeck.stage=build
ARG BUILD_HEAP_MB=2560
ENV CI=true NODE_OPTIONS=--max-old-space-size=${BUILD_HEAP_MB}
RUN apt-get update \
  && apt-get install -y --no-install-recommends patchelf libatomic1 unzip \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY . .
# vp hands the staged runtime install to pnpm, so both have to be on PATH.
RUN npm install -g "$(node -p 'require("./package.json").packageManager')"
ENV PATH=/src/node_modules/.bin:$PATH
RUN pnpm install --frozen-lockfile --filter @t3tools/monorepo --filter 't3...' --filter '@t3tools/web...' --filter '@t3tools/scripts...'
# Source maps are stripped from the result and cost over 1 GB of memory to make.
RUN T3CODE_WEB_SOURCEMAP=0 vp run --filter t3 build
COPY --from=monitor /t3-resource-monitor /tmp/monitor/t3-resource-monitor
RUN set -eu; \
  arch="$(node -p 'process.arch')"; \
  mkdir -p "apps/server/dist/resource-monitor/linux-$arch"; \
  cp /tmp/monitor/t3-resource-monitor "apps/server/dist/resource-monitor/linux-$arch/"; \
  node apps/server/scripts/cli.ts build-exe; \
  node scripts/build-cli-archive.ts --platform linux --arch "$arch" \
    --version "$(node -p 'require("./apps/server/package.json").version')" --output-dir /tmp/cli; \
  mkdir -p /out/app; \
  tar -xzf /tmp/cli/*.tar.gz -C /out/app --strip-components=1

# What CI offers to scripts/auto-update.sh. It leaves out Claude Code and Chrome, which are not ours
# to hand out.
FROM scratch AS bundle
LABEL botdeck.stage=bundle
COPY --from=build /out/app /app
COPY --from=confine /botdeck-confine /botdeck-confine

# scripts/build-prebuilt.sh uses only the stages from here on.
FROM python:3.14-slim-trixie AS browser
LABEL botdeck.stage=browser
RUN apt-get update && apt-get install -y --no-install-recommends unzip && rm -rf /var/lib/apt/lists/*
COPY deploy/bots/image/fetch-browser.py /fetch-browser.py
COPY apps/server/src/preview/PreviewBrowser.ts /PreviewBrowser.ts
# The browser release, size and hash come from the server's own pin, so the two cannot drift.
RUN python3 /fetch-browser.py /PreviewBrowser.ts /out/browser

FROM node:26.14.0-trixie-slim AS runtime
ARG CLAUDE_CODE_VERSION=2.1.358
ARG CODEX_VERSION=0.180.0
# Extra Debian packages for the bots, for example "ffmpeg fonts-noto-cjk".
ARG EXTRA_PACKAGES=""
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    tini ca-certificates curl wget git openssh-client ripgrep fd-find jq less nano file patch \
    unzip zip xz-utils procps sqlite3 python3 python3-pip python3-venv \
    fontconfig fonts-liberation fonts-dejavu-core fonts-noto-color-emoji \
    libnss3 libglib2.0-0t64 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libdbus-1-3 \
    libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libxkbcommon0 \
    libgbm1 libasound2t64 libexpat1 ${EXTRA_PACKAGES} \
  && ln -s /usr/bin/fdfind /usr/local/bin/fd \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}" \
  && npm cache clean --force \
  && claude --version && codex --version
# Not uid 1000: that is usually the host's own admin account.
RUN userdel -r node && useradd --uid 10001 --user-group --create-home --home-dir /home/bot --shell /bin/bash bot
COPY --from=build /out/app /opt/botdeck
COPY --from=browser /out/browser /opt/botdeck-browser
COPY --from=confine /botdeck-confine /usr/local/libexec/botdeck-confine
COPY deploy/bots/image/entrypoint.sh /usr/local/bin/botdeck-entrypoint
COPY deploy/bots/image/policy.json /etc/t3code/policy.json
RUN chmod 0755 /usr/local/bin/botdeck-entrypoint \
  && chmod 0644 /etc/t3code/policy.json \
  && ln -s /opt/botdeck/t3 /usr/local/bin/t3 \
  && mkdir -p /etc/apparmor.d \
  && echo "# Not a profile. The container's seccomp rules allow Chrome's sandbox, and this file stops the server warning that Ubuntu blocks it." > /etc/apparmor.d/t3-chrome-headless-shell
# The volume is /home/bot. Bots own only /home/bot/home and the folders the server gives them, so
# this HOME, which `docker exec` uses, holds nothing a bot could plant. The entrypoint and
# apps/server/src/confinement give the server and its children their own.
# No folder on PATH is writable by a bot. Agents get theirs added, last.
ENV HOME=/home/bot \
  BOTDECK_AGENT_HOME=/home/bot/home \
  BOTDECK_CONFINE=/usr/local/libexec/botdeck-confine \
  CLAUDE_CONFIG_DIR=/home/bot/.claude \
  CODEX_HOME=/home/bot/.codex \
  T3CODE_HOME=/home/bot/.t3 \
  T3CODE_HOST=0.0.0.0 \
  T3CODE_PORT=3210 \
  T3CODE_NO_BROWSER=true \
  T3CODE_TELEMETRY_ENABLED=false \
  XDG_CACHE_HOME=/home/bot/.t3/server-cache \
  NPM_CONFIG_PREFIX=/home/bot/home/.npm-global \
  PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  LANG=C.UTF-8
USER bot
WORKDIR /home/bot
VOLUME /home/bot
EXPOSE 3210
HEALTHCHECK --interval=15s --timeout=5s --start-period=90s --retries=4 \
  CMD ["/usr/bin/curl", "-q", "-fsS", "-o", "/dev/null", "http://127.0.0.1:3210/.well-known/t3/environment"]
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/usr/local/bin/botdeck-entrypoint"]
CMD ["/opt/botdeck/t3", "serve"]
