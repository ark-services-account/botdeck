import { type BotMemory as BotMemoryEntry, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotMemory from "../../../bots/BotMemory.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { callingBot, toFailure } from "./callingBot.ts";
import { BotToolkit } from "./tools.ts";

const shown = (memory: BotMemoryEntry) => ({
  id: memory.id,
  text: memory.text,
  shared: memory.botId === null,
  savedBy: memory.source,
});

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

export const layer = McpToolAccess.toLayer(BotToolkit, {
  bot_memories: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const memory = yield* BotMemory.BotMemory;
      const { memories } = yield* memory.list({ botId: bot.id }).pipe(Effect.mapError(toFailure));
      return { memories: memories.map(shown) };
    }),
  ),
  bot_remember: McpToolAccess.actsAsCaller(({ text, shared, id }) =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const memory = yield* BotMemory.BotMemory;
      const saved = yield* memory
        .save(
          { ...(id === undefined ? {} : { id }), botId: shared === true ? null : bot.id, text },
          bot.id,
        )
        .pipe(Effect.mapError(toFailure));
      return { memory: shown(saved) };
    }),
  ),
  bot_forget: McpToolAccess.actsAsCaller(({ id }) =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const memory = yield* BotMemory.BotMemory;
      yield* memory.delete({ id }, bot.id).pipe(Effect.mapError(toFailure));
      return { id };
    }),
  ),
  bot_team: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const bots = yield* BotService.BotService;
      const team = yield* bots.list().pipe(Effect.mapError(toFailure));
      return {
        you: bot.name,
        teammates: team
          .filter((other) => other.id !== bot.id)
          .map(({ name, title, paused }) => ({ name, title, paused })),
      };
    }),
  ),
  bot_update_self: McpToolAccess.actsAsCaller(({ title, brief }) =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const bots = yield* BotService.BotService;
      const changes = {
        ...(title === undefined || title === bot.title ? {} : { title }),
        ...(brief === undefined || brief === bot.brief ? {} : { brief }),
      };
      if (Object.keys(changes).length === 0) return { title: bot.title, brief: bot.brief };
      const answer = yield* McpClientInput.askApproval({
        key: "bot-update-self",
        // The whole change, so an approval counts only for the text the person read.
        state: `${bot.id}\ntitle: ${changes.title ?? "same"}\nbrief: ${changes.brief ?? "same"}`,
        message: [
          `${bot.name} wants to change itself.`,
          ...(changes.title === undefined ? [] : [`New title: ${changes.title}`]),
          ...(changes.brief === undefined ? [] : [`New brief:\n${changes.brief}`]),
        ].join("\n\n"),
      });
      if (answer !== "accepted") {
        return yield* refused(
          answer === "asked"
            ? "Waiting for approval."
            : answer === "unavailable"
              ? "The person cannot be asked from here. Suggest the new text in your reply, and they can paste it into your brief."
              : "The person did not approve this change. Leave your title and brief as they are.",
        );
      }
      const updated = yield* bots
        .update({ id: bot.id, ...changes })
        .pipe(Effect.mapError(toFailure));
      return { title: updated.title, brief: updated.brief };
    }),
  ),
});
