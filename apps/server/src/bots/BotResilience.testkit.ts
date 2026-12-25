import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type Bot,
  CommandId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2TurnItem,
  type ProviderApprovalDecision,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  type RunId,
  RuntimeRequestId,
  type ServerProvider,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  makeScheduledTaskServiceLayer,
  type ScheduledTaskDepsOptions,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as BotContributions from "./BotContributions.ts";
import * as BotFallback from "./BotFallback.ts";
import * as BotIdentity from "./BotIdentity.ts";
import * as BotInbox from "./BotInbox.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

export const on = (instance: string, model = `${instance}-model`): ModelSelection => ({
  instanceId: ProviderInstanceId.make(instance),
  model,
});

type Failure = Pick<OrchestrationV2ProviderFailure, "class"> &
  Partial<OrchestrationV2ProviderFailure>;
type ApprovalItem = Extract<OrchestrationV2TurnItem, { readonly type: "approval_request" }>;
export type ApprovalFields = Partial<
  Pick<ApprovalItem, "subject" | "prompt" | "requestKind" | "options" | "fullAccessOverride">
>;

export interface Turn {
  readonly instance: string;
  readonly model: string;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly prompt: string;
}
/** What the agent does in a turn. Each call is stored before the next one starts. */
export interface Agent {
  readonly say: (text: string) => Effect.Effect<void>;
  readonly runCommand: (command: string) => Effect.Effect<void>;
  /** Waits for the answer. */
  readonly askApproval: (id: string, item: ApprovalFields) => Effect.Effect<string>;
  readonly askQuestion: (id: string, question: string) => Effect.Effect<string>;
}
export type Play = (turn: Turn, agent: Agent) => Effect.Effect<Failure | void>;

