import {
  OrchestratorMcpFailure,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { BotLimit } from "../bots/BotLimits.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";

const refused = (message: string) =>
  Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message }));

const unknown = ({ message }: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

/**
 * The bot whose limits the calling thread works under, or null for the person's own. A lookup that
 * fails refuses the call, as nothing then says it is allowed.
 */
const limitOf = Effect.fn("mcp.botLimitOf")(function* (
  scope: McpInvocationContext.McpInvocationScope,
): Effect.fn.Return<Pick<BotLimit, "why"> | BotLimit | null, OrchestratorMcpFailure> {
  if (scope.thread === undefined) return null;
  if (scope.botLimits !== undefined) {
    return yield* scope.botLimits.of(scope.thread.threadId).pipe(Effect.mapError(unknown));
  }
  return scope.bot === true ? { why: "own" } : null;
});

/**
 * No tool writes in a bot's chat on somebody's behalf. Bots wake each other only through
 * `bot_message` and `bot_room_post`, which say who is writing and spend from the hop budget. That
 * goes for every caller: a bot can reach T3's tools through a thread it started, through a linked
 * environment, and through its account's own T3 connector.
 */
export const assertNotABotsChat = Effect.fn("mcp.assertNotABotsChat")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  threadId: ThreadId | null | undefined,
) {
  if (threadId == null || threadId === scope.thread?.threadId) return;
  if (scope.isBotThread === undefined || !(yield* scope.isBotThread(threadId))) return;
  return yield* refused(
    scope.bot === true
      ? "That chat belongs to another bot. Write to it with `bot_message`, or in a room you share with `bot_room_post`."
      : "That chat belongs to one of the person's bots, and only the person writes there. Ask them to pass this on.",
  );
});

/**
 * A bot that writes to itself, or starts its own routine at once, would keep itself going for ever
 * without spending anything. So would a thread it started.
 */
export const assertNotWakingItself = Effect.fn("mcp.assertNotWakingItself")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  threadId: ThreadId | null | undefined,
) {
  if (threadId == null || threadId !== scope.thread?.threadId) return;
  if ((yield* limitOf(scope)) === null) return;
  return yield* refused(
    "You cannot start your own next turn like this. Do the work now, or set a routine with `schedule_task` for later.",
  );
});

/**
 * Pays for `count` threads or messages the caller is about to start. All that follows from one
 * message of the person, or one run of a routine, spends from the same budget: the bot, the threads
 * it starts, and the threads those start.
 */
export const assertBotMayStart = Effect.fn("mcp.assertBotMayStart")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  count = 1,
) {
  if (scope.botLimits === undefined || scope.thread === undefined) return;
  if ((yield* limitOf(scope)) === null) return;
  const outcome = yield* scope.botLimits
    .spend(scope.thread.threadId, count)
    .pipe(Effect.mapError(unknown));
  if (outcome === "spent") return;
  return yield* refused(
    outcome === "stopped"
      ? "The person stopped this work. Nothing was started. End your turn."
      : "Nothing was started: a bot and the threads it starts have used up what one message from the person allows. Finish with what you have and tell the person what is left to do.",
  );
});

/** Puts a thread the caller has just started under the caller's limits, if it has any. */
export const recordBotStarted = Effect.fn("mcp.recordBotStarted")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  threadId: ThreadId | null,
) {
  if (threadId === null || scope.botLimits === undefined || scope.thread === undefined) return;
  yield* scope.botLimits.started(threadId, scope.thread.threadId).pipe(Effect.mapError(unknown));
});

/** For work that later runs as the person's own, with nothing left to say a bot began it. */
export const assertNotForABot = Effect.fn("mcp.assertNotForABot")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  what: string,
) {
  if ((yield* limitOf(scope)) === null) return;
  return yield* refused(`Bots and the threads they start cannot ${what}. Ask the person to do it.`);
});

/** A bot's routine runs in the chat that made it, where its limits and its pause apply. */
export const assertRoutineBound = Effect.fn("mcp.assertRoutineBound")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  bound: boolean,
) {
  if (bound || (yield* limitOf(scope)) === null) return;
  return yield* new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "A bot's routine runs in its own chat. Leave out bindToCurrentThread and projectId.",
  });
});

/** A bot that changed somebody else's routine could borrow its pace, or its webhook. */
export const assertBotMayEditRoutine = Effect.fn("mcp.assertBotMayEditRoutine")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  { threadId }: Pick<ScheduledTask, "threadId">,
) {
  const limit = yield* limitOf(scope);
  if (limit === null) return;
  if (limit.why !== "asked" && threadId !== null) {
    if (threadId === scope.thread?.threadId) return;
    if (scope.botLimits !== undefined && "botId" in limit) {
      const own = yield* scope.botLimits.threadsOf(limit.botId).pipe(Effect.mapError(unknown));
      if (own.has(threadId)) return;
    }
  }
  return yield* refused("That routine is the person's. Ask them to change it.");
});

const BOT_ROUTINE_MIN_INTERVAL_MS = 15 * 60_000;
const BOT_ROUTINES_MAX = 20;

/**
 * Every routine run starts with a fresh budget, so what a bot schedules is limited here, whether it
 * does so itself or through a thread it started. A webhook has no pace at all: a bot with a shell
 * could call its own. The person's routines come through the app and are not limited.
 */
export const assertBotRoutineWithinLimits = Effect.fn("mcp.assertBotRoutineWithinLimits")(
  function* (
    scope: McpInvocationContext.McpInvocationScope,
    schedule: ScheduledTaskUpsertInput["schedule"],
    existing: Effect.Effect<ReadonlyArray<ScheduledTask>, OrchestratorMcpFailure> | null,
  ) {
    const limit = yield* limitOf(scope);
    if (limit === null) return;
    if (limit.why === "asked") {
      return yield* refused(
        "One of the person's bots asked for this, and it cannot make routines in the person's threads. Ask the person.",
      );
    }
    if (schedule.type === "webhook") {
      return yield* refused(
        "Bots cannot make webhook routines. Ask the person to add one in this chat's Routines panel.",
      );
    }
    if (schedule.type === "interval" && schedule.everyMs < BOT_ROUTINE_MIN_INTERVAL_MS) {
      return yield* refused(
        "A routine you make yourself can run at most every 15 minutes. The person can set a faster one in this chat's Routines panel.",
      );
    }
    if (existing === null) return;
    const own =
      scope.botLimits !== undefined && "botId" in limit
        ? yield* scope.botLimits.threadsOf(limit.botId).pipe(Effect.mapError(unknown))
        : new Set<ThreadId>();
    const mine = (yield* existing).filter(
      ({ createdBy, threadId }) =>
        createdBy === "agent" &&
        threadId !== null &&
        (threadId === scope.thread?.threadId || own.has(threadId)),
    );
    if (mine.length >= BOT_ROUTINES_MAX) {
      return yield* refused(
        `A bot and the threads it starts can have ${BOT_ROUTINES_MAX} routines, and they already do. Delete one you no longer need first.`,
      );
    }
  },
);
