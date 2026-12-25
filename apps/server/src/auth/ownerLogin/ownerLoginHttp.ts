import { AuthStandardClientScopes } from "@t3tools/contracts";
import { BRAND } from "@t3tools/shared/branding";
import * as ByteSize from "effect/ByteSize";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpServerError from "effect/http/HttpServerError";

import { requestUrl } from "../../requestUrl.ts";
import * as EnvironmentAuth from "../EnvironmentAuth.ts";
import { appendSessionCookie } from "../http.ts";
import * as SessionStore from "../SessionStore.ts";
import { deriveAuthClientMetadata } from "../utils.ts";
import { throttleSource } from "./loginThrottle.ts";
import * as OwnerLogin from "./OwnerLogin.ts";
import {
  loginAddress,
  TRUSTED_GATEWAY_ENV,
  trustedGateway,
  type TrustedGateway,
} from "./trustedGateway.ts";

export const OWNER_LOGIN_PATH = "/api/auth/owner-login";
export const OWNER_LOGIN_STATUS_PATH = "/api/auth/owner-login/status";
export const OWNER_SIGN_OUT_PATH = "/api/auth/owner-login/sign-out";

const MAX_BODY_BYTES = 8 * 1024;
/** As long as browsers keep any cookie. */
const DEVICE_COOKIE_DAYS = 400;
const NO_STORE = { "cache-control": "no-store" };

const LoginRequest = Schema.Struct({ password: Schema.String, code: Schema.String });
const decodeLogin = Schema.decodeUnknownEffect(LoginRequest);

/** What the router answers for a path it does not know. */
const unknownRoute = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
  Effect.fail(
    new HttpServerError.HttpServerError({
      reason: new HttpServerError.RouteNotFound({ request }),
    }),
  ),
);

/** One answer for a wrong password, a wrong or used code, a wait, a bad body and a foreign origin. */
const refused = HttpServerResponse.json(
  { message: "Sign-in failed. Check your password and code, then wait a moment and try again." },
  { status: 401, headers: NO_STORE },
);

/** Browsers send `Origin` on every POST, so a request without a matching one is not our page. */
export function isSameOriginRequest(request: HttpServerRequest.HttpServerRequest): boolean {
  const { origin } = request.headers;
  const site = request.headers["sec-fetch-site"];
  if (origin === undefined || (site !== undefined && site !== "same-origin")) return false;
  return Option.exists(requestUrl(request), (url) => url.origin === origin);
}

const readBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (
    request.headers["content-type"]?.split(";", 1)[0]?.trim() !== "application/json" ||
    Number(request.headers["content-length"] ?? "0") > MAX_BODY_BYTES
  ) {
    return Option.none();
  }
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY_BYTES)),
    Effect.flatMap(decodeLogin),
    Effect.option,
  );
});

type OwnerLoginService = OwnerLogin.OwnerLogin["Service"];

const handleStatus = Effect.fn("ownerLogin.status")(function* (ownerLogin: OwnerLoginService) {
  return (yield* ownerLogin.enabled)
    ? yield* HttpServerResponse.json({ enabled: true }, { headers: NO_STORE })
    : yield* unknownRoute;
});

const REFUSALS_LOGGED_EVERY_MS = 30_000;

/** A flood of guesses must not fill the disk with a line for each. */
const makeRefusalLog = Effect.sync(() => {
  let since = Number.NEGATIVE_INFINITY;
  let unlogged = 0;
  return Effect.fn("ownerLogin.logRefusal")(function* (source: string) {
    const now = yield* Clock.currentTimeMillis;
    unlogged += 1;
    if (now - since < REFUSALS_LOGGED_EVERY_MS) return;
    const refusedSinceLastLine = unlogged;
    since = now;
    unlogged = 0;
    yield* Effect.logWarning("Owner login refused", { source, refusedSinceLastLine });
  });
});

