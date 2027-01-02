# Run BotDeck on your own Linux server

BotDeck gives its bots a shell, so it runs in one container. The server, the bots' files, their
browser and your provider sign-ins all live in there. The bots can use the internet. They cannot
reach your home network, your tailnet or the machine underneath.

## What you need

- Linux 6.12 or newer with Landlock turned on, for example Debian 13 or Ubuntu 25.04. BotDeck does
  not start without it. To check, run `uname -r`, then look for `landlock` in the output of
  `cat /sys/kernel/security/lsm`.
- An x64 or arm64 machine with systemd, 8 GB of memory and 20 GB of free disk. The container
  uses up to 4 GB. A build uses up to 4 GB of memory plus 3 GB of swap.
- Docker with the Compose plugin and its usual iptables firewall, `git`, and a user who can run
  `docker` and `sudo`.
- Something that provides HTTPS. The steps below use Tailscale.

## Install

```sh
git clone https://github.com/ark-services-account/botdeck.git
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
`deploy/bots/scripts/t3.sh owner-login set`.

Use `t3.sh` for every command of BotDeck's own that asks you something. It runs in a container of its
own. Do not type a password through `docker exec -it botdeck`: bots can read a terminal that is opened
in their container. For other commands, `docker exec botdeck /opt/botdeck/t3 ...` is fine. Always
write the whole path.

Do not put BotDeck on a public address without a second lock in front of it. Whoever signs in
gets a shell and your provider accounts.

### On a public address

Cloudflare Tunnel with Cloudflare Access works as that second lock, and both have a free plan:

1. Create the Access application for your hostname first, with a policy that allows only your email.
2. Add the hostname to your tunnel. Point it at the HTTPS address above, or at
   `http://127.0.0.1:3210` if `cloudflared` runs on the same machine. Under `originRequest`, set
   `access` with `required: true`, your `teamName` and the application's `audTag`. The tunnel then
   refuses visitors even if someone deletes the Access application.
3. Add the DNS record last, so the address is never open without its lock.

Access asks for your email and a code. After that, a new device still needs a pairing link or the
owner login. Webhook routines and outside MCP clients cannot pass the gate, so keep those on your
private address.

`compose.yaml` sets `T3CODE_TRUSTED_GATEWAY=default-route`, which lets the login tell visitors apart.
Keep the port on 127.0.0.1, or strangers can fake their address. If someone is guessing at your
password, sign in from a browser or address you have used before, or make a pairing link on the host.

`owner-login set` and `disable` sign out every device. Add `--keep-sessions` to keep them.

### After a suspected break-in

1. Run `deploy/bots/scripts/t3.sh owner-login rotate-keys` and restart BotDeck.
2. Run `deploy/bots/scripts/t3.sh owner-login set`.
3. Sign in to Claude, Codex and Antigravity again, and end the old sign-ins on their websites.
4. Replace API keys and connector tokens, recreate webhook routines and relink other machines.
5. Turn notifications on again, and read through your bots, rules, memories and routines.

## Sign in to your providers

Claude Code and Codex are in the image. In the app, open **Settings → Providers** and sign in to
each one. For Gemini, install Antigravity from the same page. That downloads Google's own program
into your data volume, so the image never contains it.

The app's own terminal is for working on files. It is locked down like a bot, because bots own the
files it starts from. It cannot see your provider sign-ins, so `claude` and `codex` are signed out
there. Do not type a password in it.

## Update

```sh
git pull
deploy/bots/scripts/update.sh
```

This builds the new version, stops the server, saves its data and starts the new version. If that
is not healthy within three minutes, the old version comes back with the data from just before the
update.

The first update to a version that keeps bots out of the server's files moves what the bots had in
`/home/bot` to `/home/bot/home`. It also deletes downloaded tools, because a bot could have changed
them. Install Antigravity again if you use it. If a bot has ever run on the older version, treat that
version's secrets as seen: sign out every device, set the owner login again and sign in to your
providers again.

The updates T3 Code has inside the app are switched off, because they would replace BotDeck with
T3 Code.

### Automatic updates

```sh
deploy/bots/scripts/auto-update.sh --enable
```

This adds a timer that looks for a new build of `main` every few minutes. It needs `python3` and
sudo without a password. Each build has passed the project's checks, but nobody reviews it for you:
whoever can merge to `main` can run code on your computer. Leave this off if you want to read changes
first.

