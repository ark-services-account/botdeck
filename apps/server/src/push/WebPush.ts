import type { AuthSessionId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { BRAND } from "@t3tools/shared/branding";
import { threadNotificationTag } from "@t3tools/shared/threadNotificationTag";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as McpWebhookTransport from "../mcp/McpWebhookTransport.ts";
import * as PushDatabase from "./PushDatabase.ts";
import {
  arePushKeysUsable,
  encryptPushMessage,
  generateVapidKeys,
  pushTopic,
  vapidAuthorization,
  type PushKeys,
} from "./webPushCrypto.ts";

const VAPID_SECRET = "web-push-vapid";
const MAX_ENDPOINT_LENGTH = 2048;
/** Browsers renew their endpoint now and then, and each session keeps the newest few. */
const MAX_SUBSCRIPTIONS_PER_SESSION = 5;
const MAX_TITLE_LENGTH = 120;
/** How long a push service keeps a message for a device that is off. */
const TTL_SECONDS = 24 * 60 * 60;

export type PushReason =
  | "approval"
  | "question"
  | "finished"
  | "failed"
  | "update-failed"
  | "update-waiting"
  | "test";

const REASON_TEXT: Record<PushReason, string> = {
  approval: "Needs your approval",
  question: "Has a question for you",
  finished: "Finished",
  failed: "Stopped with an error",
  "update-failed": "An update was not installed. Open Settings, then About",
  "update-waiting": "An update has waited a day for your bots to finish",
  test: "Notifications work on this device",
};

/** Everything a notification may say. A command, a question or a reply never goes in here. */
export interface PushNote {
  readonly title: string;
  readonly reason: PushReason;
  readonly thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null;
}

/** The whole message `apps/web/public/sw.js` receives. */
const PushMessage = Schema.fromJsonString(
  Schema.Struct({
    title: Schema.String,
    body: Schema.String,
    tag: Schema.String,
    path: Schema.String,
  }),
);
const encodePushMessage = Schema.encodeEffect(PushMessage);

export function pushMessage(note: PushNote): typeof PushMessage.Type {
  const title = Array.from(note.title.replaceAll(/\s+/g, " ").trim() || BRAND.name);
  return {
    title:
      title.length > MAX_TITLE_LENGTH
        ? `${title.slice(0, MAX_TITLE_LENGTH - 1).join("")}…`
        : title.join(""),
    body: REASON_TEXT[note.reason],
    tag:
      note.thread === null
        ? `push-${note.reason}`
        : threadNotificationTag(note.thread.environmentId, note.thread.threadId),
    path:
      note.thread === null
        ? note.reason === "test"
          ? "/"
          : "/settings/about"
        : `/${encodeURIComponent(note.thread.environmentId)}/${encodeURIComponent(note.thread.threadId)}`,
  };
}

export class PushSubscriptionRefused extends Schema.TaggedError<PushSubscriptionRefused>()(
  "PushSubscriptionRefused",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export interface PushSubscriptionInput extends PushKeys {
  readonly endpoint: string;
}

interface SubscriptionRow extends PushSubscriptionInput {
  readonly session_id: string;
}

/** `gone` means the browser dropped its subscription, and ours went with it. */
export type PushDelivery = "sent" | "gone" | "failed" | "not-subscribed";

export class WebPush extends Context.Service<
  WebPush,
  {
    readonly publicKey: Effect.Effect<
      string,
      ServerSecretStore.SecretStoreError | Schema.SchemaError
    >;
    /** Adds this device, or moves it to the session it now signs in with. */
    readonly subscribe: (
      sessionId: AuthSessionId,
      subscription: PushSubscriptionInput,
    ) => Effect.Effect<void, PushSubscriptionRefused | SqlError>;
    readonly unsubscribe: (
      sessionId: AuthSessionId,
      endpoint: string,
    ) => Effect.Effect<void, SqlError>;
    /** Sends one notification to the caller's own device and says what became of it. */
    readonly test: (sessionId: AuthSessionId, endpoint: string) => Effect.Effect<PushDelivery>;
    /** Whether any device asked for notifications, so nobody else pays for working them out. */
    readonly hasSubscriptions: Effect.Effect<boolean>;
    /** Sends to every subscribed device whose session still stands. */
    readonly notify: (note: PushNote) => Effect.Effect<void>;
  }
>()("t3/push/WebPush") {}

const VapidSecret = Schema.fromJsonString(
  Schema.Struct({ publicKey: Schema.String, privateKey: Schema.String }),
);
const decodeVapid = Schema.decodeEffect(VapidSecret);
const encodeVapid = Schema.encodeEffect(VapidSecret);

class PushServiceBusy extends Schema.TaggedError<PushServiceBusy>()("PushServiceBusy", {
  status: Schema.Number,
}) {}

/**
 * Only an https address on the standard port. A signed-in client picks the endpoint and this
 * server then posts to it, so `check` also refuses names that resolve to a private address.
 */
function parseEndpoint(endpoint: string): URL | null {
  if (endpoint.length > MAX_ENDPOINT_LENGTH || !URL.canParse(endpoint)) return null;
  const url = new URL(endpoint);
  return url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.hash === ""
    ? url
    : null;
}

/** @public */
export const makeWithTransport = Effect.fn("WebPush.make")(function* (
  transport: Pick<ReturnType<typeof McpWebhookTransport.make>, "check">,
) {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const sessions = yield* SessionStore.SessionStore;
  const http = yield* HttpClient.HttpClient;
  const vapidLock = yield* Semaphore.make(1);

  const vapidKeys = Effect.gen(function* () {
    const stored = yield* secrets.get(VAPID_SECRET);
    const readable = Option.isSome(stored)
      ? yield* decodeVapid(new TextDecoder().decode(stored.value)).pipe(Effect.option)
      : Option.none();
    if (Option.isSome(readable)) return readable.value;
    // New keys orphan every subscription. Each device notices on its next visit and signs up again.
    const keys = generateVapidKeys();
    yield* secrets.set(VAPID_SECRET, new TextEncoder().encode(yield* encodeVapid(keys)));
    return keys;
  }).pipe(vapidLock.withPermit);

  const remove = (endpoint: string) =>
    sql`DELETE FROM push_subscriptions WHERE endpoint = ${endpoint}`.pipe(Effect.asVoid);

  const post = Effect.fnUntraced(function* (row: SubscriptionRow, note: PushNote) {
    const endpoint = parseEndpoint(row.endpoint);
    if (endpoint === null) return "gone" as const;
    const keys = yield* vapidKeys;
    const body = new TextEncoder().encode(yield* encodePushMessage(pushMessage(note)));
    const request = HttpClientRequest.post(endpoint).pipe(
      HttpClientRequest.setHeaders({
        authorization: vapidAuthorization({
          keys,
          endpoint,
          contact: BRAND.pushContact,
          nowMs: yield* Clock.currentTimeMillis,
        }),
        "content-encoding": "aes128gcm",
        ttl: String(TTL_SECONDS),
        urgency: "high",
        topic: pushTopic(note.thread?.threadId ?? "test"),
      }),
      HttpClientRequest.bodyUint8Array(encryptPushMessage(body, row), "application/octet-stream"),
    );
    const response = yield* http.execute(request).pipe(Effect.timeout("15 seconds"));
    if (response.status === 404 || response.status === 410) return "gone" as const;
    if (response.status === 429 || response.status >= 500) {
      return yield* new PushServiceBusy({ status: response.status });
    }
    if (response.status >= 200 && response.status < 300) return "sent" as const;
    yield* Effect.logWarning("Push service refused a notification", {
      service: endpoint.host,
      status: response.status,
    });
    return "failed" as const;
  }, Effect.scoped);

  const deliver = Effect.fn("WebPush.deliver")(function* (
    row: SubscriptionRow,
    note: PushNote,
    retry: boolean,
  ) {
    const outcome = yield* post(row, note).pipe(
      Effect.retry({
        schedule: Schedule.exponential("5 seconds", 3),
        times: retry ? 3 : 0,
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not reach a push service", {
          // The path is the device's address, so only the host is logged.
          service: parseEndpoint(row.endpoint)?.host,
          cause,
        }).pipe(Effect.as("failed" as const)),
      ),
    );
    if (outcome === "gone") yield* remove(row.endpoint).pipe(Effect.ignore({ log: true }));
    return outcome;
  });

  const listDeliverable = Effect.gen(function* () {
    const rows = yield* sql<SubscriptionRow>`
      SELECT endpoint, p256dh, auth, session_id FROM push_subscriptions
    `;
    if (rows.length === 0) return [];
    const active = new Set<string>((yield* sessions.listActive()).map((item) => item.sessionId));
    // A device whose access was revoked or ran out stops hearing about this server.
    const [kept, orphaned] = [
      rows.filter((row) => active.has(row.session_id)),
      rows.filter((row) => !active.has(row.session_id)),
    ];
    yield* Effect.forEach(orphaned, (row) => remove(row.endpoint), { discard: true });
    return kept;
  });

  return WebPush.of({
    publicKey: vapidKeys.pipe(Effect.map((keys) => keys.publicKey)),
    subscribe: Effect.fn("WebPush.subscribe")(function* (sessionId, subscription) {
      const url = parseEndpoint(subscription.endpoint);
      if (url === null || !arePushKeysUsable(subscription)) {
        return yield* new PushSubscriptionRefused({
          message: "That is not a push subscription this server can use.",
        });
      }
      yield* transport.check(url).pipe(
        Effect.mapError(
          (cause) =>
            new PushSubscriptionRefused({
              message: "That push service is not at a public address.",
              cause,
            }),
        ),
      );
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO push_subscriptions (endpoint, p256dh, auth, session_id, created_at, updated_at)
        VALUES (
          ${subscription.endpoint}, ${subscription.p256dh}, ${subscription.auth}, ${sessionId},
          ${now}, ${now}
        )
        ON CONFLICT (endpoint) DO UPDATE SET
          p256dh = excluded.p256dh,
          auth = excluded.auth,
          session_id = excluded.session_id,
          updated_at = excluded.updated_at
      `;
      yield* sql`
        DELETE FROM push_subscriptions
        WHERE session_id = ${sessionId} AND endpoint NOT IN (
          SELECT endpoint FROM push_subscriptions
          WHERE session_id = ${sessionId}
          ORDER BY updated_at DESC, rowid DESC
          LIMIT ${MAX_SUBSCRIPTIONS_PER_SESSION}
        )
      `;
    }),
    unsubscribe: Effect.fn("WebPush.unsubscribe")(function* (sessionId, endpoint) {
      yield* sql`
        DELETE FROM push_subscriptions WHERE endpoint = ${endpoint} AND session_id = ${sessionId}
      `;
    }),
    test: Effect.fn("WebPush.test")(
      function* (sessionId, endpoint) {
        const [row] = yield* sql<SubscriptionRow>`
          SELECT endpoint, p256dh, auth, session_id FROM push_subscriptions
          WHERE endpoint = ${endpoint} AND session_id = ${sessionId}
        `;
        if (row === undefined) return "not-subscribed" as const;
        return yield* deliver(row, { title: BRAND.name, reason: "test", thread: null }, false);
      },
      Effect.catch((cause) =>
        Effect.logWarning("Push test failed", { cause }).pipe(Effect.as("failed" as const)),
      ),
    ),
    hasSubscriptions: sql`SELECT 1 FROM push_subscriptions LIMIT 1`.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.catch((cause) =>
        Effect.logWarning("Could not read push subscriptions", { cause }).pipe(Effect.as(false)),
      ),
    ),
    notify: Effect.fn("WebPush.notify")(
      function* (note) {
        const rows = yield* listDeliverable;
        yield* Effect.forEach(rows, (row) => deliver(row, note, true), {
          concurrency: 5,
          discard: true,
        });
      },
      Effect.catch((cause) => Effect.logWarning("Could not send push notifications", { cause })),
    ),
  });
});

const transport = McpWebhookTransport.make([]);

export const layer = Layer.effect(WebPush, makeWithTransport(transport)).pipe(
  // Resolves again as it connects and never follows a redirect, so a push endpoint cannot turn
  // into a private address after the check.
  Layer.provide(transport.layerClient),
  Layer.provide(PushDatabase.layer),
);
