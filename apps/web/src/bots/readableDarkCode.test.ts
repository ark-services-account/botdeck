import { getResolvedOrResolveTheme } from "@pierre/diffs";
import { describe, expect, it } from "vite-plus/test";

import { READABLE_DARK_THEME_NAME, readableOnDarkCode } from "./readableDarkCode";

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrast = (foreground: string, background: string) =>
  (luminance(foreground) + 0.05) / (luminance(background) + 0.05);

describe("readableOnDarkCode", () => {
  it("brings pierre-dark's grays to 4.5:1 on every plain dark surface", () => {
    for (const color of ["#636363", "#737373", "#9d6afb"]) {
      for (const surface of ["#1a1815", "#272420", "#2e2b27"]) {
        expect(contrast(readableOnDarkCode(color), surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps comments apart from punctuation, and leaves clear colors alone", () => {
    expect(readableOnDarkCode("#737373")).not.toBe(readableOnDarkCode("#636363"));
    expect(readableOnDarkCode("#5ecc71")).toBe("#5ecc71");
  });
});

describe("the dark code theme", () => {
  it.each(["highlights", "shiki-js"] as const)("resolves for %s", async (highlighter) => {
    const theme = await getResolvedOrResolveTheme(READABLE_DARK_THEME_NAME, highlighter);
    expect(theme.name).toBe(READABLE_DARK_THEME_NAME);
  });
});
