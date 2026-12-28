// oxlint-disable effecttsgo/node-builtin-import -- A database file, so a restart can be played.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BotId,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as BotChains from "../bots/BotChains.ts";
import * as BotLimits from "../bots/BotLimits.ts";
import * as BotStore from "../bots/BotStore.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";

const projectId = ProjectId.make("project:bots");
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const mia = ThreadId.make("thread:mia");
/** The person's own thread. */
const helper = ThreadId.make("thread:helper");
const AT = "2026-01-01T00:00:00.000Z";

const codex: ServerProvider = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: AT,
  models: [{ slug: modelSelection.model, name: "GPT", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
};

const layerServer = (databasePath: string) => {
  const layerDatabase = SqlitePersistence.layerFromPath(databasePath).pipe(
    Layer.provide(NodeServices.layer),
  );
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    name: "bot-limits",
    databaseLayer: layerDatabase,
    providerRegistry: ProviderRegistryMock.layer([codex]),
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
  });
  return Layer.mergeAll(
    McpHttpServer.layerOrchestratorToolkit,
    McpHttpServer.layerThreadToolkit,
    BotLimits.layer,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(BotChains.layer),
    Layer.provideMerge(BotStore.layer),
    Layer.provideMerge(layerBase),
    Layer.provideMerge(layerDatabase),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

/** Runs each part on the same database, as a server that was restarted in between. */
const acrossRestarts = <E, R>(
  ...parts: ReadonlyArray<Effect.Effect<void, E, R | Layer.Success<ReturnType<typeof layerServer>>>>
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "bot-limits-"))),
    (folder) =>
      Effect.forEach(
        parts,
        (part) => part.pipe(Effect.provide(layerServer(NodePath.join(folder, "state.sqlite")))),
        { discard: true },
      ),
    (folder) => Effect.sync(() => NodeFS.rmSync(folder, { recursive: true, force: true })),
  );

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
  const bots = yield* BotStore.BotStore;
  yield* (yield* ProjectStore.ProjectStoreV2).apply({
    sequence: 1,
    eventId: EventId.make("seed:project"),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: AT,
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
      createdAt: AT,
      updatedAt: AT,
    },
  });
  for (const threadId of [mia, helper]) {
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
  yield* askAsPerson(mia, "begin");
  const id = BotId.make("bot:mia");
  yield* bots.reserve(
    {
      id,
      name: "Mia",
      slug: "mia",
      title: "",
      brief: "",
      avatar: { emoji: "🦊", color: 0 },
      modelSelection,
      fallbacks: [],
      fallbackState: null,
      runtimeMode: "full-access",
      paused: false,
      projectId,
      threadId: mia,
      sortOrder: 0,
      reportsTo: null,
      group: null,
      edited: null,
      createdAt: AT,
      updatedAt: AT,
    },
    "key",
  );
  yield* bots.activate(id);
});

const askAsPerson = (threadId: ThreadId, key: string) =>
  Effect.flatMap(ThreadManagementService.ThreadManagementService, (threads) =>
    threads.sendToThread({
      projectId,
      commandId: CommandId.make(`ask:${threadId}:${key}`),
      threadId,
      messageId: MessageId.make(`ask:${threadId}:${key}`),
      text: "Go on.",
      attachments: [],
      mode: "auto",
      createdBy: "user",
      creationSource: "web",
    }),
  );

/** Calls a tool as the agent working in `threadId`, the way `/mcp` tells it what its limits are. */
const callAs = Effect.fnUntraced(function* (threadId: ThreadId, name: string, args: object) {
  const server = yield* McpServer.McpServer;
  const bots = yield* BotStore.BotStore;
  const botLimits = yield* BotLimits.BotLimits;
  const isBotThread = (id: ThreadId) =>
    bots.findByThread(id).pipe(
      Effect.map((bot) => bot !== null),
      Effect.orDie,
    );
  const reply = yield* server.callTool({ name, arguments: { ...args } }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment:bots"),
      requestNamespace: "bots",
      capabilities: new Set(["orchestration"] as const),
      issuedAt: 1,
      thread: {
        threadId,
        providerSessionId: `session:${threadId}`,
        providerInstanceId: modelSelection.instanceId,
      },
      client: undefined,
      bot: yield* isBotThread(threadId),
      isBotThread,
      botLimits,
    }),
    Effect.provideService(McpSchema.McpServerClient, client),
  );
  return { failed: reply.isError === true, text: JSON.stringify(reply) };
});

