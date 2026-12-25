// oxlint-disable-next-line effecttsgo/node-builtin-import -- scrypt has no Effect equivalent.
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../ServerSecretStore.ts";
import {
  clearFailures,
  EMPTY_THROTTLE,
  LoginThrottle,
  recordCodeFailure,
  recordFailure,
  throttleAllows,
  throttleAllowsCode,
} from "./loginThrottle.ts";
import { matchTotpStep } from "./totp.ts";

/** Written only by the CLI on the host. Its absence is what "off" means. */
const ENROLMENT_SECRET = "owner-login";
/** Written only by the server while it runs. */
const STATE_SECRET = "owner-login-state";

export const OWNER_PASSWORD_MIN_LENGTH = 12;
const OWNER_PASSWORD_MAX_LENGTH = 1_024;
const RECOVERY_CODE_COUNT = 10;
const MAX_WAITING_ATTEMPTS = 8;

const ScryptCost = Schema.Struct({ N: Schema.Number, r: Schema.Number, p: Schema.Number });
type ScryptCost = typeof ScryptCost.Type;
/** The OWASP minimum: 128 MiB and a few hundred milliseconds for one guess. */
const DEFAULT_COST: ScryptCost = { N: 2 ** 17, r: 8, p: 1 };

const Enrolment = Schema.Struct({
  version: Schema.Literal(1),
  /** New on every `set`, so state kept for an older enrolment is ignored. */
  id: Schema.String,
  createdAt: Schema.Number,
  cost: ScryptCost,
  passwordSalt: Schema.String,
  passwordHash: Schema.String,
  totpSecret: Schema.String,
  recoverySalt: Schema.String,
  recoveryHashes: Schema.Array(Schema.String),
});
type Enrolment = typeof Enrolment.Type;

const LoginState = Schema.Struct({
  enrolmentId: Schema.String,
  lastUsedStep: Schema.NullOr(Schema.Number),
  usedRecoveryCodes: Schema.Array(Schema.Number),
  throttle: LoginThrottle,
});
type LoginState = typeof LoginState.Type;

const EnrolmentJson = Schema.fromJsonString(Enrolment);
const LoginStateJson = Schema.fromJsonString(LoginState);

export class OwnerLoginPasswordError extends Schema.TaggedError<OwnerLoginPasswordError>()(
  "OwnerLoginPasswordError",
  { reason: Schema.Literals(["too_short", "too_long"]) },
) {
  override get message(): string {
    return this.reason === "too_short"
      ? `Use a password of at least ${OWNER_PASSWORD_MIN_LENGTH} characters.`
      : `Use a password of at most ${OWNER_PASSWORD_MAX_LENGTH} characters.`;
  }
}

export class OwnerLoginHashError extends Schema.TaggedError<OwnerLoginHashError>()(
  "OwnerLoginHashError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to hash the owner password.";
  }
}

export interface OwnerLoginStatus {
  readonly createdAt: number;
  readonly recoveryCodesLeft: number;
  /** Recent wrong codes that came with the right password. */
  readonly wrongCodesWithPassword: number;
}

export class OwnerLogin extends Context.Service<
  OwnerLogin,
  {
    readonly enabled: Effect.Effect<boolean>;
    /** Whether the credentials are right. It never says which part was wrong, or that it is throttling. */
    readonly authenticate: (input: {
      readonly password: string;
      readonly code: string;
      /** Null when every visitor arrives through one proxy, so only the global limit can apply. */
      readonly source: string | null;
    }) => Effect.Effect<boolean>;
  }
>()("t3/auth/ownerLogin/OwnerLogin") {}

const scrypt = (password: string, salt: Buffer, cost: ScryptCost) =>
  Effect.callback<Buffer, OwnerLoginHashError>((resume) => {
    NodeCrypto.scrypt(
      password.normalize("NFKC"),
      salt,
      32,
      { ...cost, maxmem: 256 * cost.N * cost.r },
      (cause, key) =>
        resume(cause === null ? Effect.succeed(key) : new OwnerLoginHashError({ cause })),
    );
  });

const normalizeCode = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();

