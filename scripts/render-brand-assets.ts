// Writes the web app's icons and manifest from packages/shared/src/branding.ts, and BotDeck's mark
// over the T3 artwork that the inherited desktop and mobile apps load by path.
// oxlint-disable effecttsgo/node-builtin-import -- A hand-run script around sharp's promises.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import sharp from "sharp";

import {
  BRAND,
  BRAND_MARK,
  brandMarkSvg,
  brandMarkStencilPath,
} from "../packages/shared/src/branding.ts";
import { BRAND_ASSET_PATHS as ASSETS } from "./lib/brand-assets.ts";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const root = NodeURL.fileURLToPath(new URL("..", import.meta.url));
const writeAt = (path: string, data: string | Uint8Array) =>
  NodeFSP.writeFile(NodePath.join(root, path), data);
const write = (name: string, data: string | Uint8Array) => writeAt(`apps/web/public/${name}`, data);
const png = (svg: string, size: number) =>
  // Rasterize above the target size so small icons keep clean edges.
  sharp(Buffer.from(svg), { density: 72 * Math.max(4, (size / 64) * 2) })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();

const ico = async (sizes: ReadonlyArray<number>) =>
  encodePngIco(
    await Promise.all(sizes.map(async (size) => ({ size, contents: await png(rounded, size) }))),
  );

/** "#12262b" as Icon Composer writes a colour. */
const iconComposerColor = (hex: string) =>
  `srgb:${[1, 3, 5].map((at) => (Number.parseInt(hex.slice(at, at + 2), 16) / 255).toFixed(5)).join(",")},1.00000`;

const rounded = brandMarkSvg("rounded");
const full = brandMarkSvg("full");
// A notification badge is a stencil: Android paints every opaque pixel in one colour.
const { frontCard, eyes } = BRAND_MARK;
const holes = eyes.map(
  (eye) =>
    `<rect x="${eye.x}" y="${eye.y}" width="${eye.width}" height="${eye.height}" rx="${eye.rx}"/>`,
);
const badge = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 14 43 43"><mask id="m"><rect width="64" height="64" fill="#fff"/>${holes.join("")}</mask><rect x="${frontCard.x}" y="${frontCard.y}" width="${frontCard.width}" height="${frontCard.height}" rx="${frontCard.rx}" fill="#fff" mask="url(#m)"/></svg>`;

await write("icon.svg", rounded);
await write("favicon.ico", await ico([16, 32, 48]));
await write("favicon-16x16.png", await png(rounded, 16));
await write("favicon-32x32.png", await png(rounded, 32));
await write("apple-touch-icon.png", await png(full, 180));
await write("icon-192x192.png", await png(rounded, 192));
await write("icon-512x512.png", await png(rounded, 512));
await write("icon-maskable-512x512.png", await png(full, 512));
await write("notification-badge-96x96.png", await png(badge, 96));

const icon = (src: string, size: number, purpose: "any" | "maskable") => ({
  src,
  sizes: `${size}x${size}`,
  type: "image/png",
  purpose,
});
await write(
  "manifest.webmanifest",
  `${JSON.stringify(
    {
      id: "/",
      name: BRAND.name,
      short_name: BRAND.shortName,
      description: BRAND.description,
      start_url: "/bots",
      scope: "/",
      display: "standalone",
      background_color: BRAND.colors.ink,
      theme_color: BRAND.colors.ink,
      icons: [
        icon("/icon-192x192.png", 192, "any"),
        icon("/icon-512x512.png", 512, "any"),
        icon("/icon-maskable-512x512.png", 512, "maskable"),
      ],
    },
    null,
    2,
  )}\n`,
);

// Everything below replaces artwork of the inherited desktop and mobile apps. Their file names stay,
// so the code that loads them and merges from upstream stay simple.
const mark = brandMarkSvg("none");
const stencil = brandMarkStencilPath();
const stencilSvg = (viewBox: string, size = "", fill = "#fff") =>
  `<svg xmlns="http://www.w3.org/2000/svg"${size} viewBox="${viewBox}"><path fill="${fill}" fill-rule="evenodd" d="${stencil}"/></svg>`;

const windowsIco = await ico(WINDOWS_ICON_SIZES);
const webIco = await ico([16, 32, 48]);
// The classic macOS icon: an 824 px body on a 1024 px canvas.
const macIcon = await sharp(await png(rounded, 824))
  .extend({ top: 100, bottom: 100, left: 100, right: 100, background: "#0000" })
  .png({ compressionLevel: 9 })
  .toBuffer();
for (const channel of ["development", "nightly", "production"] as const) {
  await writeAt(ASSETS[`${channel}IosIconPng`], await png(full, 1024));
  await writeAt(ASSETS[`${channel}WindowsIconIco`], windowsIco);
  await writeAt(ASSETS[`${channel}WebFaviconIco`], webIco);
  await writeAt(ASSETS[`${channel}WebFavicon16Png`], await png(rounded, 16));
  await writeAt(ASSETS[`${channel}WebFavicon32Png`], await png(rounded, 32));
  await writeAt(ASSETS[`${channel}WebAppleTouchIconPng`], await png(full, 180));
  await writeAt(ASSETS[`${channel}WebIcon192Png`], await png(rounded, 192));
  await writeAt(ASSETS[`${channel}WebIcon512Png`], await png(rounded, 512));
  const composer = ASSETS[`${channel}IconComposerProject`];
  await writeAt(`${composer}/Assets/text.svg`, `${mark}\n`);
  await writeAt(
    `${composer}/icon.json`,
    `${JSON.stringify(
      {
        fill: { solid: iconComposerColor(BRAND.colors.ink) },
        groups: [
          {
            layers: [
              {
                "image-name": "text.svg",
                name: "Mark",
                position: { scale: 16, "translation-in-points": [0, 0] },
              },
            ],
          },
        ],
        "supported-platforms": { circles: ["watchOS"], squares: "shared" },
      },
      null,
      2,
    )}\n`,
  );
}
for (const path of [
  ASSETS.developmentUniversalIconPng,
  ASSETS.nightlyLinuxIconPng,
  ASSETS.productionLinuxIconPng,
]) {
  await writeAt(path, await png(rounded, 1024));
}
for (const path of [
  ASSETS.developmentDesktopIconPng,
  ASSETS.nightlyMacIconPng,
  ASSETS.productionMacIconPng,
]) {
  await writeAt(path, macIcon);
}
await writeAt("assets/prod/logo.svg", `${rounded}\n`);

