// oxlint-disable effecttsgo/node-builtin-import -- reads the stylesheet once.
import * as NodeFS from "node:fs";

import { BRAND } from "@t3tools/shared/branding";
import { expect, it } from "vite-plus/test";

const css = NodeFS.readFileSync(new URL("./look.css", import.meta.url), "utf8");

type Tokens = Readonly<Record<string, string>>;

/** The custom properties of the first rule with exactly this selector. */
const tokensOf = (selector: string): Tokens => {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  return Object.fromEntries(
    [...css.slice(start, css.indexOf("\n}", start)).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(
      ([, name, value]) => [name!, value!.replace(/\s+/g, " ")],
    ),
  );
};

type Rgb = readonly [number, number, number];

const hex = (value: string): Rgb => {
  const digits = value.length === 4 ? value.replace(/[\da-f]/g, "$&$&") : value;
  return [1, 3, 5].map((at) => parseInt(digits.slice(at, at + 2), 16)) as unknown as Rgb;
};

/** Reads the three forms look.css uses: a hex colour, `var()`, and one share of a `color-mix()`. */
const colour = (tokens: Tokens, value: string): Rgb => {
  const variable = /^var\((--[\w-]+)\)$/.exec(value);
  if (variable) return colour(tokens, tokens[variable[1]!]!);
  const mix = /^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/.exec(value);
  if (!mix) return hex(value);
  const [first, second] = [colour(tokens, mix[1]!), colour(tokens, mix[3]!)];
  const share = Number(mix[2]) / 100;
  return first.map((channel, at) => channel * share + second[at]! * (1 - share)) as never;
};

const luminance = (rgb: Rgb) => {
  const [red, green, blue] = rgb.map((channel) => {
    const part = channel / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  }) as unknown as Rgb;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

const contrast = (tokens: Tokens, text: string, surface: string) => {
  const [light, dark] = [text, surface]
    .map((name) => luminance(colour(tokens, `var(${name})`)))
    .sort((left, right) => right - left) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

const brand = tokensOf(":root");
const light = { ...brand, ...tokensOf("html:not([data-theme-id])") };
const lightSidebar = { ...light, ...tokensOf("html:not([data-theme-id]) [data-app-sidebar]") };
const palettes: Readonly<Record<string, Tokens>> = {
  light,
  dark: { ...light, ...tokensOf("html.dark:not([data-theme-id])") },
  "light sidebar": lightSidebar,
  "dark sidebar": {
    ...lightSidebar,
    ...tokensOf("html.dark:not([data-theme-id])"),
    ...tokensOf("html.dark:not([data-theme-id]) [data-app-sidebar]"),
  },
};

it("takes its accents from the brand", () => {
  expect([brand["--brand-ink"], brand["--brand-teal"]]).toEqual([
    BRAND.colors.ink,
    BRAND.colors.backCard,
  ]);
});

const page = ["--background", "--card", "--popover", "--muted", "--accent", "--message-surface"];
/** `SidebarMenuButton` draws its label at 80% of the token, over the bare sidebar. */
it.each(["light sidebar", "dark sidebar"])("keeps a sidebar row's label readable: %s", (name) => {
  const row = {
    ...palettes[name]!,
    "--row": "color-mix(in srgb, var(--sidebar-muted-foreground) 80%, var(--sidebar))",
  };
  expect(contrast(row, "--row", "--sidebar")).toBeGreaterThanOrEqual(4.5);
});

const sidebar = ["--sidebar", "--sidebar-row-hover", "--sidebar-row-active"];

it.each(Object.keys(palettes))("keeps text readable: %s", (name) => {
  const surfaces = name.endsWith("sidebar") ? sidebar : page;
  const failing = [
    ...surfaces.flatMap((surface) =>
      ["--foreground", "--muted-foreground", "--primary"].map((text) => [text, surface] as const),
    ),
    ["--primary-foreground", "--primary"] as const,
  ]
    .map(([text, surface]) => ({
      text,
      surface,
      ratio: contrast(palettes[name]!, text, surface),
    }))
    .filter(({ ratio }) => ratio < 4.5);
  expect(failing).toEqual([]);
});
