import {
  Bot,
  BotActivity,
  BotAvatar,
  BotEdit,
  BotFallbackState,
  BotId,
  BotMemory,
  BotMemoryId,
  BotRule,
  BotRuleId,
  BotsError,
  isListedThreadLineage,
  ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as BotDatabase from "./BotDatabase.ts";

/** The snapshot sends the newest 100; the rest is kept only for looking into a problem. */
const ACTIVITY_SENT = 100;
const ACTIVITY_KEPT = 1_000;

/** A bot and the name of its own folder, which stays the same when the bot is renamed. */
export const BotRecord = Schema.Struct({ ...Bot.fields, slug: Schema.String });
export type BotRecord = typeof BotRecord.Type;

export type BotPatch = Partial<Omit<BotRecord, "id" | "slug" | "createdAt" | "updatedAt">>;

/** Another T3 Code environment the bots can work in, as `PeerLinks` stores it. */
export interface LinkedMachine {
  readonly label: string;
  readonly environmentId: string;
}

export class BotStore extends Context.Service<
  BotStore,
  {
    /** Ticks once on subscribing, then after every bot write. Slow readers see only the newest. */
    readonly changes: Stream.Stream<void>;
    /** For modules that write their own bot tables, such as rooms. */
    readonly notifyChanged: Effect.Effect<void>;

    /** In the order the person sees them. Bots still being created are not listed. */
    readonly list: () => Effect.Effect<ReadonlyArray<BotRecord>, BotsError>;
    readonly find: (id: BotId) => Effect.Effect<BotRecord | null, BotsError>;
    readonly findByName: (name: string) => Effect.Effect<BotRecord | null, BotsError>;
    /** The bot that works in this thread: its home thread, or its thread in a room. */
    readonly findByThread: (threadId: ThreadId) => Effect.Effect<BotRecord | null, BotsError>;
    /** Every thread the bot works in, its home thread first. */
    readonly threadIds: (id: BotId) => Effect.Effect<ReadonlyArray<ThreadId>, BotsError>;
    /** Rooms the bot is in, as its instructions name them. */
    readonly roomNames: (id: BotId) => Effect.Effect<ReadonlyArray<string>, BotsError>;
    /**
     * Whether an "always ask me" rule holds in this thread: a bot's own, or a helper's below it.
     * A listed thread a bot started is the person's to look after, as `BotInbox` leaves it alone.
     */
    readonly hasAskRule: (
      thread: Pick<OrchestrationV2AppThread, "id" | "lineage">,
    ) => Effect.Effect<boolean, BotsError>;
    /** The person's linked T3 Code machines whose link has not run out. */
    readonly linkedMachines: () => Effect.Effect<ReadonlyArray<LinkedMachine>, BotsError>;

    /** Takes the bot's name and ids before anything is made for it. `createKey` marks a retry. */
    readonly reserve: (bot: BotRecord, createKey: string) => Effect.Effect<void, BotsError>;
    readonly reserved: () => Effect.Effect<ReadonlyArray<BotRecord>, BotsError>;
    readonly createKey: (id: BotId) => Effect.Effect<string | null, BotsError>;
    readonly activate: (id: BotId) => Effect.Effect<void, BotsError>;
    readonly update: (id: BotId, patch: BotPatch) => Effect.Effect<BotRecord, BotsError>;
    /**
     * Also deletes the bot's memories, rules, activity and room memberships. Bots that reported to
     * it take its place in the org chart.
     */
    readonly remove: (id: BotId) => Effect.Effect<void, BotsError>;

    readonly computerProjectId: () => Effect.Effect<ProjectId | null, BotsError>;
    readonly setComputerProjectId: (id: ProjectId) => Effect.Effect<void, BotsError>;

    /** The bot's own memories and those every bot shares, oldest first. Null for only the shared. */
    readonly listMemories: (id: BotId | null) => Effect.Effect<ReadonlyArray<BotMemory>, BotsError>;
    readonly findMemory: (id: BotMemoryId) => Effect.Effect<BotMemory | null, BotsError>;
    readonly saveMemory: (memory: BotMemory) => Effect.Effect<void, BotsError>;
    readonly deleteMemory: (id: BotMemoryId) => Effect.Effect<boolean, BotsError>;

    readonly listRules: () => Effect.Effect<ReadonlyArray<BotRule>, BotsError>;
    readonly saveRule: (rule: BotRule) => Effect.Effect<void, BotsError>;
    readonly deleteRule: (id: BotRuleId) => Effect.Effect<boolean, BotsError>;

    /** Newest first. */
    readonly listActivity: () => Effect.Effect<ReadonlyArray<BotActivity>, BotsError>;
    readonly recordActivity: (
      activity: Pick<BotActivity, "botId" | "type" | "text">,
    ) => Effect.Effect<void, BotsError>;

    readonly pausedRoutines: (
      id: BotId,
    ) => Effect.Effect<ReadonlyArray<ScheduledTaskId>, BotsError>;
    readonly setPausedRoutines: (
      id: BotId,
      taskIds: ReadonlyArray<ScheduledTaskId>,
    ) => Effect.Effect<void, BotsError>;
  }
>()("t3/bots/BotStore") {}

/** Two names with the same key are the same name to a person: `@Mia` and `@mia`. */
export const botNameKey = (name: string): string =>
  name.normalize("NFKC").trim().replaceAll(/\s+/g, " ").toLowerCase();

const BotRow = Schema.Struct({
  ...BotRecord.fields,
  avatar: Schema.fromJsonString(BotAvatar),
  modelSelection: Schema.fromJsonString(ModelSelection),
  fallbacks: Schema.fromJsonString(Schema.Array(ModelSelection)),
  fallbackState: Schema.NullOr(Schema.fromJsonString(BotFallbackState)),
  paused: Schema.BooleanFromBit,
  showInPicker: Schema.optionalKey(Schema.NullOr(Schema.BooleanFromBit)),
  edited: Schema.NullOr(Schema.fromJsonString(BotEdit)),
});
const decodeBots = Schema.decodeUnknownEffect(Schema.Array(BotRow));
const encodeBot = Schema.encodeEffect(BotRow);
const { author: _author, ...memoryFields } = BotMemory.fields;
const MemoryRow = Schema.Struct({
  ...memoryFields,
  authorBotId: Schema.NullOr(BotId),
  authorName: Schema.NullOr(Schema.String),
});
const decodeMemoryRows = Schema.decodeUnknownEffect(Schema.Array(MemoryRow));
const decodeMemories = (rows: unknown) =>
  Effect.map(decodeMemoryRows(rows), (memories) =>
    memories.map(({ authorBotId, authorName, ...memory }): BotMemory => ({
      ...memory,
      ...(memory.source === "person"
        ? {}
        : {
            author:
              authorBotId === null || authorName === null
                ? null
                : { botId: authorBotId, name: authorName },
          }),
    })),
  );
const decodeRules = Schema.decodeUnknownEffect(Schema.Array(BotRule));
const decodeActivity = Schema.decodeUnknownEffect(Schema.Array(BotActivity));
const isBotsError = Schema.is(BotsError);

/** Names the operation a person asked for; the database's own words go in `cause`. */
const failingWith =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, BotsError, R> =>
    Effect.mapError(effect, (cause) =>
      isBotsError(cause) ? cause : new BotsError({ code: "internal", message, cause }),
    );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const ticks = yield* PubSub.sliding<void>(1);
  const notifyChanged = PubSub.publish(ticks, undefined).pipe(Effect.asVoid);
  const changes: BotStore["Service"]["changes"] = Stream.unwrap(
    Effect.map(PubSub.subscribe(ticks), (subscription) =>
      Stream.concat(Stream.succeed(undefined), Stream.fromSubscription(subscription)),
    ),
  );
  // Uninterruptible, so a cancelled request cannot commit without telling subscribers.
  const announced = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );

  const columns = sql.literal(`
    bot_id AS "id", name, slug, title, brief, avatar_json AS "avatar",
    model_selection_json AS "modelSelection", fallbacks_json AS "fallbacks",
    fallback_state_json AS "fallbackState", runtime_mode AS "runtimeMode", paused,
    project_id AS "projectId", thread_id AS "threadId", sort_order AS "sortOrder",
    reports_to AS "reportsTo", group_name AS "group", edited_json AS "edited",
    show_in_picker AS "showInPicker",
    created_at AS "createdAt", updated_at AS "updatedAt"
  `);
  const first = <A>(rows: ReadonlyArray<A>): A | null => rows[0] ?? null;
  const reading = failingWith("Could not read the bots.");

  const list = Effect.fn("BotStore.list")(function* () {
    return yield* sql`
      SELECT ${columns} FROM bots WHERE status = 'active' ORDER BY sort_order, created_at, bot_id
    `.pipe(Effect.flatMap(decodeBots), reading);
  });
  const find = Effect.fn("BotStore.find")(function* (id: BotId) {
    return yield* sql`SELECT ${columns} FROM bots WHERE status = 'active' AND bot_id = ${id}`.pipe(
      Effect.flatMap(decodeBots),
      Effect.map(first),
      reading,
    );
  });
  const findByName = Effect.fn("BotStore.findByName")(function* (name: string) {
    return yield* sql`
      SELECT ${columns} FROM bots WHERE status = 'active' AND name_key = ${botNameKey(name)}
    `.pipe(Effect.flatMap(decodeBots), Effect.map(first), reading);
  });
  const findByThread = Effect.fn("BotStore.findByThread")(function* (threadId: ThreadId) {
    return yield* sql`
      SELECT ${columns} FROM bots
      WHERE status = 'active' AND (
        thread_id = ${threadId}
        OR bot_id = (SELECT bot_id FROM bot_room_members WHERE thread_id = ${threadId})
      )
    `.pipe(Effect.flatMap(decodeBots), Effect.map(first), reading);
  });
  const threadIds = Effect.fn("BotStore.threadIds")(function* (id: BotId) {
    const rows = yield* sql<{ readonly threadId: ThreadId }>`
      SELECT thread_id AS "threadId", 0 AS "place" FROM bots WHERE bot_id = ${id}
      UNION ALL
      SELECT thread_id AS "threadId", 1 AS "place" FROM bot_room_members
      WHERE bot_id = ${id} AND thread_id IS NOT NULL
      ORDER BY "place"
    `.pipe(reading);
    return rows.map((row) => row.threadId);
  });
  const roomNames = Effect.fn("BotStore.roomNames")(function* (id: BotId) {
    const rows = yield* sql<{ readonly name: string }>`
      SELECT bot_rooms.name AS "name" FROM bot_rooms
      JOIN bot_room_members ON bot_room_members.room_id = bot_rooms.room_id
      WHERE bot_room_members.bot_id = ${id}
      ORDER BY bot_rooms.created_at, bot_rooms.room_id
    `.pipe(reading);
    return rows.map((row) => row.name);
  });

  const hasAskRule = Effect.fn("BotStore.hasAskRule")(function* (
    thread: Pick<OrchestrationV2AppThread, "id" | "lineage">,
  ) {
    const rules = (yield* listRules()).filter(({ effect }) => effect === "ask");
    if (rules.length === 0) return false;
    let botId: string | undefined = (yield* findByThread(thread.id))?.id;
    if (botId === undefined && !isListedThreadLineage(thread.lineage)) {
      const [started] = yield* sql<{ readonly botId: string }>`
        SELECT bot_id AS "botId" FROM bot_started_threads WHERE thread_id = ${thread.id}
      `.pipe(reading);
      botId = started?.botId;
    }
    return botId !== undefined && rules.some((rule) => rule.botId === null || rule.botId === botId);
  });

  // Upstream's table, only read. `PeerLinks` would bring its whole network stack into a turn's start.
  const linkedMachines = Effect.fn("BotStore.linkedMachines")(function* () {
    const now = yield* DateTime.now;
    const rows = yield* sql<LinkedMachine & { readonly expiresAt: string }>`
      SELECT label AS "label", environment_id AS "environmentId", expires_at AS "expiresAt"
      FROM peer_environment_links WHERE fenced = 1
      ORDER BY label, environment_id
    `.pipe(reading);
    return rows
      .filter(({ expiresAt }) => Date.parse(expiresAt) > DateTime.toEpochMillis(now))
      .map(({ label, environmentId }) => ({ label, environmentId }));
  });

  const reserve = Effect.fn("BotStore.reserve")(function* (bot: BotRecord, createKey: string) {
    yield* Effect.gen(function* () {
      const row = yield* encodeBot(bot);
      yield* sql`
        INSERT INTO bots (
          bot_id, status, name, name_key, slug, title, brief, avatar_json, model_selection_json,
          fallbacks_json, fallback_state_json, runtime_mode, paused, project_id, thread_id,
          sort_order, reports_to, group_name, show_in_picker, edited_json, create_key, created_at, updated_at
        ) VALUES (
          ${row.id}, 'creating', ${row.name}, ${botNameKey(row.name)}, ${row.slug}, ${row.title},
          ${row.brief}, ${row.avatar}, ${row.modelSelection}, ${row.fallbacks},
          ${row.fallbackState}, ${row.runtimeMode}, ${row.paused}, ${row.projectId},
          ${row.threadId}, ${row.sortOrder}, ${row.reportsTo ?? null}, ${row.group ?? null},
          ${row.showInPicker ?? null}, ${row.edited ?? null}, ${createKey}, ${row.createdAt}, ${row.updatedAt}
        )
      `;
    }).pipe(failingWith("Could not save the bot."));
  });
  const reserved = Effect.fn("BotStore.reserved")(function* () {
    return yield* sql`SELECT ${columns} FROM bots WHERE status = 'creating'`.pipe(
      Effect.flatMap(decodeBots),
      reading,
    );
  });
  const createKey = Effect.fn("BotStore.createKey")(function* (id: BotId) {
    const rows = yield* sql<{ readonly createKey: string }>`
      SELECT create_key AS "createKey" FROM bots WHERE bot_id = ${id}
    `.pipe(reading);
    return rows[0]?.createKey ?? null;
  });
  const activate = Effect.fn("BotStore.activate")(function* (id: BotId) {
    yield* sql`UPDATE bots SET status = 'active' WHERE bot_id = ${id}`.pipe(
      failingWith("Could not save the bot."),
      announced,
    );
  });
  const update = Effect.fn("BotStore.update")(function* (id: BotId, patch: BotPatch) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const current = yield* find(id);
          if (current === null) {
            return yield* new BotsError({ code: "not_found", message: "That bot does not exist." });
          }
          const updatedAt = DateTime.formatIso(yield* DateTime.now);
          const next: BotRecord = { ...current, ...patch, updatedAt };
          const row = yield* encodeBot(next);
          yield* sql`
            UPDATE bots SET name = ${row.name}, name_key = ${botNameKey(row.name)},
              title = ${row.title}, brief = ${row.brief}, avatar_json = ${row.avatar},
              model_selection_json = ${row.modelSelection}, fallbacks_json = ${row.fallbacks},
              fallback_state_json = ${row.fallbackState}, runtime_mode = ${row.runtimeMode},
              paused = ${row.paused}, project_id = ${row.projectId}, thread_id = ${row.threadId},
              sort_order = ${row.sortOrder}, reports_to = ${row.reportsTo ?? null},
              show_in_picker = ${row.showInPicker ?? null},
              group_name = ${row.group ?? null}, edited_json = ${row.edited ?? null},
              updated_at = ${updatedAt}
            WHERE bot_id = ${id}
          `;
          return next;
        }),
      )
      .pipe(failingWith("Could not save the bot."), announced);
  });
  const remove = Effect.fn("BotStore.remove")(function* (id: BotId) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE bots SET (reports_to, group_name) =
              (SELECT reports_to, group_name FROM bots WHERE bot_id = ${id})
            WHERE reports_to = ${id}
          `;
          yield* sql`DELETE FROM bots WHERE bot_id = ${id}`;
        }),
      )
      .pipe(failingWith("Could not delete the bot."), announced);
  });

  const computerProjectId = Effect.fn("BotStore.computerProjectId")(function* () {
    const rows = yield* sql<{ readonly value: string }>`
      SELECT value FROM bot_state WHERE key = 'computer_project_id'
    `.pipe(reading);
    return rows[0] === undefined ? null : ProjectId.make(rows[0].value);
  });
  const setComputerProjectId = Effect.fn("BotStore.setComputerProjectId")(function* (
    id: ProjectId,
  ) {
    yield* sql`
      INSERT INTO bot_state (key, value) VALUES ('computer_project_id', ${id})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value
    `.pipe(failingWith("Could not save the bots' computer."), announced);
  });

  const memoryColumns = sql.literal(`
    memory_id AS "id", bot_id AS "botId", text, source, author_bot_id AS "authorBotId",
    author_name AS "authorName", created_at AS "createdAt",
    updated_at AS "updatedAt"
  `);
  const readingMemories = failingWith("Could not read the bot's memory.");
  const listMemories = Effect.fn("BotStore.listMemories")(function* (id: BotId | null) {
    return yield* sql`
      SELECT ${memoryColumns} FROM bot_memories WHERE bot_id IS NULL OR bot_id = ${id}
      ORDER BY created_at, rowid
    `.pipe(Effect.flatMap(decodeMemories), readingMemories);
  });
  const findMemory = Effect.fn("BotStore.findMemory")(function* (id: BotMemoryId) {
    return yield* sql`SELECT ${memoryColumns} FROM bot_memories WHERE memory_id = ${id}`.pipe(
      Effect.flatMap(decodeMemories),
      Effect.map(first),
      readingMemories,
    );
  });
  const saveMemory = Effect.fn("BotStore.saveMemory")(function* (memory: BotMemory) {
    yield* sql`
      INSERT INTO bot_memories (memory_id, bot_id, text, source, author_bot_id, author_name,
        created_at, updated_at)
      VALUES (${memory.id}, ${memory.botId}, ${memory.text}, ${memory.source},
        ${memory.author?.botId ?? null}, ${memory.author?.name ?? null}, ${memory.createdAt},
        ${memory.updatedAt})
      ON CONFLICT (memory_id) DO UPDATE SET bot_id = excluded.bot_id, text = excluded.text,
        source = excluded.source, author_bot_id = excluded.author_bot_id,
        author_name = excluded.author_name, updated_at = excluded.updated_at
    `.pipe(failingWith("Could not save the memory."), announced);
  });
  const deleteMemory = Effect.fn("BotStore.deleteMemory")(function* (id: BotMemoryId) {
    const rows = yield* sql`
      DELETE FROM bot_memories WHERE memory_id = ${id} RETURNING memory_id
    `.pipe(failingWith("Could not delete the memory."), announced);
    return rows.length > 0;
  });

  const listRules = Effect.fn("BotStore.listRules")(function* () {
    return yield* sql`
      SELECT rule_id AS "id", bot_id AS "botId", effect, pattern, created_at AS "createdAt"
      FROM bot_rules ORDER BY created_at, rule_id
    `.pipe(Effect.flatMap(decodeRules), failingWith("Could not read the approval rules."));
  });
  const saveRule = Effect.fn("BotStore.saveRule")(function* (rule: BotRule) {
    yield* sql`
      INSERT INTO bot_rules (rule_id, bot_id, effect, pattern, created_at)
      VALUES (${rule.id}, ${rule.botId}, ${rule.effect}, ${rule.pattern}, ${rule.createdAt})
    `.pipe(failingWith("Could not save the approval rule."), announced);
  });
  const deleteRule = Effect.fn("BotStore.deleteRule")(function* (id: BotRuleId) {
    const rows = yield* sql`DELETE FROM bot_rules WHERE rule_id = ${id} RETURNING rule_id`.pipe(
      failingWith("Could not delete the approval rule."),
      announced,
    );
    return rows.length > 0;
  });

  const listActivity = Effect.fn("BotStore.listActivity")(function* () {
    return yield* sql`
      SELECT activity_id AS "id", bot_id AS "botId", type, text, created_at AS "createdAt"
      FROM bot_activity ORDER BY created_at DESC, rowid DESC LIMIT ${ACTIVITY_SENT}
    `.pipe(Effect.flatMap(decodeActivity), failingWith("Could not read the bots' activity."));
  });
  const recordActivity: BotStore["Service"]["recordActivity"] = Effect.fn(
    "BotStore.recordActivity",
  )(function* ({ botId, type, text }) {
    const id = `bot-activity:${yield* random.uuidV4()}`;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO bot_activity (activity_id, bot_id, type, text, created_at)
            VALUES (${id}, ${botId}, ${type}, ${text}, ${now})
          `;
          yield* sql`
            DELETE FROM bot_activity WHERE rowid IN (
              SELECT rowid FROM bot_activity ORDER BY created_at DESC, rowid DESC
              LIMIT -1 OFFSET ${ACTIVITY_KEPT}
            )
          `;
        }),
      )
      .pipe(failingWith("Could not record the bot's activity."), announced);
  });

  const pausedRoutines = Effect.fn("BotStore.pausedRoutines")(function* (id: BotId) {
    const rows = yield* sql<{ readonly taskId: string }>`
      SELECT task_id AS "taskId" FROM bot_paused_routines WHERE bot_id = ${id} ORDER BY task_id
    `.pipe(failingWith("Could not read the bot's routines."));
    return rows.map((row) => ScheduledTaskId.make(row.taskId));
  });
  const setPausedRoutines: BotStore["Service"]["setPausedRoutines"] = Effect.fn(
    "BotStore.setPausedRoutines",
  )(function* (id, taskIds) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM bot_paused_routines WHERE bot_id = ${id}`;
          yield* Effect.forEach(
            taskIds,
            (taskId) =>
              sql`INSERT INTO bot_paused_routines (bot_id, task_id) VALUES (${id}, ${taskId})`,
            { discard: true },
          );
        }),
      )
      .pipe(failingWith("Could not save the bot's routines."));
  });

  return BotStore.of({
    changes,
    notifyChanged,
    list,
    find,
    findByName,
    findByThread,
    threadIds,
    roomNames,
    hasAskRule,
    linkedMachines,
    reserve,
    reserved,
    createKey,
    activate,
    update,
    remove,
    computerProjectId,
    setComputerProjectId,
    listMemories,
    findMemory,
    saveMemory,
    deleteMemory,
    listRules,
    saveRule,
    deleteRule,
    listActivity,
    recordActivity,
    pausedRoutines,
    setPausedRoutines,
  });
});

export const layer = Layer.effect(BotStore, make).pipe(Layer.provideMerge(BotDatabase.layer));
