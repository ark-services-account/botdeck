import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Push has its own migration track, apart from upstream's and from the bots' (`BotDatabase.ts`
 * says why). Add a new numbered migration instead of editing one that has shipped.
 */
const CreatePushSubscriptions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The browser's endpoint and keys let their holder send it notifications, and nothing else.
  yield* sql`
    CREATE TABLE push_subscriptions (
      endpoint TEXT PRIMARY KEY NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      session_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX push_subscriptions_session ON push_subscriptions (session_id)`;
});

const run = Migrator.make({});

export const layer = Layer.effectDiscard(
  run({
    loader: Migrator.fromRecord({ "1_CreatePushSubscriptions": CreatePushSubscriptions }),
    table: "push_migrations",
  }).pipe(Effect.withSpan("runPushMigrations"), Effect.orDie),
);
