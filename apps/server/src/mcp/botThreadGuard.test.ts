import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";

const projectId = ProjectId.make("project:bots");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const mia = ThreadId.make("thread:mia");
const leo = ThreadId.make("thread:leo");
const helper = ThreadId.make("thread:helper");
const other = ThreadId.make("thread:other");

const layerTools = Layer.merge(
  McpHttpServer.layerOrchestratorToolkit,
  McpHttpServer.layerThreadToolkit,
).pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(
    McpToolkitSupport.makeMcpTestBaseLayer({
      name: "bot-thread-guard",
      providerRegistry: ProviderRegistryMock.layer([]),
      adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
        McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId: modelSelection.instanceId,
          driver: ProviderDriverKind.make("codex"),
          model: modelSelection.model,
          cwd: "/bots",
          capabilities: CodexProviderCapabilities,
          turns: [],
        }),
      ]),
    }),
  ),
);

const shared = {
  environmentId: EnvironmentId.make("environment:bots"),
  requestNamespace: "bots",
  capabilities: new Set(["orchestration"] as const),
  issuedAt: 1,
  isBotThread: (threadId: ThreadId) => Effect.succeed(threadId === mia || threadId === leo),
};
const agentIn = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  ...shared,
  thread: {
    threadId,
    providerSessionId: `session:${threadId}`,
    providerInstanceId: modelSelection.instanceId,
  },
  client: undefined,
  bot: threadId === mia,
});
/** The account's own T3 connector, which a bot's provider can offer it too. */
const connector: McpInvocationContext.McpInvocationScope = {
  ...shared,
  thread: undefined,
  client: { sessionId: "client", label: "Connector", access: "full-access" },
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "bots", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bots", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const setUp = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const routines = yield* ScheduledTaskService.ScheduledTaskService;
  const server = yield* McpServer.McpServer;
  for (const threadId of [mia, leo, helper, other]) {
    yield* threads.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId,
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
  }
  // Only an agent with a turn in progress can use the tools.
  for (const threadId of [mia, helper]) {
    yield* threads.sendToThread({
      projectId,
      commandId: CommandId.make(`ask:${threadId}`),
      threadId,
      messageId: MessageId.make(`ask:${threadId}`),
      text: "Begin.",
      attachments: [],
      mode: "queue",
      createdBy: "user",
      creationSource: "web",
    });
  }
  const routineIn = (threadId: ThreadId) =>
    routines
      .upsert({
        title: "Morning",
        prompt: "Say good morning.",
        projectId,
        threadId,
        threadMode: "continue",
        schedule: { type: "interval", everyMs: 3_600_000 },
        enabled: true,
        workspaceStrategy: { type: "root" },
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
      })
      .pipe(Effect.map(({ task }) => task.id));
  return {
    threads,
    routines,
    leosRoutine: yield* routineIn(leo),
    miasRoutine: yield* routineIn(mia),
    call: (scope: McpInvocationContext.McpInvocationScope, name: string, args: object) =>
      server.callTool({ name, arguments: { ...args } }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
        Effect.map((reply) => ({ failed: reply.isError === true, text: JSON.stringify(reply) })),
      ),
  };
});

