import { assert, it } from "@effect/vitest";
import { type Bot, CommandId, RuntimeRequestId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { summarise } from "./BotInbox.ts";
import {
  type Agent,
  type ApprovalFields,
  makeAccounts,
  makeDesk,
  makeResilienceLayer,
  on,
} from "./BotResilience.testkit.ts";

type Desk = Effect.Success<typeof makeDesk>;
const withDesk = <A, E>(
  play: (agent: Agent) => Effect.Effect<unknown>,
  test: (
    desk: Desk,
    bot: Bot,
    accounts: Effect.Success<ReturnType<typeof makeAccounts>>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const accounts = yield* makeAccounts({ codex: "codex" });
    yield* accounts.plays((_, agent) => Effect.asVoid(play(agent)));
    yield* Effect.gen(function* () {
      const desk = yield* makeDesk;
      const bot = yield* desk.bots.create({ name: "Mia", modelSelection: on("codex") });
      yield* test(desk, bot, accounts);
    }).pipe(Effect.provide(makeResilienceLayer({ accounts })));
  }).pipe(Effect.scoped);

const push = {
  subject: { type: "command", value: "git push origin main" },
  prompt: "git push origin main",
} as const;
const waits = (desk: Desk, count: number) =>
  desk.until(Effect.map(desk.inbox.list(), (list) => (list.length === count ? list : undefined)));

it.effect("lists an approval until the person answers it", () =>
  withDesk(
    (agent) => agent.askApproval("push", push),
    (desk, bot, accounts) =>
      Effect.gen(function* () {
        yield* desk.ask(bot, "Ship it");
        const [item] = yield* waits(desk, 1);
        assert.deepInclude(item, {
          botId: bot.id,
          threadId: bot.threadId,
          requestId: RuntimeRequestId.make("push"),
          kind: "approval",
          summary: "git push origin main",
        });
        yield* desk.answer(bot.threadId, "push", "decline");
        yield* waits(desk, 0);
        yield* desk.settled(bot.threadId, 1);
        assert.deepEqual(accounts.decisions, [{ id: "push", decision: "decline" }]);
      }),
  ),
);

it.effect("clears a question when the turn is stopped", () =>
  withDesk(
    (agent) => agent.askQuestion("colour", "Which colour?"),
    (desk, bot) =>
      Effect.gen(function* () {
        const { run } = yield* desk.ask(bot, "Paint it");
        const [item] = yield* waits(desk, 1);
        assert.deepInclude(item, { kind: "question", summary: "Which colour?" });
        yield* desk.threads.interruptThread({
          projectId: bot.projectId,
          commandId: CommandId.make("person:stop"),
          threadId: bot.threadId,
          runId: run.id,
        });
        yield* waits(desk, 0);
      }),
  ),
);

it.effect("lets an allow rule answer once, and says so", () =>
  withDesk(
    (agent) => agent.askApproval("push", push),
    (desk, bot, accounts) =>
      Effect.gen(function* () {
        yield* desk.rules.save({ botId: bot.id, effect: "allow", pattern: "git push origin main" });
        yield* desk.ask(bot, "Ship it");
        yield* desk.settled(bot.threadId, 1);
        assert.deepEqual(accounts.decisions, [{ id: "push", decision: "accept" }]);
        assert.deepEqual(yield* desk.inbox.list(), []);
        assert.deepEqual(yield* desk.activity, [
          "rule-allowed: Allowed by the rule git push origin main: git push origin main",
        ]);
      }),
  ),
);

const left: ReadonlyArray<{ why: string; item: ApprovalFields; ask?: string }> = [
  { why: "an ask rule fits too", item: push, ask: "git push*main" },
  { why: "nothing vouches for the command", item: { prompt: "git push origin main" } },
  { why: "it widens permissions", item: { ...push, requestKind: "permission" } },
  {
    why: "only a lasting yes is on offer",
    item: { ...push, options: [{ decision: "acceptAlways", label: "Always" }] },
  },
  { why: "the person's own settings ask", item: { ...push, fullAccessOverride: "ask_rule" } },
];
it.effect.each(left)("leaves an approval to the person when $why", ({ item, ask }) =>
  withDesk(
    (agent) => agent.askApproval("push", item),
    (desk, bot, accounts) =>
      Effect.gen(function* () {
        yield* desk.rules.save({ botId: null, effect: "allow", pattern: "git push origin main" });
        if (ask !== undefined) yield* desk.rules.save({ botId: null, effect: "ask", pattern: ask });
        yield* desk.ask(bot, "Ship it");
        yield* waits(desk, 1);
        assert.deepEqual(accounts.decisions, []);
        yield* desk.answer(bot.threadId, "push", "accept");
        yield* waits(desk, 0);
      }),
  ),
);

const free: ReadonlyArray<{ why: string; item: ApprovalFields; asks: boolean }> = [
  { why: "the rule covers it", item: push, asks: true },
  {
    why: "the rule covers a part of it",
    item: { subject: { type: "command", value: "cd a && git push" } },
    asks: true,
  },
  {
    why: "a file in the prompt fits the rule",
    item: { requestKind: "file-change", prompt: "git push.md" },
    asks: true,
  },
  { why: "nothing says what it is", item: { prompt: "Something" }, asks: true },
  {
    why: "it is a question of its own",
    item: { requestKind: "mcp-elicitation", prompt: "Save?" },
    asks: true,
  },
  {
    why: "it widens permissions",
    item: { ...push, subject: { type: "command", value: "ls" }, requestKind: "permission" },
    asks: true,
  },
  {
    why: "it is another command",
    item: { subject: { type: "command", value: "npm test > out.txt" } },
    asks: false,
  },
  {
    why: "it edits another file",
    item: { requestKind: "file-change", prompt: "notes.md" },
    asks: false,
  },
  {
    why: "it calls another tool",
    item: {
      requestKind: "mcp-elicitation",
      subject: { type: "tool", value: "mcp__t3-code__preview_open" },
    },
    asks: false,
  },
];
it.effect.each(free)("a bot that never asks: asks $asks when $why", ({ item, asks }) =>
  withDesk(
    (agent) => agent.askApproval("it", item),
    (desk, bot, accounts) =>
      Effect.gen(function* () {
        yield* desk.bots.update({ id: bot.id, runtimeMode: "full-access" });
        yield* desk.rules.save({ botId: bot.id, effect: "ask", pattern: "git push*" });
        yield* desk.ask(bot, "Go");
        if (asks) {
          yield* waits(desk, 1);
          assert.deepEqual(accounts.decisions, []);
          yield* desk.answer(bot.threadId, "it", "decline");
        }
        yield* desk.settled(bot.threadId, 1);
        assert.deepEqual(accounts.decisions, [{ id: "it", decision: asks ? "decline" : "accept" }]);
        // Only what a rule of the person's allowed is worth a line.
        assert.deepEqual(yield* desk.activity, []);
      }),
  ),
);

it.effect("lists what a helper asks under the bot it works for", () =>
  Effect.gen(function* () {
    const accounts = yield* makeAccounts({ codex: "codex" });
    const helping = yield* Deferred.make<void>();
    yield* accounts.plays((turn, agent) =>
      turn.prompt.includes("Check the tests")
        ? Effect.asVoid(agent.askApproval("push", push))
        : Deferred.await(helping),
    );
    yield* Effect.gen(function* () {
      const desk = yield* makeDesk;
      const bot = yield* desk.bots.create({ name: "Mia", modelSelection: on("codex") });
      const { run } = yield* desk.ask(bot, "Get help");
      yield* desk.until(Effect.sync(() => (accounts.turns.length === 1 ? true : undefined)));
      yield* desk.threads.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("delegate"),
        parentThreadId: bot.threadId,
        parentRunId: run.id,
        parentNodeId: run.rootNodeId!,
        task: "Check the tests",
        modelSelection: on("codex"),
        runtimeMode: "auto",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const [item] = yield* waits(desk, 1);
      assert.equal(item?.botId, bot.id);
      assert.notEqual(item?.threadId, bot.threadId);
      yield* desk.answer(item!.threadId, "push", "accept");
      yield* waits(desk, 0);
    }).pipe(Effect.provide(makeResilienceLayer({ accounts })));
  }).pipe(Effect.scoped),
);

it.effect("lists at the start what a crash left waiting, and leaves it to the person", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const accounts = yield* makeAccounts({ codex: "codex" });
    yield* accounts.plays((_, agent) => Effect.asVoid(agent.askApproval("push", push)));
    yield* Effect.gen(function* () {
      const desk = yield* makeDesk;
      const bot = yield* desk.bots.create({ name: "Mia", modelSelection: on("codex") });
      yield* desk.ask(bot, "Ship it");
      yield* waits(desk, 1);
      yield* desk.rules.save({ botId: null, effect: "allow", pattern: "git push origin main" });
      // A clean stop cancels what waits, so the second server starts while the first still runs.
      yield* Effect.flatMap(makeDesk, (second) => waits(second, 1)).pipe(
        Effect.provide(makeResilienceLayer({ accounts, sql, keepsRequests: true })),
      );
      assert.deepEqual(accounts.decisions, []);
    }).pipe(Effect.provide(makeResilienceLayer({ accounts, sql })));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory), Effect.scoped),
);

