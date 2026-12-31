import {
  type BotId,
  type BotsAck,
  BotsError,
  VAULT_ITEMS_MAX,
  type VaultDeleteInput,
  type VaultImportInput,
  type VaultImportResult,
  VaultItem,
  VaultItemId,
  VaultMailbox,
  VaultMailboxId,
  type VaultSaveInput,
  type VaultSnapshot,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Aead from "effect/crypto/Aead";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as BotDatabase from "../BotDatabase.ts";
import { cardBrand, cardDigits } from "./vaultCards.ts";
import { vaultSite } from "./vaultSites.ts";

const MAILBOXES_MAX = 10;
const NONCE_BYTES = 12;

const LoginSecrets = Schema.Struct({ kind: Schema.Literal("login"), password: Schema.String });
const CardSecrets = Schema.Struct({
  kind: Schema.Literal("card"),
  number: Schema.String,
  securityCode: Schema.NullOr(Schema.String),
});
const VaultSecrets = Schema.Union([LoginSecrets, CardSecrets]);
export type VaultSecrets = typeof VaultSecrets.Type;

const MailboxAccess = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("imap"),
    host: Schema.String,
    user: Schema.String,
    password: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("microsoft"),
    clientId: Schema.String,
    tenant: Schema.String,
    refreshToken: Schema.String,
  }),
]);
/** What the server needs to read a mailbox. Never leaves it. */
export type MailboxAccess = typeof MailboxAccess.Type;

export class BotVault extends Context.Service<
  BotVault,
  {
    readonly list: () => Effect.Effect<VaultSnapshot, BotsError>;
    readonly subscribe: () => Stream.Stream<VaultSnapshot, BotsError>;
    readonly save: (input: VaultSaveInput) => Effect.Effect<VaultItem, BotsError>;
    /** All of them or, when one fails, none. */
    readonly importLogins: (input: VaultImportInput) => Effect.Effect<VaultImportResult, BotsError>;
    readonly delete: (input: VaultDeleteInput) => Effect.Effect<BotsAck, BotsError>;

    /** The item as it is now, if this bot may use it. */
    readonly findFor: (botId: BotId, id: VaultItemId) => Effect.Effect<VaultItem | null, BotsError>;
    /** For typing into a page. Never return any of it to a client or a bot. */
    readonly open: (id: VaultItemId) => Effect.Effect<VaultSecrets, BotsError>;
    readonly markUsed: (id: VaultItemId) => Effect.Effect<void, BotsError>;

    /** Adds a mailbox, or replaces the access of the one with this address. */
    readonly saveMailbox: (
      address: string,
      access: MailboxAccess,
    ) => Effect.Effect<VaultMailbox, BotsError>;
    readonly deleteMailbox: (id: VaultMailboxId) => Effect.Effect<BotsAck, BotsError>;
    readonly openMailboxes: () => Effect.Effect<
      ReadonlyArray<{ readonly mailbox: VaultMailbox; readonly access: MailboxAccess }>,
      BotsError
    >;
    /** Microsoft replaces the refresh token on every use. Does nothing once the mailbox is gone. */
    readonly updateMailbox: (
      id: VaultMailboxId,
      change: { readonly access?: MailboxAccess; readonly problem: string | null },
    ) => Effect.Effect<void, BotsError>;
  }
>()("t3/bots/vault/BotVault") {}

export const mayUse = (item: VaultItem, botId: BotId) =>
  item.botIds === null || item.botIds.includes(botId);

const isLoginFor = (item: VaultItem, site: string, username: string) =>
  item.kind === "login" &&
  item.sites.includes(site) &&
  item.username.toLowerCase() === username.toLowerCase();

const encodeItem = Schema.encodeEffect(Schema.fromJsonString(VaultItem));
const decodeItems = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ item: Schema.fromJsonString(VaultItem) })),
);
const decodeMailboxes = Schema.decodeUnknownEffect(Schema.Array(VaultMailbox));
const isBotsError = Schema.is(BotsError);
const vaultFull = new BotsError({
  code: "limit",
  message: `The vault holds up to ${VAULT_ITEMS_MAX} items. Delete some or import fewer.`,
});
const failingWith = (message: string) =>
  Effect.mapError((cause: unknown) =>
    isBotsError(cause) ? cause : new BotsError({ code: "internal", message, cause }),
  );
const invalid = (message: string) => new BotsError({ code: "invalid", message });
const notFound = new BotsError({
  code: "not_found",
  message: "That is no longer in the vault.",
});

