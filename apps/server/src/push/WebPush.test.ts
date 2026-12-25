// oxlint-disable-next-line effecttsgo/node-builtin-import -- the test plays the browser, which decrypts what it is sent
import * as NodeCrypto from "node:crypto";

import * as PlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpWebhookTransport from "../mcp/McpWebhookTransport.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PushDatabase from "./PushDatabase.ts";
import * as WebPush from "./WebPush.ts";

const NOTE: WebPush.PushNote = {
  title: "Weekly report",
  reason: "approval",
  thread: {
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("bot:thread/1"),
  },
};

/** A browser that can read what it is sent (RFC 8291, the receiving side). */
function browser(endpoint: string) {
  const pair = NodeCrypto.createECDH("prime256v1");
  pair.generateKeys();
  const auth = NodeCrypto.randomBytes(16);
  const hkdf = (secret: Uint8Array, salt: Uint8Array, info: Uint8Array | string, size: number) =>
    Buffer.from(NodeCrypto.hkdfSync("sha256", secret, salt, info, size));
  return {
    subscription: {
      endpoint,
      p256dh: pair.getPublicKey("base64url"),
      auth: auth.toString("base64url"),
    },
    read: (body: Uint8Array): unknown => {
      const message = Buffer.from(body);
      const salt = message.subarray(0, 16);
      const sender = message.subarray(21, 86);
      const secret = hkdf(
        pair.computeSecret(sender),
        auth,
        Buffer.concat([Buffer.from("WebPush: info\0"), pair.getPublicKey(), sender]),
        32,
      );
      const decipher = NodeCrypto.createDecipheriv(
        "aes-128-gcm",
        hkdf(secret, salt, "Content-Encoding: aes128gcm\0", 16),
        hkdf(secret, salt, "Content-Encoding: nonce\0", 12),
      );
      decipher.setAuthTag(message.subarray(-16));
      const plain = Buffer.concat([decipher.update(message.subarray(86, -16)), decipher.final()]);
      return JSON.parse(plain.subarray(0, -1).toString());
    },
  };
}

interface Sent {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

const layerBase = SessionStore.layer.pipe(
  Layer.provideMerge(PushDatabase.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "web-push-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, PlatformCrypto.layer)),
);

const start = Effect.fn("test.start")(function* (statuses: Readonly<Record<string, number>> = {}) {
  const sent: Array<Sent> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const body = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();
      sent.push({ url: request.url, headers: request.headers, body });
      return HttpClientResponse.fromWeb(
        request,
        new Response(null, { status: statuses[request.url] ?? 201 }),
      );
    }),
  );
  const sessions = yield* SessionStore.SessionStore;
  const push = yield* WebPush.makeWithTransport({ check: () => Effect.undefined }).pipe(
    Effect.provideService(HttpClient.HttpClient, http),
  );
  const session = yield* sessions.issue({ scopes: [AuthOrchestrationReadScope] });
  return { push, sent, sessions, session };
});

const endpoints = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly endpoint: string }>`
    SELECT endpoint FROM push_subscriptions ORDER BY endpoint
  `;
  return rows.map((row) => row.endpoint);
});

it.live("sends the title and a reason, encrypted, and nothing else", () =>
  Effect.gen(function* () {
    const { push, sent, session } = yield* start();
    const device = browser("https://push.example.net/send/1");
    yield* push.subscribe(session.sessionId, device.subscription);
    yield* push.notify(NOTE);

    expect(sent).toHaveLength(1);
    const [message] = sent;
    expect(message!.url).toBe("https://push.example.net/send/1");
    expect(message!.headers).toMatchObject({
      "content-encoding": "aes128gcm",
      ttl: "86400",
      urgency: "high",
    });
    expect(message!.headers.authorization).toMatch(/^vapid t=.+, k=.+$/);
    expect(message!.headers.topic).not.toContain("thread");
    expect(Buffer.from(message!.body).toString("latin1")).not.toContain("Weekly report");
    expect(device.read(message!.body)).toEqual({
      title: "Weekly report",
      body: "Needs your approval",
      tag: expect.stringMatching(/^[0-9a-f]{16}$/),
      path: "/env/bot%3Athread%2F1",
    });
  }).pipe(Effect.provide(layerBase)),
);

it("cuts a long title and keeps it on one line", () => {
  const { title } = WebPush.pushMessage({ ...NOTE, title: `First\nsecond ${"🙂".repeat(200)}` });
  expect(title.startsWith("First second ")).toBe(true);
  expect(Array.from(title)).toHaveLength(120);
  expect(title.endsWith("🙂…")).toBe(true);
});

