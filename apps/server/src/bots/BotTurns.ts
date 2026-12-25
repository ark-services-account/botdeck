import { CommandId, type OrchestrationV2Run, type RunId, type ThreadId } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as BotChains from "./BotChains.ts";

/** Turns bots take because of a delivery, as T3's orchestration knows them. */
export const makeBotTurns = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const commandId = Effect.map(random.uuidV4(), (id) => CommandId.make(`bots:${id}`));

  const liveThread = Effect.fn("BotTurns.liveThread")(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId);
    return shell !== null && shell.deletedAt == null && shell.archivedAt === null ? shell : null;
  });

  /** The run, or the last one that took it over after the server restarted in the middle. */
  const latestOf = Effect.fn("BotTurns.latestOf")(function* (threadId: ThreadId, runId: RunId) {
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
      runIds: [runId],
      includeRestartContinuations: true,
    });
    const next = new Map(runs.map((run) => [run.restartContinuationOfRunId, run]));
    let run = runs.find((candidate) => candidate.id === runId);
    while (run !== undefined && next.has(run.id)) run = next.get(run.id);
    return run ?? null;
  });

  /**
   * The run handling a delivery. "Send now" moves a queued message into the turn already running,
   * so this follows the message and not the run it first made.
   */
  const runOf = Effect.fn("BotTurns.runOf")(function* (
    delivery: Pick<BotChains.Delivery, "threadId" | "messageId">,
  ): Effect.fn.Return<
    { readonly run: OrchestrationV2Run; readonly startedIt: boolean } | null,
    Effect.Error<ReturnType<typeof latestOf>>
  > {
    if ((yield* threads.getThreadShell(delivery.threadId)) === null) return null;
    const { messages } = yield* threads.getThreadRecords(delivery.threadId, ["messages"], {
      messageIds: [delivery.messageId],
    });
    const runId = messages[0]?.runId;
    if (runId == null) return null;
    const run = yield* latestOf(delivery.threadId, runId);
    if (run === null) return null;
    return {
      run,
      startedIt: run.userMessageId === delivery.messageId || run.id !== runId,
    };
  });

  /** Stops the turn for a delivery, waiting or running. Never one the person's message started. */
  const halt = Effect.fn("BotTurns.halt")(
    function* (delivery: BotChains.Delivery, reason: string) {
      const found = yield* runOf(delivery);
      const waiting = found === null || found.run.status === "queued";
      const shell = yield* threads.getThreadShell(delivery.threadId);
      if (found !== null && found.startedIt && shell !== null) {
        yield* threads.interruptThread({
          projectId: shell.projectId,
          commandId: yield* commandId,
          threadId: delivery.threadId,
          runId: found.run.id,
          followRestart: found.run.status !== "queued",
          reason,
        });
      }
      return { waiting };
    },
    (effect, delivery) =>
      Effect.catchCause(effect, (cause) =>
        Effect.logWarning(
          "Could not stop a bot's turn.",
          { threadId: delivery.threadId },
          cause,
        ).pipe(Effect.as({ waiting: false })),
      ),
  );

  /** What a run said last, or why it ended without an answer. */
  const outcomeOf = Effect.fn("BotTurns.outcomeOf")(function* (run: OrchestrationV2Run) {
    const { turnItems } = yield* threads.getThreadRecords(run.threadId, ["turnItems"], {
      turnItemRunIds: [run.id],
      turnItemTypes: ["assistant_message", "error"],
    });
    const newestFirst = turnItems.toSorted((left, right) => right.ordinal - left.ordinal);
    const said = newestFirst.find(
      (item) => item.type === "assistant_message" && item.text.trim() !== "",
    );
    const failure = newestFirst.find((item) => item.type === "error");
    return {
      text: said?.type === "assistant_message" ? said.text.trim() : "",
      problem: failure?.type === "error" ? failure.failure.message.trim() : "",
    };
  });

  return { threads, commandId, liveThread, latestOf, runOf, halt, outcomeOf };
});
export type BotTurns = Effect.Success<typeof makeBotTurns>;
