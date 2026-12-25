import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { RuntimeMode } from "@t3tools/contracts";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as CodexSchema from "effect-codex-app-server/schema";

import { buildCodexTurnStartParams } from "./CodexAdapter.ts";
import { acceptsCodexFileChange } from "./CodexExternalSandbox.ts";

const policy = (runtimeMode: RuntimeMode, cwd = "/work"): ProviderAdapterRuntimePolicy => ({
  runtimeMode,
  interactionMode: "default",
  cwd,
  externalSandbox: true,
});

const external = { type: "externalSandbox", networkAccess: "enabled" } as const;
const wanted: Record<
  RuntimeMode,
  {
    readonly approvalPolicy: CodexSchema.V2TurnStartParams["approvalPolicy"];
    readonly sandbox: string;
    readonly note: boolean;
  }
> = {
  "approval-required": { approvalPolicy: "untrusted", sandbox: external.type, note: false },
  "auto-accept-edits": { approvalPolicy: "untrusted", sandbox: external.type, note: false },
  auto: { approvalPolicy: "on-request", sandbox: "workspaceWrite", note: true },
  "full-access": {
    approvalPolicy: {
      granular: {
        mcp_elicitations: true,
        request_permissions: false,
        rules: false,
        sandbox_approval: false,
        skill_approval: false,
      },
    },
    sandbox: "dangerFullAccess",
    note: false,
  },
};

it.effect.each(Object.entries(wanted) as ReadonlyArray<[RuntimeMode, (typeof wanted)["auto"]]>)(
  "keeps approvals in a container under %s",
  ([mode, { approvalPolicy, sandbox, note }]) =>
    Effect.gen(function* () {
      const params = yield* buildCodexTurnStartParams({
        nativeThreadId: "thread",
        codexInput: [{ type: "text", text: "Hi" }],
        modelSelection: { instanceId: "codex" as never, model: "gpt-6-luna" },
        runtimePolicy: policy(mode),
      });
      assert.deepEqual(params.approvalPolicy, approvalPolicy);
      assert.equal(params.sandboxPolicy?.type, sandbox);
      assert.equal("t3_code_container" in (params.additionalContext ?? {}), note);
    }),
);

it.effect("accepts edits for the person only in the thread's own folder", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const root = yield* fileSystem.makeTempDirectoryScoped();
    const work = `${root}/work`;
    yield* fileSystem.makeDirectory(`${work}/.git`, { recursive: true });
    yield* fileSystem.symlink(`${work}/.git`, `${work}/link`);
    yield* fileSystem.symlink(root, `${work}/out`);
    const accepts = (paths: ReadonlyArray<string>, change: { readonly grantRoot?: string } = {}) =>
      acceptsCodexFileChange(policy("auto-accept-edits", work), { paths, ...change });

    assert.isTrue(accepts([`${work}/a.ts`, "src/b.ts", ".gitignore"]));
    const refused = [
      [],
      ["/etc/passwd"],
      ["../a.ts"],
      ["a.ts", `${root}/b.ts`],
      ["out/b.ts"],
      [".git/hooks/pre-commit"],
      ["link/hooks/pre-commit"],
      ["sub/.codex/config.toml"],
      [".agents/skills/x.md"],
    ];
    for (const paths of refused) assert.isFalse(accepts(paths), paths.join());
    assert.isFalse(accepts(["a.ts"], { grantRoot: work }));
    assert.isFalse(acceptsCodexFileChange(policy("approval-required", work), { paths: ["a.ts"] }));
    assert.isFalse(
      acceptsCodexFileChange(
        { ...policy("auto-accept-edits", work), externalSandbox: false },
        { paths: ["a.ts"] },
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
