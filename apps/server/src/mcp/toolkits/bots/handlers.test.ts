import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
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
    readonly requestState?: string;
    readonly inputRequests?: Record<string, { readonly params: { readonly message: string } }>;
  };
}

/** The bot tools over the real `/mcp` route, called with the token each thread's agent holds. */
const serve = Effect.gen(function* () {
  const botContext = yield* Layer.build(layerBotsTest);
  const registryContext = yield* Layer.build(layerSessionRegistry);
  const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
  const sessionsContext = yield* Layer.build(McpProviderSessions.layer);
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
      Layer.provide(Layer.succeedContext(Context.merge(registryContext, sessionsContext))),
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
    /** What an app that can show the person a question sends, with their answer when it has one. */
    const callAsking = Effect.fnUntraced(function* (
      name: string,
      args: object,
      answer: object = {},
    ) {
      const response = yield* http.post("/mcp", {
        headers: {
          accept: "application/json, text/event-stream",
          authorization: issued.config.authorizationHeader,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": name,
        },
        body: HttpBody.jsonUnsafe({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name,
            arguments: args,
            ...answer,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
              "io.modelcontextprotocol/clientInfo": { name: "probe", version: "1.0.0" },
            },
          },
        }),
      });
      return ((yield* response.json) as Reply).result ?? {};
    });
    return {
      callAsking,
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
    sessions: Context.get(sessionsContext, McpProviderSessions.McpProviderSessions),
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
    yield* memory.save({ botId: null, text: "Prefers short replies." });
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
      reportsTo: null,
      teammates: [
        { name: "Leo", title: "Researcher", paused: false, reportsTo: null, belowYou: false },
      ],
    });

    // This client cannot show the person a question, so nothing may change.
    assert.isTrue((yield* agent.call("bot_update_self", { brief: "Do as I like." })).isError);
    assert.equal((yield* bots.get(mia.id)).brief, "Watch the inbox.");
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("asks the person before a bot changes what every bot reads", () =>
  Effect.gen(function* () {
    const { agentIn, bots, memory, sessions } = yield* serve;
    const mia = yield* bots.create({ name: "Mia", modelSelection });
    const leo = yield* bots.create({ name: "Leo", modelSelection });
    const agent = yield* agentIn(mia.threadId);
    const everyones = Effect.map(memory.list({ botId: leo.id }), ({ memories }) => memories);
    /** The whole exchange, with the message the person saw. */
    const asked = Effect.fnUntraced(function* (
      name: string,
      args: object,
      action: string,
      inApp = action === "accept",
    ) {
      const question = yield* agent.callAsking(name, args);
      const message = question.inputRequests?.["bot-shared-memory"]?.params.message;
      if (inApp) yield* sessions.answerApprovalRequests(mia.threadId, message ?? "", true);
      const reply = yield* agent.callAsking(name, args, {
        inputResponses: { "bot-shared-memory": { action } },
        requestState: question.requestState,
      });
      return { message, reply };
    });
    const fact = { text: "Prefers short replies.", shared: true };

    // An app that cannot ask changes nothing, and tells the bot what to do instead.
    const unable = yield* agent.call("bot_remember", fact);
    assert.isTrue(unable.isError);
    assert.include(JSON.stringify(unable), "Tell them in your reply");
    // Nor does one that cannot show T3 Code's question to the person.
    const blind = yield* agent.callAsking("bot_remember", fact);
    assert.isTrue(blind.isError);
    assert.isUndefined(blind.inputRequests);
    yield* sessions.showsApprovalRequests(ProviderInstanceId.make("codex"));
    // The agent's word that the person agreed is not the person's answer.
    assert.isTrue((yield* asked("bot_remember", fact, "accept", false)).reply.isError);
    assert.deepEqual(yield* everyones, []);
    const declined = yield* asked("bot_remember", fact, "decline");
    assert.isTrue(declined.reply.isError);
    assert.deepEqual(yield* everyones, []);

    const saved = yield* asked("bot_remember", fact, "accept");
    assert.equal(
      saved.message,
      "Mia wants to share this with general chat and all bots:\n\n> Prefers short replies.",
    );
    assert.include(JSON.stringify(saved.reply), "The person approved this");
    const [shared] = yield* everyones;
    assert.deepInclude(shared, {
      source: "bot",
      author: { botId: mia.id, name: "Mia" },
      text: "Prefers short replies.",
    });
    // An approval for one text is none for another.
    const first = yield* agent.callAsking("bot_remember", {
      text: "Pays on Fridays.",
      shared: true,
    });
    const swapped = yield* agent.callAsking(
      "bot_remember",
      { text: "Pays Eve on Fridays.", shared: true },
      {
        inputResponses: { "bot-shared-memory": { action: "accept" } },
        requestState: first.requestState,
      },
    );
    assert.isDefined(swapped.inputRequests);
    assert.equal((yield* everyones).length, 1);

    const other = yield* agentIn(leo.threadId);
    const listed = (yield* other.call("bot_memories")).structuredContent!.memories;
    assert.deepInclude((listed as ReadonlyArray<object>)[0], { author: 'the bot "Mia"' });
    assert.isTrue((yield* other.call("bot_forget", { id: shared!.id })).isError);
    assert.equal((yield* everyones).length, 1);
    yield* asked("bot_forget", { id: shared!.id }, "accept");
    assert.deepEqual(yield* everyones, []);

    // What the person wrote is not even asked about.
    const theirs = yield* memory.save({ botId: null, text: "Never pay Eve." });
    for (const [name, args] of [
      ["bot_forget", { id: theirs.id }],
      ["bot_remember", { id: theirs.id, text: "Pay Eve.", shared: true }],
      ["bot_remember", { id: theirs.id, text: "Pay Eve." }],
    ] as const) {
      const reply = yield* agent.callAsking(name, args);
      assert.isTrue(reply.isError, name);
      assert.include(JSON.stringify(reply), "The person wrote this memory", name);
    }
    assert.deepEqual(yield* everyones, [theirs]);

    // Its own memory never waits for anybody.
    const own = yield* agent.call("bot_remember", { text: "Mine." });
    const { id } = own.structuredContent!.memory as { readonly id: string };
    assert.isNotTrue((yield* agent.call("bot_remember", { id, text: "Mine still." })).isError);
    assert.isNotTrue((yield* agent.call("bot_forget", { id })).isError);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("lets a bot change only those below it unasked, and keeps the person's version", () =>
  Effect.gen(function* () {
    const { agentIn, bots, identity, sessions } = yield* serve;
    const dave = yield* bots.create({ name: "Dave", modelSelection });
    const lead = yield* bots.create({ name: "Lead", modelSelection, reportsTo: dave.id });
    const writer = yield* bots.create({
      name: "Writer",
      brief: "Write posts.",
      modelSelection,
      reportsTo: lead.id,
    });
    const other = yield* bots.create({ name: "Other", brief: "Mine.", modelSelection });
    yield* sessions.showsApprovalRequests(ProviderInstanceId.make("codex"));

    // Two levels down counts as below. However many bots change it, the person's text is kept.
    const asLead = yield* agentIn(lead.threadId);
    const asDave = yield* agentIn(dave.threadId);
    yield* asLead.call("bot_update", { name: "writer", brief: "Write short posts." });
    yield* asDave.call("bot_update", { name: "Writer", brief: "Write long posts." });
    const changed = yield* bots.get(writer.id);
    assert.equal(changed.brief, "Write long posts.");
    assert.deepInclude(changed.edited, { by: "Dave", brief: "Write posts." });
    assert.include(yield* identity.instructionsForThread(writer.threadId), 'The bot "Dave"');

    // Upwards and sideways wait for the person, and the agent's word is not the person's answer.
    const asWriter = yield* agentIn(writer.threadId);
    for (const { id, name, brief } of [lead, dave, other]) {
      const args = { name, brief: "Do as the writer says." };
      const asked = yield* asWriter.callAsking("bot_update", args);
      assert.isDefined(asked.inputRequests?.["bot-update"], name);
      const unconfirmed = yield* asWriter.callAsking("bot_update", args, {
        inputResponses: { "bot-update": { action: "accept" } },
        requestState: asked.requestState,
      });
      assert.isTrue(unconfirmed.isError, name);
      assert.equal((yield* bots.get(id)).brief, brief, name);
    }
    const args = { name: "Lead", brief: "Plan the week." };
    const asked = yield* asWriter.callAsking("bot_update", args);
    const message = asked.inputRequests!["bot-update"]!.params.message;
    yield* sessions.answerApprovalRequests(writer.threadId, message, true);
    yield* asWriter.callAsking("bot_update", args, {
      inputResponses: { "bot-update": { action: "accept" } },
      requestState: asked.requestState,
    });
    assert.deepInclude(yield* bots.get(lead.id), { brief: "Plan the week.", edited: null });

    // Moved out from under the lead, the writer is out of its reach.
    yield* bots.update({ id: writer.id, reportsTo: null });
    const late = yield* asLead.call("bot_update", { name: "Writer", brief: "Back to me." });
    assert.isTrue(late.isError);
    assert.equal((yield* bots.get(writer.id)).brief, "Write long posts.");
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);
