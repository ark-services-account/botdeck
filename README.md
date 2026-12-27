<p align="center">
  <img src="./apps/web/public/icon.svg" width="80" height="80" alt="BotDeck logo" />
</p>

<h1 align="center">BotDeck</h1>

Start a general chat or give a task to a named bot on your own computer. Each bot has its own chat, brief and memory. They share one folder and one browser, can message each other, and ask before they do anything you have told them to check first.

The bots run on subscriptions you already pay for: ChatGPT, Claude or Gemini. Use it on Windows, in a browser or as a web app on your phone.

**This is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with T3 Tools, Inc.** Most of the code here is theirs.

<p align="center">
  <img src="./docs/bots/screenshots/home-light.webp" width="78%" alt="The home screen in light mode: a greeting, a message box addressed to a bot called Juno, four bots, and recent chats" />
  <img src="./docs/bots/screenshots/phone.webp" width="20%" alt="The same home screen on a phone" />
  <img src="./docs/bots/screenshots/room-dark.webp" width="99%" alt="A room in dark mode, where two bots have answered and one compares three ways to travel in a table" />
</p>

## Where it stands

BotDeck is early. Expect bugs, and expect things to change. [Download the Windows client and Linux computer installer](https://github.com/ark-services-account/botdeck/releases/latest). See [getting started](docs/bots/start.md) for pairing, shared notes and importing a team. It is made for one person on their own machine, so there are no teams or user accounts, and nobody hosts it for you.

What bots can do today:

- keep a long-running chat, and remember what you tell them to
- message each other and work together in rooms, with a limit on how many messages one request can set off
- run on a schedule
- browse the web, run commands and work on files
- switch to a backup model when a subscription hits its limit
- wait for your approval, with all open questions in one inbox and push notifications if you want them

You also get T3 Code's projects and coding threads in the same app.

## Which subscriptions work

| Subscription | Runs through            | In the container                                       |
| ------------ | ----------------------- | ------------------------------------------------------ |
| ChatGPT      | OpenAI's Codex          | Included. Sign in from **Settings → Providers**        |
| Claude       | Anthropic's Claude Code | Included. Sign in from **Settings → Providers**        |
| Gemini       | Google's Antigravity    | Install it from **Settings → Providers**, then sign in |

Chats, memory, messages between bots, rooms and approvals work on all three. Each company's limits and terms apply to your use, so check that yours allow this. T3 Code's other providers are still in the code, but we have not tested bots on them.

## Run it in a container

Use this if you want bots kept away from the rest of your machine and network. You need:

- Linux 6.12 or newer with Landlock on, such as Debian 13. macOS and Windows cannot run the container.
- systemd, Docker with Compose, 8 GB of memory and 20 GB of free disk, on x64 or arm64
- something that gives you HTTPS. These steps use [Tailscale](https://tailscale.com).

```sh
git clone --depth 1 https://github.com/ark-services-account/botdeck.git
cd botdeck
deploy/bots/scripts/install.sh
sudo tailscale serve --bg --https=8443 http://127.0.0.1:3210
deploy/bots/scripts/pair.sh https://<machine>.<tailnet>.ts.net:8443
```

There is no ready-made image yet, so the first build takes about 15 minutes on four cores. Open the link that `pair.sh` prints: it signs in one browser, once. The script asks for `sudo` to install firewall rules, which you can read in [`deploy/bots/netguard`](./deploy/bots/netguard).

[The self-hosting guide](./docs/bots/self-hosting.md) covers updates, backups, a password login, settings and removal.

## Run it from source

Use this to try it or to work on it. **Nothing holds the bots back here.** They run as you, with your files and your network.

Install [Vite+](https://viteplus.dev/guide/), which brings the right version of Node. Install Codex or Claude Code too, and sign in to it.

```sh
curl -fsSL https://vite.plus | bash   # then open a new terminal, so that vp is found
git clone --depth 1 https://github.com/ark-services-account/botdeck.git
cd botdeck
vp i
vp run dev
```

Open the pairing link it prints. The plain address will not let a new browser in.

## Know the risks

A web page, an email or a file can trick a bot into doing something you did not ask for. The container limits the damage, but does not remove it:

- **A hijacked bot can read the sign-in of the provider it runs on**, because the provider's program needs it. It can also send whatever it reads to the internet.
- **A bot can break the app** by changing the permissions of the server's files. It cannot read them. Keep backups.
- **Bots are not protected from each other.** They share a home folder.
- **Whoever signs in to BotDeck gets a shell and your provider accounts.** Do not put it on a public address without another lock in front.

[The full list](./docs/bots/self-hosting.md#how-it-is-locked-down) is in the guide. To report a hole, see the [security policy](./.github/SECURITY.md).

## BotDeck and T3 Code

BotDeck is based on T3 Code v0.1.17. The bots, rooms, inbox, password login, push notifications and container are ours. Threads, projects, the browser, the provider connections and most of the interface come from T3 Code. We merge its releases by hand, so BotDeck runs behind it.

They are separate apps with separate data. You can [link them](./docs/bots/t3-code.md) to see T3 Code threads in BotDeck, or to let a bot hand coding work to T3 Code.

You will still see T3's name in places: the command is `t3`, packages are called `@t3tools/*`, and [T3 Code's docs](./docs/README.md) are kept because they still apply. The desktop and mobile apps are in the repository too, but we do not build or test them.

T3 Code's analytics, release checks, model list, feedback and triage are off, and T3 Connect is not set up. `BOTDECK_T3_SERVICES=1` on the server turns all but T3 Connect back on. BotDeck still asks npm for newer versions of your providers' tools, which you can turn off in **Settings → Maintenance**. Those tools talk to their own makers.

## Help out

Bug reports, fixes, docs and new ideas are welcome. [CONTRIBUTING.md](./CONTRIBUTING.md) has the setup, the checks and some places to begin. [The design notes](./docs/bots/DESIGN.md) explain how bots work and which rules must hold.

## Licence

[MIT](./LICENSE). T3 Code's copyright notice stays in it. T3's name and logos are not covered: see [TRADEMARK.md](./TRADEMARK.md). Licences of bundled software are in [`third-party-licenses`](./third-party-licenses).
