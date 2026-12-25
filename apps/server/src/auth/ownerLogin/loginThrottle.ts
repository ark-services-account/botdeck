import * as Schema from "effect/Schema";

const Failures = Schema.Struct({
  count: Schema.Number,
  lastAt: Schema.Number,
});
type Failures = typeof Failures.Type;

/** Attempts left in a lane, as of a time. */
const Tokens = Schema.Struct({ left: Schema.Number, at: Schema.Number });
type Tokens = typeof Tokens.Type;

/**
 * Shared by every visitor who is not on a known device, so together they bound all guessing, to
 * about 110,000 attempts a day. They also have to stay under the rate one core can hash at.
 */
const LANES = {
  /** From an address the owner has signed in from, on a browser that is new. */
  home: { burst: 5, everyMs: 30_000 },
  /** The first attempt in an hour from a whole network. Many addresses are cheap, networks less. */
  first: { burst: 10, everyMs: 1_000 },
  /** The next few from an address, for a mistyped password, and visitors nobody can tell apart. */
  early: { burst: 10, everyMs: 5_000 },
  /** An address that keeps being wrong. */
  repeat: { burst: 5, everyMs: 30_000 },
} as const;
type Lane = keyof typeof LANES;

export const LoginThrottle = Schema.Struct({
  lanes: Schema.Record(
    Schema.Literals(["home", "first", "early", "repeat"]),
    Schema.NullOr(Tokens),
  ),
  sources: Schema.Record(Schema.String, Failures),
  /** When each network last had a turn in the first lane. */
  networks: Schema.Record(Schema.String, Schema.Number),
  /** Addresses the owner has signed in from, and when. */
  homes: Schema.Record(Schema.String, Schema.Number),
  /** Browsers the owner has signed in with, by the hash of their cookie. */
  devices: Schema.Record(
    Schema.String,
    Schema.Struct({
      usedAt: Schema.Number,
      failures: Schema.NullOr(Failures),
      code: Schema.NullOr(Failures),
    }),
  ),
  /** Wrong codes given with the right password, which only someone who has the password can cause. */
  code: Schema.NullOr(Failures),
});
export type LoginThrottle = typeof LoginThrottle.Type;

export const EMPTY_THROTTLE: LoginThrottle = {
  lanes: { home: null, first: null, early: null, repeat: null },
  sources: {},
  networks: {},
  homes: {},
  devices: {},
  code: null,
};

interface Limit {
  readonly free: number;
  readonly baseMs: number;
  readonly maxMs: number;
  readonly forgetMs: number;
}

const SOURCE_LIMIT: Limit = {
  free: 5,
  baseMs: 5_000,
  maxMs: 15 * 60_000,
  forgetMs: 24 * 60 * 60_000,
};
// Six digits fall to patient guessing from many addresses once the password is known, so this one
// is strict. A stranger without the password cannot trip it.
const CODE_LIMIT: Limit = {
  free: 5,
  baseMs: 60_000,
  maxMs: 60 * 60_000,
  forgetMs: 24 * 60 * 60_000,
};
const MAX_SOURCES = 500;
const MAX_NETWORKS = 1_000;
const NETWORK_TURN_MS = 60 * 60_000;
const MAX_DEVICES = 20;
const MAX_HOMES = 20;

/** Who is trying. */
export interface Visitor {
  /** Null when many visitors arrive with one address, so it says nothing about who this is. */
  readonly source: string | null;
  /** The hash of the cookie a sign-in leaves behind. It proves nothing, and only picks a limit. */
  readonly device: string | null;
}

const live = (failures: Failures | null | undefined, limit: Limit, now: number) =>
  failures != null && now - failures.lastAt < limit.forgetMs ? failures : null;

const waits = (failures: Failures | null | undefined, limit: Limit, now: number): boolean => {
  const current = live(failures, limit, now);
  if (current === null || current.count < limit.free) return false;
  const delay = Math.min(limit.baseMs * 2 ** (current.count - limit.free), limit.maxMs);
  return current.lastAt + delay > now;
};

const next = (failures: Failures | null | undefined, limit: Limit, now: number): Failures => ({
  count: (live(failures, limit, now)?.count ?? 0) + 1,
  lastAt: now,
});

/** The known device whose own limit this attempt falls under, which no stranger can use up. */
export const deviceOf = (state: LoginThrottle, { device }: Visitor, now: number): string | null =>
  device !== null &&
  Object.hasOwn(state.devices, device) &&
  !waits(state.devices[device]?.failures, SOURCE_LIMIT, now)
    ? device
    : null;

