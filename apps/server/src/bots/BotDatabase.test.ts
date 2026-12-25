import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BotDatabase from "./BotDatabase.ts";

it.effect("migrates the bot tables once, on a track of their own", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const upstream = sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
    const schema = sql`SELECT type, name, sql FROM sqlite_master ORDER BY type, name`;
    const upstreamBefore = yield* upstream;
    assert.isAbove(upstreamBefore.length, 0);

    const applied = yield* BotDatabase.runBotMigrations;
    assert.isAbove(applied.length, 0);
    const track = yield* sql`SELECT * FROM bot_migrations`;
    const schemaAfterFirst = yield* schema;
    assert.lengthOf(track, applied.length);

    assert.deepEqual(yield* BotDatabase.runBotMigrations, []);
    assert.deepEqual(yield* sql`SELECT * FROM bot_migrations`, track);
    assert.deepEqual(yield* schema, schemaAfterFirst);
    assert.deepEqual(yield* upstream, upstreamBefore);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
