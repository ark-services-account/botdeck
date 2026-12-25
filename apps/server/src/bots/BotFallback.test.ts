import { assert, it } from "@effect/vitest";
import {
  type Bot,
  CommandId,
  type OrchestrationV2ProviderFailure,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BotFallback from "./BotFallback.ts";
import {
  account,
  type Accounts,
  makeAccounts,
  makeDesk,
  makeResilienceLayer,
  on,
} from "./BotResilience.testkit.ts";

type Desk = Effect.Success<typeof makeDesk>;
const limit = { class: "usage_limit" as const, message: "You have hit your limit." };
const signedOut = { class: "provider_error" as const, signedOut: true as const };
const own = on("codex");
const backup = on("claude");
const spare = on("gemini");

const inHours = (hours: number) =>
  Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.add(now, { hours })));

/** One bot on `codex` with `claude` and `gemini` behind it. */
const withMia = <A, E>(
  test: (desk: Desk, mia: Bot, accounts: Accounts) => Effect.Effect<A, E, SqlClient.SqlClient>,
  providers?: ReadonlyArray<ServerProvider>,
) =>
  Effect.gen(function* () {
    const accounts = yield* makeAccounts({ codex: "codex", claude: "claude", gemini: "gemini" });
    yield* Effect.gen(function* () {
      const desk = yield* makeDesk;
      const mia = yield* desk.bots.create({
        name: "Mia",
        modelSelection: own,
        fallbacks: [backup, spare],
      });
      yield* test(desk, mia, accounts);
    }).pipe(
      Effect.provide(
        makeResilienceLayer({ accounts, ...(providers === undefined ? {} : { providers }) }),
      ),
    );
  }).pipe(Effect.scoped);

/** Which account got what, in order. */
const said = (accounts: Accounts) =>
  accounts.turns.map(({ instance, prompt }) => `${instance}: ${prompt.trim().split("\n").at(-1)}`);

it.effect("sends the message once more on the next model, and says so", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      const resetAt = yield* inHours(3);
      yield* accounts.plays(({ instance }, agent) =>
        instance === "codex" ? Effect.succeed({ ...limit, resetAt }) : agent.say("Done."),
      );
      yield* desk.ask(mia, "Write the report");
      const runs = yield* desk.settled(mia.threadId, 2);
      assert.deepEqual(
        runs.map((run) => run.status),
        ["failed", "completed"],
      );
      assert.lengthOf(accounts.turns, 2);
      assert.equal(accounts.turns[1]?.instance, "claude");
      assert.include(accounts.turns[1]?.prompt, "Write the report");
      const bot = yield* desk.bots.get(mia.id);
      assert.deepInclude(bot.fallbackState, { index: 0, retryAt: resetAt });
      assert.deepEqual(bot.modelSelection, own);
      assert.deepEqual(yield* desk.selectionOf(mia.threadId), backup);
      const summary =
        "codex-model (codex) reached its usage limit. Mia goes on with claude-model (claude). It tries codex-model (codex) again in about 3 hours.";
      assert.deepEqual(yield* desk.activity, [`fallback: ${summary}`]);
      const { turnItems } = yield* desk.recordsOf(mia.threadId);
      assert.isTrue(
        turnItems.some((item) => item.type === "notification" && item.summary === summary),
      );
      assert.isTrue(turnItems.some((item) => item.type === "handoff"));
    }),
  ),
);

it.effect("carries on instead of repeating a turn that ran something", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      yield* accounts.plays(({ instance }, agent) =>
        instance === "codex"
          ? agent.runCommand("send-invoice").pipe(Effect.as(limit))
          : agent.say("Done."),
      );
      yield* desk.ask(mia, "Send the invoice");
      yield* desk.settled(mia.threadId, 2);
      assert.lengthOf(accounts.turns, 2);
      const { messages } = yield* desk.recordsOf(mia.threadId);
      const resent = messages.filter(({ id }) => id.startsWith("bot-fallback:"));
      assert.lengthOf(resent, 1);
      assert.notInclude(resent[0]?.text, "Send the invoice");
      assert.include(resent[0]?.text, "Carry on");
    }),
  ),
);

