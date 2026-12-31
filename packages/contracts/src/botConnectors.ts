import * as Schema from "effect/Schema";

import { ForwardCompatibleArray, IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { BotId } from "./bots.ts";

// Accounts in other apps, such as Outlook, that the person signed in to through Composio. Composio
// holds the sign-ins and the server holds the Composio key, so nothing here carries either. See
// "Connectors" in docs/bots/DESIGN.md.

export const ConnectorAccountId = TrimmedNonEmptyString.pipe(Schema.brand("ConnectorAccountId"));
export type ConnectorAccountId = typeof ConnectorAccountId.Type;

/** Composio's own name for an app, such as `outlook`. */
export const ConnectorAppSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(100),
  Schema.isPattern(/^[a-z0-9_-]+$/i),
);
/** Apps whose accounts have a mailbox, which the server may look in for a login code. */
export const CONNECTOR_MAIL_APPS: ReadonlyArray<string> = ["microsoft_365", "outlook", "gmail"];
const connectorAppFields = {
  slug: ConnectorAppSlug,
  name: Schema.String,
  /** An address on Composio's logo host, or null. */
  logo: Schema.NullOr(Schema.String),
};
export const ConnectorApp = Schema.Struct({
  ...connectorAppFields,
  description: Schema.String,
  /** `own-app`: Composio has no app of its own for it, so the person has to register one there. */
  signIn: Schema.Literals(["account", "key", "own-app"]),
});
export type ConnectorApp = typeof ConnectorApp.Type;

const connectorRules = {
  /** Tells accounts of one app apart, such as "Work Outlook". */
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  /** Null for every bot. */
  botIds: Schema.NullOr(Schema.Array(BotId)),
  /** Ask the person before anything that does more than read. */
  askFirst: Schema.Boolean,
};

export const ConnectorAccount = Schema.Struct({
  ...connectorRules,
  id: ConnectorAccountId,
  app: Schema.Struct(connectorAppFields),
  /** The address or username it is signed in as, where the app says. */
  identity: Schema.NullOr(Schema.String),
  /** `waiting`: the sign-in is not finished. `ended`: it has to be signed in again. */
  status: Schema.Literals(["waiting", "active", "ended"]),
  createdAt: IsoDateTime,
  lastUsedAt: Schema.NullOr(IsoDateTime),
});
export type ConnectorAccount = typeof ConnectorAccount.Type;

export const ConnectorsSubscribeInput = Schema.Struct({});
export type ConnectorsSubscribeInput = typeof ConnectorsSubscribeInput.Type;
export const ConnectorsSnapshot = Schema.Struct({
  /** Whether a Composio key is saved. */
  ready: Schema.Boolean,
  /** Why Composio could not be reached, or null. */
  problem: Schema.NullOr(Schema.String),
  accounts: ForwardCompatibleArray(ConnectorAccount),
});
export type ConnectorsSnapshot = typeof ConnectorsSnapshot.Type;

/** Null forgets the key. The accounts stay, for when one is saved again. */
export const ConnectorsKeyInput = Schema.Struct({
  apiKey: Schema.NullOr(
    Schema.RedactedFromValue(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
  ),
});
export type ConnectorsKeyInput = typeof ConnectorsKeyInput.Type;

export const ConnectorAppsInput = Schema.Struct({
  /** Empty for the ones people use most. */
  search: Schema.String.check(Schema.isMaxLength(100)),
});
export type ConnectorAppsInput = typeof ConnectorAppsInput.Type;
export const ConnectorApps = Schema.Struct({ apps: ForwardCompatibleArray(ConnectorApp) });
export type ConnectorApps = typeof ConnectorApps.Type;

export const ConnectorAddInput = Schema.Struct({ ...connectorRules, app: ConnectorAppSlug });
export type ConnectorAddInput = typeof ConnectorAddInput.Type;
export const ConnectorAccountIdInput = Schema.Struct({ id: ConnectorAccountId });
export type ConnectorAccountIdInput = typeof ConnectorAccountIdInput.Type;
/** Where the person signs in. The account turns `active` by itself once they have. */
export const ConnectorSignIn = Schema.Struct({ id: ConnectorAccountId, url: Schema.String });
export type ConnectorSignIn = typeof ConnectorSignIn.Type;
export const ConnectorUpdateInput = Schema.Struct({ ...connectorRules, id: ConnectorAccountId });
export type ConnectorUpdateInput = typeof ConnectorUpdateInput.Type;
