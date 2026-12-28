import {
  type Bot,
  type BotId,
  type BotMemory as BotMemoryEntry,
  botsAbove,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotMemory from "../../../bots/BotMemory.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { callingBot, toFailure } from "./callingBot.ts";
import { BotToolkit } from "./tools.ts";

const shown = (memory: BotMemoryEntry, reader: Bot) => ({
  id: memory.id,
  text: memory.text,
  shared: memory.botId === null,
  savedBy: memory.source,
  author:
    memory.source === "person"
      ? "the person"
      : memory.botId === reader.id || memory.author?.botId === reader.id
        ? "you"
        : memory.author == null
          ? "another bot"
          : `the bot ${JSON.stringify(memory.author.name)}`,
});

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

/** What the person approved for this change, or nothing when it needs no approval. */
const approvalFor = Effect.fnUntraced(function* (
  change: Parameters<BotMemory.BotMemory["Service"]["review"]>[0],
  bot: Bot,
) {
  const memory = yield* BotMemory.BotMemory;
  const review = yield* memory.review(change, bot).pipe(Effect.mapError(toFailure));
  if (review === null) return {};
  const answer = yield* McpClientInput.askApproval({
    key: "bot-shared-memory",
    inAppOnly: true,
    ...review,
  });
  if (answer === "accepted") return { approved: review.state };
  return yield* refused(
    answer === "asked"
      ? "Waiting for approval."
      : answer === "unavailable"
        ? "Every bot reads this memory, and the person cannot be asked from here. Tell them in your reply what you want changed, and they can do it in the Memory panel. You can still save it for yourself without `shared`."
        : "The person did not approve this change to what every bot reads. Leave it as it is.",
  );
});

type Wording = { readonly title?: string | undefined; readonly brief?: string | undefined };

const changesTo = (bot: Bot, { title, brief }: Wording) => ({
  ...(title === undefined || title === bot.title ? {} : { title }),
  ...(brief === undefined || brief === bot.brief ? {} : { brief }),
});

/** Succeeds only once the person has approved exactly this text for this bot. */
const approvedChange = Effect.fnUntraced(function* (input: {
  readonly key: string;
  readonly intro: string;
  readonly target: Bot;
  readonly changes: Wording;
}) {
  const { title, brief } = input.changes;
  const answer = yield* McpClientInput.askApproval({
    key: input.key,
    inAppOnly: true,
    // The whole change, so an approval counts only for the text the person read.
    state: `${input.target.id}\ntitle: ${title ?? "same"}\nbrief: ${brief ?? "same"}`,
    message: [
      input.intro,
      ...(title === undefined ? [] : [`New title: ${title}`]),
      ...(brief === undefined ? [] : [`New brief:\n${brief}`]),
    ].join("\n\n"),
  });
  if (answer === "accepted") return;
  return yield* refused(
    answer === "asked"
      ? "Waiting for approval."
      : answer === "unavailable"
        ? "The person cannot be asked from here. Suggest the new text in your reply, and they can paste it into the brief."
        : "The person did not approve this change. Leave the title and brief as they are.",
  );
});

export const layer = McpToolAccess.toLayer(BotToolkit, {
  bot_memories: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const memory = yield* BotMemory.BotMemory;
      const { memories } = yield* memory.list({ botId: bot.id }).pipe(Effect.mapError(toFailure));
      return { memories: memories.map((entry) => shown(entry, bot)) };
    }),
  ),
  bot_remember: McpToolAccess.actsAsCaller(({ text, shared, id }) =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const memory = yield* BotMemory.BotMemory;
      const input = {
        ...(id === undefined ? {} : { id }),
        botId: shared === true ? null : bot.id,
        text,
      };
      const approval = yield* approvalFor({ type: "save", ...input }, bot);
      const saved = yield* memory
        .save(input, { bot, ...approval })
        .pipe(Effect.mapError(toFailure));
      return {
        memory: shown(saved, bot),
        ...(saved.botId === null
          ? { note: "The person approved this. It is saved and every bot reads it from now on." }
          : {}),
      };
    }),
  ),
  bot_forget: McpToolAccess.actsAsCaller(({ id }) =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const memory = yield* BotMemory.BotMemory;
      const approval = yield* approvalFor({ type: "delete", id }, bot);
      yield* memory.delete({ id }, { bot, ...approval }).pipe(Effect.mapError(toFailure));
      return { id };
    }),
  ),
  bot_team: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const bots = yield* BotService.BotService;
      const team = yield* bots.list().pipe(Effect.mapError(toFailure));
      const nameOf = (id: BotId | null) => team.find((other) => other.id === id)?.name ?? null;
      return {
        you: bot.name,
        reportsTo: nameOf(bot.reportsTo),
        teammates: team
          .filter((other) => other.id !== bot.id)
          .map(({ id, name, title, paused, reportsTo }) => ({
            name,
            title,
            paused,
            reportsTo: nameOf(reportsTo),
            belowYou: botsAbove(team, id).includes(bot.id),
          })),
      };
    }),
  ),
  bot_update: McpToolAccess.actsAsCaller(({ name, title, brief }) =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const bots = yield* BotService.BotService;
      const target = yield* bots
        .findByName(name.replace(/^@/, ""))
        .pipe(Effect.mapError(toFailure));
      if (target === null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "There is no bot with that name. `bot_team` lists them.",
        });
      }
      if (target.id === bot.id) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Use bot_update_self to change yourself.",
        });
      }
      const changes = changesTo(target, { title, brief });
      const shownAs = (changed: Bot) => ({
        name: changed.name,
        title: changed.title,
        brief: changed.brief,
      });
      if (Object.keys(changes).length === 0) return shownAs(target);
      const applied = yield* bots
        .updateBelow(bot.id, { id: target.id, ...changes })
        .pipe(Effect.mapError(toFailure));
      if (applied !== null) return shownAs(applied);
      yield* approvedChange({
        key: "bot-update",
        intro: `${bot.name} wants to change ${target.name}, which is not below it in the org chart.`,
        target,
        changes,
      });
      return shownAs(
        yield* bots.update({ id: target.id, ...changes }).pipe(Effect.mapError(toFailure)),
      );
    }),
  ),
  bot_update_self: McpToolAccess.actsAsCaller(({ title, brief }) =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const bots = yield* BotService.BotService;
      const changes = changesTo(bot, { title, brief });
      if (Object.keys(changes).length === 0) return { title: bot.title, brief: bot.brief };
      yield* approvedChange({
        key: "bot-update-self",
        intro: `${bot.name} wants to change itself.`,
        target: bot,
        changes,
      });
      const updated = yield* bots
        .update({ id: bot.id, ...changes })
        .pipe(Effect.mapError(toFailure));
      return { title: updated.title, brief: updated.brief };
    }),
  ),
});
