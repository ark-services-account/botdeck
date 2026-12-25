import * as Schema from "effect/Schema";

export const UPSTREAM_SERVICES_ENV = "BOTDECK_T3_SERVICES";

/**
 * Whether this server may use services that belong to the T3 Code project: its analytics, model
 * list, releases, triage playbook and feedback inbox. This fork is not their product, so it stays
 * away from them unless the owner sets the variable to `1`.
 */
export const upstreamServicesEnabled = (
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean => env[UPSTREAM_SERVICES_ENV]?.trim() === "1";

export const UPSTREAM_RELEASES_OFF =
  "This is a fork of T3 Code, so it does not install T3 Code releases. Update it from its own source.";

export class UpstreamServiceOffError extends Schema.TaggedError<UpstreamServiceOffError>()(
  "UpstreamServiceOffError",
  { service: Schema.Literals(["releases", "triage"]) },
) {
  override get message(): string {
    return this.service === "releases"
      ? UPSTREAM_RELEASES_OFF
      : "This is a fork of T3 Code. Triage reports go to the T3 Code project, which does not support forks, so it is off here.";
  }
}
