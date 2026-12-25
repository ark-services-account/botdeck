<p align="center">
  <img src="./apps/web/public/icon.svg" width="80" height="80" alt="BotDeck logo" />
</p>

<h1 align="center">BotDeck</h1>

BotDeck gives you a few named AI bots that work on your own computer. Each bot has its own chat, brief and memory. They share one folder and one browser, can message each other, and ask before they do anything you have told them to check first.

The bots run on subscriptions you already pay for: ChatGPT through Codex, Claude through Claude Code, and Gemini through Antigravity. BotDeck does not sell tokens or read your provider logins.

**An unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). Not affiliated with T3 Tools, Inc.** Most of the code here is theirs. BotDeck is a working name and may change.

## Run it

You need [Vite+](https://viteplus.dev/guide/) and at least one provider signed in on the same machine.

```sh
vp i
vp run dev
```

Open the pairing link it prints. A plain address will not let a new browser in.

To keep bots away from the rest of your computer, use the container in [`deploy/bots`](./deploy/bots). It listens on this machine only, so put `tailscale serve` or another HTTPS proxy in front of it to reach it from your phone.

## Sign in without a pairing link

A new browser normally needs a one-time link made on the host. You can also turn on a password login, which always asks for an authenticator code as well:

```sh
t3 owner-login set
t3 owner-login status
t3 owner-login disable
```

The command still has T3 Code's name, `t3`. The password can only be set from the host. Keep the recovery codes it prints somewhere safe, because they are shown once. [How it works](./docs/internals/04_environment-auth.md#owner-login) covers proxies and rate limits, so read that before you put the app on a public address.

## Notifications

Settings → General has a switch for push notifications on each device. You get one when a thread needs approval, asks a question or finishes work you started, unless you are already looking at it. The message has the thread's title and a short reason. On an iPhone or iPad, add the app to the Home Screen first.

## What it does not contact

T3 Code's analytics, release checks, model list, feedback and triage are off. T3 Connect is off too, because no address for it is built in. Set `BOTDECK_T3_SERVICES=1` on the server if you want everything but T3 Connect back.

One effect to know about: new models arrive when you update this repository, not on their own.

Your providers' own tools still talk to their makers, and BotDeck checks npm for newer versions of those tools. You can turn that off in Settings → Maintenance.

## Changing the name

Edit [`packages/shared/src/branding.ts`](./packages/shared/src/branding.ts), then run `node scripts/render-brand-assets.ts` to redraw the icons.

## Docs

- [Bots design](./docs/bots/DESIGN.md)
- [T3 Code's docs](./docs/README.md), which still apply to threads, projects and providers
- [Security policy](./SECURITY.md)

## Licence

The code is under the [MIT licence](./LICENSE). T3 Code's name and logos are not part of that licence. See [TRADEMARK.md](./TRADEMARK.md).