const hashRecoveryCode = (salt: string, code: string) =>
  NodeCrypto.createHash("sha256")
    .update(`${salt}:${normalizeCode(code)}`)
    .digest();

/** The unused recovery code this is, or null. Every hash is compared, so timing gives nothing away. */
function matchRecoveryCode(enrolment: Enrolment, state: LoginState, code: string): number | null {
  const given = hashRecoveryCode(enrolment.recoverySalt, code);
  let matched: number | null = null;
  enrolment.recoveryHashes.forEach((stored, index) => {
    const equal = NodeCrypto.timingSafeEqual(given, Buffer.from(stored, "base64url"));
    if (equal && !state.usedRecoveryCodes.includes(index)) matched = index;
  });
  return matched;
}

const readJson = Effect.fn("ownerLogin.readJson")(function* <A>(
  name: string,
  schema: Schema.Codec<A, string>,
) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const bytes = yield* secrets.get(name);
  return Option.isNone(bytes)
    ? null
    : yield* Schema.decodeEffect(schema)(new TextDecoder().decode(bytes.value));
});

const writeJson = Effect.fn("ownerLogin.writeJson")(function* <A>(
  name: string,
  schema: Schema.Codec<A, string>,
  value: A,
) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  yield* secrets.set(name, new TextEncoder().encode(yield* Schema.encodeEffect(schema)(value)));
});

const readEnrolment = readJson(ENROLMENT_SECRET, EnrolmentJson);

const readState = Effect.fn("ownerLogin.readState")(function* (enrolment: Enrolment) {
  const state = yield* readJson(STATE_SECRET, LoginStateJson);
  return state?.enrolmentId === enrolment.id
    ? state
    : ({
        enrolmentId: enrolment.id,
        lastUsedStep: null,
        usedRecoveryCodes: [],
        throttle: EMPTY_THROTTLE,
      } satisfies LoginState);
});

/** Everything the owner has to keep. Only hashes of the recovery codes can be read back later. */
export interface OwnerLoginDraft {
  readonly enrolment: Enrolment;
  readonly totpSecret: Uint8Array;
  readonly recoveryCodes: ReadonlyArray<string>;
}

/** Prepares an enrolment without turning anything on, so the CLI can check a first code before it does. */
export const draftEnrolment = Effect.fn("ownerLogin.draftEnrolment")(function* (
  password: string,
  cost: ScryptCost = DEFAULT_COST,
) {
  if (password.length < OWNER_PASSWORD_MIN_LENGTH) {
    return yield* new OwnerLoginPasswordError({ reason: "too_short" });
  }
  if (password.length > OWNER_PASSWORD_MAX_LENGTH) {
    return yield* new OwnerLoginPasswordError({ reason: "too_long" });
  }
  const passwordSalt = NodeCrypto.randomBytes(16);
  const recoverySalt = NodeCrypto.randomBytes(16).toString("base64url");
  const totpSecret = NodeCrypto.randomBytes(20);
  const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, () =>
    // 80 random bits each, so a plain salted hash is enough. Hex keeps look-alike letters out.
    Array.from({ length: 4 }, () => NodeCrypto.randomBytes(3).toString("hex").slice(0, 5)).join(
      "-",
    ),
  );
  return {
    enrolment: {
      version: 1,
      id: NodeCrypto.randomUUID(),
      createdAt: yield* Clock.currentTimeMillis,
      cost,
      passwordSalt: passwordSalt.toString("base64url"),
      passwordHash: (yield* scrypt(password, passwordSalt, cost)).toString("base64url"),
      totpSecret: totpSecret.toString("base64url"),
      recoverySalt,
      recoveryHashes: recoveryCodes.map((code) =>
        hashRecoveryCode(recoverySalt, code).toString("base64url"),
      ),
    },
    totpSecret,
    recoveryCodes,
  } satisfies OwnerLoginDraft;
});

export const saveEnrolment = (draft: OwnerLoginDraft) =>
  writeJson(ENROLMENT_SECRET, EnrolmentJson, draft.enrolment);

