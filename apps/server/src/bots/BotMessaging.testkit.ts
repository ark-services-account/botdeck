import {
  type Bot,
  type BotRoomId,
  type BotRoomMessage,
  CommandId,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  type OrchestrationV2ProviderThread,
  type RunId,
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
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as BotContributions from "./BotContributions.ts";
import * as BotFallback from "./BotFallback.ts";
import * as BotIdentity from "./BotIdentity.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotMessaging from "./BotMessaging.ts";
import * as BotRooms from "./BotRooms.ts";
import * as BotService from "./BotService.ts";
import { modelSelection } from "./BotService.testkit.ts";
import * as BotStore from "./BotStore.ts";

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");

export interface Turn {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  /** What the provider was sent, with T3's own notes. */
  readonly prompt: string;
}
type Answer = string | { readonly fails: string; readonly usageLimit?: true };
/** Plays every bot: what a turn ends with. It works until the effect is done. */
export type Play = (turn: Turn) => Effect.Effect<Answer>;

/** A provider whose turns are played by the test, one at a time per thread like a real one. */
export const makePlayedProvider = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const turns: Array<Turn> = [];
  let play: Play = () => Effect.succeed("Done.");

  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: Effect.fn("PlayedProvider.openSession")(function* (session) {
      const now = yield* DateTime.now;
      const events = yield* Queue.unbounded<
        ProviderAdapter.ProviderAdapterEvent,
        ProviderAdapter.ProviderAdapterError | Cause.Done
      >();
      const working = new Map<ThreadId, Fiber.Fiber<void>>();
      const run = Effect.fnUntraced(function* (turn: ProviderAdapter.ProviderAdapterTurnInput) {
        const startedAt = yield* DateTime.now;
        const providerTurnId = ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
        const end = (
          ending: Pick<
            Extract<ProviderAdapter.ProviderAdapterEvent, { readonly type: "turn.terminal" }>,
            "status" | "failure"
          >,
        ) =>
          Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: turn.providerThread.id,
            providerTurnId,
            runOrdinal: turn.runOrdinal,
            failureItemOrdinal: turn.runOrdinal * 100 + 99,
            threadDisposition: "reusable",
            ...ending,
          } as ProviderAdapter.ProviderAdapterEvent);
        yield* Queue.offer(events, {
          type: "provider_thread.updated",
          driver,
          providerThread: { ...turn.providerThread, status: "active", updatedAt: startedAt },
        });
        yield* Queue.offer(events, {
          type: "provider_turn.updated",
          driver,
          providerTurn: {
            id: providerTurnId,
            providerThreadId: turn.providerThread.id,
            nodeId: turn.rootNodeId,
            runAttemptId: turn.attemptId,
            nativeTurnRef: { driver, nativeId: `native:${turn.attemptId}`, strength: "strong" },
            ordinal: turn.providerTurnOrdinal,
            status: "running",
            startedAt,
            completedAt: null,
          },
        });
        yield* play({ threadId: turn.threadId, runId: turn.runId, prompt: turn.message.text }).pipe(
          Effect.flatMap((answer) => {
            if (typeof answer !== "string") {
              return end({
                status: "failed",
                failure: {
                  class: answer.usageLimit === true ? "usage_limit" : "provider_error",
                  message: answer.fails,
                  code: null,
                  retryable: false,
                },
              });
            }
            const messageId = MessageId.make(`answer:${turn.attemptId}`);
            const of = {
              threadId: turn.threadId,
              runId: turn.runId,
              nodeId: turn.rootNodeId,
              text: answer,
              streaming: false,
              updatedAt: startedAt,
            };
            return Queue.offer(events, {
              type: "message.updated",
              driver,
              message: {
                ...of,
                id: messageId,
                role: "assistant",
                attachments: [],
                createdBy: "agent",
                creationSource: "provider",
                createdAt: startedAt,
              },
            }).pipe(
              Effect.andThen(
                Queue.offer(events, {
                  type: "turn_item.updated",
                  driver,
                  turnItem: {
                    ...of,
                    id: TurnItemId.make(`item:${messageId}`),
                    providerThreadId: turn.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turn.runOrdinal * 100 + 1,
                    type: "assistant_message",
                    status: "completed",
                    title: null,
                    messageId,
                    startedAt,
                    completedAt: startedAt,
                  },
                }),
              ),
              Effect.andThen(end({ status: "completed", failure: null })),
            );
          }),
          Effect.onInterrupt(() => end({ status: "interrupted", failure: null })),
          Effect.asVoid,
        );
      });
      const unused = (name: string) => () => Effect.die(`${name} is not played`);
      const threadOf = (threadId: ThreadId): OrchestrationV2ProviderThread => ({
        id: ProviderThreadId.make(`provider-thread:${threadId}`),
        driver,
        providerInstanceId: instanceId,
        providerSessionId: session.providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: `native:${threadId}`, strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      });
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
          turns.push({
            threadId: turn.threadId,
            runId: turn.runId,
            prompt: turn.message.text,
          });
          working.set(turn.threadId, yield* Effect.forkIn(run(turn), scope));
        }),
        interruptTurn: ({ providerThread }) =>
          Effect.suspend(() => {
            const fiber = working.get(providerThread.appThreadId!);
            return fiber === undefined ? Effect.void : Fiber.interrupt(fiber).pipe(Effect.asVoid);
          }),
        unloadThread: () => Effect.void,
        applyModelSelection: () => Effect.void,
        applyThreadTitle: () => Effect.void,
        compactThread: unused("compactThread"),
        steerTurn: unused("steerTurn"),
        respondToRuntimeRequest: unused("respondToRuntimeRequest"),
        stopSubagent: unused("stopSubagent"),
        readThreadSnapshot: unused("readThreadSnapshot"),
        rollbackThread: unused("rollbackThread"),
        forkThread: unused("forkThread"),
      };
    }),
  };
  return {
    adapter,
    /** Every turn started so far, in order. */
    turns: turns as ReadonlyArray<Turn>,
    plays: (next: Play) =>
      Effect.sync(() => {
        play = next;
      }),
  };
});
export type PlayedProvider = Effect.Success<typeof makePlayedProvider>;

