# Icons

BotDeck's name, colours and mark are in
[`packages/shared/src/branding.ts`](../packages/shared/src/branding.ts). Do not edit the images in
this folder by hand. Change that file, then run this from the repository root:

```sh
node scripts/render-brand-assets.ts
```

It redraws everything here, the web icons in `apps/web/public`, and the marks used by the mobile apps.
It works on any system and does not need Icon Composer.

The file names are T3 Code's, because the build scripts look for them. `dev`, `nightly` and `prod`
are the development, nightly and release builds.
