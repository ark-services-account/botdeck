import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { RuntimeMode } from "@t3tools/contracts";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as CodexSchema from "effect-codex-app-server/schema";

import { buildCodexTurnStartParams } from "./CodexAdapter.ts";
import {
  acceptsCodexFileChange,
  sessionAllowanceCoversCodexFileChange,
} from "./CodexExternalSandbox.ts";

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

it.effect("lets a bot edit only plain files in its own folder and in shared", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    // As in the container: the computer itself is below a hidden folder.
    const root = yield* fileSystem.makeTempDirectoryScoped();
    const work = `${root}/.t3/userdata/computer`;
    for (const folder of ["bots/ada", "bots/bob", "shared/.claude", "real"]) {
      yield* fileSystem.makeDirectory(`${work}/${folder}`, { recursive: true });
    }
    yield* fileSystem.symlink(`${work}/bots/bob`, `${work}/bots/ada/friend`);
    yield* fileSystem.symlink(`${work}/shared/.claude`, `${work}/shared/plain`);
    yield* fileSystem.symlink(`${work}/bots/bob`, `${work}/bots/eve`);
    const forBot = (slug: string): ProviderAdapterRuntimePolicy => ({
      ...policy("auto-accept-edits", work),
      bot: { instructions: "", ownFolders: [`${work}/shared`, `${work}/bots/${slug}`] },
    });
    const accepts = (...paths: ReadonlyArray<string>) =>
      acceptsCodexFileChange(forBot("ada"), { paths });

    assert.isTrue(accepts("bots/ada/a.md", `${work}/bots/ada/new/b.ts`, "shared/plan.md"));
    const refused = [
      "a.md",
      "bots/bob/a.md",
      "bots/adam/a.md",
      "bots/ada/../bob/a.md",
      "bots/ada/friend/a.md",
      "CLAUDE.md",
      "shared/CLAUDE.md",
      "shared/claude.MD",
      "shared/x/CLAUDE.local.md",
      "bots/ada/AGENTS.md",
      "bots/ada/agents.override.md",
      "bots/ada/GEMINI.md",
      "bots/ada/.mcp.json",
      "bots/ada/.MCP.json",
      "bots/ada/x/.claude/settings.json",
      "bots/ada/.Claude/settings.json",
      "bots/ada/x/../.claude/settings.json",
      "bots/ada/.git/hooks/pre-commit",
      "bots/ada/.envrc",
      "bots/ada/package.json",
      "shared/plain/settings.json",
      `${work}/shared/.claude/settings.json`,
      `${work}/shared/./.codex/config.toml`,
    ];
    for (const path of refused) {
      assert.isFalse(accepts(path), path);
      assert.isFalse(accepts("bots/ada/a.md", path), path);
    }
    // A folder that is a link to another bot's, and a policy that names no folder.
    assert.isFalse(acceptsCodexFileChange(forBot("eve"), { paths: ["bots/eve/a.md"] }));
    assert.isFalse(
      acceptsCodexFileChange(
        { ...policy("auto-accept-edits", work), bot: { instructions: "" } },
        { paths: ["bots/ada/a.md"] },
      ),
    );

    const covers = (path: string) => sessionAllowanceCoversCodexFileChange(forBot("ada"), [path]);
    assert.isTrue(covers("bots/bob/a.md"));
    assert.isFalse(covers("shared/plain/settings.json"));
    assert.isFalse(covers("CLAUDE.md"));
    assert.isTrue(
      sessionAllowanceCoversCodexFileChange({ ...forBot("ada"), externalSandbox: false }, [
        "CLAUDE.md",
      ]),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
