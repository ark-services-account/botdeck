import { AuthOrchestrationReadScope } from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { isSameOriginRequest } from "../auth/ownerLogin/ownerLoginHttp.ts";
import * as HostUpdatePush from "./HostUpdatePush.ts";
import * as ThreadPush from "./ThreadPush.ts";
import * as WebPush from "./WebPush.ts";

const MAX_BODY_BYTES = 8 * 1024;
const NO_STORE = { "cache-control": "no-store" };

const Endpoint = Schema.Struct({ endpoint: Schema.String });
const Subscription = Schema.Struct({
  endpoint: Schema.String,
  keys: Schema.Struct({ p256dh: Schema.String, auth: Schema.String }),
});

class PushRequestRefused extends Schema.TaggedError<PushRequestRefused>()("PushRequestRefused", {
  status: Schema.Number,
  message: Schema.String,
}) {}

const isRefused = Schema.is(PushRequestRefused);
const refuse = (status: number, message: string) => new PushRequestRefused({ status, message });

/** The signed-in session behind a request from our own page. */
const authenticate = Effect.fn("push.authenticate")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (!isSameOriginRequest(request)) {
    return yield* refuse(403, "This request did not come from the app.");
  }
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth
    .authenticateHttpRequest(request)
    .pipe(Effect.mapError(() => refuse(401, "Sign in first.")));
  if (!session.scopes.includes(AuthOrchestrationReadScope)) {
    return yield* refuse(403, "This session cannot read threads.");
  }
  return session;
});

const readBody = <A>(schema: Schema.Decoder<A>) =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => request.json).pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY_BYTES)),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(() => refuse(400, "That request could not be read.")),
  );

const respond = <E, R>(handle: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  handle.pipe(
    Effect.catch((error) =>
      isRefused(error)
        ? HttpServerResponse.json(
            { message: error.message },
            { status: error.status, headers: NO_STORE },
          )
        : Effect.logError("Push request failed", { cause: error }).pipe(
            Effect.andThen(
              HttpServerResponse.json(
                { message: "Push notifications failed on the server. Its log says why." },
                { status: 500, headers: NO_STORE },
              ),
            ),
          ),
    ),
  );

const done = HttpServerResponse.empty({ status: 204, headers: NO_STORE });

const layerRoutes = HttpRouter.use(
  Effect.fn("push.addRoutes")(function* (router) {
    const push = yield* WebPush.WebPush;
    yield* router.add(
      "POST",
      "/api/push/key",
      respond(
        Effect.gen(function* () {
          yield* authenticate();
          const publicKey = yield* push.publicKey;
          return yield* HttpServerResponse.json({ publicKey }, { headers: NO_STORE });
        }),
      ),
    );
    yield* router.add(
      "POST",
      "/api/push/subscribe",
      respond(
        Effect.gen(function* () {
          const session = yield* authenticate();
          const { endpoint, keys } = yield* readBody(Subscription);
          yield* push.subscribe(session.sessionId, { endpoint, ...keys }).pipe(
            Effect.catchTags({
              PushSubscriptionRefused: (error) => refuse(400, error.message),
            }),
          );
          return done;
        }),
      ),
    );
    yield* router.add(
      "POST",
      "/api/push/unsubscribe",
      respond(
        Effect.gen(function* () {
          const session = yield* authenticate();
          const { endpoint } = yield* readBody(Endpoint);
          yield* push.unsubscribe(session.sessionId, endpoint);
          return done;
        }),
      ),
    );
    yield* router.add(
      "POST",
      "/api/push/test",
      respond(
        Effect.gen(function* () {
          const session = yield* authenticate();
          const { endpoint } = yield* readBody(Endpoint);
          const delivery = yield* push.test(session.sessionId, endpoint);
          return yield* HttpServerResponse.json({ delivery }, { headers: NO_STORE });
        }),
      ),
    );
  }),
);

/** The routes and the watcher on one `WebPush`. */
export const layer = Layer.mergeAll(layerRoutes, ThreadPush.layer, HostUpdatePush.layer).pipe(
  Layer.provide(WebPush.layer),
);
