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
  chargeAttempt,
  deviceOf,
  EMPTY_THROTTLE,
  LoginThrottle,
  recordCodeFailure,
  recordSuccess,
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
/** For one address, so a flood from it leaves room for the others. */
const MAX_ATTEMPTS_AT_ONCE = 4;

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
  /** Absent in a state from before known devices, which counted failures in another way. */
  limits: Schema.optionalKey(LoginThrottle),
});
type LoginState = typeof LoginState.Type & { readonly limits: LoginThrottle };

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
  /** Browsers with a limit of their own, which no stranger can use up. */
  readonly knownDevices: number;
}

export class OwnerLogin extends Context.Service<
  OwnerLogin,
  {
    readonly enabled: Effect.Effect<boolean>;
    /**
     * The token this browser should keep to be known next time, or null when the credentials are
     * wrong. It never says which part was wrong, or that it is throttling.
     */
    readonly authenticate: (input: {
      readonly password: string;
      readonly code: string;
      /** Null when many visitors share one address. */
      readonly source: string | null;
      /** What an earlier sign-in returned to this browser. */
      readonly deviceToken: string | null;
    }) => Effect.Effect<string | null>;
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

const hashDeviceToken = (token: string) =>
  NodeCrypto.createHash("sha256").update(token).digest("base64url");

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
  const fresh = { enrolmentId: enrolment.id, lastUsedStep: null, usedRecoveryCodes: [] };
  const state = yield* readJson(STATE_SECRET, LoginStateJson).pipe(
    // A damaged state must not keep the owner out. Which recovery codes were used is lost with it,
    // so all of them count as used.
    Effect.catchTags({
      SchemaError: (cause) =>
        Effect.logWarning("Could not read the owner login state", { cause }).pipe(
          Effect.as({ ...fresh, usedRecoveryCodes: enrolment.recoveryHashes.map((_, at) => at) }),
        ),
    }),
  );
  return {
    limits: EMPTY_THROTTLE,
    ...(state?.enrolmentId === enrolment.id ? state : fresh),
  } satisfies LoginState;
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
    wrongCodesWithPassword: state.limits.code?.count ?? 0,
    knownDevices: Object.keys(state.limits.devices).length,
  } satisfies OwnerLoginStatus;
}).pipe(Effect.withSpan("ownerLogin.status"));

/** @public */
export const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const provideSecrets = Effect.provideService(ServerSecretStore.ServerSecretStore, secrets);
  // Each guess is counted under this before its hash starts, so none is free.
  const counting = yield* Semaphore.make(1);
  // One hash at a time for each, which bounds memory. Known devices never queue behind strangers.
  const strangers = yield* Semaphore.make(1);
  const known = yield* Semaphore.make(1);
  const underway = new Map<string, number>();
  /** The devices of the last state read, so an invented cookie gets no turns of its own. */
  let knownDevices: ReadonlySet<string> = new Set();

  const writeState = (state: LoginState) => writeJson(STATE_SECRET, LoginStateJson, state);

  const charge = Effect.fn("OwnerLogin.charge")(function* (
    source: string | null,
    device: string | null,
  ) {
    const enrolment = yield* readEnrolment;
    if (enrolment === null) return null;
    const now = yield* Clock.currentTimeMillis;
    const state = yield* readState(enrolment);
    knownDevices = new Set(Object.keys(state.limits.devices));
    const visitor = { source, device };
    const limits = chargeAttempt(state.limits, visitor, now);
    if (limits === null) return null;
    yield* writeState({ ...state, limits });
    return { enrolment, device: deviceOf(state.limits, visitor, now), at: now };
  }, counting.withPermit);

  /** Reads the state again, as another attempt may have finished while this one's hash ran. */
  const settle = Effect.fn("OwnerLogin.settle")(function* (input: {
    readonly charged: Effect.Success<ReturnType<typeof charge>> & object;
    readonly passwordOk: boolean;
    readonly code: string;
    readonly source: string | null;
    readonly newDevice: string;
  }) {
    const { enrolment, device, at } = input.charged;
    // The CLI may have reset or turned off the login while the hash ran.
    if ((yield* readEnrolment)?.id !== enrolment.id) return false;
    const state = yield* readState(enrolment);
    // The same work for a wrong password, so the time it takes does not tell which part was wrong.
    if (!input.passwordOk || !throttleAllowsCode(state.limits, device, at)) {
      yield* writeState(state);
      return false;
    }
    const code = normalizeCode(input.code);
    const step = matchTotpStep({
      secret: Buffer.from(enrolment.totpSecret, "base64url"),
      code,
      nowMs: at,
      lastUsedStep: state.lastUsedStep,
    });
    const recovery = step === null ? matchRecoveryCode(enrolment, state, code) : null;
    if (step === null && recovery === null) {
      yield* writeState({ ...state, limits: recordCodeFailure(state.limits, device, at) });
      return false;
    }
    yield* writeState({
      ...state,
      lastUsedStep: step ?? state.lastUsedStep,
      usedRecoveryCodes:
        recovery === null ? state.usedRecoveryCodes : [...state.usedRecoveryCodes, recovery],
      limits: recordSuccess(state.limits, { source: input.source, device: input.newDevice }, at),
    });
    knownDevices = new Set([...knownDevices, input.newDevice]);
    return true;
  }, counting.withPermit);

  const attempt = Effect.fn("OwnerLogin.attempt")(function* (input: {
    readonly password: string;
    readonly code: string;
    readonly source: string | null;
    readonly deviceToken: string | null;
  }) {
    const presented = input.deviceToken === null ? null : hashDeviceToken(input.deviceToken);
    const charged = yield* charge(input.source, presented);
    if (charged === null) return null;
    const given = yield* scrypt(
      input.password,
      Buffer.from(charged.enrolment.passwordSalt, "base64url"),
      charged.enrolment.cost,
    ).pipe((charged.device === null ? strangers : known).withPermits(1));
    const token =
      charged.device !== null && input.deviceToken !== null
        ? input.deviceToken
        : NodeCrypto.randomBytes(32).toString("base64url");
    const signedIn = yield* settle({
      charged,
      passwordOk: NodeCrypto.timingSafeEqual(
        given,
        Buffer.from(charged.enrolment.passwordHash, "base64url"),
      ),
      code: input.code,
      source: input.source,
      newDevice: hashDeviceToken(token),
    });
    return signedIn ? token : null;
  });

  const loadDevices = Effect.gen(function* () {
    const enrolment = yield* readEnrolment;
    if (enrolment === null) return;
    knownDevices = new Set(Object.keys((yield* readState(enrolment)).limits.devices));
  });
  yield* loadDevices.pipe(
    provideSecrets,
    Effect.catch((cause) => Effect.logWarning("Could not read the owner login state", { cause })),
  );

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
      const device = input.deviceToken === null ? null : hashDeviceToken(input.deviceToken);
      const from =
        device !== null && knownDevices.has(device) ? `device ${device}` : (input.source ?? "");
      const others = underway.get(from) ?? 0;
      if (
        others >= MAX_ATTEMPTS_AT_ONCE ||
        input.password.length > OWNER_PASSWORD_MAX_LENGTH ||
        input.code.length > 64
      ) {
        return Effect.succeed(null);
      }
      underway.set(from, others + 1);
      return attempt(input).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            const left = (underway.get(from) ?? 1) - 1;
            if (left > 0) underway.set(from, left);
            else underway.delete(from);
          }),
        ),
        provideSecrets,
        Effect.catch((cause) =>
          Effect.logError("Owner login attempt could not be checked", { cause }).pipe(
            Effect.as(null),
          ),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(OwnerLogin, make);