it.effect("keeps another bot's rule out of it", () =>
  withDesk(
    (agent) => agent.askApproval("push", push),
    (desk, bot) =>
      Effect.gen(function* () {
        const leo = yield* desk.bots.create({ name: "Leo", modelSelection: on("codex") });
        yield* desk.rules.save({ botId: leo.id, effect: "allow", pattern: "git push origin main" });
        yield* desk.ask(bot, "Ship it");
        yield* waits(desk, 1);
      }),
  ),
);

it.effect("refuses an allow rule for everything", () =>
  withDesk(
    () => Effect.void,
    (desk) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          desk.rules.save({ botId: null, effect: "allow", pattern: "*" }),
        );
        assert.equal(error.code, "invalid");
        yield* desk.rules.save({ botId: null, effect: "ask", pattern: "*" });
        assert.equal((yield* desk.store.listRules()).length, 1);
      }),
  ),
);

it.each([
  ["curl -H 'Authorization: Bearer abc123def' x.com", "curl -H 'Authorization: Bearer •••' x.com"],
  ["API_KEY=s3cr3tvalue run", "API_KEY=••• run"],
  ["git clone https://me:hunter22@x.com/a", "git clone https://me:•••@x.com/a"],
  ["use sk-abcdefghijkl", "use •••"],
  ["one\n\ttwo\u202e", "one two"],
])("summarises %j", (text, summary) => {
  assert.equal(summarise(text), summary);
});
