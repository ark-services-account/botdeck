import { isListedThreadLineage, type ThreadId } from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { makeForegroundWorkTracker } from "../orchestration-v2/foregroundWork.ts";
import type { AgentAwarenessThread } from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as ProjectService from "../project/ProjectService.ts";
import {
  type AgentAwarenessSource,
  agentAwarenessPublishIdentity,
  makeAgentAwarenessPublishWorker,
  resolveAgentAwarenessRelayPublishSnapshot,
  shouldPublishAgentAwarenessEvent,
  terminalWorkSinceStart,
  waitingUser,
} from "../relay/AgentAwarenessRelay.ts";
import { forkParked } from "../serverActivation.ts";
import * as WebPush from "./WebPush.ts";

/** A run can end moments before its next one starts, and a client on the thread needs time to say so. */
const HOLD = "5 seconds";
/**
 * A focused client reports a busy thread at most once a minute (`VISIT_DISPATCH_THROTTLE_MS`), so
 * one that just reported gets this long to report the wait too.
 */
const VISIT_REPORT_MS = 65_000;
/** Runs a bot or a thread can chain on its own before the one a person asked for. */
const MAX_CONTINUATION_RUNS = 50;

interface PersonRow {
  readonly created_by: string | null;
  readonly creation_source: string | null;
  readonly scheduled_task_id: string | null;
}

/**
 * Whether the latest work in a thread goes back to something a person asked for. Runs the server
 * starts itself, such as one woken by finished background work, carry on the run before them.
 */
export const personStartedLatestWork = Effect.fn("ThreadPush.personStartedLatestWork")(function* (
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<PersonRow>`
    SELECT
      json_extract(message.payload_json, '$.createdBy') AS created_by,
      json_extract(message.payload_json, '$.creationSource') AS creation_source,
      json_extract(message.payload_json, '$.scheduledTaskId') AS scheduled_task_id
    FROM orchestration_v2_projection_runs AS run
    LEFT JOIN orchestration_v2_projection_messages AS message
      ON message.message_id = json_extract(run.payload_json, '$.userMessageId')
    WHERE run.thread_id = ${threadId}
    ORDER BY run.ordinal DESC
    LIMIT ${MAX_CONTINUATION_RUNS}
  `;
  for (const row of rows) {
    if (row.scheduled_task_id !== null) return false;
    if (row.created_by === "user") return true;
    if (row.creation_source !== "server") return false;
  }
  return false;
});

const lastVisitedAt = Effect.fnUntraced(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly visited: string | null }>`
    SELECT json_extract(payload_json, '$.lastVisitedAt') AS visited
    FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
  `;
  const visited = row?.visited == null ? Number.NaN : Date.parse(row.visited);
  return Number.isNaN(visited) ? Number.NEGATIVE_INFINITY : visited;
});

function reasonFor(phase: RelayAgentActivityState["phase"]): WebPush.PushReason | null {
  switch (phase) {
    case "waiting_for_approval":
      return "approval";
    case "waiting_for_input":
      return "question";
    case "completed":
      return "finished";
    case "failed":
      return "failed";
    default:
      return null;
  }
}

/** A thread that wants the person now. `identity` is one wait or one result, announced once. */
interface Attention {
  readonly identity: string;
  readonly reason: WebPush.PushReason;
  readonly title: string;
  readonly sinceMs: number;
}

/**
 * Watches threads and pushes when one needs the person and none of their clients is on it. What
 * counts as needing them is decided by `AgentAwarenessRelay`, whose rules the phone apps follow.
 */
