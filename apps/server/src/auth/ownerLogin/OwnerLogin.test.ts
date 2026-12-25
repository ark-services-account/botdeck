import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as ServerSecretStore from "../ServerSecretStore.ts";
import { throttleSource } from "./loginThrottle.ts";
import * as OwnerLogin from "./OwnerLogin.ts";
import { totpAt, totpStep } from "./totp.ts";

const PASSWORD = "correct horse battery";
const CHEAP = { N: 16, r: 8, p: 1 };
const HOME = "203.0.113.7";
const STRANGER = "198.51.100.9";

const layerSecrets = ServerSecretStore.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "owner-login-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const enrol = Effect.gen(function* () {
  yield* TestClock.setTime(1_800_000_000_000);
  const draft = yield* OwnerLogin.draftEnrolment(PASSWORD, CHEAP);
  yield* OwnerLogin.saveEnrolment(draft);
  const login = yield* OwnerLogin.make;
  const code = Clock.currentTimeMillis.pipe(
    Effect.map((now) => totpAt(draft.totpSecret, totpStep(now))),
  );
  const tryLogin = (input: { password?: string; code?: string; source?: string | null } = {}) =>
    Effect.gen(function* () {
      return yield* login.authenticate({
        password: input.password ?? PASSWORD,
        code: input.code ?? (yield* code),
        source: input.source === undefined ? HOME : input.source,
      });
    });
  return { draft, login, code, tryLogin };
});

/** Never a live code: the accepted window is three codes wide. */
const wrongCode = (secret: Uint8Array) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      const live = [-1, 0, 1].map((offset) => totpAt(secret, totpStep(now) + offset));
      return ["000000", "111111", "222222", "333333"].find((code) => !live.includes(code))!;
    }),
  );

