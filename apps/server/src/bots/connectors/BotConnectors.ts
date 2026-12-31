import {
  type BotId,
  type BotsAck,
  BotsError,
  ConnectorAccount,
  type ConnectorAccountIdInput,
  ConnectorAccountId,
  type ConnectorAddInput,
  type ConnectorApps,
  type ConnectorAppsInput,
  type ConnectorSignIn,
  type ConnectorsKeyInput,
  type ConnectorsSnapshot,
  type ConnectorUpdateInput,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as BotDatabase from "../BotDatabase.ts";
import * as ComposioClient from "./ComposioClient.ts";
import { identityIn, identityUrl } from "./connectorIdentity.ts";

const ACCOUNTS_MAX = 100;
const APPS_SHOWN = 36;
/** Shown first, before the person searches. */
const FEATURED = [
  "microsoft_365",
  "outlook",
  "microsoft_teams",
  "one_drive",
  "share_point",
  "excel",
  "gmail",
  "googlecalendar",
  "googledrive",
  "slack",
  "hubspot",
  "linkedin",
];
const featuredRank = (slug: string) => {
  const index = FEATURED.indexOf(slug);
  return index === -1 ? FEATURED.length : index;
};
/** How often a page that is open looks whether the person has finished signing in. */
const LOOK_EVERY = "3 seconds";
/** How often it asks Composio about accounts that are not waiting for anything. */
const CHECK_EVERY_MS = 60_000;

export class BotConnectors extends Context.Service<
  BotConnectors,
  {
    /** While somebody listens, sign-ins they finish and accounts that end show up by themselves. */
    readonly subscribe: () => Stream.Stream<ConnectorsSnapshot, BotsError>;
    readonly saveKey: (input: ConnectorsKeyInput) => Effect.Effect<BotsAck, BotsError>;
    readonly apps: (input: ConnectorAppsInput) => Effect.Effect<ConnectorApps, BotsError>;
    readonly add: (input: ConnectorAddInput) => Effect.Effect<ConnectorSignIn, BotsError>;
    /** Signs in again. The old sign-in works until the new one does. */
    readonly reconnect: (
      input: ConnectorAccountIdInput,
    ) => Effect.Effect<ConnectorSignIn, BotsError>;
    readonly update: (input: ConnectorUpdateInput) => Effect.Effect<ConnectorAccount, BotsError>;
    readonly delete: (input: ConnectorAccountIdInput) => Effect.Effect<BotsAck, BotsError>;

    /** Asks Composio how every account is doing. */
    readonly refresh: () => Effect.Effect<void, BotsError>;
    readonly listFor: (botId: BotId) => Effect.Effect<ReadonlyArray<ConnectorAccount>, BotsError>;
    /** The account as it is now and how Composio knows it, if this bot may use it. */
    readonly findFor: (
      botId: BotId,
      id: ConnectorAccountId,
    ) => Effect.Effect<ConnectorUseOf | null, BotsError>;
    readonly markUsed: (id: ConnectorAccountId) => Effect.Effect<void, BotsError>;
  }
>()("t3/bots/connectors/BotConnectors") {}

export interface ConnectorUseOf {
  readonly account: ConnectorAccount;
  readonly user: string;
  readonly accountId: string;
}

interface Row {
  readonly account: ConnectorAccount;
  readonly remoteId: string | null;
  readonly pendingId: string | null;
  readonly pendingUntil: string | null;
}

const encodeAccount = Schema.encodeEffect(Schema.fromJsonString(ConnectorAccount));
const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      account: Schema.fromJsonString(ConnectorAccount),
      remoteId: Schema.NullOr(Schema.String),
      pendingId: Schema.NullOr(Schema.String),
      pendingUntil: Schema.NullOr(Schema.String),
    }),
  ),
);
const isBotsError = Schema.is(BotsError);
const failingWith = (message: string) =>
  Effect.mapError((cause: unknown) =>
    isBotsError(cause) ? cause : new BotsError({ code: "internal", message, cause }),
  );