export const start = Effect.fn("ThreadPush.start")(function* ({
  threads,
  projects,
}: AgentAwarenessSource) {
  const push = yield* WebPush.WebPush;
  const viewers = yield* ThreadViewers.ThreadViewers;
  const sql = yield* SqlClient.SqlClient;
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const scope = yield* Effect.scope;
  const startedAt = yield* Clock.currentTimeMillis;

  const announced = new Map<ThreadId, string>();
  const held = new Map<
    ThreadId,
    { readonly identity: string; readonly fiber: Fiber.Fiber<void> }
  >();
  /** Subagents that wait on the person, each with the thread the person sees. */
  const waitingChildren = new Map<ThreadId, ThreadId>();

  const readThread = (threadId: ThreadId) =>
    threads
      .getAgentAwarenessSnapshot(threadId)
      .pipe(Effect.map((snapshot) => snapshot.threads[0] ?? null));

  const findListedParent = Effect.fnUntraced(function* (child: AgentAwarenessThread) {
    const seen = new Set<ThreadId>();
    let current: AgentAwarenessThread | null = child;
    while (current !== null && !isListedThreadLineage(current.lineage)) {
      const parentId: ThreadId | null = current.lineage.parentThreadId;
      if (parentId === null || seen.has(parentId)) return null;
      seen.add(parentId);
      current = yield* readThread(parentId);
    }
    return current?.id ?? null;
  });

  const newestChildWait = Effect.fnUntraced(function* (parentId: ThreadId) {
    let newest = null;
    for (const [childId, topLevelThreadId] of waitingChildren) {
      if (topLevelThreadId !== parentId) continue;
      const child = yield* readThread(childId);
      const wait = waitingUser(child);
      if (child === null || wait === null) {
        waitingChildren.delete(childId);
        continue;
      }
      if (newest === null || DateTime.isGreaterThan(child.updatedAt, newest.updatedAt)) {
        newest = {
          child: { topLevelThreadId },
          requestId: wait.id,
          updatedAt: child.updatedAt,
          waitsForInput: wait.waitsForInput,
        };
      }
    }
    return newest;
  });

  const readAttention = Effect.fnUntraced(function* (threadId: ThreadId) {
    const thread = yield* readThread(threadId);
    if (thread === null || thread.archivedAt !== null) return null;
    const { state, waitRequestId } = resolveAgentAwarenessRelayPublishSnapshot({
      environmentId: yield* environment.getEnvironmentId,
      thread: Option.some(thread),
      project: yield* projects.getById(thread.projectId),
      pendingSubagentRequest: yield* newestChildWait(threadId),
    });
    const reason = state === null ? null : reasonFor(state.phase);
    if (state === null || reason === null) return null;
    const terminal = reason === "finished" || reason === "failed";
    if (terminal && !terminalWorkSinceStart(thread, startedAt)) return null;
    return {
      // A rename is not news.
      identity: agentAwarenessPublishIdentity(
        { ...state, projectTitle: "", threadTitle: "" },
        waitRequestId,
        thread.latestRunId,
      ),
      reason,
      title: thread.title,
      sinceMs:
        terminal && thread.latestRunCompletedAt != null
          ? DateTime.toEpochMillis(thread.latestRunCompletedAt)
          : Date.parse(state.updatedAt),
    } satisfies Attention;
  });

  /** Clients record a visit only while the thread is on screen in a focused window. */
  const seenSince = (threadId: ThreadId, sinceMs: number) =>
    lastVisitedAt(threadId).pipe(Effect.map((visited) => visited >= sinceMs));

  const announce = Effect.fn("ThreadPush.announce")(function* (
    threadId: ThreadId,
    first: Attention,
  ) {
    const stillWanted = readAttention(threadId).pipe(
      Effect.map((now) => (now?.identity === first.identity ? now : null)),
    );
    yield* Effect.sleep(HOLD);
    if ((yield* stillWanted) === null) return;
    if (first.reason === "finished" || first.reason === "failed") {
      if (!(yield* personStartedLatestWork(threadId))) return;
    }
    if (yield* seenSince(threadId, first.sinceMs)) {
      announced.set(threadId, first.identity);
      return;
    }
    const waiting = first.reason === "approval" || first.reason === "question";
    const recently = (yield* Clock.currentTimeMillis) - VISIT_REPORT_MS;
    if (waiting && viewers.isViewed(threadId) && (yield* seenSince(threadId, recently))) {
      yield* Effect.sleep(VISIT_REPORT_MS);
      if (yield* seenSince(threadId, first.sinceMs)) {
        announced.set(threadId, first.identity);
        return;
      }
    }
    const current = yield* stillWanted;
    if (current === null) return;
    announced.set(threadId, first.identity);
    yield* push.notify({
      title: current.title,
      reason: current.reason,
      thread: { environmentId: yield* environment.getEnvironmentId, threadId },
    });
  });

  /** The thread the person sees for this one, which for a subagent is its listed parent. */
  const listedThreadFor = Effect.fnUntraced(function* (threadId: ThreadId) {
    const thread = yield* readThread(threadId);
    if (thread === null) announced.delete(threadId);
    if (thread === null || isListedThreadLineage(thread.lineage)) return threadId;
    const parentId = waitingChildren.get(threadId) ?? (yield* findListedParent(thread));
    if (parentId !== null && waitingUser(thread) !== null) waitingChildren.set(threadId, parentId);
    else waitingChildren.delete(threadId);
    return parentId;
  });

  const consider = Effect.fnUntraced(function* (changedThreadId: ThreadId) {
    if (!(yield* push.hasSubscriptions)) return;
    const threadId = yield* listedThreadFor(changedThreadId);
    if (threadId === null) return;
    const attention = yield* readAttention(threadId);
    const pending = held.get(threadId);
    if (pending !== undefined) {
      if (pending.identity === attention?.identity) return;
      held.delete(threadId);
      yield* Fiber.interrupt(pending.fiber);
    }
    if (attention === null || announced.get(threadId) === attention.identity) return;
    const fiber = yield* announce(threadId, attention).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not work out a push notification", { threadId, cause }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (held.get(threadId)?.identity === attention.identity) held.delete(threadId);
        }),
      ),
      Effect.forkIn(scope),
    );
    held.set(threadId, { identity: attention.identity, fiber });
  });

  const worker = yield* makeAgentAwarenessPublishWorker((threadId) =>
    consider(threadId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not check a thread for push notifications", { threadId, cause }),
      ),
    ),
  );
  const isForegroundItem = makeForegroundWorkTracker();
  yield* forkParked(
    Stream.runForEach(threads.streamDomainEvents, (event) =>
      shouldPublishAgentAwarenessEvent(event, isForegroundItem(event))
        ? worker.enqueue(event.threadId)
        : Effect.void,
    ),
  );
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projects = yield* ProjectService.ProjectService;
    yield* start({ threads, projects });
  }),
);
