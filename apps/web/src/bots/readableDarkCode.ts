import { getResolvedOrResolveTheme, registerCustomTheme, type DiffsTheme } from "@pierre/diffs";

/** pierre-dark with its faint grays, such as brackets and commas, lightened until they read. */
export const READABLE_DARK_THEME_NAME = "botdeck-dark";

const MIN_CONTRAST = 4.5;
// Comments share a gray family with punctuation, so they go further to stay apart from it.
const COMMENT_COLOR = "#737373";
const COMMENT_MIN_CONTRAST = 5.5;
// Luminance of the lightest dark surface code sits on, measured in a chat, rounded up for margin.
const LIGHTEST_SURFACE_LUMINANCE = 0.028;

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function contrastOnDarkCode(rgb: ReadonlyArray<number>): number {
  const [r = 0, g = 0, b = 0] = rgb.map(channelLuminance);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) / (LIGHTEST_SURFACE_LUMINANCE + 0.05);
}

/** Lightens a #rrggbb(aa) color in steps toward white until it reads on dark code. */
export function readableOnDarkCode(color: string): string {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (!match) return color;
  const minContrast = color.toLowerCase() === COMMENT_COLOR ? COMMENT_MIN_CONTRAST : MIN_CONTRAST;
  let rgb = [0, 2, 4].map((start) => Number.parseInt(match[1]!.slice(start, start + 2), 16));
  if (contrastOnDarkCode(rgb) >= minContrast) return color;
  while (contrastOnDarkCode(rgb) < minContrast) {
    rgb = rgb.map((channel) => Math.min(255, Math.ceil(channel + (255 - channel) * 0.04)));
  }
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}${match[2] ?? ""}`;
}

type ZedTheme = NonNullable<DiffsTheme["zed"]>;

function withReadableSyntax(theme: ZedTheme): ZedTheme {
  const syntax = Object.fromEntries(
    Object.entries(theme.style.syntax ?? {}).map(([scope, style]) => [
      scope,
      typeof style === "string"
        ? readableOnDarkCode(style)
        : style.color
          ? { ...style, color: readableOnDarkCode(style.color) }
          : style,
    ]),
  );
  return { ...theme, name: READABLE_DARK_THEME_NAME, style: { ...theme.style, syntax } };
}

registerCustomTheme(
  READABLE_DARK_THEME_NAME,
  async () => {
    const base = await getResolvedOrResolveTheme("pierre-dark", "highlights");
    if (!base.zed) throw new Error("pierre-dark has no Highlights palette");
    return withReadableSyntax(base.zed);
  },
  "zed",
);

type TextMateTheme = NonNullable<DiffsTheme["textmate"]>;

function withReadableTokens(theme: TextMateTheme): TextMateTheme {
  const settings = theme.settings.map((rule) =>
    rule.settings.foreground
      ? {
          ...rule,
          settings: { ...rule.settings, foreground: readableOnDarkCode(rule.settings.foreground) },
        }
      : rule,
  );
  return { ...theme, name: READABLE_DARK_THEME_NAME, settings, tokenColors: settings };
}

// pierre-dark comes in both kinds, so whatever falls back to Shiki needs this one as well.
registerCustomTheme(
  READABLE_DARK_THEME_NAME,
  async () => {
    const base = await getResolvedOrResolveTheme("pierre-dark", "shiki-js");
    if (!base.textmate) throw new Error("pierre-dark has no Shiki palette");
    return withReadableTokens(base.textmate);
  },
  "textmate",
);
