import type { V2TurnStartParams__AdditionalContextEntry } from "effect-codex-app-server/schema";

import { CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES } from "./CodexDeveloperInstructions.ts";

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;

const heading = (part: number, parts: number) =>
  `[Your role in this thread, part ${part} of ${parts}. Follow the newest copy of each part and ignore any part numbered above ${parts}.]\n`;
/** Room for the heading with two-digit numbers. */
const PART_BYTES = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES - byteLength(heading(10, 10));

/** Splits at line ends, and inside a line only when it is longer than a part. */
function splitText(text: string): ReadonlyArray<string> {
  const parts: Array<string> = [];
  let part = "";
  let bytes = 0;
  const add = (piece: string) => {
    const size = byteLength(piece);
    if (bytes + size > PART_BYTES && part !== "") {
      parts.push(part);
      part = "";
      bytes = 0;
    }
    part += piece;
    bytes += size;
  };
  for (const line of text.split(/(?<=\n)/)) {
    if (byteLength(line) <= PART_BYTES) add(line);
    else for (const character of line) add(character);
  }
  if (part !== "") parts.push(part);
  return parts;
}

/**
 * A bot's instructions as Codex context entries. Codex keeps earlier copies in the conversation
 * and sends an entry again only when it changes, so each part says which copy counts.
 */
export function buildCodexBotContext(
  instructions: string,
): Record<string, V2TurnStartParams__AdditionalContextEntry> {
  const parts = splitText(instructions);
  return Object.fromEntries(
    parts.map((text, index) => [
      // Numbered because Codex emits entries in key order.
      `t3_code_bot_${String(index + 1).padStart(2, "0")}`,
      { kind: "application" as const, value: heading(index + 1, parts.length) + text },
    ]),
  );
}