it.effect("lets waiting messages follow the bot, in order", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      const working = yield* Deferred.make<void>();
      yield* accounts.plays(({ instance }, agent) =>
        instance === "codex" ? Deferred.await(working).pipe(Effect.as(limit)) : agent.say("Done."),
      );
      yield* desk.ask(mia, "First");
      yield* desk.until(Effect.sync(() => (accounts.turns.length === 1 ? true : undefined)));
      yield* desk.ask(mia, "Second");
      yield* Deferred.succeed(working, undefined);
      yield* desk.settled(mia.threadId, 3);
      assert.deepEqual(said(accounts), ["codex: First", "claude: First", "claude: Second"]);
    }),
  ),
);

it.effect("does nothing about other failures or a turn the person stopped", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      yield* accounts.plays(({ prompt }) =>
        prompt.includes("stop me") ? Effect.never : Effect.succeed({ class: "provider_error" }),
      );
      yield* desk.ask(mia, "Fail");
      yield* desk.settled(mia.threadId, 1);
      const { run } = yield* desk.ask(mia, "Now stop me");
      yield* desk.until(Effect.sync(() => (accounts.turns.length === 2 ? true : undefined)));
      yield* desk.threads.interruptThread({
        projectId: mia.projectId,
        commandId: CommandId.make("person:stop"),
        threadId: mia.threadId,
        runId: run.id,
      });
      yield* desk.settled(mia.threadId, 2);
      // The next failure is handled after both, so by then neither had moved the bot.
      yield* accounts.plays(({ instance }, agent) =>
        instance === "codex" ? Effect.succeed(signedOut) : agent.say("Done."),
      );
      yield* desk.ask(mia, "Go on");
      yield* desk.settled(mia.threadId, 4);
      assert.deepEqual(
        accounts.turns.map(({ instance }) => instance),
        ["codex", "codex", "codex", "claude"],
      );
    }),
  ),
);

it.effect("tries every model once, then stops and names the first to come back", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      const resets: Record<string, string> = {
        codex: yield* inHours(5),
        claude: yield* inHours(2),
        gemini: yield* inHours(9),
      };
      yield* accounts.plays(({ instance }) =>
        Effect.succeed({ ...limit, resetAt: resets[instance]! }),
      );
      yield* desk.ask(mia, "Write the report");
      const [notice] = yield* desk.until(
        Effect.map(desk.notices(mia.threadId), (list) => (list.length > 0 ? list : undefined)),
      );
      assert.deepEqual(
        accounts.turns.map(({ instance }) => instance),
        ["codex", "claude", "gemini"],
      );
      assert.equal(
        notice,
        "gemini-model (gemini) reached its usage limit, and Mia has no other model that works now. The first to try again is claude-model (claude), in about 2 hours (1970-01-01 02:00 UTC).",
      );
    }),
  ),
);

it.effect("skips accounts that are signed out or turned off", () =>
  Effect.gen(function* () {
    for (const change of [{ signedOut: true }, { enabled: false }] as const) {
      yield* withMia(
        (desk, mia, accounts) =>
          Effect.gen(function* () {
            yield* accounts.plays(({ instance }, agent) =>
              instance === "codex" ? Effect.succeed(limit) : agent.say("Done."),
            );
            yield* desk.ask(mia, "Hello");
            yield* desk.settled(mia.threadId, 2);
            assert.deepEqual(
              accounts.turns.map(({ instance }) => instance),
              ["codex", "gemini"],
            );
          }),
        [account(own), account(backup, change), account(spare)],
      );
    }
  }),
);

