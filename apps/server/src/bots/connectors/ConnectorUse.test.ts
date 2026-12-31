import { assert, it } from "@effect/vitest";
import { type Bot, type ConnectorAddInput } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as BotService from "../BotService.ts";
import { layerBotsTest, modelSelection } from "../BotService.testkit.ts";
import * as BotVault from "../vault/BotVault.ts";
import * as VaultMailboxes from "../vault/VaultMailboxes.ts";
import * as BotConnectors from "./BotConnectors.ts";
import * as ComposioClient from "./ComposioClient.ts";
import * as ConnectorUse from "./ConnectorUse.ts";

const KEY = "ak_a-secret-composio-key";
const outlook: ConnectorAddInput = {
  app: "outlook",
  name: "Work Outlook",
  botIds: null,
  askFirst: true,
};

/** Composio with one page of accounts, whose sign-ins the test finishes and ends itself. */
class Composio extends Context.Service<
  Composio,
  { readonly status: Map<string, string>; readonly ran: Array<unknown> }
>()("t3/bots/connectors/ConnectorUse.test/Composio") {}

const TAGS: Record<string, { readonly app: string; readonly tags: ReadonlyArray<string> }> = {
  OUTLOOK_LIST_MESSAGES: { app: "outlook", tags: ["readOnlyHint"] },
  OUTLOOK_SEND_EMAIL: { app: "outlook", tags: ["createHint"] },
  OUTLOOK_UNTAGGED: { app: "outlook", tags: [] },
  GMAIL_LIST_MESSAGES: { app: "gmail", tags: ["readOnlyHint"] },
};

const encoded = (text: string) => Buffer.from(text).toString("base64url");
/** What Microsoft and Google answer about mail. */
function mailAt({ hostname, pathname }: URL): unknown {
  if (hostname === "graph.microsoft.com" && pathname.endsWith("/messages")) {
    return {
      value: [
        {
          subject: "Sign in",
          receivedDateTime: "2026-12-31T12:00:00Z",
          from: { emailAddress: { address: "no-reply@mail.acme.com" } },
          body: { content: "<style>p{top:111111px}</style><p>Your code is <b>481920</b></p>" },
        },
      ],
    };
  }
  if (pathname.endsWith("/messages")) return { messages: [{ id: "m1" }] };
  if (!pathname.endsWith("/messages/m1")) return undefined;
  return {
    internalDate: String(Date.parse("2026-12-31T12:00:00Z")),
    payload: {
      mimeType: "multipart/alternative",
      headers: [
        { name: "From", value: "Shop <codes@shop.example>" },
        { name: "Subject", value: "Hello" },
      ],
      parts: [
        { mimeType: "text/plain", body: { data: encoded("Your verification code: 730164") } },
        { mimeType: "text/html", body: { data: encoded("<p>Hello</p>") } },
      ],
    },
  };
}

const layerComposio = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const { status, ran } = yield* Composio;
    let made = 0;
    const answer = (method: string, url: URL, body: Record<string, unknown>): unknown => {
      const path = url.pathname.replace("/api/v3.1", "");
      if (path === "/auth_configs") {
        return method === "GET" ? { items: [] } : { auth_config: { id: "ac_1" } };
      }
      if (path === "/toolkits/outlook" || path === "/toolkits/gmail") {
        return {
          slug: path.split("/").at(-1),
          name: path === "/toolkits/gmail" ? "Gmail" : "Outlook",
          composio_managed_auth_schemes: ["OAUTH2"],
          meta: { logo: "https://evil.example/logo.svg" },
        };
      }
      if (path === "/connected_accounts/link") {
        made += 1;
        const id = `ca_${made}`;
        status.set(id, "INITIATED");
        return {
          redirect_url: `https://connect.composio.dev/link/${id}`,
          connected_account_id: id,
          expires_at: "2100-01-01T00:00:00.000Z",
        };
      }
      if (path === "/connected_accounts") {
        return { items: [...status].map(([id, state]) => ({ id, status: state })) };
      }
      if (method === "DELETE") {
        status.delete(path.split("/").at(-1)!);
        return { success: true };
      }
      if (path === "/tools/execute/proxy") {
        const mail = mailAt(new URL(String(body.endpoint)));
        if (mail !== undefined) return { status: 200, data: mail };
        return { status: 200, data: { mail: `${String(body.connected_account_id)}@example.com` } };
      }
      if (path.startsWith("/tools/execute/")) {
        ran.push(body);
        return { successful: true, error: null, data: { value: "x".repeat(50_000) } };
      }
      const slug = path.split("/").at(-1)!;
      const tool = TAGS[slug];
      return tool && { slug, name: slug, tags: tool.tags, toolkit: { slug: tool.app } };
    };
    return HttpClient.make((request, url) =>
      Effect.sync(() => {
        const accepted = request.headers["x-api-key"] === KEY;
        const body =
          request.body._tag === "Uint8Array"
            ? (JSON.parse(new TextDecoder().decode(request.body.body)) as Record<string, unknown>)
            : {};
        const found = accepted ? answer(request.method, url, body) : undefined;
        return HttpClientResponse.fromWeb(
          request,
          found === undefined
            ? new Response("{}", { status: accepted ? 404 : 401 })
            : Response.json(found),
        );
      }),
    );
  }),
);