/** Providers whose turns are played by the test, one instance for each account. */
export const makeAccounts = (instances: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const turns: Array<Turn> = [];
    const answers = new Map<string, Deferred.Deferred<string>>();
    const decisions: Array<{ readonly id: string; readonly decision: string | undefined }> = [];
    let play: Play = (_, agent) => agent.say("Done.");

    const makeAdapter = (
      instance: string,
      driverName: string,
    ): ProviderAdapter.ProviderAdapter["Service"] => {
      const instanceId = ProviderInstanceId.make(instance);
      const driver = ProviderDriverKind.make(driverName);
      return {
        instanceId,
        driver,
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: Effect.fn("Accounts.openSession")(function* (session) {
          const now = yield* DateTime.now;
          const events = yield* Queue.unbounded<
            ProviderAdapter.ProviderAdapterEvent,
            ProviderAdapter.ProviderAdapterError | Cause.Done
          >();
          const working = new Map<ThreadId, Fiber.Fiber<void>>();
          const run = Effect.fnUntraced(function* (turn: ProviderAdapter.ProviderAdapterTurnInput) {
            const at = yield* DateTime.now;
            const providerTurnId = ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
            const emit = (event: object) =>
              Queue.offer(events, { driver, ...event } as ProviderAdapter.ProviderAdapterEvent);
            let items = 0;
            const item = (fields: object, id: string, nodeId: NodeId = turn.rootNodeId) =>
              emit({
                type: "turn_item.updated",
                turnItem: {
                  id: TurnItemId.make(`item:${id}`),
                  threadId: turn.threadId,
                  runId: turn.runId,
                  nodeId,
                  providerThreadId: turn.providerThread.id,
                  providerTurnId,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: turn.runOrdinal * 100 + ++items,
                  title: null,
                  status: "completed",
                  startedAt: at,
                  completedAt: at,
                  updatedAt: at,
                  ...fields,
                },
              });
            const ask = Effect.fnUntraced(function* (id: string, kind: string, fields: object) {
              const answer = yield* Deferred.make<string>();
              answers.set(id, answer);
              const requestId = RuntimeRequestId.make(id);
              const nodeId = NodeId.make(`node:${id}`);
              const request = {
                id: requestId,
                nodeId,
                providerTurnId,
                nativeRequestRef: { driver, nativeId: id, strength: "strong" },
                kind,
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: session.providerSessionId,
                },
                createdAt: at,
                resolvedAt: null,
              };
              yield* emit({
                type: "node.updated",
                node: {
                  id: nodeId,
                  threadId: turn.threadId,
                  runId: turn.runId,
                  parentNodeId: turn.rootNodeId,
                  rootNodeId: turn.rootNodeId,
                  kind: "approval_request",
                  status: "waiting",
                  countsForRun: false,
                  providerThreadId: turn.providerThread.id,
                  providerTurnId,
                  nativeItemRef: null,
                  runtimeRequestId: requestId,
                  checkpointScopeId: null,
                  startedAt: at,
                  completedAt: null,
                },
              });
              yield* item(
                { requestId, status: "waiting", completedAt: null, ...fields },
                id,
                nodeId,
              );
              yield* emit({
                type: "runtime_request.updated",
                threadId: turn.threadId,
                runtimeRequest: request,
              });
              const given = yield* Deferred.await(answer);
              yield* emit({
                type: "runtime_request.updated",
                threadId: turn.threadId,
                runtimeRequest: { ...request, status: "resolved", resolvedAt: at },
              });
              return given;
            });
            const agent: Agent = {
              say: Effect.fnUntraced(function* (text) {
                const messageId = MessageId.make(`answer:${turn.attemptId}:${items}`);
                yield* emit({
                  type: "message.updated",
                  message: {
                    id: messageId,
                    threadId: turn.threadId,
                    runId: turn.runId,
                    nodeId: turn.rootNodeId,
                    role: "assistant",
                    text,
                    attachments: [],
                    streaming: false,
                    createdBy: "agent",
                    creationSource: "provider",
                    createdAt: at,
                    updatedAt: at,
                  },
                });
                yield* item(
                  { type: "assistant_message", messageId, text, streaming: false },
                  messageId,
                );
              }),
              runCommand: (command) =>
                item(
                  { type: "command_execution", input: command, output: "", exitCode: 0 },
                  `command:${turn.attemptId}:${items}`,
                ),
              askApproval: (id, fields) =>
                ask(id, fields.requestKind ?? "command", {
                  type: "approval_request",
                  requestKind: "command",
                  ...fields,
                }),
              askQuestion: (id, question) =>
                ask(id, "user_input", {
                  type: "user_input_request",
                  questions: [{ id: "one", header: "Question", question, options: [] }],
                }),
            };
            const end = (status: string, failure: Failure | null) =>
              emit({
                type: "turn.terminal",
                providerThreadId: turn.providerThread.id,
                providerTurnId,
                runOrdinal: turn.runOrdinal,
                failureItemOrdinal: turn.runOrdinal * 100 + 99,
                threadDisposition: "reusable",
                status,
                failure:
                  failure === null
                    ? null
                    : { message: "It stopped.", code: null, retryable: false, ...failure },
              });
            const played: Turn = {
              instance,
              model: turn.modelSelection.model,
              threadId: turn.threadId,
              runId: turn.runId,
              prompt: turn.message.text,
            };
            turns.push(played);
            yield* emit({
              type: "provider_turn.updated",
              providerTurn: {
                id: providerTurnId,
                providerThreadId: turn.providerThread.id,
                nodeId: turn.rootNodeId,
                runAttemptId: turn.attemptId,
                nativeTurnRef: { driver, nativeId: `native:${turn.attemptId}`, strength: "strong" },
                ordinal: turn.providerTurnOrdinal,
                status: "running",
                startedAt: at,
                completedAt: null,
              },
            });
            yield* play(played, agent).pipe(
              Effect.flatMap((failure) =>
                failure === undefined ? end("completed", null) : end("failed", failure),
              ),
              Effect.onInterrupt(() => end("interrupted", null)),
              Effect.asVoid,
            );
          });
          const threadOf = (threadId: ThreadId): OrchestrationV2ProviderThread => ({
            id: ProviderThreadId.make(`provider-thread:${instance}:${threadId}`),
            driver,
            providerInstanceId: instanceId,
            providerSessionId: session.providerSessionId,
            appThreadId: threadId,
            ownerNodeId: null,
            nativeThreadRef: {
              driver,
              nativeId: `native:${instance}:${threadId}`,
              strength: "strong",
            },
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          });
          const unused = (name: string) => () => Effect.die(`${name} is not played`);
          return {
            instanceId,
            driver,
            providerSessionId: session.providerSessionId,
            providerSession: {
              id: session.providerSessionId,
              driver,
              providerInstanceId: instanceId,
              status: "ready",
              cwd: session.runtimePolicy.cwd ?? "/bots",
              model: session.modelSelection.model,
              capabilities: CodexProviderCapabilities,
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
            events: Stream.fromQueue(events),
            ensureThread: ({ threadId }) => Effect.succeed(threadOf(threadId)),
            resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
            startTurn: Effect.fnUntraced(function* (turn) {
              working.set(turn.threadId, yield* Effect.forkIn(run(turn), scope));
            }),
            interruptTurn: ({ providerThread }) =>
              Effect.suspend(() => {
                const fiber = working.get(providerThread.appThreadId!);
                return fiber === undefined
                  ? Effect.void
                  : Fiber.interrupt(fiber).pipe(Effect.asVoid);
              }),
            respondToRuntimeRequest: ({ requestId, decision }) =>
              Effect.suspend(() => {
                decisions.push({ id: requestId, decision });
                return Deferred.succeed(answers.get(requestId)!, decision ?? "answered").pipe(
                  Effect.asVoid,
                );
              }),
            unloadThread: () => Effect.void,
            applyModelSelection: () => Effect.void,
            applyThreadTitle: () => Effect.void,
            compactThread: unused("compactThread"),
            steerTurn: unused("steerTurn"),
            stopSubagent: unused("stopSubagent"),
            readThreadSnapshot: unused("readThreadSnapshot"),
            rollbackThread: unused("rollbackThread"),
            forkThread: unused("forkThread"),
          };
        }),
      };
    };
    return {
      adapters: Object.entries(instances).map(([instance, driver]) =>
        makeAdapter(instance, driver),
      ),
      turns: turns as ReadonlyArray<Turn>,
      decisions: decisions as ReadonlyArray<{
        readonly id: string;
        readonly decision: string | undefined;
      }>,
      plays: (next: Play) =>
        Effect.sync(() => {
          play = next;
        }),
    };
  });
