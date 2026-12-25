import { type Bot, type BotsError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotService from "../../../bots/BotService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const toFailure = (error: BotsError) =>
  new OrchestratorMcpFailure({
    code: error.code === "internal" ? "orchestration_error" : "invalid_request",
    message: error.message,
  });

/** The bot whose thread makes this call. Ordinary threads are not listed these tools, or served. */
export const callingBot: Effect.Effect<
  Bot,
  OrchestratorMcpFailure,
  McpInvocationContext.McpInvocationContext | BotService.BotService
> = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.requireThreadScope(
    yield* McpInvocationContext.McpInvocationContext,
    "This tool",
  );
  const bots = yield* BotService.BotService;
  const bot = yield* bots.findByThread(scope.thread.threadId).pipe(Effect.mapError(toFailure));
  if (bot === null) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only a bot can use this tool, and this thread is not a bot's.",
    });
  }
  return bot;
});
