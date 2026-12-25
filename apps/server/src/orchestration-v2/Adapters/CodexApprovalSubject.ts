import type { OrchestrationV2ApprovalSubject } from "@t3tools/contracts";
import type * as CodexSchema from "effect-codex-app-server/schema";

const SHELL_WRAPPER = /^(?:\/(?:usr\/)?bin\/)?(?:bash|zsh|sh) -l?c (.+)$/s;

/** The text of one quoted shell word, or undefined when it is not exactly one literal word. */
function literalWord(source: string): string | undefined {
  let text = "";
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < source.length; index++) {
    const character = source[index]!;
    if (quote === "'") {
      if (character === "'") quote = undefined;
      else text += character;
    } else if (quote === '"') {
      if (character === '"') quote = undefined;
      else if (character === "$" || character === "`") return undefined;
      else if (character === "\\" && /["$`\\]/.test(source[index + 1] ?? "")) {
        text += source[++index]!;
      } else text += character;
    } else if (character === "'" || character === '"') quote = character;
    else if (character === "\\" && index + 1 < source.length) text += source[++index]!;
    else if (/[\w@%+=:,./-]/.test(character)) text += character;
    else return undefined;
  }
  return quote === undefined ? text : undefined;
}

/**
 * The command an approval would run, for approval rules. Codex runs every command through a login
 * shell of its own; that one wrapper is taken off, and a shell the agent started stays. A request
 * that also opens the network is about more than its command, so it has no subject.
 */
export function codexApprovalSubject(
  payload: Pick<
    CodexSchema.CommandExecutionRequestApprovalParams,
    "command" | "kind" | "networkApprovalContext" | "proposedNetworkPolicyAmendments"
  >,
): OrchestrationV2ApprovalSubject | undefined {
  if (
    !payload.command?.trim() ||
    (payload.kind !== undefined && payload.kind !== "command") ||
    payload.networkApprovalContext != null ||
    (payload.proposedNetworkPolicyAmendments ?? []).length > 0
  ) {
    return undefined;
  }
  const script = SHELL_WRAPPER.exec(payload.command)?.[1];
  return {
    type: "command",
    value: (script === undefined ? undefined : literalWord(script)) ?? payload.command,
  };
}