// Android masks the middle of a 108 dp canvas, so the mark takes about half of it.
const adaptive = (svg: string) =>
  sharp({ create: { width: 432, height: 432, channels: 4, background: "#0000" } })
    .composite([{ input: Buffer.from(svg), density: 72 * 4 }])
    .png({ compressionLevel: 9 })
    .toBuffer();
const foreground = await adaptive(mark.replace("<svg ", '<svg width="80" height="80" '));
const plate = await sharp({
  create: { width: 432, height: 432, channels: 3, background: BRAND.colors.ink },
})
  .png({ compressionLevel: 9 })
  .toBuffer();
const mobile = "apps/mobile/assets";
const nitro = "apps/mobile-nitro";
await writeAt(`${mobile}/android-icon-foreground.png`, foreground);
await writeAt(
  `${nitro}/android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png`,
  foreground,
);
await writeAt(
  `${mobile}/android-icon-mark.png`,
  await adaptive(stencilSvg("0 0 64 64", ' width="80" height="80"')),
);
await writeAt(`${mobile}/android-icon-background-dev.png`, plate);
await writeAt(`${mobile}/android-icon-background-nightly.png`, plate);
await writeAt(`${mobile}/android-notification-icon.png`, await png(stencilSvg("9 9 46 46"), 96));

// Template images: the system paints their opaque pixels in one colour.
const widget = `${stencilSvg("10 9 44 46", ' width="44" height="46"', "#000")}\n`;
await writeAt(`${mobile}/widget/T3Mark.svg`, widget);
await writeAt(`${nitro}/ios/ReactNitroWidgets/Assets.xcassets/T3Mark.imageset/T3Mark.svg`, widget);
await writeAt(
  `${nitro}/ios/ReactNitro/Assets.xcassets/T3Wordmark.imageset/wordmark.svg`,
  `${stencilSvg("12 11 40 42", ' width="40" height="42"', "#000")}\n`,
);
await writeAt(`${nitro}/ios/ReactNitro/AppIcon.icon/Assets/text.svg`, `${mark}\n`);
const vector = (size: string, viewport: readonly [number, number], shift: string) =>
  `<!-- Written by scripts/render-brand-assets.ts. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
  ${size}
  android:viewportWidth="${viewport[0]}"
  android:viewportHeight="${viewport[1]}">
  <group ${shift}>
    <path
      android:fillColor="#FFFFFFFF"
      android:fillType="evenOdd"
      android:pathData="${stencil}" />
  </group>
</vector>
`;
const activityMark = vector(
  'android:width="24dp"\n  android:height="24dp"',
  [46, 46],
  'android:translateX="-9" android:translateY="-9"',
);
await writeAt(`${nitro}/android/app/src/main/res/drawable/agent_activity_mark.xml`, activityMark);
await writeAt(
  "apps/mobile/modules/t3-agent-notifications/android/src/main/res/drawable/agent_activity_mark.xml",
  activityMark,
);
await writeAt(
  `${nitro}/android/app/src/main/res/drawable/ic_t3_wordmark.xml`,
  vector(
    'android:width="14dp"\n  android:height="15dp"',
    [40, 42],
    'android:translateX="-12" android:translateY="-11"',
  ),
);

// The welcome art, drawn at three pixels to a point. The launch splash is the animation's first
// frame (packages/client-runtime/src/welcomeMotion.ts): art 32 points low and the horizon dim.
const welcomeMark = await sharp({
  create: { width: 420, height: 324, channels: 4, background: "#0000" },
})
  .composite([{ input: await png(mark, 324) }])
  .png({ compressionLevel: 9 })
  .toBuffer();
for (const [scheme, folder, background] of [
  ["dark", "welcome-motion", "#000"],
  ["light", "welcome-motion/light", "#fff"],
] as const) {
  await writeAt(`${mobile}/${folder}/mark.png`, welcomeMark);
  const horizon = await sharp(NodePath.join(root, mobile, folder, "horizon.jpg"))
    .ensureAlpha(0.28)
    .png()
    .toBuffer();
  await writeAt(
    `${mobile}/splash/welcome-${scheme}.png`,
    await sharp({ create: { width: 1920, height: 1140, channels: 3, background } })
      .composite([
        { input: horizon, left: 0, top: 96 },
        { input: welcomeMark, left: 750, top: 342 },
      ])
      .png({ compressionLevel: 9 })
      .toBuffer(),
  );
}
await writeAt(
  `${mobile}/welcome.jpg`,
  await sharp(NodePath.join(root, mobile, "welcome-motion/horizon.jpg"))
    .composite([{ input: welcomeMark, left: 750, top: 246 }])
    .jpeg({ quality: 90 })
    .toBuffer(),
);
