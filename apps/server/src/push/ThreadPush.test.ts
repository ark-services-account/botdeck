import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EventId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ThreadPush from "./ThreadPush.ts";
import * as WebPush from "./WebPush.ts";

const THREAD = ThreadId.make("thread");
const CHILD = ThreadId.make("child");
const PROJECT = ProjectId.make("project");
const NOW = "2026-12-01T12:00:00.000Z";
const nowPlus = (seconds: number) => DateTime.add(DateTime.makeUnsafe(NOW), { seconds });

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: THREAD,
    projectId: PROJECT,
    title: "Weekly report",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: THREAD, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "running",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: DateTime.makeUnsafe(NOW),
    updatedAt: DateTime.makeUnsafe(NOW),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

const waiting = (kind: "command" | "user_input", id = "request", seconds = 1) =>
  shell({
    updatedAt: nowPlus(seconds),
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make(id),
      kind,
      createdAt: nowPlus(seconds),
    },
  });

const ended = (status: "completed" | "failed", run = "run-1") =>
  shell({
    status,
    latestRunId: RunId.make(run),
    latestRunCompletedAt: nowPlus(1),
    updatedAt: nowPlus(1),
  });

const layerTest = Layer.mergeAll(ThreadViewers.layer, SqlitePersistence.layerMemory).pipe(
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "thread-push-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const watch = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe(NOW)));
  const sql = yield* SqlClient.SqlClient;
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const shells = new Map<ThreadId, OrchestrationV2ThreadShell>();
  const sent: Array<WebPush.PushNote> = [];
  let subscribed = true;
  yield* ThreadPush.start({
    threads: {
      getAgentAwarenessSnapshot: (threadId) =>
        Effect.sync(() => {
          const found = threadId === undefined ? undefined : shells.get(threadId);
          return { threads: found === undefined ? [] : [found] };
        }),
      streamDomainEvents: Stream.fromQueue(events),
    },
    projects: {
      getById: () =>
        Effect.succeedSome({
          id: PROJECT,
          title: "Project",
          workspaceRoot: "/workspace",
          defaultModelSelection: null,
          scripts: [],
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        }),
      snapshot: Effect.die("not read"),
    },
  }).pipe(
    Effect.provideService(
      WebPush.WebPush,
      WebPush.WebPush.of({
        publicKey: Effect.succeed("key"),
        subscribe: () => Effect.void,
        unsubscribe: () => Effect.void,
        test: () => Effect.succeed("sent"),
        hasSubscriptions: Effect.sync(() => subscribed),
        notify: (note) => Effect.sync(() => void sent.push(note)),
      }),
    ),
  );
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, payload_json
    ) VALUES (${THREAD}, ${PROJECT}, 'Weekly report', 'codex', 'full-access', 'default', ${NOW}, ${NOW}, '{}')
  `;
  return {
    sent,
    unsubscribeAll: () => {
      subscribed = false;
    },
    /** The thread changes, and the server says so. */
    change: Effect.fnUntraced(function* (next: OrchestrationV2ThreadShell) {
      shells.set(next.id, next);
      yield* Queue.offer(events, {
        id: EventId.make(`event-${next.id}`),
        type: "thread.metadata-updated",
        threadId: next.id,
        occurredAt: next.updatedAt,
        payload: {} as never,
      } as OrchestrationV2DomainEvent);
      yield* TestClock.adjust("1 second");
    }),
    visit: (at: DateTime.Utc) => sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_object('lastVisitedAt', ${DateTime.formatIso(at)})
      WHERE thread_id = ${THREAD}
    `,
    /** Who asked for each run, oldest first. */
    runs: (
      askers: ReadonlyArray<{
        readonly createdBy: string;
        readonly creationSource: string;
        readonly scheduledTaskId?: string;
      }>,
    ) =>
      Effect.forEach(askers, (asker, index) =>
        Effect.all([
          sql`
            INSERT INTO orchestration_v2_projection_runs (
              run_id, thread_id, ordinal, provider, status, requested_at, payload_json
            ) VALUES (
              ${`run-${index}`}, ${THREAD}, ${index}, 'codex', 'completed', ${NOW},
              json_object('userMessageId', ${`message-${index}`})
            )
          `,
          sql`
            INSERT INTO orchestration_v2_projection_messages (
              message_id, thread_id, role, streaming, created_at, updated_at, payload_json
            ) VALUES (
              ${`message-${index}`}, ${THREAD}, 'user', 0, ${NOW}, ${NOW}, ${JSON.stringify(asker)}
            )
          `,
        ]),
      ),
  };
});