The new version is downloaded and made ready while your bots work. It goes in when no bot is working
or waiting for your answer, nothing has run for five minutes and no routine is due within two. The
switch is the same as in `update.sh`, so your data is saved first and a version that is not healthy
goes back. A version that failed is not tried again by itself.

**Settings → About** shows what an update is waiting for. You can install it at once there, or pause
updates. With notifications on, you hear about an update that failed or has waited a day.

Files that run on the host itself, such as `compose.yaml`, the firewall and these scripts, are never
replaced automatically. When a version changes them, Settings says so and you run `git pull` and
`update.sh`.

`auto-update.sh --disable` removes the timer. The last run's output is in
`deploy/bots/.auto-update/last.log` and `journalctl -u botdeck-auto-update`.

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
| `BOTDECK_TIMEZONE`               | the host's           | Clock for routines, such as `Europe/London`          |

To give the bots more tools, build with
`EXTRA_PACKAGES="ffmpeg fonts-noto-cjk" deploy/bots/scripts/install.sh`. To keep them through
updates, put `BOTDECK_EXTRA_PACKAGES=ffmpeg fonts-noto-cjk` in `.env`.

## How it is locked down

- **User.** Everything runs as uid 10001 with no Linux capabilities and no way to gain any. There
  are no host folders and no Docker socket in the container.
- **The server's own files.** The database, signing keys, approval rules and logs share a volume with
  the bots' files, and bots run as the same user. So the server starts every other program through
  `botdeck-confine`, which uses the kernel's Landlock. Agents, shells, Git and its hooks, setup
  scripts, MCP servers, the browser and the app's terminal can use only what is on a list: the bots'
  files, `/home/bot/home`, `/tmp` and the system. They cannot read the server's memory or environment
  or signal it. Only Claude Code gets the Claude sign-in, and only Codex gets the Codex one. The
  server also refuses to follow a link from a bot's folder into its own files. If the kernel cannot do
  this, the server does not start. Its log says
  `Bots are kept out of this server's own files` when it does.
- **Programs.** Bots can write to no folder on the server's `PATH`. What they install goes to
  `/home/bot/home` and comes last on their own `PATH`.
- **Browser.** Chrome keeps its own sandbox. Docker's default seccomp profile blocks what that
  sandbox needs, so [`seccomp.json`](../../deploy/bots/seccomp.json) adds `chroot` plus new user,
  process and network namespaces. Mounting stays blocked. The usual shortcut, `--no-sandbox`, would
  let a hostile web page run as the bot and read your sign-ins.
- **Network.** A systemd unit adds rules to Docker's `DOCKER-USER` chain and to `INPUT`, for this
  container's bridge only. It blocks private, carrier, Tailscale, link-local and cloud metadata
  ranges and every port on the host. IPv6 is off. A timer puts the rules back each minute if
  something removes them, and stops the container if it cannot. The container needs a folder that
  exists only while the rules are in force, `/run/botdeck-netguard`, so Docker cannot start it without
  them, also after a reboot.

What this does not cover:

- **Bots are not kept apart from each other.** They share a home, can change each other's files and
  can see each other's command lines, which can include the short-lived token of a running bot's
  tools. Do not store anything there that you would not give to every bot.
- **A bot can read the sign-in of the provider it runs on.** The provider's program needs it, and the
  bot steers that program. A sign-in kept in the home folder, such as GitHub's, is open to every bot.
- **Bots can change the instructions other bots load**, such as a `CLAUDE.md` or `.claude` folder, once
  you approve a command that does it. Codex bots always ask before they edit such files or leave their
  own folder and `shared/`. Claude and Antigravity apply their own rules for that.
- **A bot can still break the server, but not read it.** Landlock does not cover file permissions, so a
  bot can `chmod` the server's files and make it fail. Bots also share the container's memory and disk.
- **Bots can send what they read to the internet.**
- **Codex's own command sandbox does not start here**, because it needs to mount filesystems. The
  container is the boundary instead: `BOTDECK_EXTERNAL_SANDBOX=1` in `compose.yaml` says so. A
  command that runs can reach all of the bots' files, also in **Supervised**. Approvals still work:
  **Supervised** asks about every command and edit. **Auto-accept edits** asks about every command,
  and about edits outside the bot's own folder and `shared/`. In **Auto** a reviewer model checks each
  command. Do not set it outside a container.
- **There is no disk quota.** Watch the volume with `docker system df -v`.

## When something is wrong

```sh
docker logs --tail 100 botdeck
docker inspect -f '{{.State.Error}}' botdeck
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
