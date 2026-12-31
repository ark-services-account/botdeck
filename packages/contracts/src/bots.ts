import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

// Bots are durable, named teammates. Each owns one home thread, a role, a brief and a memory, and
// every bot works on the same computer (one project, one browser profile). See docs/bots/DESIGN.md.

export const BotId = TrimmedNonEmptyString.pipe(Schema.brand("BotId"));
export type BotId = typeof BotId.Type;
export const BotRoomId = TrimmedNonEmptyString.pipe(Schema.brand("BotRoomId"));
export type BotRoomId = typeof BotRoomId.Type;
export const BotMemoryId = TrimmedNonEmptyString.pipe(Schema.brand("BotMemoryId"));
export type BotMemoryId = typeof BotMemoryId.Type;
export const BotRuleId = TrimmedNonEmptyString.pipe(Schema.brand("BotRuleId"));
export type BotRuleId = typeof BotRuleId.Type;
export const BotRoomMessageId = TrimmedNonEmptyString.pipe(Schema.brand("BotRoomMessageId"));
export type BotRoomMessageId = typeof BotRoomMessageId.Type;

export const BOT_NAME_MAX = 40;
export const BOT_BRIEF_MAX = 12_000;
export const BOT_MEMORY_MAX = 2_000;
export const BOT_FALLBACKS_MAX = 4;
export const BOT_GROUP_MAX = 40;
export const BOTS_MAX = 50;

/** One word or phrase, unique per server ignoring case, so `@name` always means one bot. */
export const BotName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(BOT_NAME_MAX),
  Schema.isPattern(/^[^@\n\r]+$/),
);

export const BotAvatar = Schema.Struct({
  emoji: TrimmedNonEmptyString.check(Schema.isMaxLength(16)),
  /** Index into the client's avatar palette. */
  color: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 11 })),
});
export type BotAvatar = typeof BotAvatar.Type;

const BotBrief = Schema.String.check(Schema.isMaxLength(BOT_BRIEF_MAX));
const BotTitle = Schema.String.check(Schema.isMaxLength(120));
const BotFallbacks = Schema.Array(ModelSelection).check(Schema.isMaxLength(BOT_FALLBACKS_MAX));

/** A heading bots are listed under. It exists for as long as a bot is in it. */
const BotGroup = TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_GROUP_MAX));

/** Another bot's change to this one, kept until the person writes the title or brief themselves. */
export const BotEdit = Schema.Struct({
  /** The bot that made the change, by its name then. */
  by: Schema.String,
  at: IsoDateTime,
  /** What the person last had, so they can put it back. */
  title: Schema.String,
  brief: Schema.String,
});
export type BotEdit = typeof BotEdit.Type;

export const BotFallbackState = Schema.Struct({
  /** Position in `fallbacks` now in use; the bot's own model is used when this state is absent. */
  index: Schema.Int,
  reason: Schema.String,
  since: IsoDateTime,
  /** When the bot tries its own model again. */
  retryAt: Schema.NullOr(IsoDateTime),
});
export type BotFallbackState = typeof BotFallbackState.Type;