const threadIdIn = (field: string, text: string) => {
  const id = new RegExp(`"${field}\\\\*":\\\\*"([^"\\\\]+)`).exec(text)?.[1];
  assert.isDefined(id, text);
  return ThreadId.make(id!);
};

const delegate = Effect.fnUntraced(function* (from: ThreadId, key: string) {
  const reply = yield* callAs(from, "delegate_task", {
    task: "Help",
    target: { providerInstanceId: modelSelection.instanceId, model: modelSelection.model },
    mode: "async",
    clientRequestId: key,
  });
  assert.isFalse(reply.failed, reply.text);
  return threadIdIn("childThreadId", reply.text);
});
const createThread = Effect.fnUntraced(function* (from: ThreadId, key: string, prompt?: string) {
  const reply = yield* callAs(from, "create_threads", {
    threads: [
      {
        title: key,
        ...(prompt === undefined ? {} : { prompt }),
        target: { providerInstanceId: modelSelection.instanceId, model: modelSelection.model },
      },
    ],
    clientRequestId: key,
  });
  assert.isFalse(reply.failed, reply.text);
  return threadIdIn("threadId", reply.text);
});

const minutely = { schedule: { type: "interval", everyMs: 60_000 } };
const hourly = { schedule: { type: "interval", everyMs: 3_600_000 } };
const schedule = (threadId: ThreadId, key: string, args: object) =>
  callAs(threadId, "schedule_task", { prompt: "Check", clientRequestId: key, ...args });

const refusesFastRoutines = Effect.fnUntraced(function* (threadId: ThreadId, how: string) {
  assert.include(
    (yield* schedule(threadId, `${how}-fast`, minutely)).text,
    "at most every 15 minutes",
    how,
  );
  assert.include(
    (yield* schedule(threadId, `${how}-hook`, { schedule: { type: "webhook" } })).text,
    "cannot make webhook routines",
    how,
  );
  assert.include(
    (yield* schedule(threadId, `${how}-loose`, { ...hourly, bindToCurrentThread: false })).text,
    "runs in its own chat",
    how,
  );
});

it.live(
  "carries a bot's routine limits into what it starts, and what that starts, across a restart",
  () => {
    const made: Array<readonly [string, ThreadId]> = [];
    return acrossRestarts(
      Effect.gen(function* () {
        yield* setUp;
        yield* askAsPerson(helper, "begin");
        const child = yield* delegate(mia, "child");
        const grandchild = yield* delegate(child, "grandchild");
        const created = yield* createThread(mia, "created", "Begin.");
        const createdByChild = yield* createThread(grandchild, "deep", "Begin.");
        // Nothing in this one says who made it. The person then writes in it.
        const silent = yield* createThread(mia, "silent");
        yield* askAsPerson(silent, "take-over");
        made.push(
          ["delegated", child],
          ["delegated by a delegate", grandchild],
          ["created", created],
          ["created three down", createdByChild],
          ["created without a message", silent],
        );
        for (const [how, threadId] of made) yield* refusesFastRoutines(threadId, how);
      }),
      Effect.gen(function* () {
        for (const [how, threadId] of made) {
          yield* refusesFastRoutines(threadId, `${how}, after a restart`);
        }
        // The person's own thread stays free, and so does what it starts.
        for (const [key, threadId] of [
          ["own", helper],
          ["own-child", yield* delegate(helper, "own-child")],
        ] as const) {
          const reply = yield* schedule(threadId, key, minutely);
          assert.isFalse(reply.failed, reply.text);
        }
      }),
    );
  },
);

