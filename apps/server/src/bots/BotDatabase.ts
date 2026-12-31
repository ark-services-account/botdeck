import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Bot tables have their own migration track. `persistence/Migrations.ts` belongs to upstream, whose
 * runner skips every id below the highest recorded one, so a bot migration there would stop later
 * upstream migrations from running.
 *
 * Migrations never run twice: add a new numbered one instead of editing one that has shipped.
 */
const CreateBotTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // `status` is 'creating' until the home thread exists. Only 'active' rows are bots.
  yield* sql`
    CREATE TABLE bots (
      bot_id TEXT PRIMARY KEY NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('creating', 'active')),
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      brief TEXT NOT NULL,
      avatar_json TEXT NOT NULL,
      model_selection_json TEXT NOT NULL,
      fallbacks_json TEXT NOT NULL,
      fallback_state_json TEXT,
      runtime_mode TEXT NOT NULL,
      paused INTEGER NOT NULL DEFAULT 0,
      project_id TEXT NOT NULL,
      thread_id TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL,
      create_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  // Single values the bots as a whole share, such as 'computer_project_id'.
  yield* sql`
    CREATE TABLE bot_state (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    )
  `;

  // A NULL bot_id is a fact every bot shares.
  yield* sql`
    CREATE TABLE bot_memories (
      memory_id TEXT PRIMARY KEY NOT NULL,
      bot_id TEXT REFERENCES bots(bot_id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('person', 'bot')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX bot_memories_bot ON bot_memories (bot_id, created_at)`;

  // Scheduled tasks pausing the bot turned off, so resuming turns on only those.
  yield* sql`
    CREATE TABLE bot_paused_routines (
      bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
      task_id TEXT NOT NULL,
      PRIMARY KEY (bot_id, task_id)
    )
  `;

  // A NULL bot_id applies to every bot.
  yield* sql`
    CREATE TABLE bot_rules (
      rule_id TEXT PRIMARY KEY NOT NULL,
      bot_id TEXT REFERENCES bots(bot_id) ON DELETE CASCADE,
      effect TEXT NOT NULL CHECK (effect IN ('ask', 'allow')),
      pattern TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  // Requests a rule has already answered, so a restart never answers one twice.
  yield* sql`
    CREATE TABLE bot_rule_answers (
      request_id TEXT PRIMARY KEY NOT NULL,
      bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
      rule_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE bot_activity (
      activity_id TEXT PRIMARY KEY NOT NULL,
      bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX bot_activity_created ON bot_activity (created_at)`;

  // One row per run a fallback has dealt with, so an interrupted message is resent at most once.
  yield* sql`
    CREATE TABLE bot_fallback_runs (
      run_id TEXT PRIMARY KEY NOT NULL,
      bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL,
      from_index INTEGER,
      to_index INTEGER,
      action TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE bot_rooms (
      room_id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      lead_bot_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  // thread_id is the member's hidden thread for this room, NULL until it first has work there.
  yield* sql`
    CREATE TABLE bot_room_members (
      room_id TEXT NOT NULL REFERENCES bot_rooms(room_id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      thread_id TEXT UNIQUE,
      last_seen_sequence INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      PRIMARY KEY (room_id, bot_id)
    )
  `;
  yield* sql`CREATE INDEX bot_room_members_bot ON bot_room_members (bot_id)`;

  // `sequence` orders messages; created_at can tie. author_bot_id outlives a deleted bot.
  yield* sql`
    CREATE TABLE bot_room_messages (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT NOT NULL UNIQUE,
      room_id TEXT NOT NULL REFERENCES bot_rooms(room_id) ON DELETE CASCADE,
      author_type TEXT NOT NULL CHECK (author_type IN ('person', 'bot', 'notice')),
      author_bot_id TEXT,
      text TEXT NOT NULL,
      thread_id TEXT,
      run_id TEXT,
      chain_id TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX bot_room_messages_room ON bot_room_messages (room_id, sequence)`;

  // A chain starts with one message from the person, or one routine, and every hop spends from it.
  yield* sql`
    CREATE TABLE bot_chains (
      chain_id TEXT PRIMARY KEY NOT NULL,
      origin TEXT NOT NULL CHECK (origin IN ('person', 'routine')),
      thread_id TEXT,
      room_id TEXT REFERENCES bot_rooms(room_id) ON DELETE CASCADE,
      hops_left INTEGER NOT NULL CHECK (hops_left >= 0),
      stopped_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  // Every message a chain put into a bot's thread. message_id links the run it starts back to its
  // chain. A NULL from_bot_id is the person.
  yield* sql`
    CREATE TABLE bot_deliveries (
      delivery_id TEXT PRIMARY KEY NOT NULL,
      chain_id TEXT NOT NULL REFERENCES bot_chains(chain_id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      from_bot_id TEXT,
      from_thread_id TEXT,
      to_bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL UNIQUE,
      room_id TEXT REFERENCES bot_rooms(room_id) ON DELETE CASCADE,
      room_message_id TEXT,
      wants_reply INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX bot_deliveries_thread ON bot_deliveries (thread_id, created_at)`;
  yield* sql`CREATE INDEX bot_deliveries_open ON bot_deliveries (status, created_at)`;
});

/**
 * What a delivery says, kept so a message accepted just before a crash still goes out. NULL for a
 * room turn, which is written from the room's messages when it goes out. `seen_from` is how far the
 * member had read before that turn, so a turn that never starts can give those messages back.
 */
const AddDeliveryText = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE bot_deliveries ADD COLUMN text TEXT`;
  yield* sql`ALTER TABLE bot_deliveries ADD COLUMN seen_from INTEGER`;
  yield* sql`CREATE INDEX bot_deliveries_room ON bot_deliveries (room_id, status)`;
});

/**
 * Who wrote a memory other bots read. It is the name as it was, so it outlives the bot. NULL for
 * the person, and for what a bot saved before this was kept.
 */
const AddMemoryAuthor = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE bot_memories ADD COLUMN author_bot_id TEXT`;
  yield* sql`ALTER TABLE bot_memories ADD COLUMN author_name TEXT`;
  yield* sql`
    UPDATE bot_memories SET author_bot_id = bot_id,
      author_name = (SELECT name FROM bots WHERE bots.bot_id = bot_memories.bot_id)
    WHERE source = 'bot' AND bot_id IS NOT NULL
  `;
});

/**
 * Threads a bot started with T3's own tools, and threads those started, so that a bot's limits go
 * with its work. The rows outlive the bot, and `chain_id` is what the thread spends from.
 * `starts_left` counts the threads and messages one chain may still start that way.
 */
const AddStartedThreads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bot_started_threads (
      thread_id TEXT PRIMARY KEY NOT NULL,
      bot_id TEXT NOT NULL,
      chain_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX bot_started_threads_bot ON bot_started_threads (bot_id)`;
  yield* sql`ALTER TABLE bot_chains ADD COLUMN starts_left INTEGER NOT NULL DEFAULT 40`;
});

/**
 * The org chart, the headings bots are listed under, and the last change another bot made. No
 * foreign key on `reports_to`: `BotStore.remove` moves a deleted bot's reports up to its place.
 */
const AddOrgChart = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE bots ADD COLUMN reports_to TEXT`;
  yield* sql`ALTER TABLE bots ADD COLUMN group_name TEXT`;
  yield* sql`ALTER TABLE bots ADD COLUMN edited_json TEXT`;
});

const AddPickerVisibility = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE bots ADD COLUMN show_in_picker INTEGER`;
});

/**
 * What the vault holds. `details_json` is what the person and the bots may see. `sealed` is the
 * password or card number, encrypted with a key kept outside the database.
 */
const AddVault = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bot_vault_items (
      item_id TEXT PRIMARY KEY NOT NULL,
      details_json TEXT NOT NULL,
      sealed BLOB NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE bot_vault_mailboxes (
      mailbox_id TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL,
      address TEXT NOT NULL,
      sealed BLOB NOT NULL,
      problem TEXT,
      created_at TEXT NOT NULL
    )
  `;
});

/**
 * Accounts signed in to through Composio, which holds the sign-ins. `remote_id` is the account there.
 * `pending_id` is a sign-in the person has not finished, until `pending_until`; it takes the place of
 * `remote_id` once they have.
 */
const AddConnectors = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bot_connector_accounts (
      account_id TEXT PRIMARY KEY NOT NULL,
      details_json TEXT NOT NULL,
      remote_id TEXT,
      pending_id TEXT,
      pending_until TEXT
    )
  `;
});

const run = Migrator.make({});

export const runBotMigrations = run({
  loader: Migrator.fromRecord({
    "1_CreateBotTables": CreateBotTables,
    "2_AddDeliveryText": AddDeliveryText,
    "3_AddMemoryAuthor": AddMemoryAuthor,
    "4_AddStartedThreads": AddStartedThreads,
    "5_AddOrgChart": AddOrgChart,
    "6_AddPickerVisibility": AddPickerVisibility,
    "7_AddVault": AddVault,
    "8_AddConnectors": AddConnectors,
  }),
  table: "bot_migrations",
}).pipe(Effect.withSpan("runBotMigrations"));

/** Every layer that reads a bot table is built on top of this one. */
export const layer = Layer.effectDiscard(Effect.orDie(runBotMigrations));