export type Accounts = Effect.Success<ReturnType<typeof makeAccounts>>;

/** An account as the provider list shows it. */
export const account = (
  selection: ModelSelection,
  change: {
    readonly signedOut?: true;
    readonly enabled?: false;
    readonly displayName?: string;
  } = {},
): ServerProvider =>
  ({
    instanceId: selection.instanceId,
    driver: ProviderDriverKind.make("codex"),
    displayName: change.displayName ?? selection.instanceId,
    enabled: change.enabled ?? true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: change.signedOut === true ? "unauthenticated" : "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: selection.model, name: selection.model, isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  }) as ServerProvider;

/** Fallback, inbox and rules over real orchestration that runs its turns. */
export const makeResilienceLayer = (options: {
  readonly accounts: Accounts;
  readonly providers?: ReadonlyArray<ServerProvider>;
  /** Share one database to start the server again. */
  readonly sql?: SqlClient.SqlClient;
  /** Leaves what was running as it is, as no restart does. */
  readonly keepsRequests?: true;
  readonly decorateThreadManagement?: ScheduledTaskDepsOptions["decorateThreadManagement"];
}) =>
  BotFallback.layer.pipe(
    Layer.provideMerge(BotService.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        BotIdentity.layer,
        BotMemory.layer,
        BotInbox.layer,
        BotContributions.layerNoRooms,
      ),
    ),
    Layer.provideMerge(BotStore.layer),
    Layer.provide(
      Layer.effect(
        ProviderRegistry.ProviderRegistry,
        Effect.map(ProviderRegistry.ProviderRegistry, (registry) => ({
          ...registry,
          getProviders: Effect.succeed(options.providers ?? []),
        })),
      ).pipe(Layer.provide(ProviderRegistry.layerEmpty)),
    ),
    Layer.provideMerge(
      makeScheduledTaskServiceLayer({
        adapters: options.accounts.adapters,
        settings: {
          providerInstances: Object.fromEntries(
            options.accounts.adapters.map(({ instanceId, driver }) => [
              instanceId,
              { driver, enabled: true },
            ]),
          ),
        },
        runtime: { runEffectWorker: true, recoverOnStartup: options.keepsRequests !== true },
        ...(options.sql === undefined ? {} : { sql: options.sql }),
        ...(options.decorateThreadManagement === undefined
          ? {}
          : { decorateThreadManagement: options.decorateThreadManagement }),
      }),
    ),
    Layer.provideMerge(ServerConfig.layerTest("/repo", { prefix: "t3-bots-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );

/** What a person does, and what they can see. */
export const makeDesk = Effect.gen(function* () {
  const bots = yield* BotService.BotService;
  const store = yield* BotStore.BotStore;
  const inbox = yield* BotContributions.BotInbox;
  const rules = yield* BotContributions.BotRules;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  let sent = 0;

  /** Waits until `read` answers, looking again after every change to a bot or a thread. */
  const until = <A, E>(read: Effect.Effect<A | undefined, E>) =>
    Stream.merge(
      store.changes,
      threads.streamDomainEvents.pipe(Stream.map((_: OrchestrationV2DomainEvent) => undefined)),
    ).pipe(
      Stream.mapEffect(() => read),
      Stream.filter((value) => value !== undefined),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  const recordsOf = (threadId: ThreadId) =>
    threads.getThreadRecords(threadId, ["runs", "turnItems", "messages"]);
  return {
    bots,
    store,
    inbox,
    rules,
    threads,
    until,
    recordsOf,
    ask: (bot: Bot, text: string, change: { readonly threadId?: ThreadId } = {}) =>
      threads.sendToThread({
        projectId: bot.projectId,
        commandId: CommandId.make(`person:${++sent}`),
        threadId: change.threadId ?? bot.threadId,
        messageId: MessageId.make(`person-message:${sent}`),
        text,
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      }),
    /** The person picks a model in the chat. */
    pick: (threadId: ThreadId, modelSelection: ModelSelection) =>
      threads.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make(`person:${++sent}`),
        threadId,
        modelSelection,
      }),
    answer: (threadId: ThreadId, id: string, decision: ProviderApprovalDecision) =>
      threads.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make(`person:${++sent}`),
        threadId,
        requestId: RuntimeRequestId.make(id),
        decision,
      }),
    /** Waits until nothing runs or waits in the chat and it has had `count` turns. */
    settled: (threadId: ThreadId, count: number) =>
      until(
        Effect.map(recordsOf(threadId), ({ runs }) =>
          runs.length >= count &&
          runs.every((run) => ThreadManagementService.isTerminalRunStatus(run.status))
            ? runs
            : undefined,
        ),
      ),
    selectionOf: (threadId: ThreadId) =>
      Effect.map(threads.getThreadShell(threadId), (shell) => shell?.modelSelection),
    notices: (threadId: ThreadId) =>
      Effect.map(recordsOf(threadId), ({ turnItems }) =>
        turnItems.flatMap((item) => (item.type === "system_notice" ? [item.message] : [])),
      ),
    activity: Effect.map(store.listActivity(), (entries) =>
      entries.toReversed().map(({ type, text }) => `${type}: ${text}`),
    ),
  };
});
