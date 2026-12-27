import {
  type BotFallbackState,
  type BotId,
  BotsError,
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

/** How long a model is left alone when nothing says when it works again. */
const RETRY_AFTER_MS = 30 * 60_000;
/** A reset closer than this has passed already, or would only start the next failure. */
const RESET_MIN_MS = 60_000;
/** How far back a restart looks for turns that failed while nobody was watching. */
const CATCH_UP_MS = 10 * 60_000;

/** What a turn can contain without having done anything. */
const NOTHING_DONE = new Set<OrchestrationV2TurnItem["type"]>([
  "user_message",
  "notification",
  "reasoning",
  "error",
  "handoff",
  "system_notice",
  "compaction",
  "checkpoint",
]);

const CARRY_ON = `Your last turn stopped halfway: the model you were using could not go on. You have another model now, and the conversation so far.

Carry on from where it stopped. Some of the work is done already, so look at what is there first. Do not repeat anything that sends, posts, pays, deletes or changes something outside this conversation unless you have checked that it did not happen.`;

/** What puts a model out of reach for a while. No other failure is a reason to move. */
type Trouble = "usage limit" | "sign-in";
export function troubleOf(failure: OrchestrationV2ProviderFailure | null): Trouble | null {
  if (failure === null) return null;
  if (failure.class === "usage_limit") return "usage limit";
  return failure.signedOut === true ? "sign-in" : null;
}

const sameModel = (left: ModelSelection, right: ModelSelection) =>
  left.instanceId === right.instanceId && left.model === right.model;

/** `null` is the bot's own model, a number its place in `fallbacks`. */
type Place = number | null;
const modelAt = (bot: BotStore.BotRecord, place: Place) =>
  place === null ? bot.modelSelection : (bot.fallbacks[place] ?? bot.modelSelection);
const placeOf = (bot: BotStore.BotRecord): Place =>
  bot.fallbackState !== null && bot.fallbacks[bot.fallbackState.index] !== undefined
    ? bot.fallbackState.index
    : null;

function waitText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 90) return `about ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `about ${hours} hours` : `about ${Math.round(hours / 24)} days`;
}
const clockText = (at: number) =>
  `${DateTime.formatIso(DateTime.makeUnsafe(at)).slice(0, 16).replace("T", " ")} UTC`;

const fallbackCommandId = (runId: RunId) => CommandId.make(`bot-fallback:${runId}`);

export class BotFallback extends Context.Service<
  BotFallback,
  {
    /**
     * Whether another turn does the work this one failed at, on another model. Decides it when
     * nothing has yet, and gives the same answer ever after. What the failed turn was asked for is
     * then answered by the new one.
     */
    readonly takesOver: (run: OrchestrationV2Run) => Effect.Effect<boolean, BotsError>;
  }
>()("t3/bots/BotFallback") {}

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const { exclusively } = yield* BotService.BotService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const sql = yield* SqlClient.SqlClient;
  const eventSink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const random = yield* SecureRandom.SecureRandom;
  const { getProviders: providers } = yield* ProviderRegistry.ProviderRegistry;

  const commandId = Effect.map(random.uuidV4(), (id) => CommandId.make(`bots:${id}`));
  const nowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);
  const isoAt = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));

  /**
   * When each model works again, whichever bot found out. Lost on a restart, when the worst that
   * can happen is one more failed try; when a bot's own model does is stored with the bot.
   */
  const outUntil = new Map<string, number>();
  const modelKey = ({ instanceId, model }: ModelSelection) => `${instanceId}\n${model}`;
  const freeAt = (selection: ModelSelection) =>
    Math.max(
      outUntil.get(modelKey(selection)) ?? 0,
      // A lost sign-in is the account's, so it takes all its models along.
      outUntil.get(selection.instanceId) ?? 0,
    );
  const ownFreeAt = (bot: BotStore.BotRecord) =>
    Math.max(
      freeAt(bot.modelSelection),
      bot.fallbackState?.retryAt == null ? 0 : Date.parse(bot.fallbackState.retryAt),
    );

  const nameOf = Effect.fn("BotFallback.nameOf")(function* (selection: ModelSelection) {
    const provider = (yield* providers).find(
      ({ instanceId }) => instanceId === selection.instanceId,
    );
    const model = provider?.models.find(({ slug }) => slug === selection.model)?.name;
    return `${model ?? selection.model} (${provider?.displayName ?? selection.instanceId})`;
  });

  const usable = Effect.fn("BotFallback.usable")(function* (
    bot: BotStore.BotRecord,
    selection: ModelSelection,
  ) {
    const enabled = yield* threads.isProviderInstanceEnabledForProject({
      projectId: bot.projectId,
      instanceId: selection.instanceId,
    });
    if (!enabled) return false;
    const known = yield* providers;
    if (known.length === 0) return true;
    const provider = known.find(({ instanceId }) => instanceId === selection.instanceId);
    return (
      provider !== undefined &&
      provider.enabled &&
      provider.installed &&
      provider.availability !== "unavailable" &&
      provider.auth.status !== "unauthenticated"
    );
  });

  /** The first model in the bot's order that may work now, or undefined. */
  const nextPlace = Effect.fn("BotFallback.nextPlace")(function* (
    bot: BotStore.BotRecord,
    now: number,
  ): Effect.fn.Return<Place | undefined> {
    const places: ReadonlyArray<Place> = [null, ...bot.fallbacks.keys()];
    for (const place of places) {
      const selection = modelAt(bot, place);
      const free = place === null ? ownFreeAt(bot) : freeAt(selection);
      if (free <= now && (yield* usable(bot, selection))) return place;
    }
    return undefined;
  });

  const liveShell = Effect.fn("BotFallback.liveShell")(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId);
    return shell !== null && shell.archivedAt === null && shell.deletedAt == null ? shell : null;
  });
  const isBusy = Effect.fn("BotFallback.isBusy")(function* (threadId: ThreadId) {
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
      runStatuses: ["queued", ...ThreadManagementService.ACTIVE_RUN_STATUSES],
    });
    return runs.length > 0;
  });

  /** Puts an idle thread on the bot's current model. A busy one follows when its turn ends. */
  const align = Effect.fn("BotFallback.align")(function* (
    bot: BotStore.BotRecord,
    threadId: ThreadId,
  ) {
    const wanted = modelAt(bot, placeOf(bot));
    const shell = yield* liveShell(threadId);
    if (shell === null || modelSelectionsEqual(shell.modelSelection, wanted)) return;
    if (yield* isBusy(threadId)) return;
    yield* threads.dispatch({
      type: "thread.model-selection.set",
      commandId: yield* commandId,
      threadId,
      modelSelection: wanted,
    });
  });
  const alignLogged = (bot: BotStore.BotRecord, threadId: ThreadId) =>
    align(bot, threadId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not change a bot's model in one chat.", { threadId }, cause),
      ),
    );
  const alignRooms = Effect.fn("BotFallback.alignRooms")(function* (bot: BotStore.BotRecord) {
    for (const threadId of yield* store.threadIds(bot.id)) {
      if (threadId !== bot.threadId) yield* alignLogged(bot, threadId);
    }
  });

  const isSwitching = Effect.fn("BotFallback.isSwitching")(function* (botId: BotId) {
    const rows = yield* sql`
      SELECT run_id FROM bot_fallback_runs WHERE bot_id = ${botId} AND action = 'pending' LIMIT 1
    `;
    return rows.length > 0;
  });

  /**
   * A model picked in the bot's chat becomes the bot's own. Every switch made here is saved on the
   * bot before the thread changes, so a home thread on any other model was changed by the person.
   */
  const adoptPick = Effect.fn("BotFallback.adoptPick")(function* (bot: BotStore.BotRecord) {
    const place = placeOf(bot);
    const expected = modelAt(bot, place);
    const picked = (yield* liveShell(bot.threadId))?.modelSelection;
    if (picked === undefined || (yield* isSwitching(bot.id))) return bot;
    if (place === null ? modelSelectionsEqual(picked, expected) : sameModel(picked, expected)) {
      return bot;
    }
    const next = yield* store.update(bot.id, { modelSelection: picked, fallbackState: null });
    yield* alignRooms(next);
    return next;
  });

  const notice = Effect.fn("BotFallback.notice")(
    function* (run: OrchestrationV2Run, message: string) {
      const now = yield* DateTime.now;
      const id = fallbackCommandId(run.id);
      yield* eventSink.write({
        events: [
          {
            id: yield* ids.allocate.event({ threadId: run.threadId, commandId: id }),
            type: "turn-item.updated",
            threadId: run.threadId,
            runId: run.id,
            ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
            providerInstanceId: run.providerInstanceId,
            occurredAt: now,
            payload: {
              id: ids.derive.runSignalTurnItem({ runId: run.id, signal: "bot-fallback" }),
              threadId: run.threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              // EventSink allocates the real position.
              ordinal: 0,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              message,
            },
          },
        ],
      });
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not write a notice in a bot's chat.", cause),
    ),
  );

  const record = Effect.fn("BotFallback.record")(function* (
    run: OrchestrationV2Run,
    bot: BotStore.BotRecord,
    row: {
      readonly from: Place;
      readonly to: Place;
      readonly action: "pending" | "resent" | "carried-on" | "exhausted" | "superseded" | "failed";
      readonly reason: string;
    },
  ) {
    yield* sql`
      INSERT INTO bot_fallback_runs
        (run_id, bot_id, thread_id, from_index, to_index, action, reason, created_at)
      VALUES (${run.id}, ${bot.id}, ${run.threadId}, ${row.from}, ${row.to}, ${row.action},
        ${row.reason}, ${isoAt(yield* nowMs)})
      ON CONFLICT (run_id) DO UPDATE SET from_index = excluded.from_index,
        to_index = excluded.to_index, action = excluded.action, reason = excluded.reason
    `;
  });

  /** What the new turn is told: the message again, or to carry on when anything was done already. */
  const workOf = (
    run: OrchestrationV2Run,
    items: ReadonlyArray<OrchestrationV2TurnItem>,
    messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
    failure: OrchestrationV2ProviderFailure,
  ) => {
    const started = items.some(
      (item) =>
        !NOTHING_DONE.has(item.type) &&
        // Claude also says it as an answer.
        !(
          item.type === "assistant_message" &&
          (item.text.trim() === "" || item.text.trim() === failure.message.trim())
        ),
    );
    const asked = messages
      .filter(({ role, runId }) => role === "user" && runId === run.id)
      .toSorted((left, right) => DateTime.Order(left.createdAt, right.createdAt));
    const text = asked
      .map((message) => message.text)
      .filter((part) => part.trim() !== "")
      .join("\n\n");
    const attachments = asked.flatMap((message) => message.attachments);
    const again =
      !started &&
      (text !== "" || attachments.length > 0) &&
      asked.every((message) => message.delegatedCompletion === undefined);
    const context = asked.length === 1 ? asked[0]!.context : undefined;
    return again
      ? ({ action: "resent", text, attachments, context } as const)
      : ({ action: "carried-on", text: CARRY_ON, attachments: [], context: undefined } as const);
  };

  /** Messages that wait behind the failed turn go to the new model too, after the resent one. */
  const releaseQueue = Effect.fn("BotFallback.releaseQueue")(function* (
    threadId: ThreadId,
    from: ModelSelection,
    to: ModelSelection,
    resent: MessageId,
  ) {
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
      runStatuses: ["queued"],
    });
    const queued = runs.filter((run) => run.userMessageId !== resent);
    if (queued.length === 0) return;
    const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageIds: queued.map((run) => run.userMessageId),
    });
    for (const run of queued) {
      const message = messages.find(({ id }) => id === run.userMessageId);
      if (
        message === undefined ||
        message.followsThreadSelection === true ||
        message.notification !== undefined ||
        message.text.trim() === "" ||
        !sameModel(run.modelSelection, from)
      ) {
        continue;
      }
      yield* threads
        .dispatch({
          type: "queued-run.edit",
          commandId: yield* commandId,
          threadId,
          runId: run.id,
          text: message.text,
          ...(message.context === undefined ? {} : { context: message.context }),
          modelSelection: to,
        })
        .pipe(
          // Its turn then fails on the old model and is moved like this one.
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not move a waiting message.", { runId: run.id }, cause),
          ),
        );
    }
    if (runs.some((run) => run.queueHeld === true)) {
      yield* threads.dispatch({ type: "queue.resume", commandId: yield* commandId, threadId });
    }
  });

  const isCompaction = (messages: ReadonlyArray<OrchestrationV2ConversationMessage>) =>
    messages.some(
      (message) =>
        message.role === "user" &&
        (message.idleCompaction !== undefined || /^\/compact\b/.test(message.text.trim())),
    );

  const takeOver = Effect.fn("BotFallback.takeOver")(function* (run: OrchestrationV2Run) {
    if (run.status !== "failed") return false;
    const rows = yield* sql<{ readonly action: string }>`
      SELECT action FROM bot_fallback_runs WHERE run_id = ${run.id}
    `;
    const action = rows[0]?.action;
    if (action !== undefined && action !== "pending") {
      return action === "resent" || action === "carried-on";
    }
    const found = yield* store.findByThread(run.threadId);
    if (found === null || (found.fallbacks.length === 0 && found.fallbackState === null)) {
      return false;
    }
    if ((yield* liveShell(run.threadId)) === null) return false;
    const { turnItems, messages } = yield* threads.getThreadRecords(
      run.threadId,
      ["turnItems", "messages"],
      { turnItemRunIds: [run.id], messageRunIds: [run.id] },
    );
    const failure = latestRootProviderFailure(run, turnItems);
    const trouble = troubleOf(failure);
    if (failure === null || trouble === null || isCompaction(messages)) return false;

    const now = yield* nowMs;
    const reset = failure.resetAt == null ? Number.NaN : Date.parse(failure.resetAt);
    const until = reset > now + RESET_MIN_MS ? reset : now + RETRY_AFTER_MS;
    outUntil.set(
      trouble === "sign-in" ? run.modelSelection.instanceId : modelKey(run.modelSelection),
      until,
    );

    const bot = yield* adoptPick(found);
    const from = placeOf(bot);
    const work = workOf(run, turnItems, messages, failure);
    const command = fallbackCommandId(run.id);
    const messageId = MessageId.make(`bot-fallback:${run.id}`);
    const sent = Effect.fnUntraced(function* (to: Place) {
      // Whoever asked for the failed turn is answered by this one.
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE bot_deliveries SET message_id = ${messageId}
            WHERE message_id = ${run.userMessageId} AND status = 'sent'
          `;
          yield* record(run, bot, { from, to, action: work.action, reason: trouble });
        }),
      );
      yield* releaseQueue(run.threadId, run.modelSelection, modelAt(bot, to), messageId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not send on what waits for a bot.", { runId: run.id }, cause),
        ),
      );
    });
    // The server stopped between sending the message and noting it.
    if (yield* threads.hasReceipt(command)) {
      yield* sent(from);
      return true;
    }
    // Only when catching up after a restart: the person has gone on without this turn.
    const { runs } = yield* threads.getThreadRecords(run.threadId, ["runs"], {
      latestRunLimit: 20,
    });
    const failedAt = run.completedAt === null ? now : DateTime.toEpochMillis(run.completedAt);
    if (
      runs.some(
        (other) =>
          other.ordinal > run.ordinal && DateTime.toEpochMillis(other.requestedAt) > failedAt,
      )
    ) {
      yield* record(run, bot, { from, to: from, action: "superseded", reason: trouble });
      return false;
    }

    const why = trouble === "usage limit" ? "reached its usage limit" : "cannot use its account";
    const failedName = yield* nameOf(run.modelSelection);
    // Another of the bot's chats may have moved it already; then this one only follows.
    const current = modelAt(bot, from);
    const follows =
      !sameModel(current, run.modelSelection) &&
      freeAt(current) <= now &&
      (yield* usable(bot, current));
    const to = follows ? from : yield* nextPlace(bot, now);
    if (to === undefined) {
      const [first] = [
        { selection: bot.modelSelection, at: ownFreeAt(bot) },
        ...[...bot.fallbacks, run.modelSelection].map((selection) => ({
          selection,
          at: freeAt(selection),
        })),
      ]
        .filter(({ at }) => at > now)
        .toSorted((left, right) => left.at - right.at);
      const wait = first === undefined ? RETRY_AFTER_MS : first.at - now;
      const text = `${failedName} ${why}, and ${bot.name} has no other model that works now. The first to try again is ${yield* nameOf(first?.selection ?? run.modelSelection)}, in ${waitText(wait)} (${clockText(now + wait)}).`;
      yield* record(run, bot, { from, to: from, action: "exhausted", reason: trouble });
      yield* notice(run, text);
      yield* store.recordActivity({ botId: bot.id, type: "fallback", text });
      return false;
    }

    const target = modelAt(bot, to);
    const ownFree = ownFreeAt(bot);
    const state: BotFallbackState | null =
      to === null || follows
        ? bot.fallbackState
        : {
            index: to,
            reason: `${failedName} ${why}.`,
            since: bot.fallbackState?.since ?? isoAt(now),
            retryAt: isoAt(ownFree > now ? ownFree : now + RETRY_AFTER_MS),
          };
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* record(run, bot, { from, to, action: "pending", reason: trouble });
        if (!follows) {
          yield* store.update(bot.id, { fallbackState: to === null ? null : state });
        }
      }),
    );
    const back =
      to === null || state?.retryAt == null
        ? ""
        : ` It tries ${yield* nameOf(bot.modelSelection)} again in ${waitText(Math.max(RESET_MIN_MS, Date.parse(state.retryAt) - now))}.`;
    const summary = `${failedName} ${why}. ${bot.name} goes on with ${yield* nameOf(target)}.${back}`;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: command,
      messageId,
      threadId: run.threadId,
      text: work.text,
      attachments: work.attachments,
      ...(work.context === undefined ? {} : { context: work.context }),
      ...(run.outputSchema === undefined ? {} : { outputSchema: run.outputSchema }),
      notification: { source: { kind: "system" }, outcome: "updated", summary },
      modelSelection: target,
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
    yield* sent(to);
    if (!follows) {
      yield* store.recordActivity({
        botId: bot.id,
        type: to === null ? "fallback-ended" : "fallback",
        text: summary,
      });
      const moved = yield* store.find(bot.id);
      if (moved !== null) {
        for (const threadId of yield* store.threadIds(bot.id)) {
          if (threadId !== run.threadId) yield* alignLogged(moved, threadId);
        }
      }
    }
    return true;
  });

  const takesOver: BotFallback["Service"]["takesOver"] = Effect.fn("BotFallback.takesOver")(
    function* (run) {
      return yield* takeOver(run).pipe(
        Effect.onError((cause) =>
          Effect.gen(function* () {
            // The server is stopping. What it had decided stays pending for the next start.
            if (Cause.hasInterrupts(cause)) return;
            yield* Effect.logError(
              "Could not move a bot to another model.",
              { runId: run.id },
              cause,
            );
            const rows = yield* sql`
              UPDATE bot_fallback_runs SET action = 'failed'
              WHERE run_id = ${run.id} AND action = 'pending' RETURNING run_id
            `;
            if (rows.length > 0) {
              yield* notice(
                run,
                "Could not go on with another model. Choose one below and send the message again.",
              );
            }
          }).pipe(Effect.ignore),
        ),
        Effect.mapError(
          (cause) =>
            new BotsError({
              code: "internal",
              message: "Could not move the bot to another model.",
              cause,
            }),
        ),
      );
    },
    exclusively,
  );

  /** Back to the bot's own model once it should work again, and only between turns. */
  const returnToOwn = Effect.fn("BotFallback.returnToOwn")(function* (id: BotId) {
    const bot = yield* store.find(id);
    const retryAt = bot?.fallbackState?.retryAt;
    if (bot === null || bot.fallbackState === null || retryAt == null) return;
    const now = yield* nowMs;
    if (Date.parse(retryAt) > now || (yield* isSwitching(id)) || (yield* isBusy(bot.threadId))) {
      return;
    }
    if (freeAt(bot.modelSelection) > now || !(yield* usable(bot, bot.modelSelection))) {
      yield* store.update(id, {
        fallbackState: {
          ...bot.fallbackState,
          retryAt: isoAt(Math.max(freeAt(bot.modelSelection), now + RETRY_AFTER_MS)),
        },
      });
      return;
    }
    // The thread first: after a crash in between, it reads as the person picking this same model.
    yield* align({ ...bot, fallbackState: null }, bot.threadId);
    const own = yield* store.update(id, { fallbackState: null });
    yield* store.recordActivity({
      botId: id,
      type: "fallback-ended",
      text: `${bot.name} is back on ${yield* nameOf(bot.modelSelection)}.`,
    });
    yield* alignRooms(own);
  });

  const logged = (message: string) =>
    Effect.catchCause((cause) => Effect.logWarning(message, cause));
  const returnLogged = (id: BotId) =>
    returnToOwn(id).pipe(exclusively, logged("Could not put a bot back on its own model."));

  const runEnded = Effect.fn("BotFallback.runEnded")(function* (run: OrchestrationV2Run) {
    if (run.status === "failed") yield* takesOver(run).pipe(Effect.ignore);
    if (run.status === "completed") {
      outUntil.delete(modelKey(run.modelSelection));
      outUntil.delete(run.modelSelection.instanceId);
    }
    const bot = yield* store.findByThread(run.threadId);
    if (bot === null) return;
    if (bot.fallbackState !== null) yield* returnLogged(bot.id);
    // A room chat that was busy when the bot changed models.
    if (bot.threadId !== run.threadId) {
      yield* store.find(bot.id).pipe(
        Effect.flatMap((latest) =>
          latest === null ? Effect.void : alignLogged(latest, run.threadId),
        ),
        exclusively,
      );
    }
  });
  const picked = Effect.fn("BotFallback.picked")(function* (threadId: ThreadId) {
    yield* Effect.gen(function* () {
      const bot = yield* store.findByThread(threadId);
      if (bot !== null && bot.threadId === threadId) yield* adoptPick(bot);
    }).pipe(exclusively);
  });

  const watch = Stream.runForEach(threads.streamDomainEvents, (event) => {
    switch (event.type) {
      case "run.updated":
        return ThreadManagementService.isTerminalRunStatus(event.payload.status)
          ? runEnded(event.payload).pipe(logged("Could not follow up a bot's turn."))
          : Effect.void;
      case "thread.model-selection-updated":
      case "thread.provider-switched":
        return picked(event.threadId).pipe(logged("Could not save the model picked for a bot."));
      default:
        return Effect.void;
    }
  });

  /** Turns that failed just before the server stopped, then models picked meanwhile. */
  const catchUp = Effect.gen(function* () {
    const since = isoAt((yield* nowMs) - CATCH_UP_MS);
    for (const bot of yield* store.list()) {
      const pending = yield* sql<{ readonly runId: string; readonly threadId: string }>`
        SELECT run_id AS "runId", thread_id AS "threadId" FROM bot_fallback_runs
        WHERE bot_id = ${bot.id} AND action = 'pending'
      `;
      for (const { runId, threadId } of pending) {
        const { runs } = yield* threads.getThreadRecords(ThreadId.make(threadId), ["runs"], {
          runIds: [RunId.make(runId)],
        });
        yield* Effect.forEach(runs, (run) => takesOver(run).pipe(Effect.ignore), { discard: true });
      }
      for (const threadId of yield* store.threadIds(bot.id)) {
        if ((yield* liveShell(threadId)) === null) continue;
        const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
          includeLatestExecutedRun: true,
          runStatuses: ["running"],
        });
        for (const run of runs) {
          if (run.completedAt !== null && DateTime.formatIso(run.completedAt) >= since) {
            yield* takesOver(run).pipe(Effect.ignore);
          }
        }
      }
      yield* picked(bot.threadId);
    }
  }).pipe(logged("Could not check which bots need another model."));

  /** The return times already acted on. A bot still away then is working, and its turn's end tells. */
  const tried = new Map<BotId, string>();
  const nextReturn = Effect.gen(function* () {
    const next = (yield* store.list())
      .flatMap(({ id, fallbackState }) =>
        fallbackState?.retryAt == null || tried.get(id) === fallbackState.retryAt
          ? []
          : [{ id, retryAt: fallbackState.retryAt }],
      )
      .toSorted((left, right) => left.retryAt.localeCompare(right.retryAt))[0];
    if (next === undefined) return yield* Effect.never;
    yield* Effect.sleep(Math.max(0, Date.parse(next.retryAt) - (yield* nowMs)));
    tried.set(next.id, next.retryAt);
    yield* returnLogged(next.id);
    yield* store.notifyChanged;
  }).pipe(logged("Could not tell when a bot is due back."));
  const returns = store.changes.pipe(
    Stream.switchMap(() => Stream.fromEffect(nextReturn)),
    Stream.runDrain,
  );

  yield* forkParked(
    Effect.all([watch, Effect.andThen(catchUp, returns)], {
      concurrency: "unbounded",
      discard: true,
    }),
  );

  return BotFallback.of({ takesOver });
});

export const layer = Layer.effect(BotFallback, make).pipe(Layer.provide(IdAllocator.layer));