it.effect("goes from Gemini by Google account to the same model by API key", () =>
  Effect.gen(function* () {
    const google = on("antigravity", "gemini-3-pro");
    const key = on("antigravity-key", "gemini-3-pro");
    const accounts = yield* makeAccounts({
      antigravity: "antigravity",
      "antigravity-key": "antigravity",
    });
    yield* accounts.plays(({ instance }, agent) =>
      instance === "antigravity" ? Effect.succeed(limit) : agent.say("Done."),
    );
    yield* Effect.gen(function* () {
      const desk = yield* makeDesk;
      const mia = yield* desk.bots.create({
        name: "Mia",
        modelSelection: google,
        fallbacks: [key],
      });
      yield* desk.ask(mia, "Hello");
      yield* desk.settled(mia.threadId, 2);
      assert.deepEqual(said(accounts), ["antigravity: Hello", "antigravity-key: Hello"]);
      assert.deepEqual(yield* desk.selectionOf(mia.threadId), key);
      assert.include(
        (yield* desk.activity)[0],
        "gemini-3-pro (Google) reached its usage limit. Mia goes on with gemini-3-pro (API key).",
      );
    }).pipe(
      Effect.provide(
        makeResilienceLayer({
          accounts,
          providers: [
            account(google, { displayName: "Google" }),
            account(key, { displayName: "API key" }),
          ],
        }),
      ),
    );
  }).pipe(Effect.scoped),
);

/** A chat of the bot's in a room, as the rooms feature makes one. */
const addRoomChat = Effect.fn(function* (desk: Desk, bot: Bot) {
  const sql = yield* SqlClient.SqlClient;
  const threadId = ThreadId.make("room-chat");
  yield* desk.threads.dispatch({
    type: "thread.create",
    commandId: CommandId.make("room-chat:create"),
    threadId,
    projectId: bot.projectId,
    title: "Room",
    modelSelection: bot.modelSelection,
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "server",
  });
  yield* sql`INSERT INTO bot_rooms VALUES ('room', 'Room', ${bot.id}, '', '')`;
  yield* sql`
    INSERT INTO bot_room_members (room_id, bot_id, position, thread_id, created_at)
    VALUES ('room', ${bot.id}, 0, ${threadId}, '')
  `;
  return threadId;
});

it.effect("moves the bot once when two of its chats fail together", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      const room = yield* addRoomChat(desk, mia);
      const both = yield* Latch.make();
      yield* accounts.plays(({ instance }, agent) =>
        instance === "codex" ? both.await.pipe(Effect.as(limit)) : agent.say("Done."),
      );
      yield* desk.ask(mia, "At home");
      yield* desk.ask(mia, "In the room", { threadId: room });
      yield* desk.until(Effect.sync(() => (accounts.turns.length === 2 ? true : undefined)));
      yield* both.open;
      yield* desk.settled(mia.threadId, 2);
      yield* desk.settled(room, 2);
      assert.sameMembers(said(accounts).slice(2), ["claude: At home", "claude: In the room"]);
      assert.lengthOf(yield* desk.activity, 1);
      assert.equal((yield* desk.bots.get(mia.id)).fallbackState?.index, 0);
    }),
  ),
);

it.effect("returns to the bot's own model after the reset, between turns", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      const room = yield* addRoomChat(desk, mia);
      const resetAt = yield* inHours(2);
      const working = yield* Deferred.make<void>();
      let limited = true;
      yield* accounts.plays(({ instance, prompt }, agent) =>
        instance === "codex" && limited
          ? Effect.succeed({ ...limit, resetAt })
          : prompt.includes("Paint the house")
            ? Deferred.await(working)
            : agent.say("Done."),
      );
      yield* desk.ask(mia, "Hello");
      yield* desk.settled(mia.threadId, 2);
      yield* desk.until(
        Effect.map(desk.selectionOf(room), (it) =>
          it?.instanceId === backup.instanceId ? true : undefined,
        ),
      );
      yield* desk.ask(mia, "Paint the house");
      yield* desk.until(Effect.sync(() => (accounts.turns.length === 3 ? true : undefined)));
      limited = false;
      yield* TestClock.adjust("3 hours");
      assert.deepEqual(yield* desk.selectionOf(mia.threadId), backup);
      yield* Deferred.succeed(working, undefined);
      yield* desk.until(
        Effect.map(desk.activity, (list) =>
          list.includes("fallback-ended: Mia is back on codex-model (codex).") ? true : undefined,
        ),
      );
      assert.deepEqual(yield* desk.selectionOf(mia.threadId), own);
      yield* desk.until(
        Effect.map(desk.selectionOf(room), (it) =>
          it?.instanceId === own.instanceId ? true : undefined,
        ),
      );
      assert.isNull((yield* desk.bots.get(mia.id)).fallbackState);
      yield* desk.ask(mia, "Next");
      yield* desk.settled(mia.threadId, 4);
      assert.equal(accounts.turns.at(-1)?.instance, "codex");
    }),
  ),
);

