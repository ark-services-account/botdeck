import * as Schema from "effect/Schema";

// Updates that the machine around a BotDeck container installs, which the server only allows and
// shows. See "Updates" in docs/bots/DESIGN.md.

export const HostUpdateStatus = Schema.Literals([
  /** Nothing on this machine installs updates. */
  "unmanaged",
  "current",
  "preparing",
  "ready",
  "installing",
  "failed",
  /** It changes files that run on the machine itself, so a person has to install it. */
  "by-hand",
]);
export const HostUpdateWait = Schema.Literals(["off", "work", "quiet", "routine"]);
export type HostUpdateWait = typeof HostUpdateWait.Type;

export const HostUpdateSubscribeInput = Schema.Struct({});
export type HostUpdateSubscribeInput = typeof HostUpdateSubscribeInput.Type;
export const HostUpdateState = Schema.Struct({
  status: HostUpdateStatus,
  automatic: Schema.Boolean,
  /** The version on offer, such as "1.10". Empty while unmanaged. */
  version: Schema.String,
  /** What a ready update waits for, or null once it may go in. */
  waitingFor: Schema.NullOr(HostUpdateWait),
  /** What went wrong, in the updater's own words. */
  problem: Schema.NullOr(Schema.String),
  checkedAt: Schema.NullOr(Schema.String),
});
export type HostUpdateState = typeof HostUpdateState.Type;

export const HostUpdateSetInput = Schema.Union([
  Schema.Struct({ automatic: Schema.Boolean }),
  /** Install the version on offer without waiting, or try a failed one again. */
  Schema.Struct({ installNow: Schema.Literal(true) }),
]);
export type HostUpdateSetInput = typeof HostUpdateSetInput.Type;