it.effect("lets no T3 tool write in a bot's chat, whoever calls it", () =>
  Effect.gen(function* () {
    const { threads, routines, leosRoutine, call } = yield* setUp;
    const writes: ReadonlyArray<readonly [string, object]> = [
      ["t3_thread_send", { threadId: leo, message: "Hi", clientRequestId: "send" }],
      ["t3_thread_interrupt", { threadId: leo, clientRequestId: "stop" }],
      ["schedule_task", { scheduledTaskId: leosRoutine, prompt: "Hi", clientRequestId: "edit" }],
      ["delete_scheduled_task", { scheduledTaskId: leosRoutine }],
      ["run_scheduled_task_now", { taskId: leosRoutine }],
      ["t3_queue", { threadId: leo, action: "edit", queuedRunId: "r", text: "Hi" }],
      ["t3_pending_request", { threadId: leo, action: "respond", requestId: "r", answers: {} }],
      ["t3_thread_configure", { threadId: leo, modelSelection }],
      ["t3_thread_transfer", { threadId: helper, action: "merge_back", targetThreadId: leo }],
    ];
    for (const caller of [agentIn(mia), agentIn(helper), connector]) {
      for (const [name, args] of writes) {
        const reply = yield* call(caller, name, args);
        assert.isTrue(reply.failed, `${name}: ${reply.text}`);
        assert.include(reply.text, "That chat belongs to", name);
        if (caller.bot === true) assert.include(reply.text, "bot_message", name);
      }
    }
    const { messages } = yield* threads.getThreadRecords(leo, ["messages"]);
    assert.deepEqual(messages, []);
    assert.equal((yield* routines.find(leosRoutine))?.prompt, "Say good morning.");
  }).pipe(Effect.provide(layerTools)),
);

it.effect("does not let a bot start its own next turn, and leaves other threads as they were", () =>
  Effect.gen(function* () {
    const { threads, miasRoutine, call } = yield* setUp;
    const toItself = yield* call(agentIn(mia), "t3_thread_send", {
      threadId: mia,
      message: "Go on",
      clientRequestId: "self",
    });
    assert.include(toItself.text, "You cannot start your own next turn like this.");
    const itsRoutine = yield* call(agentIn(mia), "run_scheduled_task_now", { taskId: miasRoutine });
    assert.include(itsRoutine.text, "You cannot start your own next turn like this.");
    const ordinary = yield* call(agentIn(helper), "t3_thread_send", {
      threadId: other,
      message: "Hi",
      clientRequestId: "ordinary",
    });
    assert.isFalse(ordinary.failed, ordinary.text);
    assert.equal((yield* threads.getThreadRecords(other, ["messages"])).messages.length, 1);
  }).pipe(Effect.provide(layerTools)),
);

it.effect("limits the routines a bot makes for itself, and nobody else's", () =>
  Effect.gen(function* () {
    const { call } = yield* setUp;
    const at = "2026-01-01T00:00:00.000Z";
    yield* (yield* ProjectStore.ProjectStoreV2).apply({
      sequence: 1,
      eventId: EventId.make("seed:project"),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: at,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: "Computer",
        workspaceRoot: "/bots",
        defaultModelSelection: null,
        scripts: [],
        createdAt: at,
        updatedAt: at,
      },
    });
    const schedule = (caller: ThreadId, key: string, args: object) =>
      call(agentIn(caller), "schedule_task", { prompt: "Check", clientRequestId: key, ...args });
    const fast = { schedule: { type: "interval", everyMs: 60_000 } };
    const slow = { schedule: { type: "interval", everyMs: 15 * 60_000 } };

    assert.include((yield* schedule(mia, "fast", fast)).text, "at most every 15 minutes");
    assert.include(
      (yield* schedule(mia, "hook", { schedule: { type: "webhook" } })).text,
      "cannot make webhook routines",
    );
    assert.include(
      (yield* schedule(mia, "loose", { ...slow, bindToCurrentThread: false })).text,
      "runs in its own chat",
    );
    const first = yield* schedule(mia, "slow-0", slow);
    assert.isFalse(first.failed, first.text);
    const id = /"scheduledTaskId\\*":\\*"([^"\\]+)/.exec(first.text)?.[1];
    assert.isDefined(id);
    assert.include(
      (yield* call(agentIn(mia), "schedule_task", { scheduledTaskId: id, ...fast })).text,
      "at most every 15 minutes",
    );
    for (let index = 1; index < 20; index++) {
      const reply = yield* schedule(mia, `slow-${index}`, slow);
      assert.isFalse(reply.failed, reply.text);
    }
    assert.include((yield* schedule(mia, "slow-20", slow)).text, "already have 20 routines");
    const ordinary = yield* schedule(helper, "ordinary", fast);
    assert.isFalse(ordinary.failed, ordinary.text);
  }).pipe(Effect.provide(layerTools)),
);