it.effect("returns on its own while the bot is idle", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      yield* accounts.plays(({ instance }, agent) =>
        instance === "codex" ? Effect.succeed(signedOut) : agent.say("Done."),
      );
      yield* desk.ask(mia, "Hello");
      yield* desk.settled(mia.threadId, 2);
      yield* TestClock.adjust("31 minutes");
      yield* desk.until(
        Effect.map(desk.bots.get(mia.id), (bot) => (bot.fallbackState === null ? true : undefined)),
      );
      assert.deepEqual(yield* desk.selectionOf(mia.threadId), own);
    }),
  ),
);

it.effect("keeps the model the person picks during a fallback", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      const resetAt = yield* inHours(1);
      yield* accounts.plays(({ instance }, agent) =>
        instance === "codex" ? Effect.succeed({ ...limit, resetAt }) : agent.say("Done."),
      );
      yield* desk.ask(mia, "Hello");
      yield* desk.settled(mia.threadId, 2);
      yield* desk.pick(mia.threadId, spare);
      const bot = yield* desk.until(
        Effect.map(desk.bots.get(mia.id), (now) => (now.fallbackState === null ? now : undefined)),
      );
      assert.deepEqual(bot.modelSelection, spare);
      yield* TestClock.adjust("2 hours");
      yield* desk.ask(mia, "Next");
      yield* desk.settled(mia.threadId, 3);
      assert.equal(accounts.turns.at(-1)?.instance, "gemini");
    }),
  ),
);

it.effect("saves a model picked in the chat as the bot's own", () =>
  withMia((desk, mia) =>
    Effect.gen(function* () {
      yield* desk.pick(mia.threadId, spare);
      yield* desk.until(
        Effect.map(desk.bots.get(mia.id), (bot) =>
          bot.modelSelection.instanceId === spare.instanceId ? true : undefined,
        ),
      );
    }),
  ),
);

it.effect("keeps the fallback when the form saves unchanged models, and ends it when removed", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      yield* accounts.plays(({ instance }, agent) =>
        instance === "codex" ? Effect.succeed(limit) : agent.say("Done."),
      );
      yield* desk.ask(mia, "Hello");
      yield* desk.settled(mia.threadId, 2);
      const moved = yield* desk.bots.update({
        id: mia.id,
        title: "Writer",
        modelSelection: own,
        fallbacks: [spare, backup],
      });
      assert.equal(moved.fallbackState?.index, 1);
      assert.deepEqual(yield* desk.selectionOf(mia.threadId), backup);
      const ended = yield* desk.bots.update({ id: mia.id, fallbacks: [spare] });
      assert.isNull(ended.fallbackState);
      assert.deepEqual(yield* desk.selectionOf(mia.threadId), own);
    }),
  ),
);

