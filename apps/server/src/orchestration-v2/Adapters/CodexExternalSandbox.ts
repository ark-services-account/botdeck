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

// Read by an agent or a tool when it starts, by itself: hooks, MCP servers, instructions, Git's own
// folder. Whoever writes one steers the next bot that opens the folder, so a person decides.
const LOADED_BY_NAME = /^(?:(?:claude|agents|gemini)(?:\..*)?\.md|t3\.json|package\.json)$/i;
const PLAIN_HIDDEN_NAMES = new Set([".gitignore", ".gitkeep"]);

const isLoadedByItself = (path: string) =>
  path
    .split(/[\\/]/)
    .some(
      (name) =>
        LOADED_BY_NAME.test(name) ||
        (name.startsWith(".") &&
          name !== "." &&
          name !== ".." &&
          !PLAIN_HIDDEN_NAMES.has(name.toLowerCase())),
    );

const within = (root: string, path: string) =>
  path === root ? "" : path.startsWith(`${root}/`) ? path.slice(root.length + 1) : undefined;

/** True when every path is an ordinary file name inside the thread's folder. */
function changesOnlyPlainFiles(cwd: string, paths: ReadonlyArray<string>): boolean {
  const root = acpCanonicalPathForContainment(cwd);
  return (
    root !== undefined &&
    paths.every((path) => {
      const canonical = acpCanonicalPathForContainment(
        path.startsWith("/") ? path : `${cwd}/${path}`,
      );
      const real = canonical === undefined ? undefined : within(root, canonical);
      // Both spellings: a link can hide a protected name, and a protected name can be a link. A
      // full path that does not start with the folder as given is judged by all of its names.
      const written = path.startsWith("/")
        ? (within(cwd, path) ?? within(root, path) ?? path)
        : path;
      return real !== undefined && !isLoadedByItself(real) && !isLoadedByItself(written);
    })
  );
}

/** A bot's own folders with links resolved. One that is itself a link leads elsewhere, so it drops out. */
function ownFolders(cwd: string, folders: ReadonlyArray<string>): ReadonlyArray<string> {
  const root = acpCanonicalPathForContainment(cwd);
  return folders.flatMap((folder) => {
    const relative = within(cwd, folder);
    const canonical = acpCanonicalPathForContainment(folder);
    return relative !== undefined && canonical !== undefined && canonical === `${root}/${relative}`
      ? [canonical]
      : [];
  });
}

/**
 * Codex asks about edits too under `untrusted`. Auto-accept edits answers those in the thread's
 * own folders, and for a bot only in its own folder and `shared`, never in another bot's.
 */
export function acceptsCodexFileChange(
  runtimePolicy: ProviderAdapterRuntimePolicy,
  change: { readonly grantRoot?: string | null; readonly paths: ReadonlyArray<string> },
): boolean {
  const { cwd } = runtimePolicy;
  if (
    cwd === null ||
    !usesExternalSandbox(runtimePolicy) ||
    runtimePolicy.runtimeMode !== "auto-accept-edits" ||
    change.grantRoot ||
    !acpMutationStaysInWorkspace(runtimePolicy, {}, change.paths) ||
    !changesOnlyPlainFiles(cwd, change.paths)
  ) {
    return false;
  }
  if (runtimePolicy.bot === undefined) return true;
  const folders = ownFolders(cwd, runtimePolicy.bot.ownFolders ?? []);
  return change.paths.every((path) => {
    const canonical = acpCanonicalPathForContainment(
      path.startsWith("/") ? path : `${cwd}/${path}`,
    );
    return canonical !== undefined && folders.some((folder) => within(folder, canonical));
  });
}

/** Whether an earlier "allow for this session" may answer. It does not cover the protected names. */
export function sessionAllowanceCoversCodexFileChange(
  runtimePolicy: ProviderAdapterRuntimePolicy,
  paths: ReadonlyArray<string>,
): boolean {
  return (
    !usesExternalSandbox(runtimePolicy) ||
    (runtimePolicy.cwd !== null &&
      paths.length > 0 &&
      changesOnlyPlainFiles(runtimePolicy.cwd, paths))
  );
}

const usesExternalSandbox = (runtimePolicy: ProviderAdapterRuntimePolicy) =>
  runtimePolicy.externalSandbox === true &&
  runtimePolicy.approvalPolicy === undefined &&
  runtimePolicy.sandboxPolicy === undefined;
