import * as NodeServices from "@effect/platform-node/NodeServices";
import { type ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import * as Layer from "effect/Layer";

import {
  makeScheduledTaskServiceLayer,
  type ScheduledTaskDepsOptions,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ServerConfig from "../config.ts";
import * as BotContributions from "./BotContributions.ts";
import * as BotIdentity from "./BotIdentity.ts";
import * as BotMemory from "./BotMemory.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";

export const modelSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.5",
};

/** The bots over real orchestration, routines and SQLite, with no provider behind them. */
export const makeBotsTestLayer = (options: ScheduledTaskDepsOptions = {}) =>
  BotService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(BotIdentity.layer, BotMemory.layer)),
    Layer.provideMerge(BotStore.layer),
    Layer.provide(Layer.mergeAll(BotContributions.layerNoRooms, BotContributions.layerNoInbox)),
    Layer.provideMerge(makeScheduledTaskServiceLayer(options)),
    Layer.provideMerge(ServerConfig.layerTest("/repo", { prefix: "t3-bots-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );

export const layerBotsTest = makeBotsTestLayer();