it.effect("answers a teammate from the new turn", () =>
  withMia((desk, mia, accounts) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const working = yield* Deferred.make<void>();
      yield* accounts.plays(({ instance }, agent) =>
        instance === "codex" ? Deferred.await(working).pipe(Effect.as(limit)) : agent.say("Done."),
      );
      const { message } = yield* desk.ask(mia, "Hello");
      yield* sql`INSERT INTO bot_chains (chain_id, origin, hops_left, created_at, updated_at) VALUES ('chain', 'person', 5, '', '')`;
      yield* sql`
        INSERT INTO bot_deliveries (delivery_id, chain_id, kind, to_bot_id, thread_id, message_id,
          status, created_at, updated_at)
        VALUES ('delivery', 'chain', 'message', ${mia.id}, ${mia.threadId}, ${message.id}, 'sent', '', '')
      `;
      yield* Deferred.succeed(working, undefined);
      const [failed, answered] = yield* desk.settled(mia.threadId, 2);
      const [row] = yield* sql<{
        readonly message_id: string;
      }>`SELECT message_id FROM bot_deliveries`;
      assert.notEqual(failed?.userMessageId, answered?.userMessageId);
      assert.equal(row?.message_id, answered?.userMessageId);
    }),
  ),
);

it.effect.each(["before", "after"] as const)(
  "finishes a switch the server stopped %s sending the message, once",
  (when) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const accounts = yield* makeAccounts({ codex: "codex", claude: "claude" });
      yield* accounts.plays(({ instance }, agent) =>
        instance === "codex" ? Effect.succeed(limit) : agent.say("Done."),
      );
      const reached = yield* Deferred.make<void>();
      const stopsAtSwitch = (
        real: ThreadManagementService.ThreadManagementService["Service"],
      ): ThreadManagementService.ThreadManagementService["Service"] => ({
        ...real,
        dispatch: (command) =>
          command.type === "message.dispatch" && command.commandId.startsWith("bot-fallback:")
            ? (when === "after" ? Effect.asVoid(real.dispatch(command)) : Effect.void).pipe(
                Effect.andThen(Deferred.succeed(reached, undefined)),
                Effect.andThen(Effect.interruptible(Effect.never)),
              )
            : real.dispatch(command),
      });
      const mia = yield* Effect.gen(function* () {
        const desk = yield* makeDesk;
        const bot = yield* desk.bots.create({
          name: "Mia",
          modelSelection: own,
          fallbacks: [backup],
        });
        yield* desk.ask(bot, "Hello");
        yield* Deferred.await(reached);
        if (when === "after") yield* desk.settled(bot.threadId, 2);
        return bot;
      }).pipe(
        Effect.provide(
          makeResilienceLayer({ accounts, sql, decorateThreadManagement: stopsAtSwitch }),
        ),
      );
      yield* Effect.gen(function* () {
        const desk = yield* makeDesk;
        const [failed] = yield* desk.settled(mia.threadId, 2);
        const fallback = yield* BotFallback.BotFallback;
        assert.isTrue(yield* fallback.takesOver(failed!));
        const rows = yield* sql`SELECT action FROM bot_fallback_runs`;
        assert.deepEqual(rows, [{ action: "resent" }]);
        assert.deepEqual(said(accounts), ["codex: Hello", "claude: Hello"]);
        const bot = yield* desk.bots.get(mia.id);
        assert.equal(bot.fallbackState?.index, 0);
        assert.deepEqual(bot.modelSelection, own);
      }).pipe(Effect.provide(makeResilienceLayer({ accounts, sql })));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);

it("treats only limits and lost sign-ins as a reason to move", () => {
  const failure = (change: Partial<OrchestrationV2ProviderFailure>) =>
    BotFallback.troubleOf({
      class: "provider_error",
      message: "",
      code: null,
      retryable: null,
      ...change,
    });
  assert.equal(failure({ class: "usage_limit" }), "usage limit");
  assert.equal(failure({ signedOut: true }), "sign-in");
  for (const other of [
    "provider_error",
    "transport_error",
    "permission_error",
    "unknown",
  ] as const) {
    assert.isNull(failure({ class: other, retryable: true }));
  }
  assert.isNull(BotFallback.troubleOf(null));
});
