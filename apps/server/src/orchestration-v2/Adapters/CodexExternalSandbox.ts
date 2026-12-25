import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import type * as CodexSchema from "effect-codex-app-server/schema";
import {
  acpCanonicalPathForContainment,
  acpMutationStaysInWorkspace,
} from "@t3tools/provider-acp/server/clientPolicy";

// Checked against codex 0.180.0: `externalSandbox` asks before commands only under `untrusted`, and
// under `on-request` drops every question. Auto's reviewer reads only commands that ask to leave
// the sandbox, so Auto keeps its policy and Codex is told to ask for each one.

export function codexExternalSandboxPermissions(runtimePolicy: ProviderAdapterRuntimePolicy):
  | {
      readonly approvalPolicy: "untrusted";
      readonly sandboxPolicy: CodexSchema.V2TurnStartParams__SandboxPolicy;
    }
  | undefined {
  return usesExternalSandbox(runtimePolicy) &&
    (runtimePolicy.runtimeMode === "approval-required" ||
      runtimePolicy.runtimeMode === "auto-accept-edits")
    ? {
        approvalPolicy: "untrusted",
        sandboxPolicy: { type: "externalSandbox", networkAccess: "enabled" },
      }
    : undefined;
}

export function buildCodexExternalSandboxContext(
  runtimePolicy: ProviderAdapterRuntimePolicy,
): Record<string, CodexSchema.V2TurnStartParams__AdditionalContextEntry> | undefined {
  return usesExternalSandbox(runtimePolicy) && runtimePolicy.runtimeMode === "auto"
    ? {
        t3_code_container: {
          kind: "application",
          value:
            'Commands here run in a container that is itself the sandbox, so your command sandbox cannot start and every command without escalation fails. On every command, also read-only ones, set sandbox_permissions to "require_escalated" and give a one-sentence justification. An automatic reviewer checks each one; do not ask the person about this.',
        },
      }
    : undefined;
}

/**
 * Codex asks about edits too under `untrusted`. Auto-accept edits answers those in the thread's
 * own folders, except the places Codex itself protects because they can start other programs.
 */
export function acceptsCodexFileChange(
  runtimePolicy: ProviderAdapterRuntimePolicy,
  change: { readonly grantRoot?: string | null; readonly paths: ReadonlyArray<string> },
): boolean {
  return (
    usesExternalSandbox(runtimePolicy) &&
    runtimePolicy.runtimeMode === "auto-accept-edits" &&
    !change.grantRoot &&
    acpMutationStaysInWorkspace(runtimePolicy, {}, change.paths) &&
    change.paths.every((path) => {
      const canonical = acpCanonicalPathForContainment(
        path.startsWith("/") ? path : `${runtimePolicy.cwd}/${path}`,
      );
      return (
        canonical !== undefined &&
        ![path, canonical].some((name) =>
          /(?:^|[\\/])\.(?:git|codex|agents)(?:[\\/]|$)/i.test(name),
        )
      );
    })
  );
}

const usesExternalSandbox = (runtimePolicy: ProviderAdapterRuntimePolicy) =>
  runtimePolicy.externalSandbox === true &&
  runtimePolicy.approvalPolicy === undefined &&
  runtimePolicy.sandboxPolicy === undefined;
