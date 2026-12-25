import * as Schema from "effect/Schema";

const Failures = Schema.Struct({
  count: Schema.Number,
  lastAt: Schema.Number,
});
type Failures = typeof Failures.Type;

export const LoginThrottle = Schema.Struct({
  global: Schema.NullOr(Failures),
  sources: Schema.Record(Schema.String, Failures),
  /** Wrong codes given with the right password, which only someone who has the password can cause. */
  code: Schema.NullOr(Failures),
});
export type LoginThrottle = typeof LoginThrottle.Type;

export const EMPTY_THROTTLE: LoginThrottle = { global: null, sources: {}, code: null };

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
// Shared by everyone, so it only slows guessing from many addresses. A high ceiling here would let
// a stranger keep the owner from signing in at all.
const GLOBAL_LIMIT: Limit = {
  free: 20,
  baseMs: 1_000,
  maxMs: 30_000,
  forgetMs: 60 * 60_000,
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

const live = (failures: Failures | null | undefined, limit: Limit, now: number) =>
  failures != null && now - failures.lastAt < limit.forgetMs ? failures : null;

const waitMs = (failures: Failures | null | undefined, limit: Limit, now: number): number => {
  const current = live(failures, limit, now);
  if (current === null || current.count < limit.free) return 0;
  const delay = Math.min(limit.baseMs * 2 ** (current.count - limit.free), limit.maxMs);
  return Math.max(0, current.lastAt + delay - now);
};

/** Whether an attempt may run now. A refused attempt is not counted, so hammering never extends a wait. */
export const throttleAllows = (state: LoginThrottle, source: string | null, now: number): boolean =>
  (source === null || waitMs(state.sources[source], SOURCE_LIMIT, now) === 0) &&
  waitMs(state.global, GLOBAL_LIMIT, now) === 0;

export const throttleAllowsCode = (state: LoginThrottle, now: number): boolean =>
  waitMs(state.code, CODE_LIMIT, now) === 0;

const next = (failures: Failures | null | undefined, limit: Limit, now: number): Failures => ({
  count: (live(failures, limit, now)?.count ?? 0) + 1,
  lastAt: now,
});

export const recordCodeFailure = (state: LoginThrottle, now: number): LoginThrottle => ({
  ...state,
  code: next(state.code, CODE_LIMIT, now),
});

export function recordFailure(
  state: LoginThrottle,
  source: string | null,
  now: number,
): LoginThrottle {
  const global = next(state.global, GLOBAL_LIMIT, now);
  if (source === null) return { ...state, global };
  const others = Object.entries(state.sources)
    .filter(([key, failures]) => key !== source && live(failures, SOURCE_LIMIT, now) !== null)
    // The most guessed-from addresses stay when the table is full.
    .toSorted(([, a], [, b]) => b.count - a.count || b.lastAt - a.lastAt)
    .slice(0, MAX_SOURCES - 1);
  return {
    ...state,
    global,
    sources: Object.fromEntries([
      ...others,
      [source, next(state.sources[source], SOURCE_LIMIT, now)],
    ]),
  };
}

export function clearFailures(state: LoginThrottle, source: string | null): LoginThrottle {
  if (source === null) return { ...state, global: null, code: null };
  const { [source]: _cleared, ...sources } = state.sources;
  return { global: null, sources, code: null };
}

/** An IPv6 network hands one client a whole /64, so the /64 is the source. */
export function throttleSource(address: string | undefined): string {
  if (address === undefined) return "unknown";
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.split("%", 1)[0]!.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const fill = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(fill).fill("0"), ...right].slice(0, 4);
  return `${groups.map((group) => (Number.parseInt(group, 16) || 0).toString(16)).join(":")}::/64`;
}