const sitesOf = Effect.fnUntraced(function* (typed: ReadonlyArray<string>) {
  const sites: Array<string> = [];
  for (const text of typed) {
    const site = vaultSite(text);
    if (site === null) {
      return yield* invalid(`"${text}" is not a website. Use one like linkedin.com.`);
    }
    if (!sites.includes(site)) sites.push(site);
  }
  return sites;
});

/** The secrets an item has after a change. One left out stays, and only its own kind fits. */
const nextSecrets = Effect.fnUntraced(function* (
  input: VaultSaveInput,
  previous: VaultSecrets | null,
): Effect.fn.Return<VaultSecrets, BotsError> {
  if (input.kind === "login") {
    if (input.password !== undefined) {
      return { kind: "login", password: Redacted.value(input.password) };
    }
    return previous?.kind === "login" ? previous : yield* invalid("Enter the password.");
  }
  const kept = previous?.kind === "card" ? previous : null;
  const number =
    input.number === undefined ? kept?.number : cardDigits(Redacted.value(input.number));
  if (number === undefined) return yield* invalid("Enter the card number.");
  if (number === null) return yield* invalid("That card number is not right. Check the digits.");
  const securityCode =
    input.securityCode === undefined
      ? // A code belongs to its card, so a new number never keeps the old one.
        input.number === undefined
        ? (kept?.securityCode ?? null)
        : null
      : input.securityCode === null
        ? null
        : Redacted.value(input.securityCode);
  if (securityCode !== null && !/^\d{3,4}$/.test(securityCode)) {
    return yield* invalid("The security code is 3 or 4 digits.");
  }
  return { kind: "card", number, securityCode };
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const aead = yield* Aead.Aead;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const ticks = yield* PubSub.sliding<void>(1);
  const writing = yield* Semaphore.make(1);
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  // Made on first use. The key is a file beside the database's folder, so a copy of the database
  // alone opens nothing. A backup holds both.
  const key = secretStore
    .getOrCreateRandom("bot-vault-key", 32)
    .pipe(Effect.flatMap((bytes) => Aead.key(Aead.aes256Gcm, bytes)));
  /** `owner` is bound into the box, so one row's secret does not open in another. */
  const sealer = <S extends Schema.Codec<unknown, unknown>>(schema: S) => {
    const json = Schema.fromJsonString(schema);
    const encode = Schema.encodeEffect(json);
    const decode = Schema.decodeUnknownEffect(json);
    return {
      seal: Effect.fnUntraced(function* (owner: string, value: S["Type"]) {
        const nonce = yield* random.randomBytes(NONCE_BYTES);
        const box = yield* aead.encrypt(
          yield* key,
          new TextEncoder().encode((yield* encode(value)) as string),
          { nonce, aad: new TextEncoder().encode(owner) },
        );
        return new Uint8Array(Buffer.concat([nonce, box]));
      }),
      open: Effect.fnUntraced(function* (owner: string, sealed: Uint8Array) {
        const plain = yield* aead.decrypt(yield* key, sealed.slice(NONCE_BYTES), {
          nonce: sealed.slice(0, NONCE_BYTES),
          aad: new TextEncoder().encode(owner),
        });
        return (yield* decode(new TextDecoder().decode(plain))) as S["Type"];
      }),
    };
  };
  const itemBox = sealer(VaultSecrets);
  const mailboxBox = sealer(MailboxAccess);

  const announced = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tap(() => PubSub.publish(ticks, undefined)),
      Effect.uninterruptible,
      writing.withPermit,
    );
  const reading = failingWith("Could not read the vault.");

  const items = Effect.fnUntraced(function* () {
    const rows = yield* sql`SELECT details_json AS "item" FROM bot_vault_items`.pipe(
      Effect.flatMap(decodeItems),
      reading,
    );
    return rows
      .map(({ item }) => item)
      .toSorted((left, right) => left.name.localeCompare(right.name));
  });
  const mailboxes = () =>
    sql`
      SELECT mailbox_id AS "id", kind, address, problem FROM bot_vault_mailboxes ORDER BY created_at
    `.pipe(Effect.flatMap(decodeMailboxes), reading);
  const list: BotVault["Service"]["list"] = Effect.fn("BotVault.list")(function* () {
    return { items: yield* items(), mailboxes: yield* mailboxes() };
  });
  const subscribe: BotVault["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.map(PubSub.subscribe(ticks), (subscription) =>
        Stream.concat(Stream.succeed(undefined), Stream.fromSubscription(subscription)),
      ),
    ).pipe(Stream.mapEffect(list));

  const find = Effect.fnUntraced(function* (id: VaultItemId) {
    const [row] = yield* sql`
      SELECT details_json AS "item" FROM bot_vault_items WHERE item_id = ${id}
    `.pipe(Effect.flatMap(decodeItems), reading);
    return row?.item ?? null;
  });
  const findFor: BotVault["Service"]["findFor"] = Effect.fn("BotVault.findFor")(
    function* (botId, id) {
      const item = yield* find(id);
      return item !== null && mayUse(item, botId) ? item : null;
    },
  );
  const open: BotVault["Service"]["open"] = Effect.fn("BotVault.open")(function* (id) {
    const [row] = yield* sql<{ readonly sealed: Uint8Array }>`
      SELECT sealed FROM bot_vault_items WHERE item_id = ${id}
    `;
    if (row === undefined) return yield* notFound;
    return yield* itemBox.open(id, row.sealed);
  }, failingWith("This saved item could not be opened. Save its password or number again."));

  const write = Effect.fnUntraced(function* (item: VaultItem, secrets: VaultSecrets) {
    const details = yield* encodeItem(item);
    const sealed = yield* itemBox.seal(item.id, secrets);
    yield* sql`
      INSERT INTO bot_vault_items (item_id, details_json, sealed)
      VALUES (${item.id}, ${details}, ${sealed})
      ON CONFLICT (item_id) DO UPDATE SET
        details_json = excluded.details_json, sealed = excluded.sealed
    `;
  });

  const save: BotVault["Service"]["save"] = Effect.fn("BotVault.save")(
    function* (input) {
      const previous = input.id === undefined ? null : yield* find(input.id);
      if (input.id !== undefined && previous?.kind !== input.kind) return yield* notFound;
      if (previous === null && (yield* items()).length >= VAULT_ITEMS_MAX) {
        return yield* vaultFull;
      }
      const secrets = yield* nextSecrets(
        input,
        previous === null ? null : yield* open(previous.id),
      );
      const codeSenders = yield* sitesOf(input.codeSenders);
      const savedAt = yield* now;
      const stamps = {
        id: previous?.id ?? VaultItemId.make(`vault:${yield* random.uuidV4()}`),
        createdAt: previous?.createdAt ?? savedAt,
        updatedAt: savedAt,
        lastUsedAt: previous?.lastUsedAt ?? null,
      };
      const shared = {
        ...stamps,
        name: input.name,
        botIds: input.botIds,
        useEmailCode: input.useEmailCode,
        scanInbox: input.scanInbox,
        codeSenders,
      };
      let item: VaultItem;
      if (input.kind === "login") {
        const sites = yield* sitesOf(input.sites);
        if (sites.length === 0) return yield* invalid("Add the website this login is for.");
        item = {
          ...shared,
          kind: "login",
          sites,
          username: input.username,
          askFirst: input.askFirst,
        };
      } else {
        const { number, securityCode } = secrets as Extract<VaultSecrets, { kind: "card" }>;
        item = {
          ...shared,
          kind: "card",
          cardholder: input.cardholder,
          expiryMonth: input.expiryMonth,
          expiryYear: input.expiryYear,
          postcode: input.postcode,
          brand: cardBrand(number),
          last4: number.slice(-4),
          hasSecurityCode: securityCode !== null,
        };
      }
      yield* write(item, secrets);
      return item;
    },
    failingWith("Could not save this to the vault."),
    announced,
  );

  const importLogins: BotVault["Service"]["importLogins"] = Effect.fn("BotVault.importLogins")(
    function* ({ logins, ...rules }) {
      const saved = yield* items();
      const savedAt = yield* now;
      const skipped: Array<string> = [];
      let updated = 0;
      let added = 0;
      for (const { name, site: address, username, password } of logins) {
        const site = vaultSite(address);
        if (site === null) {
          skipped.push(name);
          continue;
        }
        const index = saved.findIndex((item) => isLoginFor(item, site, username));
        const existing = saved[index];
        const item: VaultItem =
          existing === undefined
            ? {
                ...rules,
                kind: "login",
                id: VaultItemId.make(`vault:${yield* random.uuidV4()}`),
                name,
                sites: [site],
                username,
                codeSenders: [],
                createdAt: savedAt,
                updatedAt: savedAt,
                lastUsedAt: null,
              }
            : { ...existing, updatedAt: savedAt };
        if (existing === undefined) {
          if (saved.length >= VAULT_ITEMS_MAX) return yield* vaultFull;
          saved.push(item);
          added += 1;
        } else {
          saved[index] = item;
          updated += 1;
        }
        yield* write(item, { kind: "login", password: Redacted.value(password) });
      }
      return { added, updated, skipped };
    },
    sql.withTransaction,
    failingWith("Could not import these logins. Nothing was saved."),
    announced,
  );

  const remove: BotVault["Service"]["delete"] = Effect.fn("BotVault.delete")(
    function* ({ id }) {
      yield* sql`DELETE FROM bot_vault_items WHERE item_id = ${id}`;
      return { ok: true } as const;
    },
    failingWith("Could not delete this from the vault."),
    announced,
  );

  const markUsed: BotVault["Service"]["markUsed"] = Effect.fn("BotVault.markUsed")(
    function* (id) {
      const item = yield* find(id);
      if (item === null) return;
      const details = yield* encodeItem({ ...item, lastUsedAt: yield* now });
      yield* sql`UPDATE bot_vault_items SET details_json = ${details} WHERE item_id = ${id}`;
    },
    failingWith("Could not note when this was used."),
    announced,
  );

  const saveMailbox: BotVault["Service"]["saveMailbox"] = Effect.fn("BotVault.saveMailbox")(
    function* (address, access) {
      const existing = yield* mailboxes();
      const same = existing.find(
        (mailbox) => mailbox.address.toLowerCase() === address.toLowerCase(),
      );
      if (same === undefined && existing.length >= MAILBOXES_MAX) {
        return yield* new BotsError({
          code: "limit",
          message: `You can connect up to ${MAILBOXES_MAX} mailboxes. Remove one first.`,
        });
      }
      const mailbox: VaultMailbox = {
        id: same?.id ?? VaultMailboxId.make(`mailbox:${yield* random.uuidV4()}`),
        kind: access.kind,
        address,
        problem: null,
      };
      const sealed = yield* mailboxBox.seal(mailbox.id, access);
      yield* sql`
        INSERT INTO bot_vault_mailboxes (mailbox_id, kind, address, sealed, problem, created_at)
        VALUES (${mailbox.id}, ${mailbox.kind}, ${address}, ${sealed}, NULL, ${yield* now})
        ON CONFLICT (mailbox_id) DO UPDATE SET
          kind = excluded.kind, address = excluded.address, sealed = excluded.sealed, problem = NULL
      `;
      return mailbox;
    },
    failingWith("Could not save the mailbox."),
    announced,
  );
  const deleteMailbox: BotVault["Service"]["deleteMailbox"] = Effect.fn("BotVault.deleteMailbox")(
    function* (id) {
      yield* sql`DELETE FROM bot_vault_mailboxes WHERE mailbox_id = ${id}`;
      return { ok: true } as const;
    },
    failingWith("Could not remove the mailbox."),
    announced,
  );
  const openMailboxes: BotVault["Service"]["openMailboxes"] = Effect.fn("BotVault.openMailboxes")(
    function* () {
      const rows = yield* sql<{ readonly id: VaultMailboxId; readonly sealed: Uint8Array }>`
        SELECT mailbox_id AS "id", sealed FROM bot_vault_mailboxes
      `;
      const known = yield* mailboxes();
      return yield* Effect.forEach(
        rows.flatMap(({ id, sealed }) => {
          const mailbox = known.find((entry) => entry.id === id);
          return mailbox === undefined ? [] : [{ mailbox, sealed }];
        }),
        ({ mailbox, sealed }) =>
          Effect.map(mailboxBox.open(mailbox.id, sealed), (access) => ({ mailbox, access })),
      );
    },
    failingWith("A connected mailbox could not be opened. Remove it and connect it again."),
  );
  const updateMailbox: BotVault["Service"]["updateMailbox"] = Effect.fn("BotVault.updateMailbox")(
    function* (id, { access, problem }) {
      if (access !== undefined) {
        const sealed = yield* mailboxBox.seal(id, access);
        yield* sql`UPDATE bot_vault_mailboxes SET sealed = ${sealed} WHERE mailbox_id = ${id}`;
      }
      yield* sql`UPDATE bot_vault_mailboxes SET problem = ${problem} WHERE mailbox_id = ${id}`;
    },
    failingWith("Could not update the mailbox."),
    announced,
  );

  return BotVault.of({
    list,
    subscribe,
    save,
    importLogins,
    delete: remove,
    findFor,
    open,
    markUsed,
    saveMailbox,
    deleteMailbox,
    openMailboxes,
    updateMailbox,
  });
});

export const layer = Layer.effect(BotVault, make).pipe(Layer.provideMerge(BotDatabase.layer));
