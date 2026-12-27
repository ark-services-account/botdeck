import {
  type Bot,
  type BotInboxItem,
  BotRuleId,
  BotsError,
  CommandId,
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import { BotInbox, BotRules } from "./BotContributions.ts";
import { allowingRule, allowPatternProblem, mayNeedAsking } from "./BotRuleMatcher.ts";
import * as BotStore from "./BotStore.ts";

const SUMMARY_MAX = 200;

type ApprovalItem = Extract<OrchestrationV2TurnItem, { readonly type: "approval_request" }>;
type RequestItem =
  | ApprovalItem
  | Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>;

const isRequestItem = (item: OrchestrationV2TurnItem): item is RequestItem =>
  item.type === "approval_request" || item.type === "user_input_request";

const SECRET =
  /((?:authorization|bearer|token|secret|passw(?:or)?d|pwd|api[-_ ]?key|access[-_ ]?key)["']?(?:\s*[=:]\s*|\s+)["']?(?:(?:bearer|basic|token)\s+)?)[^\s"'&]{4,}|\b(?:sk-|gh[pousr]_|github_pat_|xox[abprs]-|AIza|AKIA)[\w-]{8,}|(\/\/[^\s/:@]+:)[^\s/@]+(?=@)/gi;

/** One line for a list and a notification. The whole request is in the chat. */
export function summarise(text: string): string {
  const line = text
    .slice(0, 4_000)
    .replaceAll(SECRET, (_, name: string | undefined, login: string | undefined) => {
      return `${name ?? login ?? ""}•••`;
    })
    .replaceAll(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim();
  const characters = [...line];
  return characters.length <= SUMMARY_MAX
    ? line
    : `${characters.slice(0, SUMMARY_MAX - 1).join("")}…`;
}

function summaryOf(item: RequestItem): string {
  if (item.type === "user_input_request") {
    const [question] = item.questions;
    const more = item.questions.length - 1;
    const text = summarise(question?.question ?? "");
    return more > 0 ? `${text} (and ${more} more)` : text;
  }
  const text = summarise(item.prompt ?? item.subject?.value ?? item.reason ?? "");
  return text === "" ? "Asks for permission" : text;
}

/** Only a plain yes to one thing. Anything that asks for more, or is about more, is the person's. */
const canBeAnsweredByRule = (request: OrchestrationV2RuntimeRequest, item: ApprovalItem) =>
  request.responseCapability.type === "live" &&
  item.requestKind !== "permission" &&
  // With a subject it is only Codex asking to call a tool. Without one somebody wants an answer.
  (item.requestKind !== "mcp-elicitation" || item.subject !== undefined) &&
  item.fullAccessOverride === undefined &&
  item.pushHooks === undefined &&
  (item.options === undefined || item.options.some(({ decision }) => decision === "accept"));

const isBotsError = Schema.is(BotsError);
const failingWith = (message: string) =>
  Effect.mapError((cause: unknown) =>
    isBotsError(cause) ? cause : new BotsError({ code: "internal", message, cause }),
  );

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const lock = yield* Semaphore.make(1);
  const waiting = new Map<RuntimeRequestId, BotInboxItem>();

  /** The bot a thread works for: its own threads, and those of its subagents below them. */
  const botOf = Effect.fn("BotInbox.botOf")(function* (threadId: ThreadId) {
    const seen = new Set<ThreadId>();
    let current: ThreadId | null = threadId;
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      const bot = yield* store.findByThread(current);
      if (bot !== null) return bot;
      const shell: { readonly lineage: Parameters<typeof isListedThreadLineage>[0] } | null =
        yield* threads.getThreadShell(current);
      current =
        shell === null || isListedThreadLineage(shell.lineage)
          ? null
          : shell.lineage.parentThreadId;
    }
    return null;
  });

  const itemOf = Effect.fn("BotInbox.itemOf")(function* (
    threadId: ThreadId,
    request: OrchestrationV2RuntimeRequest,
  ) {
    const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
      turnItemNodeIds: [request.nodeId],
      turnItemTypes: ["approval_request", "user_input_request"],
    });
    return turnItems.find(
      (item): item is RequestItem => isRequestItem(item) && item.requestId === request.id,
    );
  });

  const answerByRule = Effect.fn("BotInbox.answerByRule")(function* (
    bot: Bot,
    threadId: ThreadId,
    request: OrchestrationV2RuntimeRequest,
    item: ApprovalItem,
  ) {
    if (!canBeAnsweredByRule(request, item)) return false;
    const rules = (yield* store.listRules()).filter(
      ({ botId }) => botId === null || botId === bot.id,
    );
    const rule = item.requestKind === "mcp-elicitation" ? null : allowingRule(rules, item);
    // The provider only asks here because of a rule; see RuntimePolicy. An edit shows its files in
    // the prompt. Anything else that nothing vouches for is still the person's.
    const neverAsks =
      rule === null &&
      (item.subject !== undefined || item.requestKind.startsWith("file-")) &&
      (yield* threads.getThreadShell(threadId))?.runtimeMode === "full-access" &&
      !mayNeedAsking(rules, item);
    if (rule === null && !neverAsks) return false;
    // Noted before answering: after a crash in between, the person answers instead of both.
    const noted = yield* sql`
      INSERT INTO bot_rule_answers (request_id, bot_id, rule_id, created_at)
      VALUES (${request.id}, ${bot.id}, ${rule?.id ?? "never-ask"}, ${yield* now})
      ON CONFLICT (request_id) DO NOTHING RETURNING request_id
    `;
    if (noted.length === 0) return false;
    yield* threads.dispatch({
      type: "runtime-request.respond",
      commandId: CommandId.make(`bots:rule:${request.id}`),
      threadId,
      requestId: request.id,
      decision: "accept",
      createdBy: "system",
      creationSource: "server",
    });
    if (rule === null) return true;
    yield* store
      .recordActivity({
        botId: bot.id,
        type: "rule-allowed",
        text: `Allowed by the rule ${rule.pattern}: ${summaryOf(item)}`,
      })
      .pipe(
        Effect.catchCause((cause) => Effect.logWarning("Could not record an approval.", cause)),
      );
    return true;
  });

  const drop = Effect.fn("BotInbox.drop")(function* (ids: ReadonlyArray<RuntimeRequestId>) {
    const dropped = ids.filter((id) => waiting.delete(id));
    if (dropped.length > 0) yield* store.notifyChanged;
  });

  const add = Effect.fn("BotInbox.add")(function* (
    threadId: ThreadId,
    request: OrchestrationV2RuntimeRequest,
    options: { readonly rules: boolean },
  ) {
    const bot = yield* botOf(threadId);
    if (bot === null) return;
    const item = yield* itemOf(threadId, request);
    if (item === undefined) return;
    if (options.rules && item.type === "approval_request") {
      const answered = yield* answerByRule(bot, threadId, request, item).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not answer an approval by its rule.", cause).pipe(
            Effect.as(false),
          ),
        ),
      );
      if (answered) return;
    }
    waiting.set(request.id, {
      requestId: request.id,
      botId: bot.id,
      threadId,
      kind: item.type === "approval_request" ? "approval" : "question",
      summary: summaryOf(item),
      createdAt: DateTime.formatIso(request.createdAt),
    });
    yield* store.notifyChanged;
  });

  /** Requests change a few times each, unlike the text of a turn, which this never looks at. */
  const handle = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    switch (event.type) {
      case "runtime-request.updated":
        return event.payload.status === "pending"
          ? yield* add(event.threadId, event.payload, { rules: true })
          : yield* drop([event.payload.id]);
      // Some questions are stored just after their request.
      case "turn-item.updated": {
        const item = event.payload;
        if (!isRequestItem(item) || waiting.has(item.requestId)) return;
        const { runtimeRequests } = yield* threads.getThreadRecords(
          event.threadId,
          ["runtimeRequests"],
          { runtimeRequestStatuses: ["pending"] },
        );
        const request = runtimeRequests.find(({ id }) => id === item.requestId);
        return request === undefined
          ? undefined
          : yield* add(event.threadId, request, { rules: true });
      }
      case "thread.archived":
      case "thread.deleted":
        return yield* drop(
          [...waiting.values()].flatMap(({ threadId, requestId }) =>
            threadId === event.threadId ? [requestId] : [],
          ),
        );
      default:
        return;
    }
  });

  /** What was already waiting when the server started. */
  const seed = Effect.gen(function* () {
    const rows = yield* sql<{ readonly threadId: string }>`
      SELECT DISTINCT thread_id AS "threadId" FROM orchestration_v2_projection_runtime_requests
      WHERE status = 'pending'
    `;
    for (const row of rows) {
      const threadId = ThreadId.make(row.threadId);
      const bot = yield* botOf(threadId);
      const shell = bot === null ? null : yield* threads.getThreadShell(threadId);
      if (shell === null || shell.archivedAt !== null || shell.deletedAt != null) continue;
      const { runtimeRequests } = yield* threads.getThreadRecords(threadId, ["runtimeRequests"], {
        runtimeRequestStatuses: ["pending"],
      });
      yield* Effect.forEach(
        runtimeRequests,
        (request) => add(threadId, request, { rules: false }),
        {
          discard: true,
        },
      );
    }
  });

  const logged = Effect.catchCause((cause) =>
    Effect.logWarning("The bots' inbox may be missing a request.", cause),
  );
  yield* forkParked(
    Effect.all(
      [
        Stream.runForEach(threads.streamDomainEvents, (event) =>
          event.type === "runtime-request.updated" ||
          (event.type === "turn-item.updated" && isRequestItem(event.payload)) ||
          event.type === "thread.archived" ||
          event.type === "thread.deleted"
            ? handle(event).pipe(lock.withPermit, logged)
            : Effect.void,
        ),
        // Reads what is stored under the lock, so an answer given meanwhile is dropped after it.
        seed.pipe(lock.withPermit, logged),
      ],
      { concurrency: "unbounded", discard: true },
    ),
  );

  const list: BotInbox["Service"]["list"] = Effect.fn("BotInbox.list")(function* () {
    if (waiting.size === 0) return [];
    const bots = new Set((yield* store.list()).map((bot) => bot.id));
    return [...waiting.values()]
      .filter(({ botId }) => bots.has(botId))
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
  });

  const save: BotRules["Service"]["save"] = Effect.fn("BotRules.save")(function* (input) {
    if (input.botId !== null && (yield* store.find(input.botId)) === null) {
      return yield* new BotsError({ code: "not_found", message: "That bot does not exist." });
    }
    const problem = input.effect === "allow" ? allowPatternProblem(input.pattern) : null;
    if (problem !== null) return yield* new BotsError({ code: "invalid", message: problem });
    const same = (yield* store.listRules()).find(
      (rule) =>
        rule.botId === input.botId &&
        rule.effect === input.effect &&
        rule.pattern === input.pattern,
    );
    if (same !== undefined) return same;
    const rule = {
      ...input,
      id: BotRuleId.make(`bot-rule:${yield* random.uuidV4()}`),
      createdAt: yield* now,
    };
    yield* store.saveRule(rule);
    return rule;
  }, failingWith("Could not save the approval rule."));

  const remove: BotRules["Service"]["delete"] = Effect.fn("BotRules.delete")(function* ({ id }) {
    if (!(yield* store.deleteRule(id))) {
      return yield* new BotsError({ code: "not_found", message: "That rule does not exist." });
    }
    return { ok: true } as const;
  });

  return { list, save, remove };
});

/** Provides both, as one place knows what is waiting and which rule answers it. */
export const layer = Layer.unwrap(
  Effect.map(make, ({ list, save, remove }) =>
    Layer.mergeAll(
      Layer.succeed(BotInbox, BotInbox.of({ list })),
      Layer.succeed(BotRules, BotRules.of({ save, delete: remove })),
    ),
  ),
);
