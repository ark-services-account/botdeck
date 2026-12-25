# Run BotDeck on your own Linux server

BotDeck gives its bots a shell, so it runs in one container. The server, the bots' files, their
browser and your provider sign-ins all live in there. The bots can use the internet. They cannot
reach your home network, your tailnet or the machine underneath.

## What you need

- An x64 or arm64 Linux machine with systemd, 8 GB of memory and 20 GB of free disk. The container
  uses up to 4 GB. A build uses up to 4 GB of memory plus 3 GB of swap.
- Docker with the Compose plugin and its usual iptables firewall, `git`, and a user who can run
  `docker` and `sudo`.
- Something that provides HTTPS. The steps below use Tailscale.

## Install

```sh
git clone <this repository> botdeck
cd botdeck
deploy/bots/scripts/install.sh
```

The first build takes about 15 minutes on a four-core machine. The script then installs the
firewall rules, starts the container and waits until it is healthy. Running it again is safe.

BotDeck listens on `127.0.0.1:3210` only. To reach it from your other devices through Tailscale:

```sh
sudo tailscale serve --bg --https=8443 http://127.0.0.1:3210
deploy/bots/scripts/pair.sh https://<machine>.<tailnet>.ts.net:8443
```

Open the link that `pair.sh` prints within 15 minutes. It works once. Run it again for each new
device. For a password and authenticator login instead, run
`docker exec -it botdeck t3 owner-login set`.

Do not put BotDeck on a public address without a second lock in front of it. Whoever signs in
gets a shell and your provider accounts.

## Sign in to your providers

Claude Code and Codex are in the image. In the app, open **Settings → Providers** and sign in to
each one. For Gemini, install Antigravity from the same page. That downloads Google's own program
into your data volume, so the image never contains it.

## Update

```sh
git pull
deploy/bots/scripts/update.sh
```

This builds the new version, stops the server, saves its data and starts the new version. If that
is not healthy within three minutes, the old version comes back with the data from just before the
update. Updates inside the app are switched off, because they would replace BotDeck with T3 Code.

## Back up and restore

```sh
deploy/bots/scripts/backup.sh
deploy/bots/scripts/restore.sh deploy/bots/backups/<file>
```

A backup is safe to take while bots are working. The last seven are kept, on the same disk, so copy
them somewhere else too. They contain your provider sign-ins, so treat them like passwords.

A restore checks every database in the file before it touches anything, and undoes itself if the
server will not start on the result. If the power fails halfway, run `restore.sh --undo`.

## Settings

Put these in `deploy/bots/.env`, then run `install.sh` again.

| Name                             | Default              | What it does                                         |
| -------------------------------- | -------------------- | ---------------------------------------------------- |
| `BOTDECK_PORT`                   | `3210`               | Port on 127.0.0.1                                    |
| `BOTDECK_MEMORY`                 | `4g`                 | Memory limit. There is no swap on top                |
| `BOTDECK_CPUS`                   | `3`                  | CPU limit                                            |
| `BOTDECK_DNS_1`, `BOTDECK_DNS_2` | `1.1.1.1`, `9.9.9.9` | Must be public, because private ones are blocked     |
| `BOTDECK_SUBNET`                 | `172.31.250.0/28`    | Change it only if it clashes with a network you have |
| `BOTDECK_HOSTNAME`               | `botdeck`            | Machine name shown in the app                        |

To give the bots more tools, build with
`EXTRA_PACKAGES="ffmpeg fonts-noto-cjk" deploy/bots/scripts/install.sh`. Set it again on each update.

## How it is locked down

- **User.** Everything runs as uid 10001 with no Linux capabilities and no way to gain any. There
  are no host folders and no Docker socket in the container.
- **Browser.** Chrome keeps its own sandbox. Docker's default seccomp profile blocks what that
  sandbox needs, so [`seccomp.json`](../../deploy/bots/seccomp.json) adds `chroot` plus new user,
  process and network namespaces. Mounting stays blocked. The usual shortcut, `--no-sandbox`, would
  let a hostile web page run as the bot and read your sign-ins.
- **Network.** A systemd unit adds rules to Docker's `DOCKER-USER` chain and to `INPUT`, for this
  container's bridge only. It blocks private, carrier, Tailscale, link-local and cloud metadata
  ranges and every port on the host. IPv6 is off. A timer puts the rules back each minute if
  something removes them, and stops the container if it cannot.

What this does not cover:

- **Bots share everything inside the container**, including provider sign-ins and BotDeck's own
  data. Do not store anything there that you would not give to every bot.
- **Bots can send what they read to the internet.**
- **Codex's own command sandbox does not start here**, because it needs to mount filesystems. The
  container is the boundary instead: `BOTDECK_EXTERNAL_SANDBOX=1` in `compose.yaml` says so. A
  command that runs can reach everything in the container, also in **Supervised**. Approvals still
  work: **Supervised** asks about every command and edit, **Auto-accept edits** about every command,
  and in **Auto** a reviewer model checks each command. Do not set it outside a container.
- **There is no disk quota.** Watch the volume with `docker system df -v`.

## When something is wrong

```sh
docker logs --tail 100 botdeck
systemctl status botdeck-netguard.service
sudo /usr/local/lib/botdeck/botdeck-netguard.sh check && echo rules are in place
```

## Remove it

This deletes the bots, their files and your sign-ins. Take a backup first if you want one.

```sh
docker compose -f deploy/bots/compose.yaml down --volumes
sudo systemctl disable --now botdeck-netguard.timer botdeck-netguard.service
sudo /usr/local/lib/botdeck/botdeck-netguard.sh remove
sudo rm -r /usr/local/lib/botdeck /etc/systemd/system/botdeck-netguard.*
```