function laneOf(state: LoginThrottle, source: string | null, now: number): Lane {
  if (source === null) return "early";
  if (Object.hasOwn(state.homes, source)) return "home";
  const failures = live(state.sources[source], SOURCE_LIMIT, now)?.count ?? 0;
  if (failures >= SOURCE_LIMIT.free) return "repeat";
  const turn = state.networks[networkOf(source)];
  return failures === 0 && (turn === undefined || now - turn >= NETWORK_TURN_MS)
    ? "first"
    : "early";
}

/** What one provider hands out: a /16 of IPv4, or a /32 of IPv6. */
const networkOf = (source: string): string =>
  source.split(source.includes(":") ? ":" : ".", 2).join(".");

const newest = (times: Readonly<Record<string, number>>, key: string, now: number, max: number) =>
  Object.fromEntries([
    ...Object.entries(times)
      .filter(([other]) => other !== key)
      .toSorted(([, a], [, b]) => b - a)
      .slice(0, max - 1),
    [key, now],
  ]);

/**
 * The state with this attempt counted as a failure, or null when it may not run now. A refused
 * attempt is not counted, so hammering never extends a wait.
 */
export function chargeAttempt(
  state: LoginThrottle,
  visitor: Visitor,
  now: number,
): LoginThrottle | null {
  const device = deviceOf(state, visitor, now);
  if (device !== null) {
    const known = state.devices[device]!;
    const failures = next(known.failures, SOURCE_LIMIT, now);
    return { ...state, devices: { ...state.devices, [device]: { ...known, failures } } };
  }
  const { source } = visitor;
  if (source !== null && waits(state.sources[source], SOURCE_LIMIT, now)) return null;
  const lane = laneOf(state, source, now);
  const { burst, everyMs } = LANES[lane];
  const tokens = state.lanes[lane];
  const left =
    tokens === null ? burst : Math.min(burst, tokens.left + Math.max(0, now - tokens.at) / everyMs);
  if (left < 1) return null;
  const lanes = { ...state.lanes, [lane]: { left: left - 1, at: now } };
  if (source === null) return { ...state, lanes };
  const others = Object.entries(state.sources)
    .filter(([key, failures]) => key !== source && live(failures, SOURCE_LIMIT, now) !== null)
    // The most guessed-from addresses stay when the table is full.
    .toSorted(([, a], [, b]) => b.count - a.count || b.lastAt - a.lastAt)
    .slice(0, MAX_SOURCES - 1);
  return {
    ...state,
    lanes,
    networks:
      lane === "first"
        ? newest(state.networks, networkOf(source), now, MAX_NETWORKS)
        : state.networks,
    sources: Object.fromEntries([
      ...others,
      [source, next(state.sources[source], SOURCE_LIMIT, now)],
    ]),
  };
}

/** Whether a code may be checked. `device` is the one the attempt was charged to. */
export const throttleAllowsCode = (
  state: LoginThrottle,
  device: string | null,
  now: number,
): boolean => !waits(device === null ? state.code : state.devices[device]?.code, CODE_LIMIT, now);

export function recordCodeFailure(
  state: LoginThrottle,
  device: string | null,
  now: number,
): LoginThrottle {
  const known = device === null ? undefined : state.devices[device];
  return known === undefined
    ? { ...state, code: next(state.code, CODE_LIMIT, now) }
    : {
        ...state,
        devices: {
          ...state.devices,
          [device!]: { ...known, code: next(known.code, CODE_LIMIT, now) },
        },
      };
}

/** After a sign-in: forgets the visitor's failures and knows its browser from now on. */
export function recordSuccess(
  state: LoginThrottle,
  { source, device }: Visitor,
  now: number,
): LoginThrottle {
  const { [source ?? ""]: _cleared, ...sources } = state.sources;
  const devices = Object.entries(state.devices)
    .filter(([key]) => key !== device)
    .toSorted(([, a], [, b]) => b.usedAt - a.usedAt)
    .slice(0, MAX_DEVICES - 1);
  return {
    ...state,
    sources,
    homes: source === null ? state.homes : newest(state.homes, source, now, MAX_HOMES),
    code: null,
    devices: Object.fromEntries([
      ...devices,
      ...(device === null ? [] : [[device, { usedAt: now, failures: null, code: null }] as const]),
    ]),
  };
}

/** One IPv6 customer often has a whole /56, so that is the source. */
export function throttleSource(address: string | undefined): string {
  if (address === undefined) return "unknown";
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.split("%", 1)[0]!.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const fill = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(fill).fill("0"), ...right]
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16) || 0);
  return `${groups.map((group, index) => (index === 3 ? group & 0xff00 : group).toString(16)).join(":")}::/56`;
}
