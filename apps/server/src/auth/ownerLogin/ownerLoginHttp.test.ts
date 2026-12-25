import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthStandardClientScopes } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "../EnvironmentAuth.ts";
import * as ServerSecretStore from "../ServerSecretStore.ts";
import * as SessionStore from "../SessionStore.ts";
import * as OwnerLogin from "./OwnerLogin.ts";
import * as OwnerLoginHttp from "./ownerLoginHttp.ts";
import { totpAt, totpStep } from "./totp.ts";

const PASSWORD = "correct horse battery";
const ORIGIN = "https://bots.example";
/** What a TLS proxy on this machine sends on. */
const PROXY = { host: "bots.example", "x-forwarded-proto": "https" };

const layerAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "owner-login-http-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const post = (path: string, body: unknown, headers: Readonly<Record<string, string>> = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...PROXY, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const describeResponse = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers].toSorted(),
  body: await response.text(),
});

const start = Effect.gen(function* () {
  const services = yield* Effect.context<
    | EnvironmentAuth.EnvironmentAuth
    | SessionStore.SessionStore
    | ServerSecretStore.ServerSecretStore
    | FileSystem.FileSystem
  >();
  const { handler } = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        OwnerLoginHttp.layer.pipe(Layer.provide(Layer.succeedContext(services))),
        { disableLogger: true },
      ),
    ),
    (web) => Effect.promise(() => web.dispose()),
  );
  const send = (request: Request) =>
    Effect.promise(async () => describeResponse(await handler(request, services)));
  return { send };
});

const enrol = Effect.gen(function* () {
  const draft = yield* OwnerLogin.draftEnrolment(PASSWORD, { N: 16, r: 8, p: 1 });
  yield* OwnerLogin.saveEnrolment(draft);
  const code = totpAt(draft.totpSecret, totpStep(yield* Clock.currentTimeMillis));
  return { draft, code };
});

it.live("answers like an unknown route while it is off", () =>
  Effect.gen(function* () {
    const { send } = yield* start;
    const body = { password: PASSWORD, code: "123456" };
    const unknown = yield* send(post("/api/auth/no-such-route", body));
    expect(unknown.status).toBe(404);
    for (const path of [
      OwnerLoginHttp.OWNER_LOGIN_PATH,
      OwnerLoginHttp.OWNER_LOGIN_STATUS_PATH,
      OwnerLoginHttp.OWNER_SIGN_OUT_PATH,
    ]) {
      expect(yield* send(post(path, body))).toEqual(unknown);
      expect(yield* send(post(path, body, { origin: "https://evil.example" }))).toEqual(unknown);
    }
  }).pipe(Effect.scoped, Effect.provide(layerAuth)),
);

it.live("gives every failure the same answer and no cookie", () =>
  Effect.gen(function* () {
    const { send } = yield* start;
    const { code } = yield* enrol;
    const path = OwnerLoginHttp.OWNER_LOGIN_PATH;
    const good = { password: PASSWORD, code };
    const answers = [
      yield* send(post(path, good, { origin: "https://evil.example" })),
      yield* send(post(path, good, { origin: "null" })),
      yield* send(post(path, good, { "sec-fetch-site": "cross-site" })),
      yield* send(post(path, good, { "sec-fetch-site": "same-site" })),
      yield* send(post(path, good, { "content-type": "text/plain" })),
      yield* send(
        new Request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", ...PROXY },
          body: JSON.stringify(good),
        }),
      ),
      yield* send(post(path, "{not json")),
      yield* send(post(path, { ...good, password: "x".repeat(20_000) })),
      yield* send(post(path, { password: "wrong horse battery", code })),
      yield* send(post(path, { password: PASSWORD, code: "no" })),
    ];
    expect(answers[0]?.status).toBe(401);
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0]?.headers.map(([name]) => name)).not.toContain("set-cookie");
    // None of the refusals above spent the code.
    expect((yield* send(post(path, good))).status).toBe(204);
    expect(yield* send(post(path, good))).toEqual(answers[0]);
  }).pipe(Effect.scoped, Effect.provide(layerAuth)),
);

it.live("starts an ordinary browser session with the scopes pairing gives", () =>
  Effect.gen(function* () {
    const { send } = yield* start;
    const { code } = yield* enrol;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;
    const answer = yield* send(post(OwnerLoginHttp.OWNER_LOGIN_PATH, { password: PASSWORD, code }));
    expect(answer).toMatchObject({ status: 204, body: "" });
    const cookies = answer.headers.filter(([name]) => name === "set-cookie").map(([, v]) => v);
    const cookie = cookies.find((value) => value.startsWith(`${sessions.cookieName}=`)) ?? "";
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const token = decodeURIComponent(cookie.split(";", 1)[0]!.split("=")[1]!);
    const session = yield* sessions.verify(token);
    expect(session.scopes).toEqual(AuthStandardClientScopes);

    const pairing = yield* auth.createPairingLink({ scopes: AuthStandardClientScopes });
    expect(session.scopes).toEqual(pairing.scopes);
    // The one-time link behind the session is spent, so nothing is left to reuse.
    expect((yield* auth.listPairingLinks()).map((link) => link.id)).toEqual([pairing.id]);
    expect(yield* sessions.listActive()).toHaveLength(1);

    // The browser is known from now on, by a cookie that opens nothing.
    const device =
      cookies.find((value) => value.startsWith(`${sessions.cookieName}_device=`)) ?? "";
    expect(device).toMatch(/HttpOnly/i);
    const deviceToken = decodeURIComponent(device.split(";", 1)[0]!.split("=")[1]!);
    expect((yield* Effect.exit(sessions.verify(deviceToken)))._tag).toBe("Failure");

    const signOut = (origin: string) =>
      send(
        post(OwnerLoginHttp.OWNER_SIGN_OUT_PATH, "", { cookie: cookie.split(";", 1)[0]!, origin }),
      );
    expect((yield* signOut("https://evil.example")).status).toBe(401);
    expect(yield* sessions.listActive()).toHaveLength(1);
    expect((yield* signOut(ORIGIN)).status).toBe(204);
    expect(yield* sessions.listActive()).toHaveLength(0);
  }).pipe(Effect.scoped, Effect.provide(layerAuth)),
);
