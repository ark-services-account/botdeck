import {
  OrchestratorMcpFailure,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type * as McpInvocationContext from "./McpInvocationContext.ts";

const refused = (message: string) =>
  Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message }));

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
 * without spending anything.
 */
export const assertNotWakingItself = Effect.fn("mcp.assertNotWakingItself")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  threadId: ThreadId | null | undefined,
) {
  if (scope.bot !== true || threadId !== scope.thread?.threadId) return;
  return yield* refused(
    "You cannot start your own next turn like this. Do the work now, or set a routine with `schedule_task` for later.",
  );
});

const BOT_ROUTINE_MIN_INTERVAL_MS = 15 * 60_000;
const BOT_ROUTINES_MAX = 20;

/**
 * Every routine run starts with a fresh hop budget, so what a bot schedules for itself is limited
 * here. A webhook has no pace at all: a bot with a shell could call its own. The person's routines
 * come through the app and are not limited.
 */
export const assertBotRoutineWithinLimits = Effect.fn("mcp.assertBotRoutineWithinLimits")(
  function* (
    scope: McpInvocationContext.McpInvocationScope,
    schedule: ScheduledTaskUpsertInput["schedule"],
    existing: Effect.Effect<ReadonlyArray<ScheduledTask>, OrchestratorMcpFailure> | null,
  ) {
    if (scope.bot !== true) return;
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
    const mine = (yield* existing).filter(
      (task) => task.createdBy === "agent" && task.threadId === scope.thread?.threadId,
    );
    if (mine.length >= BOT_ROUTINES_MAX) {
      return yield* refused(
        `You already have ${BOT_ROUTINES_MAX} routines. Delete one you no longer need first.`,
      );
    }
  },
);
