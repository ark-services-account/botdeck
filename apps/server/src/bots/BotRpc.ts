import {
  type BotCreateInput,
  type BotIdInput,
  type BotMemoryDeleteInput,
  type BotMemoryListInput,
  type BotMemorySaveInput,
  type BotRoomIdInput,
  type BotRoomMessagesInput,
  type BotRoomPostInput,
  type BotRoomSaveInput,
  type BotRuleDeleteInput,
  type BotRuleSaveInput,
  type BotsSubscribeInput,
  type BotUpdateInput,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotContributions from "./BotContributions.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotService from "./BotService.ts";

/** Every bots RPC, spread into the handlers in `ws.ts`. */
export const handlers = Effect.gen(function* () {
  const bots = yield* BotService.BotService;
  const memory = yield* BotMemory.BotMemory;
  const rooms = yield* BotContributions.BotRooms;
  const rules = yield* BotContributions.BotRules;
  return {
    [WS_METHODS.botsSubscribe]: (_input: BotsSubscribeInput) => bots.subscribe(),
    [WS_METHODS.botsCreate]: (input: BotCreateInput) => bots.create(input),
    [WS_METHODS.botsUpdate]: (input: BotUpdateInput) => bots.update(input),
    [WS_METHODS.botsDelete]: (input: BotIdInput) => bots.delete(input),
    [WS_METHODS.botsMemorySubscribe]: (input: BotMemoryListInput) => memory.subscribe(input),
    [WS_METHODS.botsMemorySave]: (input: BotMemorySaveInput) => memory.save(input),
    [WS_METHODS.botsMemoryDelete]: (input: BotMemoryDeleteInput) => memory.delete(input),
    [WS_METHODS.botsRuleSave]: (input: BotRuleSaveInput) => rules.save(input),
    [WS_METHODS.botsRuleDelete]: (input: BotRuleDeleteInput) => rules.delete(input),
    [WS_METHODS.botsRoomSave]: (input: BotRoomSaveInput) => rooms.save(input),
    [WS_METHODS.botsRoomDelete]: (input: BotRoomIdInput) => rooms.delete(input),
    [WS_METHODS.botsRoomMessagesSubscribe]: (input: BotRoomMessagesInput) =>
      rooms.subscribeMessages(input),
    [WS_METHODS.botsRoomPost]: (input: BotRoomPostInput) => rooms.post(input),
    [WS_METHODS.botsRoomStop]: (input: BotRoomIdInput) => rooms.stop(input),
  };
});
