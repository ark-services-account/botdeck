import { AuthSessionId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as PairingGrantStore from "../PairingGrantStore.ts";
import * as ServerSecretStore from "../ServerSecretStore.ts";
import * as SessionStore from "../SessionStore.ts";

/**
 * Everything this server signs with. Each is made again when it is next needed, but a server that
 * already runs keeps the ones it has loaded until it restarts.
 */
const SIGNING_KEYS = [
  "server-signing-key",
  "mcp-oauth-signing-key",
  "asset-access-signing-key",
  "guest-share-signing-key",
  "web-push-vapid",
];

/**
 * Ends every session and forgets every paired device and unused pairing link. A running server sees
 * it in the database: at once for a request, and within seconds for an open connection.
 */
export const signEveryoneOut = Effect.gen(function* () {
  const grants = yield* PairingGrantStore.PairingGrantStore;
  const sessions = yield* SessionStore.SessionStore;
  // First, so that no device can start a new session behind this.
  yield* grants.revokeConnectDevicesExcept(null);
  return yield* sessions.revokeAllExcept(AuthSessionId.make("nobody"));
}).pipe(Effect.withSpan("ownerLogin.signEveryoneOut"));

export const removeSigningKeys = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  yield* Effect.forEach(SIGNING_KEYS, (name) => secrets.remove(name), { discard: true });
}).pipe(Effect.withSpan("ownerLogin.removeSigningKeys"));
