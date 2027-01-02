import {
  type BotsAck,
  BotsError,
  type HostUpdateSetInput,
  type HostUpdateState,
  HostUpdateStatus,
  type HostUpdateWait,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as KeepAwake from "../background/KeepAwake.ts";
import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";

/** Short of the 90 seconds after which `auto-update.sh` stops trusting an answer. */
const LOOK_EVERY = "15 seconds";
const QUIET_MS = 5 * 60_000;
/** An update takes about half a minute. A routine may run every 15 minutes, so this stays small. */
const ROUTINE_MS = 2 * 60_000;
const TELL_AFTER_MS = 24 * 60 * 60_000;

/** Written by deploy/bots/scripts/auto-update.sh. */
const HostFile = Schema.fromJsonString(
  Schema.Struct({
    status: HostUpdateStatus,
    revision: Schema.String,
    version: Schema.String,
    problem: Schema.String,
    /** When this version was first seen. */
    since: Schema.String,
    checkedAt: Schema.String,
  }),
);
type HostFile = typeof HostFile.Type;
const ServerFile = Schema.fromJsonString(
  Schema.Struct({
    automatic: Schema.Boolean,
    /** The version the person asked for, and when. Each request is one try. */
    requested: Schema.NullOr(Schema.String),
    requestedAt: Schema.NullOr(Schema.String),
    /** The version that may be installed now. Worth nothing once `at` is old. */
    go: Schema.NullOr(Schema.String),
    at: Schema.String,
    /** What the person was last told about. */
    told: Schema.NullOr(Schema.String),
  }),
);
type ServerFile = typeof ServerFile.Type;
const decodeHost = Schema.decodeUnknownEffect(HostFile);
const decodeServer = Schema.decodeUnknownEffect(ServerFile);
const encodeServer = Schema.encodeEffect(ServerFile);
const FRESH: ServerFile = {
  automatic: true,
  requested: null,
  requestedAt: null,
  go: null,
  at: "1970-01-01T00:00:00.000Z",
  told: null,
};

export type HostUpdateNotice = "update-failed" | "update-waiting";

export class HostUpdates extends Context.Service<
  HostUpdates,
  {
    readonly subscribe: () => Stream.Stream<HostUpdateState, BotsError>;
    readonly set: (input: HostUpdateSetInput) => Effect.Effect<BotsAck, BotsError>;
    /** Something the person should hear about, once for each version. */
    readonly takeNotice: Effect.Effect<HostUpdateNotice | null>;
  }
>()("t3/hostUpdates/HostUpdates") {}

/** What an update has to wait for. Null lets it in. */
function waitFor(input: {
  readonly automatic: boolean;
  readonly requested: boolean;
  readonly working: boolean;
  readonly quietForMs: number;
  readonly routineDue: boolean;
}): HostUpdateWait | null {
  if (input.requested) return null;
  if (!input.automatic) return "off";
  if (input.working) return "work";
  if (input.quietForMs < QUIET_MS) return "quiet";
  return input.routineDue ? "routine" : null;
}

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const folder = path.join(stateDir, "host-update");
  const serverPath = path.join(folder, "server.json");
  const changes = yield* PubSub.sliding<void>(1);
  const writing = yield* Semaphore.make(1);
  /** Null while something runs. A restart counts as activity, as its work is only picking up. */
  let quietSince: number | null = yield* Clock.currentTimeMillis;

  // No file, or one from another version: nothing here installs updates.
  const readHost = fs
    .readFileString(path.join(folder, "host.json"))
    .pipe(Effect.flatMap(decodeHost), Effect.option, Effect.map(Option.getOrNull));
  const readServer = fs.readFileString(serverPath).pipe(
    Effect.flatMap(decodeServer),
    Effect.orElseSucceed(() => FRESH),
  );
  const write = Effect.fnUntraced(function* (next: ServerFile) {
    yield* fs.makeDirectory(folder, { recursive: true });
    yield* writeFileStringAtomically({
      filePath: serverPath,
      contents: yield* encodeServer(next),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
  });

  const routineDue = Effect.fnUntraced(function* (now: number) {
    const from = DateTime.formatIso(DateTime.makeUnsafe(now - ROUTINE_MS));
    const until = DateTime.formatIso(DateTime.makeUnsafe(now + ROUTINE_MS));
    const rows = yield* sql`
      SELECT 1 FROM scheduled_tasks
      WHERE enabled = 1 AND next_run_at IS NOT NULL
        AND next_run_at >= ${from} AND next_run_at <= ${until}
      LIMIT 1
    `;
    return rows.length > 0;
  });
  const waitingFor = Effect.fnUntraced(function* (host: HostFile, server: ServerFile) {
    const now = yield* Clock.currentTimeMillis;
    return waitFor({
      automatic: server.automatic,
      requested: server.requested === host.revision,
      working: yield* KeepAwake.hasProviderWork.pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      ),
      quietForMs: quietSince === null ? 0 : now - quietSince,
      routineDue: yield* routineDue(now),
    });
  });

  const read = Effect.gen(function* () {
    const host = yield* readHost;
    const server = yield* readServer;
    if (host === null) {
      return {
        status: "unmanaged",
        automatic: server.automatic,
        version: "",
        waitingFor: null,
        problem: null,
        checkedAt: null,
      } satisfies HostUpdateState;
    }
    return {
      status: host.status,
      automatic: server.automatic,
      version: host.version,
      waitingFor: host.status === "ready" ? yield* waitingFor(host, server) : null,
      problem: host.problem || null,
      checkedAt: host.checkedAt,
    } satisfies HostUpdateState;
  });

  /** Renews the answer `auto-update.sh` reads. */
  const answer = Effect.gen(function* () {
    const host = yield* readHost;
    if (host === null) return;
    const server = yield* readServer;
    const open =
      host.status === "ready" ||
      (host.status === "failed" && server.requested === host.revision) ||
      // A request made while it is still downloading stands.
      (host.status === "preparing" && server.requested === host.revision);
    const go = open && (yield* waitingFor(host, server)) === null ? host.revision : null;
    if (go === null && server.go === null) return;
    yield* write({ ...server, go, at: DateTime.formatIso(yield* DateTime.now) });
  }).pipe(writing.withPermit);

  const failing = (message: string) =>
    Effect.mapError((cause: unknown) => new BotsError({ code: "internal", message, cause }));

  yield* (yield* KeepAwake.activeWork(KeepAwake.hasProviderWork)).pipe(
    Stream.runForEach((working) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        quietSince = working ? null : (quietSince ?? now);
      }),
    ),
    forkParked,
  );
  yield* answer.pipe(
    Effect.andThen(PubSub.publish(changes, undefined)),
    Effect.catchCause((cause) => Effect.logWarning("Could not answer the updater", { cause })),
    Effect.andThen(Effect.sleep(LOOK_EVERY)),
    Effect.forever,
    forkParked,
  );

  return HostUpdates.of({
    subscribe: () =>
      Stream.concat(Stream.succeed(undefined), Stream.fromPubSub(changes)).pipe(
        Stream.mapEffect(() => read),
        Stream.changesWith(
          (left, right) =>
            left.status === right.status &&
            left.automatic === right.automatic &&
            left.version === right.version &&
            left.waitingFor === right.waitingFor &&
            left.problem === right.problem &&
            left.checkedAt === right.checkedAt,
        ),
        Stream.mapError(
          (cause) =>
            new BotsError({ code: "internal", message: "Could not read the update state.", cause }),
        ),
      ),
    set: Effect.fn("HostUpdates.set")(function* (input: HostUpdateSetInput) {
      yield* Effect.gen(function* () {
        const server = yield* readServer;
        if ("automatic" in input) {
          // Turning it off also takes back an answer the updater has not read yet.
          return yield* write({ ...server, automatic: input.automatic, go: null });
        }
        const host = yield* readHost;
        if (host === null) return;
        yield* write({
          ...server,
          requested: host.revision,
          requestedAt: DateTime.formatIso(yield* DateTime.now),
        });
      }).pipe(writing.withPermit);
      yield* answer;
      yield* PubSub.publish(changes, undefined);
      return { ok: true as const };
    }, failing("Could not save that.")),
    takeNotice: Effect.gen(function* () {
      const host = yield* readHost;
      if (host === null) return null;
      const server = yield* readServer;
      const late =
        host.status === "ready" &&
        (yield* Clock.currentTimeMillis) - Date.parse(host.since) > TELL_AFTER_MS &&
        (yield* waitingFor(host, server)) === "work";
      const notice =
        host.status === "failed" || host.status === "by-hand"
          ? "update-failed"
          : late
            ? "update-waiting"
            : null;
      const key = `${host.revision} ${notice}`;
      if (notice === null || server.told === key) return null;
      yield* write({ ...server, told: key });
      return notice;
    }).pipe(
      writing.withPermit,
      Effect.catchCause((cause) =>
        Effect.as(Effect.logWarning("Could not read the update state", { cause }), null),
      ),
    ),
  });
});

export const layer = Layer.effect(HostUpdates, make);