const handleLogin = Effect.fn("ownerLogin.login")(
  function* (
    ownerLogin: OwnerLoginService,
    trusted: TrustedGateway | null,
    warnShared: Effect.Effect<void>,
    logRefusal: (source: string) => Effect.Effect<void>,
  ) {
    if (!(yield* ownerLogin.enabled)) return yield* unknownRoute;
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!isSameOriginRequest(request)) return yield* refused;
    const body = yield* readBody;
    if (Option.isNone(body)) return yield* refused;

    const { address, shared } = loginAddress(request, trusted);
    if (shared) yield* warnShared;
    const sessions = yield* SessionStore.SessionStore;
    const deviceCookie = `${sessions.cookieName}_device`;
    const deviceToken = yield* ownerLogin.authenticate({
      ...body.value,
      source: shared ? null : throttleSource(address),
      deviceToken: request.cookies[deviceCookie] ?? null,
    });
    if (deviceToken === null) {
      yield* logRefusal(address ?? "unknown");
      return yield* refused;
    }

    // A pairing link spent at once: the session, its scopes, its listing and the administrator's
    // policy on remote clients are the ones every paired browser gets.
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const link = yield* auth.createPairingLink({
      scopes: AuthStandardClientScopes,
      subject: "one-time-token",
      ttl: Duration.minutes(1),
      label: `${BRAND.name} owner login`,
    });
    const previous = EnvironmentAuth.selectRequestCredential(
      request,
      sessions.cookieName,
      sessions.legacyCookieName,
    );
    const session = yield* auth.createBrowserSession(
      link.credential,
      {
        ...deriveAuthClientMetadata({ request }),
        ...(address === undefined ? {} : { ipAddress: address }),
      },
      previous && EnvironmentAuth.isBrowserCookieCredential(previous.source)
        ? previous.token
        : undefined,
    );
    yield* appendSessionCookie(
      request,
      session.cookieName ?? sessions.cookieName,
      session.sessionToken,
      session.response.expiresAt,
    );
    // It opens nothing. It keeps this browser's sign-ins apart from everybody else's guesses.
    yield* appendSessionCookie(
      request,
      deviceCookie,
      deviceToken,
      DateTime.add(yield* DateTime.now, { days: DEVICE_COOKIE_DAYS }),
    );
    return HttpServerResponse.empty({ status: 204, headers: NO_STORE });
  },
  Effect.catchIf(
    (error) => !HttpServerError.isHttpServerError(error),
    (cause) =>
      Effect.logError("Owner login could not start a session", { cause }).pipe(
        Effect.andThen(refused),
      ),
  ),
);

/** Ends the session of the browser that asks, however it was paired. */
const handleSignOut = Effect.fn("ownerLogin.signOut")(
  function* (ownerLogin: OwnerLoginService) {
    if (!(yield* ownerLogin.enabled)) return yield* unknownRoute;
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!isSameOriginRequest(request)) return yield* refused;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;
    const { sessionId } = yield* auth.authenticateHttpRequest(request);
    yield* sessions.revoke(sessionId);
    yield* appendSessionCookie(request, sessions.cookieName, "", DateTime.makeUnsafe(0));
    return HttpServerResponse.empty({ status: 204, headers: NO_STORE });
  },
  Effect.catchIf(
    (error) => !HttpServerError.isHttpServerError(error),
    (cause) =>
      Effect.logWarning("Owner sign-out failed", { cause }).pipe(
        Effect.as(HttpServerResponse.empty({ status: 401, headers: NO_STORE })),
      ),
  ),
);

export const layer = HttpRouter.use(
  Effect.fn("ownerLogin.addRoutes")(function* (router) {
    const ownerLogin = yield* OwnerLogin.OwnerLogin;
    const trusted = yield* trustedGateway;
    const warnShared = yield* Effect.cached(
      Effect.logWarning(
        `Every visitor to the owner login seems to come from one address, so a stranger's guesses can keep out a browser that has not signed in before. Set ${TRUSTED_GATEWAY_ENV} to the proxy's address.`,
      ),
    );
    yield* router.add("POST", OWNER_LOGIN_STATUS_PATH, handleStatus(ownerLogin));
    yield* router.add(
      "POST",
      OWNER_LOGIN_PATH,
      handleLogin(ownerLogin, trusted, warnShared, yield* makeRefusalLog),
    );
    yield* router.add("POST", OWNER_SIGN_OUT_PATH, handleSignOut(ownerLogin));
  }),
).pipe(Layer.provide(OwnerLogin.layer));