export const disable = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const wasOn = Option.isSome(yield* secrets.get(ENROLMENT_SECRET));
  yield* secrets.remove(ENROLMENT_SECRET);
  yield* secrets.remove(STATE_SECRET);
  return wasOn;
}).pipe(Effect.withSpan("ownerLogin.disable"));

export const status = Effect.gen(function* () {
  const enrolment = yield* readEnrolment;
  if (enrolment === null) return null;
  const state = yield* readState(enrolment);
  return {
    createdAt: enrolment.createdAt,
    recoveryCodesLeft: enrolment.recoveryHashes.length - state.usedRecoveryCodes.length,
    wrongCodesWithPassword: state.throttle.code?.count ?? 0,
  } satisfies OwnerLoginStatus;
}).pipe(Effect.withSpan("ownerLogin.status"));

/** @public */
export const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const provideSecrets = Effect.provideService(ServerSecretStore.ServerSecretStore, secrets);
  // One hash at a time: it bounds memory, and no guess can start before the last one is counted.
  const turn = yield* Semaphore.make(1);
  let waiting = 0;

  const attempt = Effect.fn("OwnerLogin.attempt")(function* (input: {
    readonly password: string;
    readonly code: string;
    readonly source: string | null;
  }) {
    const enrolment = yield* readEnrolment;
    if (enrolment === null) return false;
    const now = yield* Clock.currentTimeMillis;
    const before = yield* readState(enrolment);
    if (!throttleAllows(before.throttle, input.source, now)) return false;
    // Counted before the check, so a restart or a dropped connection gives no free guess.
    const charged = { ...before, throttle: recordFailure(before.throttle, input.source, now) };
    yield* writeJson(STATE_SECRET, LoginStateJson, charged);

    const given = yield* scrypt(
      input.password,
      Buffer.from(enrolment.passwordSalt, "base64url"),
      enrolment.cost,
    );
    const passwordOk = NodeCrypto.timingSafeEqual(
      given,
      Buffer.from(enrolment.passwordHash, "base64url"),
    );
    const code = normalizeCode(input.code);
    const step = matchTotpStep({
      secret: Buffer.from(enrolment.totpSecret, "base64url"),
      code,
      nowMs: now,
      lastUsedStep: before.lastUsedStep,
    });
    const recovery = matchRecoveryCode(enrolment, before, code);
    if (!passwordOk) return false;
    if (!throttleAllowsCode(before.throttle, now)) return false;
    if (step === null && recovery === null) {
      yield* writeJson(STATE_SECRET, LoginStateJson, {
        ...charged,
        throttle: recordCodeFailure(charged.throttle, now),
      });
      return false;
    }
    // The CLI may have reset or turned off the login while the hash ran.
    if ((yield* readEnrolment)?.id !== enrolment.id) return false;
    yield* writeJson(STATE_SECRET, LoginStateJson, {
      ...before,
      lastUsedStep: step ?? before.lastUsedStep,
      usedRecoveryCodes:
        step !== null || recovery === null
          ? before.usedRecoveryCodes
          : [...before.usedRecoveryCodes, recovery],
      throttle: clearFailures(before.throttle, input.source),
    });
    return true;
  });

  return OwnerLogin.of({
    enabled: secrets.get(ENROLMENT_SECRET).pipe(
      Effect.map(Option.isSome),
      Effect.catch((cause) =>
        Effect.logWarning("Could not read the owner login setting", { cause }).pipe(
          Effect.as(false),
        ),
      ),
    ),
    authenticate: Effect.fn("OwnerLogin.authenticate")((input) => {
      if (
        waiting >= MAX_WAITING_ATTEMPTS ||
        input.password.length > OWNER_PASSWORD_MAX_LENGTH ||
        input.code.length > 64
      ) {
        return Effect.succeed(false);
      }
      waiting += 1;
      return attempt(input).pipe(
        turn.withPermits(1),
        Effect.ensuring(Effect.sync(() => (waiting -= 1))),
        provideSecrets,
        Effect.catch((cause) =>
          Effect.logError("Owner login attempt could not be checked", { cause }).pipe(
            Effect.as(false),
          ),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(OwnerLogin, make);
