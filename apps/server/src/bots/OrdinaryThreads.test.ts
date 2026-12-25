import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3CodeOrchestrationInstructions,
  t3CodeOrchestrationSections,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import {
  buildRuntimeInstructions,
  PULL_REQUEST_LINKING_INSTRUCTIONS,
} from "@t3tools/provider-core/server/runtimeInstructions";

import { makeClaudeQueryOptions } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { buildCodexAdditionalContext } from "../provider/CodexDeveloperInstructions.ts";

// A bot's thread leaves T3 Code's coding guidance out. Every other thread must keep all of it,
// built from upstream's own texts so a change there does not need one here.

it("gives an ordinary Codex thread the coding guidance", () => {
  const runtime = { model: "gpt-5.5", reasoningEffort: "high" };
  const context = buildCodexAdditionalContext(runtime, { browser: true, device: false });
  assert.deepEqual(
    Object.values(context).map((entry) => entry.value),
    [
      ...t3CodeOrchestrationSections(undefined, { themeRouting: true, widgetRouting: false }),
      buildRuntimeInstructions({ harness: "Codex", ...runtime }),
      T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
    ],
  );
  assert.include(context.t3_code_runtime?.value, PULL_REQUEST_LINKING_INSTRUCTIONS.trim());
});

it("gives an ordinary Claude thread the coding guidance", () => {
  const { systemPrompt } = makeClaudeQueryOptions({
    modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "claude-haiku-5-5" },
    nativeThreadId: "ordinary",
    resume: false,
    cwd: "/repo",
    mcpServers: { "t3-code": { type: "http", url: "http://127.0.0.1/mcp" } },
  });
  assert.notProperty(systemPrompt, "snapshot");
  const append =
    typeof systemPrompt === "object" && "append" in systemPrompt ? (systemPrompt.append ?? "") : "";
  const start =
    buildRuntimeInstructions({ harness: "Claude Code", runtimePolicy: { cwd: "/repo" } }) +
    t3CodeOrchestrationInstructions({ widgetRouting: false });
  assert.equal(append.slice(0, start.length), start);
});

it("gives an ordinary ACP thread the coding guidance", () => {
  const prompt = t3AcpPromptWithInstructions({
    prompt: "Hello",
    state: {
      interactionMode: "default",
      hasT3Mcp: true,
      hasBrowserTools: true,
      hasDeviceTools: false,
    },
  });
  assert.include(
    prompt,
    `\n\n${T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()}\n\n${T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim()}\n\n`,
  );
});