const PERSON = { createdBy: "user", creationSource: "web" };
const reasons = (sent: ReadonlyArray<WebPush.PushNote>) => sent.map((note) => note.reason);

it.effect("asks once for each approval and each question", () =>
  Effect.gen(function* () {
    const { sent, change } = yield* watch;
    yield* change(waiting("command", "a"));
    expect(sent).toEqual([]);
    yield* TestClock.adjust("5 seconds");
    yield* change(waiting("command", "a"));
    yield* TestClock.adjust("10 seconds");
    expect(reasons(sent)).toEqual(["approval"]);
    expect(sent[0]).toMatchObject({ title: "Weekly report", thread: { threadId: THREAD } });
    yield* change(waiting("user_input", "b", 20));
    yield* TestClock.adjust("5 seconds");
    expect(reasons(sent)).toEqual(["approval", "question"]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("says nothing about a wait that is over before the hold ends", () =>
  Effect.gen(function* () {
    const { sent, change } = yield* watch;
    yield* change(waiting("command"));
    yield* change(shell({ updatedAt: nowPlus(3) }));
    yield* TestClock.adjust("2 minutes");
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect.each([
  ["a person's own request", [PERSON], ["finished"]],
  [
    "work the server carried on from a person's request",
    [PERSON, { createdBy: "agent", creationSource: "server" }],
    ["finished"],
  ],
  [
    "a scheduled task",
    [PERSON, { createdBy: "user", creationSource: "server", scheduledTaskId: "task" }],
    [],
  ],
  ["another agent's request", [PERSON, { createdBy: "agent", creationSource: "mcp" }], []],
] as const)("reports a finished run after %s: %j", ([, askers, expected]) =>
  Effect.gen(function* () {
    const { sent, change, runs } = yield* watch;
    yield* runs(askers);
    yield* change(ended("completed"));
    yield* TestClock.adjust("5 seconds");
    expect(reasons(sent)).toEqual(expected);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("says when work a person started failed", () =>
  Effect.gen(function* () {
    const { sent, change, runs } = yield* watch;
    yield* runs([PERSON]);
    yield* change(ended("failed"));
    yield* TestClock.adjust("5 seconds");
    expect(reasons(sent)).toEqual(["failed"]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("stays quiet when a client showed the result on screen", () =>
  Effect.gen(function* () {
    const { sent, change, runs, visit } = yield* watch;
    yield* runs([PERSON]);
    yield* change(ended("completed"));
    yield* visit(nowPlus(1));
    yield* TestClock.adjust("2 minutes");
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("gives a client on the thread time to report a wait, then asks anyway", () =>
  Effect.gen(function* () {
    const viewers = yield* ThreadViewers.ThreadViewers;
    const { sent, change, visit } = yield* watch;
    yield* viewers.view(THREAD);
    // It reported just before the wait began, and a busy thread is reported once a minute.
    yield* visit(nowPlus(0));
    yield* change(waiting("command", "seen"));
    yield* TestClock.adjust("30 seconds");
    expect(sent).toEqual([]);
    yield* visit(nowPlus(30));
    yield* TestClock.adjust("60 seconds");
    expect(sent).toEqual([]);

    // The tab stays open, but nobody looks at it any more.
    yield* change(waiting("command", "missed", 91));
    yield* TestClock.adjust("80 seconds");
    expect(reasons(sent)).toEqual(["approval"]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("asks on the parent thread when a subagent waits", () =>
  Effect.gen(function* () {
    const { sent, change } = yield* watch;
    yield* change(shell());
    yield* change({
      ...waiting("command", "child-request"),
      id: CHILD,
      title: "Child",
      activityRunStatus: "running",
      lineage: { rootThreadId: THREAD, parentThreadId: THREAD, relationshipToParent: "subagent" },
    });
    yield* TestClock.adjust("5 seconds");
    expect(sent).toMatchObject([
      { reason: "approval", title: "Weekly report", thread: { threadId: THREAD } },
    ]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("does not repeat old results after a restart, and does no work without a device", () =>
  Effect.gen(function* () {
    const { sent, change, runs, unsubscribeAll } = yield* watch;
    yield* runs([PERSON]);
    yield* change({ ...ended("completed"), latestRunCompletedAt: nowPlus(-60) });
    yield* TestClock.adjust("10 seconds");
    unsubscribeAll();
    yield* change(waiting("command"));
    yield* TestClock.adjust("10 seconds");
    expect(sent).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