it.layer(layerSecrets)("OwnerLogin", (it) => {
  it.effect("needs both the password and a live code", () =>
    Effect.gen(function* () {
      const { draft, tryLogin } = yield* enrol;
      expect(yield* tryLogin({ password: "wrong horse battery" })).toBe(false);
      expect(yield* tryLogin({ code: yield* wrongCode(draft.totpSecret) })).toBe(false);
      expect(yield* tryLogin({ code: "" })).toBe(false);
      expect(yield* tryLogin()).toBe(true);
    }),
  );

  it.effect("refuses a code that was already used, also after a restart", () =>
    Effect.gen(function* () {
      const { code, tryLogin } = yield* enrol;
      const used = yield* code;
      expect(yield* tryLogin({ code: used })).toBe(true);
      expect(yield* tryLogin({ code: used })).toBe(false);
      const restarted = yield* OwnerLogin.make;
      expect(yield* restarted.authenticate({ password: PASSWORD, code: used, source: HOME })).toBe(
        false,
      );
      yield* TestClock.adjust("30 seconds");
      expect(yield* tryLogin()).toBe(true);
    }),
  );

  it.effect("lets only one of two simultaneous sign-ins use a code", () =>
    Effect.gen(function* () {
      const { code, tryLogin } = yield* enrol;
      const used = yield* code;
      const results = yield* Effect.all([tryLogin({ code: used }), tryLogin({ code: used })], {
        concurrency: "unbounded",
      });
      expect(results.toSorted()).toEqual([false, true]);
    }),
  );

  it.effect("takes each recovery code once and needs the password with it", () =>
    Effect.gen(function* () {
      const { draft, tryLogin } = yield* enrol;
      const [first = "", second = ""] = draft.recoveryCodes;
      expect(yield* tryLogin({ password: "wrong horse battery", code: first })).toBe(false);
      expect(yield* tryLogin({ code: first.toUpperCase().replaceAll("-", " ") })).toBe(true);
      expect(yield* tryLogin({ code: first })).toBe(false);
      expect(yield* tryLogin({ code: second })).toBe(true);
      expect((yield* OwnerLogin.status)?.recoveryCodesLeft).toBe(8);
    }),
  );

  it.effect("makes a guessing address wait, across a restart, without blocking the owner", () =>
    Effect.gen(function* () {
      const { tryLogin, code } = yield* enrol;
      for (let guess = 0; guess < 5; guess += 1) {
        yield* tryLogin({ password: `guess number ${guess}`, source: STRANGER });
      }
      // The right credentials do not get through either, so the wait hides nothing about them.
      expect(yield* tryLogin({ source: STRANGER })).toBe(false);
      const restarted = yield* OwnerLogin.make;
      expect(
        yield* restarted.authenticate({
          password: PASSWORD,
          code: yield* code,
          source: STRANGER,
        }),
      ).toBe(false);
      expect(yield* tryLogin({ source: HOME })).toBe(true);
      yield* TestClock.adjust("30 seconds");
      expect(yield* tryLogin({ source: STRANGER })).toBe(true);
    }),
  );

  it.effect("slows guesses from many addresses, but never for longer than 30 seconds", () =>
    Effect.gen(function* () {
      const { tryLogin } = yield* enrol;
      for (let guess = 0; guess < 200; guess += 1) {
        yield* tryLogin({ password: "wrong horse battery", source: `198.51.100.${guess}` });
        yield* TestClock.adjust("1 minute");
      }
      yield* tryLogin({ password: "wrong horse battery", source: "192.0.2.1" });
      expect(yield* tryLogin()).toBe(false);
      yield* TestClock.adjust("30 seconds");
      expect(yield* tryLogin()).toBe(true);
    }),
  );

  it.effect("does not let one visitor make another wait long when a proxy hides who is who", () =>
    Effect.gen(function* () {
      const { tryLogin } = yield* enrol;
      for (let guess = 0; guess < 40; guess += 1) {
        yield* tryLogin({ password: "wrong horse battery", source: null });
        yield* TestClock.adjust("30 seconds");
      }
      yield* tryLogin({ password: "wrong horse battery", source: null });
      expect(yield* tryLogin({ source: null })).toBe(false);
      yield* TestClock.adjust("30 seconds");
      expect(yield* tryLogin({ source: null })).toBe(true);
    }),
  );

  it.effect("limits code guessing by someone who has the password from any address", () =>
    Effect.gen(function* () {
      const { draft, tryLogin } = yield* enrol;
      for (let guess = 0; guess < 5; guess += 1) {
        yield* tryLogin({
          code: yield* wrongCode(draft.totpSecret),
          source: `198.51.100.${guess}`,
        });
      }
      expect((yield* OwnerLogin.status)?.wrongCodesWithPassword).toBe(5);
      expect(yield* tryLogin()).toBe(false);
      yield* TestClock.adjust("1 minute");
      expect(yield* tryLogin()).toBe(true);
    }),
  );

  it.effect("refuses everything once it is turned off, and forgets old codes on reset", () =>
    Effect.gen(function* () {
      const { login, tryLogin } = yield* enrol;
      expect(yield* login.enabled).toBe(true);
      expect(yield* OwnerLogin.disable).toBe(true);
      expect(yield* login.enabled).toBe(false);
      expect(yield* tryLogin()).toBe(false);
      expect(yield* OwnerLogin.status).toBeNull();
      const reset = yield* enrol;
      expect(yield* tryLogin()).toBe(false);
      expect(yield* reset.tryLogin()).toBe(true);
    }),
  );

  it.effect("stores no password or recovery code, and refuses a short password", () =>
    Effect.gen(function* () {
      const { draft } = yield* enrol;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const stored = yield* secrets.get("owner-login");
      const text = JSON.stringify(stored).concat(
        new TextDecoder().decode(stored._tag === "Some" ? stored.value : new Uint8Array()),
      );
      expect(text).toContain("passwordHash");
      for (const secret of [PASSWORD, ...draft.recoveryCodes]) expect(text).not.toContain(secret);
      expect((yield* Effect.flip(OwnerLogin.draftEnrolment("too short", CHEAP)))._tag).toBe(
        "OwnerLoginPasswordError",
      );
    }),
  );
});

it("counts a whole IPv6 /64 as one source", () => {
  expect(throttleSource("2001:db8:1:2:aaaa::1")).toBe(throttleSource("2001:db8:1:2:bbbb::9"));
  expect(throttleSource("2001:db8:1:3::1")).not.toBe(throttleSource("2001:db8:1:2::1"));
  expect(throttleSource("203.0.113.7")).toBe("203.0.113.7");
});
