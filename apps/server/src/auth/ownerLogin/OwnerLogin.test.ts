import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as ServerSecretStore from "../ServerSecretStore.ts";
import { chargeAttempt, EMPTY_THROTTLE, throttleSource } from "./loginThrottle.ts";
import * as OwnerLogin from "./OwnerLogin.ts";
import { totpAt, totpStep } from "./totp.ts";

const encodeJson = (value: unknown) => JSON.stringify(value);
const PASSWORD = "correct horse battery";
const CHEAP = { N: 16, r: 8, p: 1 };
const HOME = "203.0.113.7";
const STRANGER = "198.51.100.9";

const layerSecrets = ServerSecretStore.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "owner-login-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

interface Attempt {
  readonly password?: string;
  readonly code?: string;
  readonly source?: string | null;
  readonly deviceToken?: string | null;
}

const enrol = Effect.gen(function* () {
  yield* TestClock.setTime(1_800_000_000_000);
  const draft = yield* OwnerLogin.draftEnrolment(PASSWORD, CHEAP);
  yield* OwnerLogin.saveEnrolment(draft);
  const login = yield* OwnerLogin.make;
  const code = Clock.currentTimeMillis.pipe(
    Effect.map((now) => totpAt(draft.totpSecret, totpStep(now))),
  );
  /** The device token, or null when refused. */
  const signIn = (input: Attempt = {}) =>
    Effect.gen(function* () {
      return yield* login.authenticate({
        password: input.password ?? PASSWORD,
        code: input.code ?? (yield* code),
        source: input.source === undefined ? HOME : input.source,
        deviceToken: input.deviceToken ?? null,
      });
    });
  const tryLogin = (input: Attempt = {}) =>
    signIn(input).pipe(Effect.map((token) => token !== null));
  return { draft, login, code, signIn, tryLogin };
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
      expect(
        yield* restarted.authenticate({
          password: PASSWORD,
          code: used,
          source: HOME,
          deviceToken: null,
        }),
      ).toBeNull();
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
          deviceToken: null,
        }),
      ).toBeNull();
      expect(yield* tryLogin({ source: HOME })).toBe(true);
      yield* TestClock.adjust("30 seconds");
      expect(yield* tryLogin({ source: STRANGER })).toBe(true);
    }),
  );

  it.effect("lets a new device in while guessing addresses keep every other turn busy", () =>
    Effect.gen(function* () {
      const { tryLogin } = yield* enrol;
      let checked = 0;
      // Two hours of 40 addresses that never stop.
      for (let second = 0; second < 7_200; second += 30) {
        for (let from = 0; from < 40; from += 1) {
          const source = `198.51.100.${from}`;
          if (yield* tryLogin({ password: "wrong horse battery", source })) checked += 1;
        }
        yield* TestClock.adjust("30 seconds");
      }
      expect(checked).toBe(0);
      expect(yield* tryLogin()).toBe(true);
    }),
  );

  it.effect("always has a turn for a browser that signed in before", () =>
    Effect.gen(function* () {
      const { draft, signIn, tryLogin } = yield* enrol;
      const deviceToken = yield* signIn();
      expect(deviceToken).not.toBeNull();
      yield* TestClock.adjust("30 seconds");
      // Behind a proxy that hides who is who, a stranger has used up every turn there is.
      for (let guess = 0; guess < 60; guess += 1) {
        yield* tryLogin({ password: "wrong horse battery", source: null });
        yield* tryLogin({ password: "wrong horse battery", source: `198.51.${guess}.1` });
        yield* tryLogin({ password: "wrong horse battery", source: HOME });
      }
      expect(yield* tryLogin({ source: null })).toBe(false);
      expect(yield* tryLogin({ source: null, deviceToken: "made-up" })).toBe(false);
      expect(yield* signIn({ source: null, deviceToken })).toBe(deviceToken);
      // Someone with the password has used up the wrong codes strangers get.
      yield* TestClock.adjust("1 day");
      for (let guess = 0; guess < 5; guess += 1) {
        const code = yield* wrongCode(draft.totpSecret);
        yield* tryLogin({ code, source: `203.0.113.${guess + 20}` });
      }
      expect(yield* tryLogin({ source: "203.0.113.99" })).toBe(false);
      expect(yield* signIn({ deviceToken })).toBe(deviceToken);
      expect((yield* OwnerLogin.status)?.knownDevices).toBe(1);
    }),
  );

  it.effect("lets a new device in while one network sends a new address for every guess", () =>
    Effect.gen(function* () {
      const { signIn, tryLogin } = yield* enrol;
      const flood = Effect.forEach(
        Array.from({ length: 300 }, (_, index) => index),
        (index) =>
          tryLogin({ password: "wrong horse battery", source: `198.51.${index % 7}.${index}` }),
        { discard: true },
      );
      yield* flood;
      expect(yield* tryLogin()).toBe(true);
      // And again from the same address, on a browser that was never used.
      yield* TestClock.adjust("30 seconds");
      yield* flood;
      expect(yield* signIn()).not.toBeNull();
      expect((yield* OwnerLogin.status)?.knownDevices).toBe(2);
    }),
  );

  it.effect("limits a stolen device cookie like an address", () =>
    Effect.gen(function* () {
      const { signIn, tryLogin } = yield* enrol;
      const deviceToken = yield* signIn();
      yield* TestClock.adjust("30 seconds");
      for (let guess = 0; guess < 5; guess += 1) {
        yield* tryLogin({ password: "wrong horse battery", source: STRANGER, deviceToken });
      }
      // Its own turns are gone. What is left is what the thief's address gets.
      for (let guess = 0; guess < 5; guess += 1) {
        yield* tryLogin({ password: "wrong horse battery", source: STRANGER, deviceToken });
      }
      expect(yield* tryLogin({ source: STRANGER, deviceToken })).toBe(false);
      expect(yield* tryLogin({ source: HOME })).toBe(true);
    }),
  );

  it.effect("forgets known devices when the login is set up again", () =>
    Effect.gen(function* () {
      yield* (yield* enrol).signIn();
      expect((yield* OwnerLogin.status)?.knownDevices).toBe(1);
      yield* enrol;
      expect((yield* OwnerLogin.status)?.knownDevices).toBe(0);
    }),
  );

  it.effect("keeps used codes from a state written before known devices", () =>
    Effect.gen(function* () {
      const { code, draft, tryLogin } = yield* enrol;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const used = yield* code;
      const old = {
        enrolmentId: draft.enrolment.id,
        lastUsedStep: totpStep(yield* Clock.currentTimeMillis),
        usedRecoveryCodes: [0],
        throttle: { sources: {}, global: null, code: null },
      };
      yield* secrets.set("owner-login-state", new TextEncoder().encode(encodeJson(old)));
      expect(yield* tryLogin({ code: used })).toBe(false);
      expect(yield* tryLogin({ code: draft.recoveryCodes[0]! })).toBe(false);
      expect(yield* tryLogin({ code: draft.recoveryCodes[1]! })).toBe(true);
    }),
  );

  it.effect("treats every recovery code as used when the state cannot be read", () =>
    Effect.gen(function* () {
      const { draft, tryLogin } = yield* enrol;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      yield* secrets.set("owner-login-state", new TextEncoder().encode("{damaged"));
      expect(yield* tryLogin({ code: draft.recoveryCodes[0]! })).toBe(false);
      expect(yield* tryLogin()).toBe(true);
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

it("counts a whole IPv6 /56 as one source", () => {
  expect(throttleSource("2001:db8:1:2aa::1")).toBe(throttleSource("2001:db8:1:2bb::9"));
  expect(throttleSource("2001:db8:1:300::1")).not.toBe(throttleSource("2001:db8:1:200::1"));
  expect(throttleSource("203.0.113.7")).toBe("203.0.113.7");
});

it("bounds a day of guessing from more addresses than anyone has", () => {
  let state = EMPTY_THROTTLE;
  let guesses = 0;
  // An hour, with a new network for every try, ten a second, and visitors nobody can tell apart.
  for (let now = 0; now < 3_600_000; now += 100) {
    for (const source of [
      `2001:${(now / 100).toString(16)}:0::/56`,
      null,
      `198.51.100.${(now / 100) % 250}`,
    ]) {
      const charged = chargeAttempt(state, { source, device: null }, now);
      if (charged !== null) {
        guesses += 1;
        state = charged;
      }
    }
  }
  expect(guesses).toBeGreaterThan(3_600);
  expect(guesses * 24).toBeLessThan(108_500);
});
