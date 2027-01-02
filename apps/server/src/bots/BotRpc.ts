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
  type ConnectorAccountIdInput,
  type ConnectorAddInput,
  type ConnectorAppsInput,
  type ConnectorsKeyInput,
  type ConnectorsSubscribeInput,
  type ConnectorUpdateInput,
  type HostUpdateSetInput,
  type HostUpdateSubscribeInput,
  type VaultDeleteInput,
  type VaultImportInput,
  type VaultMailboxConnectInput,
  type VaultMailboxIdInput,
  type VaultMicrosoftFinishInput,
  type VaultMicrosoftStartInput,
  type VaultSaveInput,
  type VaultSubscribeInput,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as HostUpdates from "../hostUpdates/HostUpdates.ts";
import * as BotContributions from "./BotContributions.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotService from "./BotService.ts";
import * as BotConnectors from "./connectors/BotConnectors.ts";
import * as BotVault from "./vault/BotVault.ts";
import * as VaultMailboxes from "./vault/VaultMailboxes.ts";

/** Every bots RPC, spread into the handlers in `ws.ts`. */
export const handlers = Effect.gen(function* () {
  const bots = yield* BotService.BotService;
  const memory = yield* BotMemory.BotMemory;
  const rooms = yield* BotContributions.BotRooms;
  const rules = yield* BotContributions.BotRules;
  const vault = yield* BotVault.BotVault;
  const mailboxes = yield* VaultMailboxes.VaultMailboxes;
  const connectors = yield* BotConnectors.BotConnectors;
  const hostUpdates = yield* HostUpdates.HostUpdates;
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
    [WS_METHODS.botsVaultSubscribe]: (_input: VaultSubscribeInput) => vault.subscribe(),
    [WS_METHODS.botsVaultSave]: (input: VaultSaveInput) => vault.save(input),
    [WS_METHODS.botsVaultImport]: (input: VaultImportInput) => vault.importLogins(input),
    [WS_METHODS.botsVaultDelete]: (input: VaultDeleteInput) => vault.delete(input),
    [WS_METHODS.botsVaultMailboxConnect]: (input: VaultMailboxConnectInput) =>
      mailboxes.connect(input),
    [WS_METHODS.botsVaultMailboxDelete]: ({ id }: VaultMailboxIdInput) => vault.deleteMailbox(id),
    [WS_METHODS.botsVaultMicrosoftStart]: (input: VaultMicrosoftStartInput) =>
      mailboxes.startMicrosoft(input),
    [WS_METHODS.botsVaultMicrosoftFinish]: (input: VaultMicrosoftFinishInput) =>
      mailboxes.finishMicrosoft(input),
    [WS_METHODS.botsConnectorsSubscribe]: (_input: ConnectorsSubscribeInput) =>
      connectors.subscribe(),
    [WS_METHODS.botsConnectorsKey]: (input: ConnectorsKeyInput) => connectors.saveKey(input),
    [WS_METHODS.botsConnectorsApps]: (input: ConnectorAppsInput) => connectors.apps(input),
    [WS_METHODS.botsConnectorsAdd]: (input: ConnectorAddInput) => connectors.add(input),
    [WS_METHODS.botsConnectorsReconnect]: (input: ConnectorAccountIdInput) =>
      connectors.reconnect(input),
    [WS_METHODS.botsConnectorsUpdate]: (input: ConnectorUpdateInput) => connectors.update(input),
    [WS_METHODS.botsHostUpdateSubscribe]: (_input: HostUpdateSubscribeInput) =>
      hostUpdates.subscribe(),
    [WS_METHODS.botsHostUpdateSet]: (input: HostUpdateSetInput) => hostUpdates.set(input),
    [WS_METHODS.botsConnectorsDelete]: (input: ConnectorAccountIdInput) => connectors.delete(input),
  };
});
