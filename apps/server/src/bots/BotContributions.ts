import {
  type BotId,
  type BotInboxItem,
  type BotRoom,
  type BotRoomIdInput,
  type BotRoomMessage,
  type BotRoomMessagesInput,
  type BotRoomMessagesResult,
  type BotRoomPostInput,
  type BotRoomSaveInput,
  type BotRule,
  type BotRuleDeleteInput,
  type BotRuleSaveInput,
  type BotsAck,
  BotsError,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/**
 * What the rest of the bots feature adds to `BotService` and the RPC handlers. Replace a default
 * layer here with the real one in `server.ts`; nothing else has to change. A module whose part of
 * the snapshot changes calls `BotStore.notifyChanged`.
 */
export class BotRooms extends Context.Service<
  BotRooms,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<BotRoom>, BotsError>;
    /** Members' threads in rooms, which clients keep out of ordinary thread lists. */
    readonly threadIds: () => Effect.Effect<ReadonlyArray<ThreadId>, BotsError>;
    readonly save: (input: BotRoomSaveInput) => Effect.Effect<BotRoom, BotsError>;
    readonly delete: (input: BotRoomIdInput) => Effect.Effect<BotsAck, BotsError>;
    readonly subscribeMessages: (
      input: BotRoomMessagesInput,
    ) => Stream.Stream<BotRoomMessagesResult, BotsError>;
    readonly post: (input: BotRoomPostInput) => Effect.Effect<BotRoomMessage, BotsError>;
    readonly stop: (input: BotRoomIdInput) => Effect.Effect<BotsAck, BotsError>;
    /**
     * Called while a bot is being deleted, before its row goes. Hands its rooms to another lead
     * and closes its room threads. Its scheduled tasks and running work are already stopped.
     */
    readonly removeBot: (botId: BotId) => Effect.Effect<void, BotsError>;
  }
>()("t3/bots/BotContributions/BotRooms") {}

export class BotInbox extends Context.Service<
  BotInbox,
  { readonly list: () => Effect.Effect<ReadonlyArray<BotInboxItem>, BotsError> }
>()("t3/bots/BotContributions/BotInbox") {}

/** Saving and deleting rules. `BotStore` holds the rows and lists them for the snapshot. */
export class BotRules extends Context.Service<
  BotRules,
  {
    readonly save: (input: BotRuleSaveInput) => Effect.Effect<BotRule, BotsError>;
    readonly delete: (input: BotRuleDeleteInput) => Effect.Effect<BotsAck, BotsError>;
  }
>()("t3/bots/BotContributions/BotRules") {}

const notAvailable = (what: string) =>
  Effect.fnUntraced(function* () {
    return yield* new BotsError({ code: "internal", message: `${what} are not available yet.` });
  });
const none = Effect.fnUntraced(function* () {
  return yield* Effect.succeed([]);
});

const noRooms = notAvailable("Rooms");
export const layerNoRooms = Layer.succeed(BotRooms, {
  list: none,
  threadIds: none,
  save: noRooms,
  delete: noRooms,
  subscribeMessages: () => Stream.fromEffect(noRooms()),
  post: noRooms,
  stop: noRooms,
  removeBot: Effect.fnUntraced(function* () {
    yield* Effect.void;
  }),
});

export const layerNoInbox = Layer.succeed(BotInbox, { list: none });

const noRules = notAvailable("Approval rules");
export const layerNoRules = Layer.succeed(BotRules, { save: noRules, delete: noRules });
