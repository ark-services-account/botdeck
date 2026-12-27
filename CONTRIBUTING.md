# Contributing

Thanks for looking. BotDeck is small and early, so a bug report or a fixed sentence counts. You do not need permission to open a pull request.

For anything that takes more than an evening, open an issue first and say what you plan. It saves you from building something that clashes with other work.

Found a security problem? [Report it in private](./.github/SECURITY.md).

## Set up

You need Git and [Vite+](https://viteplus.dev/guide/), which installs the right Node. Linux and macOS work. On Windows, use WSL.

```sh
curl -fsSL https://vite.plus | bash   # then open a new terminal, so that vp is found
git clone https://github.com/ark-services-account/botdeck.git
cd botdeck
vp i
vp run dev
```

Open the pairing link it prints. The repository is large, because it holds T3 Code's history and reference copies of some libraries in `.repos`. `git clone --filter=blob:none` makes the download smaller.

Development data goes to `~/.t3/dev`. To keep it somewhere else, use `vp run dev --home-dir <folder>`. No subscription at hand? The `Replay (dev)` provider plays back recorded answers for free.

Bots started this way run as you, without the container's protection. Try risky things in [the container](./docs/bots/self-hosting.md).

## Check your change

```sh
vp run check <files or folders>      # format, lint and types
vp test run <test files>             # tests
vp run i18n:check                    # translations, if you changed text on screen
vp run knip:check                    # unused files, exports and dependencies
```

`vp fmt <files>` fixes formatting. Use `vp run check`, not `vp check`, which fails on our lint plugin. CI runs all of these plus the bot and provider tests and a build.

If you changed text on screen, run `vp run i18n:generate` and commit the catalogues it updates. [The translation guide](./docs/internals/14_i18n.md) has the rest.

## Where things are

| Part                                                                | Folder                              |
| ------------------------------------------------------------------- | ----------------------------------- |
| Bots on the server: chats, memory, messages, rooms, rules, fallback | `apps/server/src/bots`              |
| Tools bots can call                                                 | `apps/server/src/mcp/toolkits/bots` |
| Bot screens                                                         | `apps/web/src/bots`                 |
| Password login                                                      | `apps/server/src/auth/ownerLogin`   |
| Push notifications                                                  | `apps/server/src/push`              |
| Keeping bots out of the server's files                              | `apps/server/src/confinement`       |
| Container, firewall, install and backup scripts                     | `deploy/bots`                       |
| Name, colours and icons                                             | `packages/shared/src/branding.ts`   |

The rest comes from T3 Code. [AGENTS.md](./AGENTS.md) explains its layout and habits, for people as well as coding agents. Read [the design notes](./docs/bots/DESIGN.md) before you change how bots behave, because they list the rules that must hold.

**Put new code in new files.** When you have to touch a file that came from T3 Code, keep the edit small and mark it `// bots:`. Every changed line there can conflict at the next merge.

If the bug is in T3 Code as well, report it to them too. Their [contributing rules](https://github.com/pingdotgg/t3code/blob/main/CONTRIBUTING.md) are stricter than ours.

## Good first things

- Follow the README on a clean machine and fix whatever is wrong or unclear.
- Test the container on a distribution or arm64 board we have not named, and write down what happened.
- Improve a bot template in `apps/web/src/bots/botTemplates.ts`, or add one.
- Correct a translation of the bot screens.
- Try the bot screens with a keyboard only, a screen reader or a small phone.
- Add a test for a case `BotRuleMatcher.test.ts` misses. It decides which commands may run without asking.

## Pull requests

- Keep to one change per pull request.
- Say what was wrong or missing, and how you checked the result. For UI changes, add before and after pictures to the pull request itself.
- Add a test when you fix a bug that a test could have caught.
- Using AI to write code is fine. Read and run it first, because you answer for it.
- Write text on screen in plain British English.

Your work is released under the [MIT licence](./LICENSE).

## Merge a new T3 Code release

This is for maintainers. Do it on a branch, from a full clone.

```sh
git remote add upstream https://github.com/pingdotgg/t3code.git   # once
git fetch --no-tags upstream tag <version>
git merge <version>
```

- We deleted T3's website, release scripts, artwork, and `.github` files. If they conflict, keep them deleted. Check for new workflows in `.github/workflows` and remove those as well.
- Search for `// bots:` around each conflict and keep both sides' intent.
- Never add bot tables to `persistence/Migrations.ts`. They have [their own migrations](./docs/bots/DESIGN.md#rules-that-must-hold).
- Run `node scripts/render-brand-assets.ts` to put our icons back, then `vp i`, the checks above and a container build.
