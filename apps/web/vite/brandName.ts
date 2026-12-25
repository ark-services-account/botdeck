import { BRAND, UPSTREAM_NAME } from "@t3tools/shared/branding";
import type { Plugin } from "vite-plus";

const SOURCES =
  /[\\/](?:apps[\\/]web[\\/]src|packages[\\/](?:client-runtime|shared|contracts)[\\/]src)[\\/]/;
// Notes the server writes into a prompt. The client only needs to recognise them.
const EXCLUDED = /[\\/](?:branding|orchestrationV2)\.ts$/;

/**
 * Puts the fork's name where inherited copy names upstream, without touching the 130 files that do,
 * so merges from upstream stay clean. It runs after translation keys are computed from the
 * original English, so every language keeps its catalogue.
 */
export function brandNamePlugin(): Plugin {
  return {
    name: "botdeck:brand-name",
    enforce: "post",
    transform(code, id) {
      const [path = ""] = id.split("?", 1);
      if (!SOURCES.test(path) || EXCLUDED.test(path) || !code.includes(UPSTREAM_NAME)) return;
      return { code: code.replaceAll(UPSTREAM_NAME, BRAND.name), map: null };
    },
    transformIndexHtml: (html) => html.replaceAll(UPSTREAM_NAME, BRAND.name),
  };
}