it.live("forgets a device its push service says is gone, and only that one", () =>
  Effect.gen(function* () {
    const { push, sent, session } = yield* start({
      "https://push.example.net/gone": 410,
      "https://push.example.net/missing": 404,
      "https://push.example.net/refused": 403,
    });
    for (const name of ["gone", "missing", "refused", "works"]) {
      yield* push.subscribe(
        session.sessionId,
        browser(`https://push.example.net/${name}`).subscription,
      );
    }
    yield* push.notify(NOTE);
    expect(sent).toHaveLength(4);
    expect(yield* endpoints).toEqual([
      "https://push.example.net/refused",
      "https://push.example.net/works",
    ]);
  }).pipe(Effect.provide(layerBase)),
);

it.live("stops sending to a device once its session is revoked", () =>
  Effect.gen(function* () {
    const { push, sent, sessions, session } = yield* start();
    const other = yield* sessions.issue({ scopes: [AuthOrchestrationReadScope] });
    yield* push.subscribe(session.sessionId, browser("https://push.example.net/a").subscription);
    yield* push.subscribe(other.sessionId, browser("https://push.example.net/b").subscription);
    yield* sessions.revoke(session.sessionId);
    yield* push.notify(NOTE);
    expect(sent.map((message) => message.url)).toEqual(["https://push.example.net/b"]);
    expect(yield* endpoints).toEqual(["https://push.example.net/b"]);
  }).pipe(Effect.provide(layerBase)),
);

it.live("tests and removes only the caller's own device, and reports what happened", () =>
  Effect.gen(function* () {
    const { push, sent, sessions, session } = yield* start({ "https://push.example.net/bad": 500 });
    const other = yield* sessions.issue({ scopes: [AuthOrchestrationReadScope] });
    const good = "https://push.example.net/good";
    yield* push.subscribe(session.sessionId, browser(good).subscription);
    yield* push.subscribe(session.sessionId, browser("https://push.example.net/bad").subscription);
    expect(yield* push.test(session.sessionId, good)).toBe("sent");
    expect(yield* push.test(session.sessionId, "https://push.example.net/bad")).toBe("failed");
    expect(yield* push.test(other.sessionId, good)).toBe("not-subscribed");
    expect(sent).toHaveLength(2);
    yield* push.unsubscribe(other.sessionId, good);
    expect(yield* endpoints).toContain(good);
    yield* push.unsubscribe(session.sessionId, good);
    expect(yield* endpoints).not.toContain(good);
  }).pipe(Effect.provide(layerBase)),
);

it.live("keeps one key pair across restarts", () =>
  Effect.gen(function* () {
    const before = yield* start();
    const [first, second] = yield* Effect.all([before.push.publicKey, before.push.publicKey], {
      concurrency: 2,
    });
    const after = yield* start();
    expect(second).toBe(first);
    expect(yield* after.push.publicKey).toBe(first);
    expect(Buffer.from(first, "base64url")).toHaveLength(65);
  }).pipe(Effect.provide(layerBase)),
);

it.live("refuses endpoints that are not public https addresses", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const session = yield* sessions.issue({ scopes: [AuthOrchestrationReadScope] });
    const push = yield* WebPush.makeWithTransport(McpWebhookTransport.make([])).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("nothing may be sent")),
      ),
    );
    for (const endpoint of [
      "http://push.example.net/1",
      "https://127.0.0.1/1",
      "https://10.0.0.5/1",
      "https://100.100.100.100/1",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/1",
      "https://[::ffff:10.0.0.1]/1",
      "https://2130706433/1",
      "https://localhost/1",
      "https://8.8.8.8:8443/1",
      "https://user:secret@8.8.8.8/1",
      "file:///etc/passwd",
      "not a url",
      `https://8.8.8.8/${"x".repeat(3000)}`,
    ]) {
      const refused = yield* push
        .subscribe(session.sessionId, browser(endpoint).subscription)
        .pipe(Effect.flip);
      expect(refused._tag, endpoint).toBe("PushSubscriptionRefused");
    }
    expect(yield* endpoints).toEqual([]);
    yield* push.subscribe(session.sessionId, browser("https://8.8.8.8/ok").subscription);
    expect(yield* endpoints).toEqual(["https://8.8.8.8/ok"]);
  }).pipe(Effect.provide(layerBase)),
);