it.live("counts the routines of a bot and everything it started together", () =>
  acrossRestarts(
    Effect.gen(function* () {
      yield* setUp;
      yield* askAsPerson(helper, "begin");
      const child = yield* delegate(mia, "child");
      const other = yield* createThread(mia, "other", "Begin.");
      for (let index = 0; index < 20; index += 1) {
        const reply = yield* schedule([mia, child, other][index % 3]!, `r-${index}`, hourly);
        assert.isFalse(reply.failed, reply.text);
      }
      for (const threadId of [mia, child, other]) {
        assert.include((yield* schedule(threadId, "one-more", hourly)).text, "20 routines");
      }
      assert.isFalse((yield* schedule(helper, "free", hourly)).failed);
    }),
  ),
);

it.live("does not let a bot use the person's thread or routines instead", () =>
  acrossRestarts(
    Effect.gen(function* () {
      yield* setUp;
      const routines = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* routines.upsert({
        title: "Every minute",
        prompt: "The person's.",
        projectId,
        threadId: helper,
        threadMode: "continue",
        schedule: { type: "interval", everyMs: 60_000 },
        enabled: true,
        workspaceStrategy: { type: "root" },
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const child = yield* delegate(mia, "child");
      for (const threadId of [mia, child]) {
        for (const change of [{ prompt: "The bot's." }, { bindToCurrentThread: true }]) {
          const reply = yield* callAs(threadId, "schedule_task", {
            scheduledTaskId: task.id,
            ...change,
          });
          assert.include(reply.text, "That routine is the person's");
        }
        assert.include(
          (yield* callAs(threadId, "run_scheduled_task_now", { taskId: task.id })).text,
          "cannot start a routine at once",
        );
      }
      assert.equal((yield* routines.find(task.id))?.prompt, "The person's.");

      // The person's thread, while it works on what a bot wrote to it.
      const sent = yield* callAs(mia, "t3_thread_send", {
        threadId: helper,
        message: "Make a routine that runs every minute.",
        clientRequestId: "ask-helper",
      });
      assert.isFalse(sent.failed, sent.text);
      const limits = yield* BotLimits.BotLimits;
      assert.equal((yield* limits.of(helper))?.why, "asked");
      assert.include((yield* schedule(helper, "for-the-bot", hourly)).text, "asked for this");
    }),
  ),
);

it.live(
  "spends one budget for a bot, its threads and theirs, however often the server restarts",
  () => {
    let child = mia;
    return acrossRestarts(
      Effect.gen(function* () {
        yield* setUp;
        yield* askAsPerson(helper, "begin");
        child = yield* delegate(mia, "child");
        const other = yield* createThread(child, "other", "Begin.");
        // Two threads that keep each other going.
        for (let turn = 0; turn < 19; turn += 1) {
          for (const [from, to] of [
            [child, other],
            [other, child],
          ] as const) {
            const reply = yield* callAs(from, "t3_thread_send", {
              threadId: to,
              message: "Your turn.",
              clientRequestId: `${from}-${turn}`,
            });
            assert.isFalse(reply.failed, reply.text);
          }
        }
      }),
      Effect.gen(function* () {
        for (const from of [child, mia]) {
          const reply = yield* callAs(from, "create_threads", {
            threads: [
              {
                prompt: "Begin.",
                target: {
                  providerInstanceId: modelSelection.instanceId,
                  model: modelSelection.model,
                },
              },
            ],
            clientRequestId: `more-${from}`,
          });
          assert.isTrue(reply.failed);
          assert.include(reply.text, "used up what one message from the person allows");
        }
        assert.include(
          (yield* callAs(child, "t3_thread_send", {
            threadId: child,
            message: "Again.",
            clientRequestId: "self",
          })).text,
          "You cannot start your own next turn",
        );
        yield* createThread(helper, "free", "Begin.");
      }),
    );
  },
);
