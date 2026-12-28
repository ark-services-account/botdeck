import {
  type Bot,
  type BotId,
  type BotMemory as BotMemoryEntry,
  type BotMemoryDeleteInput,
  BotMemoryId,
  type BotMemoryListInput,
  type BotMemoryListResult,
  type BotMemorySaveInput,
  type BotsAck,
  BotsError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as BotStore from "./BotStore.ts";

/** Per bot, shared facts included. Stops a looping bot from filling the table. */
const MEMORIES_MAX = 300;

/** A bot's own call, with what the person agreed to when it touches what every bot reads. */
export interface BotWriter {
  readonly bot: Pick<Bot, "id" | "name">;
  /** The `state` of the `BotMemoryReview` they approved. */
  readonly approved?: string;
}
export interface BotMemoryReview {
  /** The whole change and what it replaces, so an approval counts for nothing else. */
  readonly state: string;
  readonly message: string;
}
type BotMemoryChange =
  | ({ readonly type: "save" } & BotMemorySaveInput)
  | ({ readonly type: "delete" } & BotMemoryDeleteInput);

export class BotMemory extends Context.Service<
  BotMemory,
  {
    readonly list: (input: BotMemoryListInput) => Effect.Effect<BotMemoryListResult, BotsError>;
    readonly subscribe: (
      input: BotMemoryListInput,
    ) => Stream.Stream<BotMemoryListResult, BotsError>;
    /**
     * Creates without an `id`, otherwise replaces that memory. Saving the same text in the same
     * place again returns the memory already there. Pass `as` for a bot's own call. A bot never
     * changes what the person wrote. Its own memories are its to change, and what every bot reads
     * only with the person's approval of `review`.
     */
    readonly save: (
      input: BotMemorySaveInput,
      as?: BotWriter,
    ) => Effect.Effect<BotMemoryEntry, BotsError>;
    readonly delete: (
      input: BotMemoryDeleteInput,
      as?: BotWriter,
    ) => Effect.Effect<BotsAck, BotsError>;
    /** What the person has to approve before this bot may do this, or null when it just may. */
    readonly review: (
      change: BotMemoryChange,
      bot: BotWriter["bot"],
    ) => Effect.Effect<BotMemoryReview | null, BotsError>;
  }
>()("t3/bots/BotMemory") {}

const noMemory = () => new BotsError({ code: "not_found", message: "That memory does not exist." });

const checkVersion = (previous: BotMemoryEntry | null, expected: BotMemorySaveInput["expected"]) =>
  expected &&
  (previous?.botId !== expected.botId ||
    previous.updatedAt !== expected.updatedAt ||
    previous.text !== expected.text)
    ? Effect.fail(
        new BotsError({
          code: "invalid",
          message: "This memory changed. Check the latest version before trying again.",
        }),
      )
    : Effect.void;

const stateOf = (change: BotMemoryChange, previous: BotMemoryEntry | null, botId: BotId) =>
  JSON.stringify([
    botId,
    change.type,
    previous === null ? null : [previous.id, previous.text, previous.updatedAt],
    change.type === "save" ? [change.botId, change.text] : null,
  ]);
/** Marks every line, so no text of a bot's looks like ours. */
const quoted = (text: string) => text.replaceAll(/^/gm, "> ");

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const random = yield* SecureRandom.SecureRandom;
  const saving = yield* Semaphore.make(1);

  const list: BotMemory["Service"]["list"] = Effect.fn("BotMemory.list")(function* ({ botId }) {
    return { memories: yield* store.listMemories(botId) };
  });
  const subscribe: BotMemory["Service"]["subscribe"] = (input) =>
    store.changes.pipe(Stream.mapEffect(() => list(input)));

  /** The memory a change is about, once it is this bot's business. */
  const editable = Effect.fn("BotMemory.editable")(function* (id: BotMemoryId, botId?: BotId) {
    const memory = yield* store.findMemory(id);
    if (memory === null) return yield* noMemory();
    if (botId === undefined) return memory;
    if (memory.botId !== null && memory.botId !== botId) return yield* noMemory();
    if (memory.source === "person") {
      return yield* new BotsError({
        code: "invalid",
        message:
          "The person wrote this memory, so only they can change or delete it. Tell them in your reply what is out of date.",
      });
    }
    return memory;
  });
  const sameAs = (memories: ReadonlyArray<BotMemoryEntry>, input: BotMemorySaveInput) =>
    memories.find((memory) => memory.botId === input.botId && memory.text === input.text);

  const review: BotMemory["Service"]["review"] = Effect.fn("BotMemory.review")(
    function* (change, bot) {
      const previous = change.id === undefined ? null : yield* editable(change.id, bot.id);
      const next = change.type === "save" ? change : null;
      const shares = next?.botId === null;
      if (!shares && previous?.botId !== null) return null;
      if (next !== null && previous === null) {
        if (sameAs(yield* store.listMemories(null), next) !== undefined) return null;
      }
      const replaced = previous?.botId === null ? previous : null;
      return {
        state: stateOf(change, previous, bot.id),
        message: [
          shares
            ? `${bot.name} wants to share this with general chat and all bots:\n\n${quoted(next!.text)}`
            : `${bot.name} wants to ${next === null ? "delete" : "take back"} a memory shared with general chat and all bots:`,
          ...(replaced === null
            ? []
            : [`${shares ? "It replaces:\n\n" : ""}${quoted(replaced.text)}`]),
        ].join("\n\n"),
      };
    },
  );
  /** Looks again, as the memory may have changed while the person was asked. */
  const mustBeApproved = Effect.fnUntraced(function* (change: BotMemoryChange, as?: BotWriter) {
    if (as === undefined) return;
    const needed = yield* review(change, as.bot);
    if (needed === null || needed.state === as.approved) return;
    return yield* new BotsError({
      code: "invalid",
      message: "Every bot reads this memory, so the person has to approve this change first.",
    });
  });

  const save: BotMemory["Service"]["save"] = Effect.fn("BotMemory.save")(function* (input, as) {
    if (input.botId !== null && (yield* store.find(input.botId)) === null) {
      return yield* new BotsError({ code: "not_found", message: "That bot does not exist." });
    }
    yield* mustBeApproved({ type: "save", ...input }, as);
    const previous = input.id === undefined ? null : yield* editable(input.id, as?.bot.id);
    yield* checkVersion(previous, input.expected);
    const now = DateTime.formatIso(yield* DateTime.now);
    const written = {
      botId: input.botId,
      text: input.text,
      updatedAt: now,
      ...(as === undefined
        ? { source: "person" as const }
        : { source: "bot" as const, author: { botId: as.bot.id, name: as.bot.name } }),
    };
    if (previous !== null) {
      const memory: BotMemoryEntry = {
        id: previous.id,
        createdAt: previous.createdAt,
        ...written,
      };
      yield* store.saveMemory(memory);
      return memory;
    }
    // A shared fact saved by the person has no bot to count against, so count the shared ones.
    const existing = yield* store.listMemories(as?.bot.id ?? input.botId);
    const same = sameAs(existing, input);
    if (same !== undefined) return same;
    if (existing.length >= MEMORIES_MAX) {
      return yield* new BotsError({
        code: "limit",
        message: `There are already ${MEMORIES_MAX} memories. Delete or merge some first.`,
      });
    }
    const memory: BotMemoryEntry = {
      id: BotMemoryId.make(`bot-memory:${yield* random.uuidV4()}`),
      createdAt: now,
      ...written,
    };
    yield* store.saveMemory(memory);
    return memory;
  }, saving.withPermit);

  const remove: BotMemory["Service"]["delete"] = Effect.fn("BotMemory.delete")(function* (
    { id, expected },
    as,
  ) {
    yield* mustBeApproved({ type: "delete", id }, as);
    yield* checkVersion(yield* editable(id, as?.bot.id), expected);
    yield* store.deleteMemory(id);
    return { ok: true } as const;
  }, saving.withPermit);

  return BotMemory.of({ list, subscribe, save, delete: remove, review });
});

export const layer = Layer.effect(BotMemory, make);
