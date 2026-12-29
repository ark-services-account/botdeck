import * as Schema from "effect/Schema";

import { ForwardCompatibleArray, IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { BotId } from "./bots.ts";

// Logins and bank cards the bots may use in the browser. The server types them into the page, so
// nothing here that goes to a client or a bot ever carries a password or a card number. See
// "The vault" in docs/bots/DESIGN.md.

export const VaultItemId = TrimmedNonEmptyString.pipe(Schema.brand("VaultItemId"));
export type VaultItemId = typeof VaultItemId.Type;
export const VaultMailboxId = TrimmedNonEmptyString.pipe(Schema.brand("VaultMailboxId"));
export type VaultMailboxId = typeof VaultMailboxId.Type;

const VAULT_SITES_MAX = 10;
const VaultLine = Schema.String.check(Schema.isMaxLength(200));
const VaultName = TrimmedNonEmptyString.check(Schema.isMaxLength(80));
/** A host such as `linkedin.com`. It stands for itself and every host below it. */
const VaultSites = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(300))).check(
  Schema.isMaxLength(VAULT_SITES_MAX),
);

const vaultRules = {
  name: VaultName,
  /** Null for every bot. */
  botIds: Schema.NullOr(Schema.Array(BotId)),
  /** Choose email when a site asks how to confirm a sign-in or a payment. */
  useEmailCode: Schema.Boolean,
  /** Let the server find such a code in the connected mailboxes. */
  scanInbox: Schema.Boolean,
  /** Hosts the codes are sent from, besides the login's own sites. */
  codeSenders: VaultSites,
};
const vaultStamps = {
  id: VaultItemId,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  lastUsedAt: Schema.NullOr(IsoDateTime),
};

const vaultLoginFields = {
  ...vaultRules,
  kind: Schema.Literal("login"),
  sites: VaultSites,
  username: VaultLine,
  /** Ask the person before each sign-in. */
  askFirst: Schema.Boolean,
};
const vaultCardFields = {
  ...vaultRules,
  kind: Schema.Literal("card"),
  cardholder: VaultLine,
  expiryMonth: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
  expiryYear: Schema.Int.check(Schema.isBetween({ minimum: 2000, maximum: 2099 })),
  postcode: Schema.String.check(Schema.isMaxLength(20)),
};

export const VaultLogin = Schema.Struct({ ...vaultLoginFields, ...vaultStamps });
export type VaultLogin = typeof VaultLogin.Type;
export const VaultCard = Schema.Struct({
  ...vaultCardFields,
  ...vaultStamps,
  brand: Schema.String,
  last4: Schema.String,
  hasSecurityCode: Schema.Boolean,
});
export type VaultCard = typeof VaultCard.Type;
export const VaultItem = Schema.Union([VaultLogin, VaultCard]);
export type VaultItem = typeof VaultItem.Type;

/** Redacted, so a value cannot reach a log or a trace by accident. */
const secret = (maximum: number) =>
  Schema.RedactedFromValue(Schema.NonEmptyString.check(Schema.isMaxLength(maximum)));

/** Without an `id` this adds an item. A secret left out of a change stays as it is. */
export const VaultSaveInput = Schema.Union([
  Schema.Struct({
    ...vaultLoginFields,
    id: Schema.optionalKey(VaultItemId),
    password: Schema.optionalKey(secret(1_000)),
  }),
  Schema.Struct({
    ...vaultCardFields,
    id: Schema.optionalKey(VaultItemId),
    number: Schema.optionalKey(secret(40)),
    /** Null removes the saved one. */
    securityCode: Schema.optionalKey(Schema.NullOr(secret(4))),
  }),
]);
export type VaultSaveInput = typeof VaultSaveInput.Type;
export const VaultDeleteInput = Schema.Struct({ id: VaultItemId });
export type VaultDeleteInput = typeof VaultDeleteInput.Type;

export const VaultMailbox = Schema.Struct({
  id: VaultMailboxId,
  kind: Schema.Literals(["imap", "microsoft"]),
  address: Schema.String,
  /** Why the last read failed, or null. */
  problem: Schema.NullOr(Schema.String),
});
export type VaultMailbox = typeof VaultMailbox.Type;

export const VaultMailboxConnectInput = Schema.Struct({
  address: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  host: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  password: secret(1_000),
});
export type VaultMailboxConnectInput = typeof VaultMailboxConnectInput.Type;
/** An app registration in Microsoft Entra that may read the person's own mail. */
export const VaultMicrosoftStartInput = Schema.Struct({
  clientId: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  tenant: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
});
export type VaultMicrosoftStartInput = typeof VaultMicrosoftStartInput.Type;
export const VaultMicrosoftStartResult = Schema.Struct({ url: Schema.String });
export type VaultMicrosoftStartResult = typeof VaultMicrosoftStartResult.Type;
/** The address the browser ended on, which the person pastes back. */
export const VaultMicrosoftFinishInput = Schema.Struct({ callbackUrl: secret(8_000) });
export type VaultMicrosoftFinishInput = typeof VaultMicrosoftFinishInput.Type;
export const VaultMailboxIdInput = Schema.Struct({ id: VaultMailboxId });
export type VaultMailboxIdInput = typeof VaultMailboxIdInput.Type;

export const VaultSubscribeInput = Schema.Struct({});
export type VaultSubscribeInput = typeof VaultSubscribeInput.Type;
export const VaultSnapshot = Schema.Struct({
  items: ForwardCompatibleArray(VaultItem),
  mailboxes: ForwardCompatibleArray(VaultMailbox),
});
export type VaultSnapshot = typeof VaultSnapshot.Type;
