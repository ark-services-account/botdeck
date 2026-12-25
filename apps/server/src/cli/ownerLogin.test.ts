// oxlint-disable effecttsgo/node-builtin-import -- CLI integration exercises the real state folder.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthStandardClientScopes } from "@t3tools/contracts";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as TestConsole from "effect/testing/TestConsole";
import { FetchHttpClient } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as OwnerLogin from "../auth/ownerLogin/OwnerLogin.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { runCliWith } from "../binCli.ts";
import * as ServerConfig from "../config.ts";
import { resolveCliAuthConfig } from "./config.ts";

const PASSWORD = "correct horse battery";
const layerPlatform = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
);

/** What the command printed. */
const runCli = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* runCliWith(["owner-login", ...args], { version: "0.0.0" });
    return (yield* TestConsole.logLines).join("\n");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        layerPlatform,
        TestConsole.layer,
        Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode(`${PASSWORD}\n`)) }),
      ),
    ),
  );

/** Stands in for a running server: its own connection to the same database, and a live socket. */
const withServer = <A, E, R>(
  use: (server: {
    readonly home: string;
    readonly token: string;
    readonly socket: Fiber.Fiber<void, SessionStore.SessionCredentialVerificationError>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "owner-login-cli-"))),
    (home) =>
      Effect.gen(function* () {
        const config = yield* resolveCliAuthConfig(
          { baseDir: Option.some(home), devUrl: Option.none() },
          Option.none(),
          { quietLogs: true },
        );
        return yield* Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          yield* auth.createPairingLink({ scopes: AuthStandardClientScopes });
          const { sessionId, token } = yield* auth.issueSession();
          const socket = yield* sessions
            .awaitInvalidation(sessionId)
            .pipe(Effect.forkScoped({ startImmediately: true }));
          return yield* use({ home, token, socket });
        }).pipe(
          Effect.scoped,
          Effect.provide(
            EnvironmentAuth.layerRuntime.pipe(Layer.provideMerge(ServerConfig.layer(config))),
          ),
        );
      }).pipe(Effect.provide(layerPlatform)),
    (home) => Effect.sync(() => NodeFS.rmSync(home, { recursive: true, force: true })),
  );

const access = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  return {
    sessions: (yield* auth.listSessions()).length,
    links: (yield* auth.listPairingLinks()).length,
  };
});

it.live("signs everyone out when the owner login is set, open connections included", () =>
  withServer(({ home, token, socket }) =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const printed = yield* runCli(["set", "--base-dir", home]);
      expect(printed).toContain("Signed out everything that was signed in: 1 session");
      expect(yield* access).toEqual({ sessions: 0, links: 0 });
      expect((yield* Effect.exit(sessions.verify(token)))._tag).toBe("Failure");
      // Nothing told this process, which reads the database again by itself.
      yield* Fiber.join(socket).pipe(Effect.timeout("7 seconds"));
      expect((yield* OwnerLogin.status)?.recoveryCodesLeft).toBe(10);
    }),
  ),
);

it.live("keeps everyone signed in when asked to", () =>
  withServer(({ home, token }) =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      expect(yield* runCli(["set", "--keep-sessions", "--base-dir", home])).toContain(
        "stay signed in, as you asked",
      );
      expect(yield* runCli(["disable", "--keep-sessions", "--base-dir", home])).toContain(
        "Owner login is off.",
      );
      expect(yield* access).toEqual({ sessions: 1, links: 1 });
      expect((yield* sessions.verify(token)).scopes).toEqual(AuthStandardClientScopes);
    }),
  ),
);

it.live("signs everyone out when the owner login is turned off, and says how to get back in", () =>
  withServer(({ home }) =>
    Effect.gen(function* () {
      yield* OwnerLogin.saveEnrolment(
        yield* OwnerLogin.draftEnrolment(PASSWORD, { N: 16, r: 8, p: 1 }),
      );
      const printed = yield* runCli(["disable", "--base-dir", home]);
      expect(printed).toContain("Signed out everything that was signed in: 1 session");
      expect(printed).toContain("auth pairing create");
      expect(yield* access).toEqual({ sessions: 0, links: 0 });
      expect(yield* OwnerLogin.status).toBeNull();
      expect(yield* runCli(["disable", "--base-dir", home])).toContain("already off");
    }),
  ),
);

it.live("deletes every signing key after a break-in and lists what is left to do", () =>
  withServer(({ home }) =>
    Effect.gen(function* () {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const keys = [
        "server-signing-key",
        "mcp-oauth-signing-key",
        "asset-access-signing-key",
        "guest-share-signing-key",
        "web-push-vapid",
      ];
      yield* Effect.forEach(keys, (key) => secrets.set(key, new Uint8Array(32)));
      NodeFS.writeFileSync(
        settingsPath,
        '{"providerInstances":{"claude_work":{"driver":"claudeAgent","enabled":true}}}',
      );
      const printed = yield* runCli(["rotate-keys", "--base-dir", home]);
      expect(printed).toContain("1. Restart the server.");
      expect(printed).toContain("claude_work (claudeAgent)");
      expect(yield* access).toEqual({ sessions: 0, links: 0 });
      for (const key of keys) expect(Option.isNone(yield* secrets.get(key)), key).toBe(true);
    }),
  ),
);