const notFound = new BotsError({
  code: "not_found",
  message: "That account is no longer connected here.",
});
const mayUse = (account: ConnectorAccount, botId: BotId) =>
  account.botIds === null || account.botIds.includes(botId);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const composio = yield* ComposioClient.ComposioClient;
  const ticks = yield* PubSub.sliding<void>(1);
  const writing = yield* Semaphore.make(1);
  const refreshing = yield* Semaphore.make(1);
  const now = Effect.map(DateTime.now, DateTime.formatIso);
  let checkedAt = 0;
  let problem: string | null = null;

  const announce = PubSub.publish(ticks, undefined);
  const reading = failingWith("Could not read the connected accounts.");

  /** Who the accounts belong to at Composio. A key may be shared with other things. */
  const user = Effect.gen(function* () {
    const fresh = `botdeck:${yield* random.uuidV4()}`;
    yield* sql`
      INSERT INTO bot_state (key, value) VALUES ('connectors_user', ${fresh})
      ON CONFLICT (key) DO NOTHING
    `;
    const [row] = yield* sql<{ readonly value: string }>`
      SELECT value FROM bot_state WHERE key = 'connectors_user'
    `;
    return row?.value ?? fresh;
  }).pipe(reading);

  const rows = () =>
    sql`
      SELECT details_json AS "account", remote_id AS "remoteId", pending_id AS "pendingId",
        pending_until AS "pendingUntil"
      FROM bot_connector_accounts
    `.pipe(
      Effect.flatMap(decodeRows),
      Effect.map((found) =>
        found.toSorted((left, right) => left.account.name.localeCompare(right.account.name)),
      ),
      reading,
    );
  const find = (id: ConnectorAccountId) =>
    Effect.flatMap(rows(), (all) => {
      const row = all.find(({ account }) => account.id === id);
      return row === undefined ? Effect.fail(notFound) : Effect.succeed(row);
    });
  /** Changes the account as it is at that moment. Null leaves it alone, and so does a gone one. */
  const change = Effect.fnUntraced(
    function* (id: ConnectorAccountId, next: (row: Row) => Row | null) {
      const row = (yield* rows()).find(({ account }) => account.id === id);
      const changed = row === undefined ? null : next(row);
      if (changed === null) return null;
      const details = yield* encodeAccount(changed.account);
      yield* sql`
        UPDATE bot_connector_accounts SET details_json = ${details},
          remote_id = ${changed.remoteId}, pending_id = ${changed.pendingId},
          pending_until = ${changed.pendingUntil}
        WHERE account_id = ${id}
      `;
      yield* announce;
      return changed.account;
    },
    failingWith("Could not save the connected account."),
    Effect.uninterruptible,
    writing.withPermit,
  );

  const identityOf = Effect.fn("BotConnectors.identityOf")(
    function* (app: string, accountId: string) {
      const url = identityUrl(app);
      if (url === null) return null;
      return identityIn(app, yield* composio.read({ user: yield* user, accountId, url }));
    },
    // Only a label, and not every set of permissions lets the app tell.
    Effect.orElseSucceed(() => null),
  );

  /** Removes a sign-in nothing here uses any more. One left behind does no harm. */
  const discard = (remote: string | null) =>
    remote === null
      ? Effect.void
      : Effect.catch(composio.deleteAccount(remote), (error) =>
          Effect.logWarning("Could not remove an unused sign-in at Composio.", error),
        );

  const settle = Effect.fnUntraced(function* (
    row: Row,
    remote: ReadonlyMap<string, ComposioClient.RemoteAccount>,
  ) {
    const { account, pendingId } = row;
    const works = (id: string | null) => {
      const found = id === null ? undefined : remote.get(id);
      return found?.status === "ACTIVE" && found.is_disabled !== true;
    };
    if (pendingId !== null && works(pendingId)) {
      const identity = yield* identityOf(account.app.slug, pendingId);
      const promoted = yield* change(account.id, (latest) =>
        latest.pendingId === pendingId
          ? {
              account: { ...latest.account, status: "active", identity },
              remoteId: pendingId,
              pendingId: null,
              pendingUntil: null,
            }
          : null,
      );
      if (promoted !== null) yield* discard(row.remoteId);
      return;
    }
    const pendingStatus = pendingId === null ? undefined : remote.get(pendingId)?.status;
    const waits =
      pendingId !== null &&
      !["FAILED", "EXPIRED", "REVOKED"].includes(pendingStatus ?? "") &&
      (yield* Clock.currentTimeMillis) < Date.parse(row.pendingUntil ?? "");
    const status = works(row.remoteId) ? "active" : waits ? "waiting" : "ended";
    if (status === account.status && (pendingId === null || waits)) return;
    const settled = yield* change(account.id, (latest) =>
      latest.pendingId === pendingId && latest.remoteId === row.remoteId
        ? {
            ...latest,
            account: { ...latest.account, status },
            ...(waits ? {} : { pendingId: null, pendingUntil: null }),
          }
        : null,
    );
    if (settled !== null && !waits) yield* discard(pendingId);
  });

  const refresh: BotConnectors["Service"]["refresh"] = Effect.fn("BotConnectors.refresh")(
    function* () {
      const saved = yield* rows();
      if (saved.length > 0) {
        const remote = yield* composio.accounts(yield* user);
        const byId = new Map(remote.map((account) => [account.id, account]));
        yield* Effect.forEach(saved, (row) => settle(row, byId), { discard: true });
      }
      checkedAt = yield* Clock.currentTimeMillis;
    },
    refreshing.withPermit,
  );
  /** For a page that is open. What goes wrong is shown there, and the next look tries again. */
  const look = Effect.gen(function* () {
    if (!(yield* composio.hasKey)) return;
    const waiting = (yield* rows()).some(({ pendingId }) => pendingId !== null);
    if (!waiting && (yield* Clock.currentTimeMillis) - checkedAt < CHECK_EVERY_MS) return;
    const found = yield* refresh().pipe(
      Effect.as(null),
      Effect.catch((error) => Effect.succeed(error.message)),
    );
    checkedAt = yield* Clock.currentTimeMillis;
    if (found === problem) return;
    problem = found;
    yield* announce;
  });

  const snapshot = Effect.gen(function* () {
    const ready = yield* composio.hasKey;
    return {
      ready,
      problem: ready ? problem : null,
      accounts: (yield* rows()).map(({ account }) => account),
    };
  });
  const subscribe: BotConnectors["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.map(PubSub.subscribe(ticks), (subscription) =>
        Stream.concat(Stream.succeed(undefined), Stream.fromSubscription(subscription)).pipe(
          Stream.mapEffect(() => snapshot),
          Stream.merge(
            Stream.tick(LOOK_EVERY).pipe(
              Stream.mapEffect(() => look),
              Stream.drain,
            ),
          ),
        ),
      ),
    );

  const saveKey: BotConnectors["Service"]["saveKey"] = Effect.fn("BotConnectors.saveKey")(
    function* ({ apiKey }) {
      yield* composio.saveKey(apiKey);
      // Another key can belong to another project, where the accounts are not.
      checkedAt = 0;
      problem = null;
      yield* announce;
      return { ok: true } as const;
    },
  );
  const apps: BotConnectors["Service"]["apps"] = Effect.fn("BotConnectors.apps")(function* ({
    search,
  }) {
    const wanted = search.trim();
    if (wanted !== "") return { apps: (yield* composio.apps(wanted)).slice(0, APPS_SHOWN) };
    const found = yield* Effect.all([composio.apps(""), composio.apps("microsoft")], {
      concurrency: 2,
    });
    const bySlug = new Map(found.flat().map((app) => [app.slug, app]));
    const popular = new Set(found[0].map(({ slug }) => slug));
    return {
      apps: [...bySlug.values()]
        .filter(({ slug }) => popular.has(slug) || FEATURED.includes(slug))
        .toSorted((left, right) => featuredRank(left.slug) - featuredRank(right.slug))
        .slice(0, APPS_SHOWN),
    };
  });

  const add: BotConnectors["Service"]["add"] = Effect.fn("BotConnectors.add")(
    function* ({ app: slug, name, botIds, askFirst }) {
      if ((yield* rows()).length >= ACCOUNTS_MAX) {
        return yield* new BotsError({
          code: "limit",
          message: `You can connect up to ${ACCOUNTS_MAX} accounts. Remove one first.`,
        });
      }
      const app = yield* composio.app(slug);
      const signIn = yield* composio.startSignIn({ user: yield* user, app: slug });
      const id = ConnectorAccountId.make(`connector:${yield* random.uuidV4()}`);
      const details = yield* encodeAccount({
        id,
        app,
        name,
        botIds,
        askFirst,
        identity: null,
        status: "waiting",
        createdAt: yield* now,
        lastUsedAt: null,
      });
      yield* sql`
        INSERT INTO bot_connector_accounts (account_id, details_json, pending_id, pending_until)
        VALUES (${id}, ${details}, ${signIn.accountId}, ${signIn.expiresAt})
      `;
      yield* announce;
      return { id, url: signIn.url };
    },
    failingWith("Could not connect the account."),
    writing.withPermit,
  );
  const reconnect: BotConnectors["Service"]["reconnect"] = Effect.fn("BotConnectors.reconnect")(
    function* ({ id }) {
      const { account, pendingId: unfinished } = yield* find(id);
      const signIn = yield* composio.startSignIn({ user: yield* user, app: account.app.slug });
      yield* change(id, (row) => ({
        ...row,
        account: {
          ...row.account,
          status: row.account.status === "active" ? "active" : "waiting",
        },
        pendingId: signIn.accountId,
        pendingUntil: signIn.expiresAt,
      }));
      yield* discard(unfinished);
      return { id, url: signIn.url };
    },
  );
  const update: BotConnectors["Service"]["update"] = Effect.fn("BotConnectors.update")(function* ({
    id,
    name,
    botIds,
    askFirst,
  }) {
    const account = yield* change(id, (row) => ({
      ...row,
      account: { ...row.account, name, botIds, askFirst },
    }));
    return account ?? (yield* notFound);
  });
  const remove: BotConnectors["Service"]["delete"] = Effect.fn("BotConnectors.delete")(
    function* ({ id }) {
      const { remoteId, pendingId } = yield* find(id);
      // Without a key Composio cannot be told. The person can still remove the account here.
      if (yield* composio.hasKey) {
        yield* Effect.forEach(
          [remoteId, pendingId].flatMap((remote) => (remote === null ? [] : [remote])),
          composio.deleteAccount,
          { discard: true },
        );
      }
      yield* sql`DELETE FROM bot_connector_accounts WHERE account_id = ${id}`;
      yield* announce;
      return { ok: true } as const;
    },
    failingWith("Could not remove the account."),
    writing.withPermit,
  );

  const listFor: BotConnectors["Service"]["listFor"] = Effect.fn("BotConnectors.listFor")(
    function* (botId) {
      return (yield* rows()).flatMap(({ account }) => (mayUse(account, botId) ? [account] : []));
    },
  );
  const findFor: BotConnectors["Service"]["findFor"] = Effect.fn("BotConnectors.findFor")(
    function* (botId, id) {
      const row = (yield* rows()).find(({ account }) => account.id === id);
      if (row === undefined || row.remoteId === null || !mayUse(row.account, botId)) return null;
      return { account: row.account, user: yield* user, accountId: row.remoteId };
    },
  );
  const markUsed: BotConnectors["Service"]["markUsed"] = Effect.fn("BotConnectors.markUsed")(
    function* (id) {
      const lastUsedAt = yield* now;
      yield* change(id, (row) => ({ ...row, account: { ...row.account, lastUsedAt } }));
    },
  );

  return BotConnectors.of({
    subscribe,
    saveKey,
    apps,
    add,
    reconnect,
    update,
    delete: remove,
    refresh,
    listFor,
    findFor,
    markUsed,
  });
});

export const layer = Layer.effect(BotConnectors, make).pipe(Layer.provideMerge(BotDatabase.layer));
