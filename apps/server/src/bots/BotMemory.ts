import {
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

export class BotMemory extends Context.Service<
  BotMemory,
  {
    readonly list: (input: BotMemoryListInput) => Effect.Effect<BotMemoryListResult, BotsError>;
    readonly subscribe: (
      input: BotMemoryListInput,
    ) => Stream.Stream<BotMemoryListResult, BotsError>;
    /**
     * Creates without an `id`, otherwise replaces that memory. Saving the same text in the same
     * place again returns the memory already there. Pass `asBot` for a bot's own call: it may then
     * only touch its own and shared memories.
     */
    readonly save: (
      input: BotMemorySaveInput,
      asBot?: BotId,
    ) => Effect.Effect<BotMemoryEntry, BotsError>;
    readonly delete: (
      input: BotMemoryDeleteInput,
      asBot?: BotId,
    ) => Effect.Effect<BotsAck, BotsError>;
  }
>()("t3/bots/BotMemory") {}

const noMemory = () => new BotsError({ code: "not_found", message: "That memory does not exist." });

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const random = yield* SecureRandom.SecureRandom;
  const saving = yield* Semaphore.make(1);

  const list: BotMemory["Service"]["list"] = Effect.fn("BotMemory.list")(function* ({ botId }) {
    return { memories: yield* store.listMemories(botId) };
  });
  const subscribe: BotMemory["Service"]["subscribe"] = (input) =>
    store.changes.pipe(Stream.mapEffect(() => list(input)));

  const editable = Effect.fn("BotMemory.editable")(function* (id: BotMemoryId, asBot?: BotId) {
    const memory = yield* store.findMemory(id);
    if (
      memory === null ||
      (asBot !== undefined && memory.botId !== null && memory.botId !== asBot)
    ) {
      return yield* noMemory();
    }
    return memory;
  });

  const save: BotMemory["Service"]["save"] = Effect.fn("BotMemory.save")(function* (input, asBot) {
    if (input.botId !== null && (yield* store.find(input.botId)) === null) {
      return yield* new BotsError({ code: "not_found", message: "That bot does not exist." });
    }
    const previous = input.id === undefined ? null : yield* editable(input.id, asBot);
    const now = DateTime.formatIso(yield* DateTime.now);
    const source = asBot === undefined ? ("person" as const) : ("bot" as const);
    if (previous !== null) {
      const memory = { ...previous, botId: input.botId, text: input.text, source, updatedAt: now };
      yield* store.saveMemory(memory);
      return memory;
    }
    const owner = asBot ?? input.botId;
    // A shared fact saved by the person has no bot to count against, so count the shared ones.
    const existing = yield* store.listMemories(owner);
    const same = existing.find(
      (memory) => memory.botId === input.botId && memory.text === input.text,
    );
    if (same !== undefined) return same;
    if (existing.length >= MEMORIES_MAX) {
      return yield* new BotsError({
        code: "limit",
        message: `There are already ${MEMORIES_MAX} memories. Delete or merge some first.`,
      });
    }
    const memory: BotMemoryEntry = {
      id: BotMemoryId.make(`bot-memory:${yield* random.uuidV4()}`),
      botId: input.botId,
      text: input.text,
      source,
      createdAt: now,
      updatedAt: now,
    };
    yield* store.saveMemory(memory);
    return memory;
  }, saving.withPermit);

  const remove: BotMemory["Service"]["delete"] = Effect.fn("BotMemory.delete")(function* (
    { id },
    asBot,
  ) {
    yield* editable(id, asBot);
    yield* store.deleteMemory(id);
    return { ok: true } as const;
  });

  return BotMemory.of({ list, subscribe, save, delete: remove });
});

export const layer = Layer.effect(BotMemory, make);
