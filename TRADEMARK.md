# Trademarks

BotDeck is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not made,
endorsed, sponsored or supported by T3 Tools, Inc.

## T3's marks

The names **T3 Code**, **T3 Connect** and **T3 Tools**, the T3 wordmark, logos and app icons, and the
domains `t3.codes` and `app.t3.codes` belong to T3 Tools, Inc. The [MIT licence](./LICENSE) covers
source code. It gives nobody rights to those marks. T3 Tools publishes
[its own policy](https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md), and it applies to forks
of BotDeck too.

This repository uses the name T3 Code to say where the code comes from and which app it can connect
to. T3's logo, wordmark and icons have been replaced with BotDeck's.

## Where the T3 name is still in the code

- Package names such as `@t3tools/shared`, the `t3` command, `T3CODE_*` settings, `t3.json` and the
  `~/.t3` folder. They are internal identifiers. Renaming them would make every merge from T3 Code
  conflict.
- Text in the source and in `docs/user`. The web app and server swap "T3 Code" for "BotDeck" when they
  are built. The docs are not swapped.
- The desktop and mobile apps. BotDeck does not build or publish them, and their names, text and
  bundle IDs are still T3 Code's. **Rename them before you give a build to anyone.**

## If you fork BotDeck

Change the name, colours and mark in [`branding.ts`](./packages/shared/src/branding.ts), then run
`node scripts/render-brand-assets.ts`. Say plainly that your project is unofficial, and keep the
copyright lines in [LICENSE](./LICENSE).

For the real T3 Code, go to [t3.codes](https://t3.codes) or
[github.com/pingdotgg/t3code](https://github.com/pingdotgg/t3code).
