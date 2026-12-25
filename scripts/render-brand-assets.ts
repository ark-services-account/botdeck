// Writes the web app's icons and manifest from packages/shared/src/branding.ts.
// oxlint-disable effecttsgo/node-builtin-import -- A hand-run script around sharp's promises.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import sharp from "sharp";

import { BRAND, BRAND_MARK, brandMarkSvg } from "../packages/shared/src/branding.ts";

const publicDir = NodeURL.fileURLToPath(new URL("../apps/web/public/", import.meta.url));
const write = (name: string, data: string | Uint8Array) =>
  NodeFSP.writeFile(NodePath.join(publicDir, name), data);
const png = (svg: string, size: number) =>
  // Rasterize above the target size so small icons keep clean edges.
  sharp(Buffer.from(svg), { density: 72 * Math.max(4, (size / 64) * 2) })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();

/** An .ico that holds PNGs, which every browser that still asks for one reads. */
function ico(images: ReadonlyArray<{ readonly size: number; readonly data: Buffer }>): Buffer {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size, entry);
    header.writeUInt8(size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(data.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(({ data }) => data)]);
}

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
await write(
  "favicon.ico",
  ico(
    await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await png(rounded, size) }))),
  ),
);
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