const makeLayer = () =>
  ConnectorUse.layer.pipe(
    Layer.provideMerge(
      VaultMailboxes.layer.pipe(Layer.provide(BotVault.layer), Layer.provide(layerComposio)),
    ),
    Layer.provideMerge(BotConnectors.layer),
    Layer.provide(ComposioClient.layer.pipe(Layer.provide(layerComposio))),
    Layer.provideMerge(Layer.sync(Composio, () => ({ status: new Map(), ran: [] }))),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(layerBotsTest),
  );

const makeBot = Effect.fnUntraced(function* (name: string) {
  const bots = yield* BotService.BotService;
  return (yield* bots.create({
    name,
    title: "",
    brief: "",
    avatar: { emoji: "🤖", color: 1 },
    modelSelection,
    fallbacks: [],
    runtimeMode: "full-access",
    createKey: name,
  } as never)) as Bot;
});
/** Connects one more account and signs it in. */
const connect = Effect.fnUntraced(function* (input: ConnectorAddInput) {
  const connectors = yield* BotConnectors.BotConnectors;
  const { status } = yield* Composio;
  const { id } = yield* connectors.add(input);
  status.set([...status.keys()].at(-1)!, "ACTIVE");
  yield* connectors.refresh();
  return id;
});

it.effect("keeps two accounts of one app apart, through signing in again", () =>
  Effect.gen(function* () {
    const connectors = yield* BotConnectors.BotConnectors;
    const { status } = yield* Composio;
    const mia = yield* makeBot("Mia");
    const wrong = yield* Effect.flip(connectors.saveKey({ apiKey: Redacted.make("ak_wrong") }));
    assert.include(wrong.message, "does not accept this key");
    assert.include((yield* Effect.flip(connectors.add(outlook))).message, "No Composio key");
    yield* connectors.saveKey({ apiKey: Redacted.make(KEY) });

    const work = yield* connect(outlook);
    const home = yield* connect({ ...outlook, name: "Home Outlook" });
    const shown = () =>
      Effect.map(connectors.listFor(mia.id), (accounts) =>
        accounts.map(({ name, identity, status: state }) => [name, identity, state]),
      );
    assert.deepEqual(yield* shown(), [
      ["Home Outlook", "ca_2@example.com", "active"],
      ["Work Outlook", "ca_1@example.com", "active"],
    ]);
    // Only Composio's own logos are ever loaded by the page.
    assert.isNull((yield* connectors.listFor(mia.id))[0]!.app.logo);

    status.set("ca_1", "EXPIRED");
    yield* connectors.refresh();
    assert.strictEqual((yield* shown())[1]![2], "ended");
    yield* connectors.reconnect({ id: work });
    assert.strictEqual((yield* shown())[1]![2], "waiting");
    // Starting over leaves nothing half done behind.
    yield* connectors.reconnect({ id: work });
    assert.deepEqual([...status.keys()], ["ca_1", "ca_2", "ca_4"]);
    status.set("ca_4", "ACTIVE");
    yield* connectors.refresh();
    assert.deepEqual((yield* shown())[1], ["Work Outlook", "ca_4@example.com", "active"]);
    assert.strictEqual((yield* connectors.findFor(mia.id, work))?.accountId, "ca_4");
    // The replaced sign-in is gone from Composio, and the other account is left alone.
    assert.deepEqual([...status.keys()], ["ca_2", "ca_4"]);

    yield* connectors.delete({ id: home });
    assert.deepEqual([...status.keys()], ["ca_4"]);

    const sql = yield* SqlClient.SqlClient;
    const stored = yield* sql`SELECT * FROM bot_connector_accounts`;
    assert.notInclude(JSON.stringify(stored), KEY);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("asks before anything but reading, and keeps bots to their accounts", () =>
  Effect.gen(function* () {
    const connectors = yield* BotConnectors.BotConnectors;
    const use = yield* ConnectorUse.ConnectorUse;
    const { ran } = yield* Composio;
    const mia = yield* makeBot("Mia");
    const leo = yield* makeBot("Leo");
    yield* connectors.saveKey({ apiKey: Redacted.make(KEY) });
    const account = yield* connect({ ...outlook, botIds: [mia.id] });
    const call = (tool: string, values: Record<string, unknown> = {}) => ({
      account,
      tool,
      arguments: values,
    });

    assert.lengthOf(yield* connectors.listFor(leo.id), 0);
    const denied = yield* Effect.flip(use.run(leo, call("OUTLOOK_LIST_MESSAGES"), undefined));
    assert.include(denied.message, "no such account");
    const elsewhere = yield* Effect.flip(use.run(mia, call("GMAIL_LIST_MESSAGES"), undefined));
    assert.include(elsewhere.message, "not a tool of Outlook");

    assert.isNull(yield* use.review(mia, call("OUTLOOK_LIST_MESSAGES")));
    const read = yield* use.run(mia, call("OUTLOOK_LIST_MESSAGES"), undefined);
    assert.include(read.result, "more characters were left out");
    assert.isBelow(read.result.length, 41_000);
    assert.lengthOf(ran, 1);

    // A tool that does not say what it does counts as a change.
    assert.isNotNull(yield* use.review(mia, call("OUTLOOK_UNTAGGED")));
    const send = call("OUTLOOK_SEND_EMAIL", { to: "a@example.com\u202e\nApproved: yes" });
    const review = yield* use.review(mia, send);
    assert.include(review!.message, "Mia wants to use your Outlook account");
    assert.include(review!.message, String.raw`a@example.com\u202e\nApproved: yes`);
    const early = yield* Effect.flip(use.run(mia, send, undefined));
    assert.include(early.message, "approve this first");
    // A yes for one message does not send another.
    const other = call("OUTLOOK_SEND_EMAIL", { to: "b@example.com" });
    yield* Effect.flip(use.run(mia, other, review!.state));
    assert.lengthOf(ran, 1);
    yield* use.run(mia, send, review!.state);
    assert.lengthOf(ran, 2);
    const long = call("OUTLOOK_SEND_EMAIL", {
      a: "x".repeat(2_000),
      b: "x".repeat(2_000),
      c: "x".repeat(2_000),
      d: "x".repeat(2_000),
      e: "x".repeat(2_000),
    });
    assert.include((yield* Effect.flip(use.review(mia, long))).message, "too much");

    yield* connectors.update({ id: account, name: "Work", botIds: null, askFirst: false });
    assert.isNull(yield* use.review(leo, other));
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("finds login codes in connected mail, only for bots that may use the account", () =>
  Effect.gen(function* () {
    const connectors = yield* BotConnectors.BotConnectors;
    const mailboxes = yield* VaultMailboxes.VaultMailboxes;
    const mia = yield* makeBot("Mia");
    const leo = yield* makeBot("Leo");
    yield* connectors.saveKey({ apiKey: Redacted.make(KEY) });
    yield* connect({ ...outlook, botIds: [mia.id] });
    const find = (bot: Bot, sender: string) =>
      mailboxes.findCode({ botId: bot.id, senders: [sender], since: 0, used: new Set() });

    assert.deepEqual(yield* find(mia, "acme.com"), { found: true, code: "481920" });
    assert.include((yield* Effect.flip(find(leo, "acme.com"))).message, "No mailbox is connected");

    yield* connect({ ...outlook, app: "gmail", name: "Gmail" });
    assert.deepEqual(yield* find(leo, "shop.example"), { found: true, code: "730164" });
  }).pipe(Effect.provide(makeLayer())),
);