/** The bots with rooms and messages, over real orchestration that runs its turns. */
export const makeMessagingLayer = (options: {
  readonly provider: PlayedProvider;
  /** Share one database to start the server again. */
  readonly sql?: SqlClient.SqlClient;
  readonly continuesAfterRestart?: boolean;
}) =>
  BotMessaging.layer.pipe(
    Layer.provide(BotFallback.layer),
    Layer.provide(ProviderRegistry.layerEmpty),
    Layer.provideMerge(BotService.layer),
    Layer.provideMerge(Layer.mergeAll(BotIdentity.layer, BotMemory.layer, BotRooms.layer)),
    Layer.provideMerge(BotStore.layer),
    Layer.provide(BotContributions.layerNoInbox),
    Layer.provideMerge(
      makeScheduledTaskServiceLayer({
        adapters: [options.provider.adapter],
        runtime: {
          runEffectWorker: true,
          recoverOnStartup: true,
          continueThreadsAfterServerUpdate: options.continuesAfterRestart === true,
        },
        ...(options.sql === undefined ? {} : { sql: options.sql }),
      }),
    ),
    Layer.provideMerge(ServerConfig.layerTest("/repo", { prefix: "t3-bots-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );

/** What a person, or a bot's tool call, does in a test. */
export const makeTeam = Effect.gen(function* () {
  const bots = yield* BotService.BotService;
  const store = yield* BotStore.BotStore;
  const rooms = yield* BotContributions.BotRooms;
  const messaging = yield* BotMessaging.BotMessaging;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  let sent = 0;

  /** Waits for a change to a bot or to a thread that makes `read` answer. */
  const until = <A, E>(read: Effect.Effect<A | undefined, E>) =>
    Stream.merge(
      store.changes,
      Stream.map(threads.streamDomainEvents, () => undefined),
    ).pipe(
      Stream.mapEffect(() => read),
      Stream.filter((value) => value !== undefined),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  const messagesIn = (roomId: BotRoomId) =>
    rooms.subscribeMessages({ roomId }).pipe(
      Stream.runHead,
      Effect.map((result) => Option.getOrThrow(result).messages),
    );
  return {
    bots,
    store,
    rooms,
    messaging,
    threads,
    until,
    messagesIn,
    hire: (name: string) => bots.create({ name, modelSelection }),
    /** The person writes in the bot's chat. */
    ask: (bot: Bot, text: string) =>
      threads.sendToThread({
        projectId: bot.projectId,
        commandId: CommandId.make(`person:${++sent}`),
        threadId: bot.threadId,
        messageId: MessageId.make(`person-message:${sent}`),
        text,
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      }),
    /** Waits until nobody works for the room, then reads it as `author: text` lines. */
    transcript: Effect.fnUntraced(function* (roomId: BotRoomId) {
      yield* until(
        Effect.map(rooms.list(), (list) =>
          list.find((room) => room.id === roomId)?.workingBotIds.length === 0 ? true : undefined,
        ),
      );
      const names = new Map((yield* bots.list()).map((bot) => [bot.id, bot.name]));
      const author = ({ author }: BotRoomMessage) =>
        author.type === "bot" ? (names.get(author.botId) ?? "?") : author.type;
      return (yield* messagesIn(roomId)).map((message) => `${author(message)}: ${message.text}`);
    }),
    activity: Effect.map(store.listActivity(), (entries) =>
      entries.toReversed().map(({ type, text }) => `${type}: ${text}`),
    ),
  };
});
export type Team = Effect.Success<typeof makeTeam>;

/** A turn that the test ends when it wants to. */
export const makeHeld = Effect.map(
  Effect.all({ started: Deferred.make<void>(), answer: Deferred.make<Answer>() }),
  ({ started, answer }) => ({
    started: Deferred.await(started),
    ends: (value: Answer) => Deferred.succeed(answer, value),
    play: Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(answer))),
  }),
);