export const Bot = Schema.Struct({
  id: BotId,
  name: Schema.String,
  title: Schema.String,
  brief: Schema.String,
  avatar: BotAvatar,
  modelSelection: ModelSelection,
  fallbacks: Schema.Array(ModelSelection),
  fallbackState: Schema.NullOr(BotFallbackState),
  runtimeMode: RuntimeMode,
  paused: Schema.Boolean,
  projectId: ProjectId,
  threadId: ThreadId,
  sortOrder: Schema.Int,
  /** The bot above this one in the org chart, which may change it without asking the person. */
  reportsTo: Schema.NullOr(BotId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** By default only top-level bots are offered when starting a chat. */
  showInPicker: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  /** Only for a bot at the top of the chart. The rest are listed under the bot they report to. */
  group: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  edited: Schema.NullOr(BotEdit).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Bot = typeof Bot.Type;

/**
 * The bots above this one in the org chart, nearest first. These, and only these, may change it
 * without asking the person.
 */
export function botsAbove(
  bots: ReadonlyArray<Pick<Bot, "id" | "reportsTo">>,
  id: BotId,
): ReadonlyArray<BotId> {
  const managers = new Map(bots.map((bot) => [bot.id, bot.reportsTo]));
  const above: Array<BotId> = [];
  let next = managers.get(id) ?? null;
  while (next !== null && next !== id && managers.has(next) && !above.includes(next)) {
    above.push(next);
    next = managers.get(next) ?? null;
  }
  return above;
}

export const BotCreateInput = Schema.Struct({
  name: BotName,
  title: Schema.optionalKey(BotTitle),
  brief: Schema.optionalKey(BotBrief),
  avatar: Schema.optionalKey(BotAvatar),
  modelSelection: ModelSelection,
  fallbacks: Schema.optionalKey(BotFallbacks),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  reportsTo: Schema.optionalKey(Schema.NullOr(BotId)),
  group: Schema.optionalKey(Schema.NullOr(BotGroup)),
});
export type BotCreateInput = typeof BotCreateInput.Type;

export const BotUpdateInput = Schema.Struct({
  id: BotId,
  name: Schema.optionalKey(BotName),
  title: Schema.optionalKey(BotTitle),
  brief: Schema.optionalKey(BotBrief),
  avatar: Schema.optionalKey(BotAvatar),
  modelSelection: Schema.optionalKey(ModelSelection),
  fallbacks: Schema.optionalKey(BotFallbacks),
  runtimeMode: Schema.optionalKey(RuntimeMode),
  /** Pausing stops routines and messages from bots; the person can still write to the bot. */
  paused: Schema.optionalKey(Schema.Boolean),
  sortOrder: Schema.optionalKey(Schema.Int),
  /** Taking a place under another bot leaves the group. */
  reportsTo: Schema.optionalKey(Schema.NullOr(BotId)),
  showInPicker: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  group: Schema.optionalKey(Schema.NullOr(BotGroup)),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotIdInput = Schema.Struct({ id: BotId });
export type BotIdInput = typeof BotIdInput.Type;

export const BotMemory = Schema.Struct({
  id: BotMemoryId,
  /** Null for a fact every bot shares about the person. */
  botId: Schema.NullOr(BotId),
  text: Schema.String,
  source: Schema.Literals(["person", "bot"]),
  /** The bot that wrote it, by its name then. Null when it is not known; absent for the person. */
  author: Schema.optionalKey(Schema.NullOr(Schema.Struct({ botId: BotId, name: Schema.String }))),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotMemory = typeof BotMemory.Type;

export const BotMemoryListInput = Schema.Struct({ botId: Schema.NullOr(BotId) });
export type BotMemoryListInput = typeof BotMemoryListInput.Type;
export const BotMemoryListResult = Schema.Struct({ memories: Schema.Array(BotMemory) });
export type BotMemoryListResult = typeof BotMemoryListResult.Type;
const expectedMemory = Schema.optionalKey(
  Schema.Struct({
    botId: Schema.NullOr(BotId),
    updatedAt: IsoDateTime,
    text: Schema.String,
  }),
);
export const BotMemorySaveInput = Schema.Struct({
  expected: expectedMemory,
  id: Schema.optionalKey(BotMemoryId),
  botId: Schema.NullOr(BotId),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_MEMORY_MAX)),
});
export type BotMemorySaveInput = typeof BotMemorySaveInput.Type;
export const BotMemoryDeleteInput = Schema.Struct({ id: BotMemoryId, expected: expectedMemory });
export type BotMemoryDeleteInput = typeof BotMemoryDeleteInput.Type;

export const BotRule = Schema.Struct({
  id: BotRuleId,
  /** Null applies to every bot. */
  botId: Schema.NullOr(BotId),
  effect: Schema.Literals(["ask", "allow"]),
  /**
   * A command such as `git push *`, or a tool name; `*` is any text. `ask` wins and matches
   * loosely. `allow` must fit the real command or tool exactly, case included.
   */
  pattern: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  /** Why an `allow` rule never answers, for one saved before such patterns were refused. */
  problem: Schema.optionalKey(Schema.String),
  createdAt: IsoDateTime,
});
export type BotRule = typeof BotRule.Type;
export const BotRuleSaveInput = Schema.Struct({
  botId: Schema.NullOr(BotId),
  effect: Schema.Literals(["ask", "allow"]),
  pattern: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
});
export type BotRuleSaveInput = typeof BotRuleSaveInput.Type;
export const BotRuleDeleteInput = Schema.Struct({ id: BotRuleId });
export type BotRuleDeleteInput = typeof BotRuleDeleteInput.Type;

export const BotRoom = Schema.Struct({
  id: BotRoomId,
  name: Schema.String,
  /** Answers messages that name nobody. Always one of `memberIds`. */
  leadBotId: BotId,
  memberIds: Schema.Array(BotId),
  lastMessageAt: Schema.NullOr(IsoDateTime),
  lastMessagePreview: Schema.String,
  /** Members with work in progress for this room. */
  workingBotIds: Schema.Array(BotId),
  createdAt: IsoDateTime,
});
export type BotRoom = typeof BotRoom.Type;

const BotRoomName = TrimmedNonEmptyString.check(Schema.isMaxLength(80));
const BotRoomMembers = Schema.Array(BotId).check(Schema.isMinLength(1), Schema.isMaxLength(12));
export const BotRoomSaveInput = Schema.Struct({
  id: Schema.optionalKey(BotRoomId),
  name: BotRoomName,
  leadBotId: BotId,
  memberIds: BotRoomMembers,
});
export type BotRoomSaveInput = typeof BotRoomSaveInput.Type;
export const BotRoomIdInput = Schema.Struct({ id: BotRoomId });
export type BotRoomIdInput = typeof BotRoomIdInput.Type;

export const BotRoomMessage = Schema.Struct({
  id: BotRoomMessageId,
  roomId: BotRoomId,
  /** `notice` is written by the server, for example when the hand-off limit stops a chain. */
  author: Schema.Union([
    Schema.Struct({ type: Schema.Literal("person") }),
    Schema.Struct({ type: Schema.Literal("bot"), botId: BotId }),
    Schema.Struct({ type: Schema.Literal("notice") }),
  ]),
  text: Schema.String,
  /** The work behind a bot's message, so a client can open it. */
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(RunId),
  createdAt: IsoDateTime,
});
export type BotRoomMessage = typeof BotRoomMessage.Type;

export const BotRoomMessagesInput = Schema.Struct({ roomId: BotRoomId });
export type BotRoomMessagesInput = typeof BotRoomMessagesInput.Type;
/** The newest 200 messages, oldest first. */
export const BotRoomMessagesResult = Schema.Struct({ messages: Schema.Array(BotRoomMessage) });
export type BotRoomMessagesResult = typeof BotRoomMessagesResult.Type;
export const BotRoomPostInput = Schema.Struct({
  roomId: BotRoomId,
  /** Makes a retry idempotent. */
  clientMessageId: BotRoomMessageId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(50_000)),
});
export type BotRoomPostInput = typeof BotRoomPostInput.Type;

/** Something waiting for the person, from any bot. Answer it in the thread it came from. */
export const BotInboxItem = Schema.Struct({
  requestId: RuntimeRequestId,
  botId: BotId,
  threadId: ThreadId,
  kind: Schema.Literals(["approval", "question"]),
  summary: Schema.String,
  createdAt: IsoDateTime,
});
export type BotInboxItem = typeof BotInboxItem.Type;

/** Why something was or was not done without the person, newest first. */
export const BotActivity = Schema.Struct({
  id: TrimmedNonEmptyString,
  botId: BotId,
  type: Schema.Literals([
    "message-sent",
    "message-stopped",
    "fallback",
    "fallback-ended",
    "rule-allowed",
    "bot-changed",
    "vault-used",
    "connector-used",
  ]),
  text: Schema.String,
  createdAt: IsoDateTime,
});
export type BotActivity = typeof BotActivity.Type;

export const BotsSubscribeInput = Schema.Struct({});
export type BotsSubscribeInput = typeof BotsSubscribeInput.Type;
/** The whole bot workspace apart from room messages and memories. Small enough to resend. */
export const BotsSnapshot = Schema.Struct({
  bots: ForwardCompatibleArray(Bot),
  rooms: ForwardCompatibleArray(BotRoom),
  rules: ForwardCompatibleArray(BotRule),
  inbox: ForwardCompatibleArray(BotInboxItem),
  /** The newest 100. */
  activity: ForwardCompatibleArray(BotActivity),
  /** Bots' shared project, which clients keep out of ordinary project lists. */
  computerProjectId: Schema.NullOr(ProjectId),
  /** Room threads, which clients keep out of ordinary thread lists. */
  roomThreadIds: Schema.Array(ThreadId),
});
export type BotsSnapshot = typeof BotsSnapshot.Type;

export const BotsAck = Schema.Struct({ ok: Schema.Literal(true) });
export type BotsAck = typeof BotsAck.Type;

export class BotsError extends Schema.TaggedError<BotsError>()("BotsError", {
  code: Schema.Literals(["not_found", "name_taken", "limit", "invalid", "internal"]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
