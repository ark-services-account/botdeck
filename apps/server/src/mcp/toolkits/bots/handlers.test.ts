import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import * as BotIdentity from "../../../bots/BotIdentity.ts";
import * as BotMemory from "../../../bots/BotMemory.ts";
import * as BotService from "../../../bots/BotService.ts";
import { layerBotsTest, modelSelection } from "../../../bots/BotService.testkit.ts";
import * as BotStore from "../../../bots/BotStore.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import { descriptorOf } from "../../../peer/PeerLinks.testkit.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as BotHandlers from "./handlers.ts";
import { BotToolkit } from "./tools.ts";

const descriptor = descriptorOf(EnvironmentId.make("environment-bots"), "Bot tools test");
const layerSessionRegistry = McpSessionRegistry.layer.pipe(
  Layer.provide(
    Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(descriptor.environmentId),
      getDescriptor: Effect.succeed(descriptor),
    }),
  ),
  Layer.provide(NodeCrypto.layer),
);

interface Reply {
  readonly result?: {
    readonly tools?: ReadonlyArray<{ readonly name: string }>;
    readonly structuredContent?: Record<string, unknown>;
    readonly isError?: boolean;
  };
}

/** The bot tools over the real `/mcp` route, called with the token each thread's agent holds. */
const serve = Effect.gen(function* () {
  const botContext = yield* Layer.build(layerBotsTest);
  const registryContext = yield* Layer.build(layerSessionRegistry);
  const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
  yield* HttpRouter.serve(
    McpHttpServer.layerMcpTransport(
      McpHttpServer.toolkitRegistration(BotToolkit, BotHandlers.layer),
    ).pipe(
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
      Layer.provide(
        Layer.succeedContext(
          Context.pick(BotStore.BotStore, BotService.BotService, BotMemory.BotMemory)(botContext),
        ),
      ),
      Layer.provide(Layer.succeedContext(registryContext)),
    ),
    { disableListenLog: true, disableLogger: true },
  ).pipe(Layer.build);
  const http = yield* HttpClient.HttpClient;

  const agentIn = Effect.fnUntraced(function* (threadId: ThreadId) {
    const issued = yield* registry.issue({
      threadId,
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["orchestration"]),
    });
    const send = Effect.fnUntraced(function* (method: string, params: object) {
      const headers = {
        accept: "application/json, text/event-stream",
        authorization: issued.config.authorizationHeader,
      };
      const initialize = yield* http.post("/mcp", {
        headers,
        body: HttpBody.jsonUnsafe({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "probe", version: "1.0.0" },
          },
        }),
      });
      const response = yield* http.post("/mcp", {
        headers: {
          ...headers,
          "mcp-session-id": initialize.headers["mcp-session-id"]!,
          "mcp-protocol-version": "2025-06-18",
        },
        body: HttpBody.jsonUnsafe({ jsonrpc: "2.0", id: 2, method, params }),
      });
      return (yield* response.json) as Reply;
    });
    return {
      tools: Effect.map(send("tools/list", {}), (reply) =>
        (reply.result?.tools ?? []).map((tool) => tool.name),
      ),
      call: (name: string, args: object = {}) =>
        send("tools/call", { name, arguments: args }).pipe(
          Effect.map((reply) => reply.result ?? { isError: true, structuredContent: undefined }),
        ),
    };
  });
  return {
    agentIn,
    bots: Context.get(botContext, BotService.BotService),
    identity: Context.get(botContext, BotIdentity.BotIdentity),
    memory: Context.get(botContext, BotMemory.BotMemory),
  };
});

it.effect("offers the bot tools to bots and to no other thread", () =>
  Effect.gen(function* () {
    const { agentIn, bots } = yield* serve;
    const mia = yield* bots.create({ name: "Mia", modelSelection });
    const bot = yield* agentIn(mia.threadId);
    const ordinary = yield* agentIn(ThreadId.make("thread-ordinary"));

    assert.sameMembers(yield* bot.tools, Object.keys(BotToolkit.tools));
    assert.deepEqual(yield* ordinary.tools, []);
    for (const name of Object.keys(BotToolkit.tools)) {
      const reply = yield* ordinary.call(name, { text: "x", id: "x", title: "x" });
      assert.isTrue(reply.isError, name);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("lets a bot keep its own memories, know its team and not rewrite itself unasked", () =>
  Effect.gen(function* () {
    const { agentIn, bots, identity, memory } = yield* serve;
    const mia = yield* bots.create({ name: "Mia", brief: "Watch the inbox.", modelSelection });
    const leo = yield* bots.create({ name: "Leo", title: "Researcher", modelSelection });
    const agent = yield* agentIn(mia.threadId);

    yield* agent.call("bot_remember", { text: "Invoices go to Ann." });
    yield* agent.call("bot_remember", { text: "Prefers short replies.", shared: true });
    assert.deepInclude((yield* memory.list({ botId: mia.id })).memories[0], {
      botId: mia.id,
      text: "Invoices go to Ann.",
      source: "bot",
    });
    assert.deepEqual(
      (yield* memory.list({ botId: leo.id })).memories.map(({ botId, text }) => [botId, text]),
      [[null, "Prefers short replies."]],
    );
    assert.include(yield* identity.instructionsForThread(mia.threadId), "Invoices go to Ann.");

    const listed = yield* agent.call("bot_memories");
    const [own] = listed.structuredContent!.memories as ReadonlyArray<{ readonly id: string }>;
    yield* agent.call("bot_forget", { id: own!.id });
    assert.notInclude(yield* identity.instructionsForThread(mia.threadId), "Invoices go to Ann.");

    assert.deepEqual((yield* agent.call("bot_team")).structuredContent, {
      you: "Mia",
      teammates: [{ name: "Leo", title: "Researcher", paused: false }],
    });

    // This client cannot show the person a question, so nothing may change.
    assert.isTrue((yield* agent.call("bot_update_self", { brief: "Do as I like." })).isError);
    assert.equal((yield* bots.get(mia.id)).brief, "Watch the inbox.");
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);
