import type { RuntimeMode } from "@t3tools/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

/** The permission modes in the words of someone who has never run a command. */
export const PERMISSION_MODES: ReadonlyArray<{
  readonly mode: RuntimeMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: "approval-required",
    label: msg("Ask me first"),
    description: msg("Asks before it runs anything or changes a file."),
  },
  {
    mode: "auto-accept-edits",
    label: msg("Can change files"),
    description: msg("Writes and edits files by itself. Asks before anything else."),
  },
  {
    mode: "auto",
    label: msg("Can do routine things"),
    description: msg("Gets on with everyday steps and asks about the rest."),
  },
  {
    mode: "full-access",
    label: msg("Never ask"),
    description: msg("Runs everything without asking. Mistakes are not stopped."),
  },
];

export function resolvePermissionWords(mode: RuntimeMode, resolve: MessageResolver) {
  const { label, description } = PERMISSION_MODES.find((entry) => entry.mode === mode)!;
  return { label: resolve(label), description: resolve(description) };
}
