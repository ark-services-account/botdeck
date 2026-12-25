// oxlint-disable effecttsgo/node-builtin-import -- a Vite plugin runs outside the Effect runtime.
import * as NodeFS from "node:fs";
import { rebrandText, rebrandTranslation } from "@t3tools/shared/branding";
import type { Plugin } from "vite-plus";

const SOURCES =
  /[\\/](?:apps[\\/]web[\\/]src|packages[\\/](?:client-runtime|shared|contracts)[\\/]src)[\\/]/;
// Notes the server writes into a prompt. The client only needs to recognise them.
const EXCLUDED = /[\\/](?:branding|orchestrationV2)\.ts$/;
const CATALOG = /[\\/]i18n[\\/]translations[\\/][\w-]+\.json$/;

const pathOf = (id: string) => id.split("?", 1)[0] ?? "";

/** Rewrites the strings of a catalogue entry, whose placeholders are objects and tuples. */
function rebrandEntry(value: unknown, english: string): unknown {
  if (typeof value === "string") return rebrandTranslation(value, english);
  if (Array.isArray(value)) return value.map((part) => rebrandEntry(part, english));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, part]) => [key, rebrandEntry(part, english)]),
  );
}

/**
 * Puts the fork's name where inherited copy names upstream, without touching the 130 files that do,
 * so merges from upstream stay clean. Source changes after translation keys are computed from the
 * original English, so every language keeps its catalogue.
 */
export function brandNamePlugins(): Plugin[] {
  return [
    {
      name: "botdeck:brand-name-catalogs",
      enforce: "pre",
      transform(code, id) {
        const path = pathOf(id);
        if (!CATALOG.test(path)) return;
        const english = JSON.parse(
          NodeFS.readFileSync(path.replace(/[\w-]+\.json$/, "en.json"), "utf8"),
        ) as Record<string, unknown>;
        const entries = Object.entries(JSON.parse(code) as Record<string, unknown>);
        return {
          code: JSON.stringify(
            Object.fromEntries(
              entries.map(([key, value]) => [
                key,
                rebrandEntry(value, JSON.stringify(english[key] ?? "")),
              ]),
            ),
          ),
          map: null,
        };
      },
    },
    {
      name: "botdeck:brand-name",
      enforce: "post",
      transform(code, id) {
        const path = pathOf(id);
        if (!SOURCES.test(path) || EXCLUDED.test(path) || CATALOG.test(path)) return;
        const rebranded = rebrandText(code);
        return rebranded === code ? undefined : { code: rebranded, map: null };
      },
      transformIndexHtml: rebrandText,
    },
  ];
}
