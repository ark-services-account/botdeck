import { OrchestratorMcpFailure, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as BotMessaging from "../../../bots/BotMessaging.ts";
import * as BotService from "../../../bots/BotService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { callingBot, toFailure } from "./callingBot.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotService.BotService,
    BotMessaging.BotMessaging,
  ],
};
const MessageText = TrimmedNonEmptyString.check(Schema.isMaxLength(50_000));
const HandOffsLeft = Schema.Int.annotate({
  description: "How many more times bots may wake each other before the person writes again.",
});

const MessageTool = Tool.make("bot_message", {
  ...shared,
  description:
    "Send a message to one of your teammates, to ask for something or hand work over. It waits its turn if they are busy. With `expectReply`, their answer arrives in this chat as a new message when they are done, even if they fail, so end your turn instead of waiting or checking. Put everything they need in the message: they cannot see this chat. Every message uses one of the few hand-offs the person's request allows, so do not send thanks or confirmations.",
  parameters: Schema.Struct({
    to: TrimmedNonEmptyString.annotate({ description: "The teammate's name, as in `bot_team`." }),
    text: MessageText,
    expectReply: Schema.Boolean.annotate({
      description: "True if you need their answer. False if you are only passing something on.",
    }),
  }),
  success: Schema.Struct({ to: Schema.String, handOffsLeft: HandOffsLeft }),
})
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botThreadsOnly)
  .annotate(Tool.Title, "Message a teammate")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false);

const RoomPostTool = Tool.make("bot_room_post", {
  ...shared,
  description:
    "Post in one of your rooms from another chat. The person and the other members see it. Members you mention with @ and their name start work on it, which uses one hand-off each. When you are already answering in that room, do not use this: what you say last is posted there.",
  parameters: Schema.Struct({
    room: TrimmedNonEmptyString.annotate({ description: "The room's name." }),
    text: MessageText,
  }),
  success: Schema.Struct({
    room: Schema.String,
    woke: Schema.Array(Schema.String).annotate({ description: "Members it started work for." }),
    handOffsLeft: HandOffsLeft,
  }),
})
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botThreadsOnly)
  .annotate(Tool.Title, "Post in a room")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false);

/** How a bot reaches its teammates. Nothing else may put a message in another bot's chat. */
export const BotMessagingToolkit = Toolkit.make(MessageTool, RoomPostTool);

/** The chat a call comes from, which an answer has to come back to. */
const caller = Effect.gen(function* () {
  const from = yield* callingBot;
  const scope = yield* McpInvocationContext.requireThreadScope(
    yield* McpInvocationContext.McpInvocationContext,
    "This tool",
  );
  return { from, threadId: scope.thread.threadId };
});

export const layer = McpToolAccess.toLayer(BotMessagingToolkit, {
  bot_message: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const messaging = yield* BotMessaging.BotMessaging;
      return yield* messaging
        .message({ ...(yield* caller), ...input })
        .pipe(Effect.mapError(toFailure));
    }),
  ),
  bot_room_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const messaging = yield* BotMessaging.BotMessaging;
      return yield* messaging
        .postInRoom({ ...(yield* caller), ...input })
        .pipe(Effect.mapError(toFailure));
    }),
  ),
});
