import {
  type BotId,
  BotsError,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as BotChains from "./BotChains.ts";
import * as BotStore from "./BotStore.ts";

/** Why a bot's limits hold for a thread. */
export interface BotLimit {
  readonly botId: BotId;
  /**
   * `own`: the bot works in it. `started`: a bot started it, or started what started it, and it
   * stays so for good. `asked`: the person's thread, working on something a bot wrote to it.
   */
  readonly why: "own" | "started" | "asked";
}

/**
 * Whose limits a thread works under. A bot can reach T3's tools through any thread it starts or
 * writes to, so what a bot may not do itself those may not do for it.
 */
export class BotLimits extends Context.Service<
  BotLimits,
  {
    /** Null for the person's own threads. */
    readonly of: (threadId: ThreadId) => Effect.Effect<BotLimit | null, BotsError>;
    /** Every thread that counts as this bot's when its routines are counted. */
    readonly threadsOf: (botId: BotId) => Effect.Effect<ReadonlySet<ThreadId>, BotsError>;
    /** Records that work under a bot's limits in `by` started `threadId`. */
    readonly started: (threadId: ThreadId, by: ThreadId) => Effect.Effect<void, BotsError>;
    /** Pays for threads or messages that `threadId` is about to start with T3's own tools. */
    readonly spend: (
      threadId: ThreadId,
      count: number,
    ) => Effect.Effect<"spent" | "exhausted" | "stopped", BotsError>;
    /** The chain that the thread's turn in progress, or `from`, must spend from. */
    readonly chainOf: (
      threadId: ThreadId,
      from?: RunId,
    ) => Effect.Effect<{ readonly chainId: string; readonly runId: RunId | null }, BotsError>;
    /** What the runs were asked, the newest first in each. */
    readonly promptsOf: (
      threadId: ThreadId,
      runIds: ReadonlyArray<RunId>,
    ) => Effect.Effect<Map<RunId | null, Array<OrchestrationV2ConversationMessage>>, BotsError>;
  }
>()("t3/bots/BotLimits") {}

/** How far back to look for the person's message that led to a turn an agent started itself. */
const RUNS_SEARCHED = 50;

const isBotsError = Schema.is(BotsError);
const failingWith =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, BotsError, R> =>
    Effect.mapError(effect, (cause) =>
      isBotsError(cause) ? cause : new BotsError({ code: "internal", message, cause }),
    );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* BotStore.BotStore;
  const chains = yield* BotChains.BotChains;
  const routines = yield* ScheduledTaskService.ScheduledTaskService;
  const threads = yield* ThreadManagementService.ThreadManagementService;

  const recordOf = Effect.fn("BotLimits.recordOf")(function* (threadId: ThreadId) {
    const rows = yield* sql<{ readonly botId: BotId; readonly chainId: string }>`
      SELECT bot_id AS "botId", chain_id AS "chainId" FROM bot_started_threads
      WHERE thread_id = ${threadId}
    `;
    return rows[0] ?? null;
  }, failingWith("Could not tell which bot started this thread."));

  const promptsOf: BotLimits["Service"]["promptsOf"] = Effect.fn("BotLimits.promptsOf")(function* (
    threadId,
    runIds,
  ) {
    const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageRunIds: runIds,
      messageRoles: ["user"],
    });
    return Map.groupBy(
      messages.toSorted(
        (left, right) =>
          DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt),
      ),
      (message) => message.runId,
    );
  }, failingWith("Could not read what this turn was asked."));

  /** The thread's turn in progress, or `from`, and then what led to it, with what each was asked. */
  const turnsBefore = Effect.fn("BotLimits.turnsBefore")(function* (
    threadId: ThreadId,
    from?: RunId,
  ) {
    const records = yield* threads.getThreadRecords(threadId, ["runs"], {
      latestRunLimit: RUNS_SEARCHED,
      runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
    });
    const newestFirst = records.runs
      .filter((run) => run.status !== "queued")
      .toSorted((left, right) => right.ordinal - left.ordinal);
    const active =
      newestFirst.find((run) =>
        from === undefined ? ThreadManagementService.isActiveRun(run) : run.id === from,
      ) ?? newestFirst[0];
    const prompts = yield* promptsOf(
      threadId,
      newestFirst.map((run) => run.id),
    );
    const byId = new Map(newestFirst.map((run) => [run.id, run]));
    const turns: Array<ReadonlyArray<OrchestrationV2ConversationMessage>> = [];
    let run = active;
    while (run !== undefined) {
      const current: OrchestrationV2Run = run;
      turns.push(prompts.get(current.id) ?? []);
      const earlier: OrchestrationV2Run | undefined =
        current.restartContinuationOfRunId === undefined
          ? undefined
          : byId.get(current.restartContinuationOfRunId);
      run = earlier ?? newestFirst.find((candidate) => candidate.ordinal < current.ordinal);
    }
    return { runId: active?.id ?? null, turns };
  }, failingWith("Could not read what this turn was asked."));

  const shellOf = (threadId: ThreadId) =>
    threads
      .getThreadShell(threadId)
      .pipe(failingWith("Could not tell whether a bot's limits hold for this thread."));

  /** A bot's by what it is, whatever it is doing now. */
  const standing = Effect.fn("BotLimits.standing")(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<BotLimit | null, BotsError> {
    const seen = new Set<ThreadId>();
    let current: ThreadId | null = threadId;
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      const bot = yield* store.findByThread(current);
      if (bot !== null) return { botId: bot.id, why: current === threadId ? "own" : "started" };
      const record = yield* recordOf(current);
      if (record !== null) return { botId: record.botId, why: "started" };
      const shell: Effect.Success<ReturnType<typeof shellOf>> = yield* shellOf(current);
      // What an agent split off from a thread goes on under its limits. The person's fork is new.
      current =
        shell !== null &&
        (shell.lineage.relationshipToParent === "subagent" || shell.createdBy !== "user")
          ? shell.lineage.parentThreadId
          : null;
    }
    return null;
  });

  const limitOf = Effect.fn("BotLimits.limitOf")(function* (
    threadId: ThreadId,
    asking: ReadonlySet<ThreadId>,
  ): Effect.fn.Return<BotLimit | null, BotsError> {
    const fixed = yield* standing(threadId);
    if (fixed !== null) return fixed;
    if ((yield* shellOf(threadId)) === null) return null;
    const seen = new Set([...asking, threadId]);
    for (const messages of (yield* turnsBefore(threadId)).turns) {
      for (const { createdBy, senderThreadId } of messages) {
        if (createdBy !== "agent" || senderThreadId === undefined || seen.has(senderThreadId))
          continue;
        const sender = yield* limitOf(senderThreadId, seen);
        if (sender !== null) return { botId: sender.botId, why: "asked" };
      }
      // A turn T3 or an agent started belongs to whatever came before it.
      if (messages.some((message) => message.createdBy === "user")) return null;
    }
    return null;
  });
  const of: BotLimits["Service"]["of"] = (threadId) => limitOf(threadId, new Set());

  /**
   * The chain a prompt starts or carries, or null for one an agent or T3 itself made: such a turn
   * belongs to whatever came before it. A bot can set itself a one-off reminder, so that counts as
   * its own doing. A repeating routine is the person's standing request.
   */
  const chainFrom = Effect.fn("BotLimits.chainFrom")(function* (
    message: OrchestrationV2ConversationMessage,
    asking: ReadonlySet<ThreadId>,
  ): Effect.fn.Return<string | null, BotsError> {
    const delivery = yield* chains.byMessage(message.id);
    if (delivery !== null) return delivery.chainId;
    const id = `bot-chain:${message.id}`;
    if (message.scheduledTaskId !== undefined) {
      const task = yield* routines
        .find(message.scheduledTaskId)
        .pipe(failingWith("Could not tell what this turn is for."));
      if (task === null || (task.createdBy === "agent" && task.schedule.type === "once")) {
        return null;
      }
      yield* chains.start({ id, origin: "routine", threadId: message.threadId, roomId: null });
      return id;
    }
    if (message.createdBy === "user") {
      yield* chains.start({ id, origin: "person", threadId: message.threadId, roomId: null });
      return id;
    }
    // Written by a bot's other thread, so it goes on spending from what that one does.
    const { senderThreadId } = message;
    if (senderThreadId === undefined || asking.has(senderThreadId)) return null;
    if ((yield* limitOf(senderThreadId, asking)) === null) return null;
    return yield* search(senderThreadId, asking);
  });

  const search: (
    threadId: ThreadId,
    asking: ReadonlySet<ThreadId>,
    turns?: ReadonlyArray<ReadonlyArray<OrchestrationV2ConversationMessage>>,
  ) => Effect.Effect<string | null, BotsError> = Effect.fn("BotLimits.search")(
    function* (threadId, asking, turns) {
      const seen = new Set([...asking, threadId]);
      if (turns === undefined && (yield* shellOf(threadId)) === null) return null;
      for (const messages of turns ?? (yield* turnsBefore(threadId)).turns) {
        for (const message of messages) {
          const chainId = yield* chainFrom(message, seen);
          if (chainId !== null) return chainId;
        }
      }
      const record = yield* recordOf(threadId);
      if (record === null) return null;
      // Cleared away when it was old. What it paid for has long ended by then.
      yield* chains.start({ id: record.chainId, origin: "person", threadId, roomId: null });
      return record.chainId;
    },
  );

  const chainOf: BotLimits["Service"]["chainOf"] = Effect.fn("BotLimits.chainOf")(function* (
    threadId,
    from,
  ) {
    const { runId, turns } = yield* turnsBefore(threadId, from);
    const found = yield* search(threadId, new Set(), turns);
    if (found !== null) return { chainId: found, runId };
    // Nobody in sight asked for this. It gets one budget for good, not a new one each time.
    const chainId = `bot-chain:${threadId}`;
    yield* chains.start({ id: chainId, origin: "person", threadId, roomId: null });
    return { chainId, runId };
  }, failingWith("Could not tell what this turn is for."));

  const spend: BotLimits["Service"]["spend"] = Effect.fn("BotLimits.spend")(
    function* (threadId, count) {
      return yield* chains.spendStarts((yield* chainOf(threadId)).chainId, count);
    },
  );

  const started: BotLimits["Service"]["started"] = Effect.fn("BotLimits.started")(function* (
    threadId,
    by,
  ) {
    const limit = yield* of(by);
    if (limit === null) return;
    const { chainId } = yield* chainOf(by);
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
        INSERT INTO bot_started_threads (thread_id, bot_id, chain_id, created_at)
        VALUES (${threadId}, ${limit.botId}, ${chainId}, ${at})
        ON CONFLICT (thread_id) DO NOTHING
      `;
  }, failingWith("Could not save which bot started a thread."));

  const threadsOf: BotLimits["Service"]["threadsOf"] = Effect.fn("BotLimits.threadsOf")(function* (
    botId,
  ) {
    const rows = yield* sql<{ readonly threadId: ThreadId }>`
        SELECT thread_id AS "threadId" FROM bot_started_threads WHERE bot_id = ${botId}
      `;
    return new Set([...(yield* store.threadIds(botId)), ...rows.map((row) => row.threadId)]);
  }, failingWith("Could not list the threads a bot started."));

  return BotLimits.of({ of, threadsOf, started, spend, chainOf, promptsOf });
});

export const layer = Layer.effect(BotLimits, make);
