import { BRAND } from "@t3tools/shared/branding";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Command, Flag, GlobalFlag, Prompt } from "effect/cli";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { removeSigningKeys, signEveryoneOut } from "../auth/ownerLogin/lockdown.ts";
import * as OwnerLogin from "../auth/ownerLogin/OwnerLogin.ts";
import { base32Encode, matchTotpStep, otpauthUri } from "../auth/ownerLogin/totp.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { renderTerminalQrCode } from "../startupAccess.ts";
import { authLocationFlags, type CliAuthLocationFlags, resolveCliAuthConfig } from "./config.ts";

class OwnerLoginInputError extends Schema.TaggedError<OwnerLoginInputError>()(
  "OwnerLoginInputError",
  { reason: Schema.Literals(["mismatch", "empty", "code", "quit"]) },
) {
  override get message(): string {
    switch (this.reason) {
      case "mismatch":
        return "The two passwords differ. Nothing was changed.";
      case "empty":
        return "No password was given. Type it when asked, or pipe it to standard input.";
      case "code":
        return "That code did not match. Check the clock on this machine and your phone, then run the command again. Nothing was changed.";
      case "quit":
        return "Cancelled. Nothing was changed.";
    }
  }
}

const withSecrets = Effect.fn("ownerLogin.withSecrets")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  run: Effect.Effect<A, E, R>,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
    quietLogs: true,
  });
  return yield* run.pipe(
    Effect.provide(ServerSecretStore.layer.pipe(Layer.provideMerge(ServerConfig.layer(config)))),
  );
});

class SignOutFailedError extends Schema.TaggedError<SignOutFailedError>()("SignOutFailedError", {
  done: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `${this.done} But nobody was signed out, so whoever is signed in still is. Run \`owner-login rotate-keys\` to try again.`;
  }
}

const keepSessionsFlag = Flag.Boolean("keep-sessions").pipe(
  Flag.withDescription("Leave browsers, paired devices and connected apps signed in."),
  Flag.withDefault(false),
);

/** `done` is what has already happened, for the message when this then fails. */
const signOutAll = (done: string) =>
  signEveryoneOut.pipe(
    Effect.provide(EnvironmentAuth.layerRuntime),
    Effect.mapError((cause) => new SignOutFailedError({ done, cause })),
  );

const signedOut = (count: number) =>
  `Signed out everything that was signed in: ${count === 1 ? "1 session" : `${count} sessions`}, with every paired device, connected app and unused pairing link. Open pages lose their connection within a few seconds.`;

const KEPT_SESSIONS =
  "Browsers, paired devices and connected apps stay signed in, as you asked with --keep-sessions. To remove one, use `auth session list` and `auth session revoke`.";

const isInteractive = () => process.stdin.isTTY === true && process.stdout.isTTY === true;

const askHidden = (message: string) =>
  Prompt.run(Prompt.Password({ message })).pipe(
    Effect.map(Redacted.value),
    Effect.catchTags({ QuitError: () => new OwnerLoginInputError({ reason: "quit" }) }),
  );

const readPassword = Effect.gen(function* () {
  if (isInteractive()) {
    const password = yield* askHidden("New owner password (at least 12 characters)");
    const again = yield* askHidden("The same password again");
    if (password !== again) return yield* new OwnerLoginInputError({ reason: "mismatch" });
    return password;
  }
  const stdio = yield* Stdio.Stdio;
  const piped = (yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString)).replace(
    /\r?\n$/,
    "",
  );
  if (piped === "") return yield* new OwnerLoginInputError({ reason: "empty" });
  return piped;
});

const setCommand = Command.make("set", {
  ...authLocationFlags,
  keepSessions: keepSessionsFlag,
}).pipe(
  Command.withDescription(
    "Set or reset the owner password, authenticator and recovery codes, and sign everyone out. Asks for the password, or reads it from standard input. It never takes it as an argument.",
  ),
  Command.withHandler((flags) =>
    withSecrets(
      flags,
      Effect.gen(function* () {
        const draft = yield* OwnerLogin.draftEnrolment(yield* readPassword);
        const uri = otpauthUri({
          issuer: BRAND.name,
          account: "owner",
          secret: draft.totpSecret,
        });
        yield* Console.log(
          [
            "",
            "Scan this with an authenticator app:",
            "",
            renderTerminalQrCode(uri),
            "",
            `Or type this key: ${base32Encode(draft.totpSecret).replace(/(.{4})(?=.)/g, "$1 ")}`,
            "",
          ].join("\n"),
        );
        if (isInteractive()) {
          const code = yield* askHidden("The 6 digit code the app shows now");
          const step = matchTotpStep({
            secret: draft.totpSecret,
            code: code.replace(/\s/g, ""),
            nowMs: yield* Clock.currentTimeMillis,
            lastUsedStep: null,
          });
          if (step === null) return yield* new OwnerLoginInputError({ reason: "code" });
        }
        yield* OwnerLogin.saveEnrolment(draft);
        // Before the sign-out, so that a failure there cannot lose them.
        yield* Console.log(
          [
            "Recovery codes. Each works once in place of a code from the app. They are not shown again:",
            "",
            ...draft.recoveryCodes.map((code) => `  ${code}`),
            "",
            "Owner login is on. A running server uses it from the next sign-in.",
            "",
          ].join("\n"),
        );
        yield* Console.log(
          `${flags.keepSessions ? KEPT_SESSIONS : signedOut(yield* signOutAll("The new login is set."))}\n`,
        );
      }),
    ),
  ),
);

const disableCommand = Command.make("disable", {
  ...authLocationFlags,
  keepSessions: keepSessionsFlag,
}).pipe(
  Command.withDescription(
    "Turn the owner login off, delete its password, key and codes, and sign everyone out.",
  ),
  Command.withHandler((flags) =>
    withSecrets(
      flags,
      Effect.gen(function* () {
        if (!(yield* OwnerLogin.disable)) {
          yield* Console.log("Owner login was already off. Nobody was signed out.\n");
          return;
        }
        const done = "Owner login is off.";
        yield* Console.log(
          [
            done,
            flags.keepSessions
              ? KEPT_SESSIONS
              : `${signedOut(yield* signOutAll(done))} To get back in, run \`auth pairing create\` and open its link.`,
            "",
          ].join("\n"),
        );
      }),
    ),
  ),
);

const ConfiguredProviders = Schema.fromJsonString(
  Schema.Struct({
    providerInstances: Schema.optional(
      Schema.Record(Schema.String, Schema.Struct({ driver: Schema.String })),
    ),
  }),
);

/** The provider accounts this server was given beyond each provider's own default one. */
const configuredProviders = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const settings = yield* fileSystem
    .readFileString(settingsPath)
    .pipe(Effect.flatMap(Schema.decodeEffect(ConfiguredProviders)));
  return Object.entries(settings.providerInstances ?? {}).map(([id, { driver }]) =>
    id === driver ? id : `${id} (${driver})`,
  );
}).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));

const rotateKeysCommand = Command.make("rotate-keys", authLocationFlags).pipe(
  Command.withDescription(
    "For after a suspected break-in: sign everyone out, delete every signing key and the notification key, and list what else to renew.",
  ),
  Command.withHandler((flags) =>
    withSecrets(
      flags,
      Effect.gen(function* () {
        const count = yield* signOutAll("No key was changed.");
        yield* removeSigningKeys;
        const providers = yield* configuredProviders;
        yield* Console.log(
          [
            signedOut(count),
            "Deleted the keys that sign sessions, app sign-ins, file links and shared pages, and the key for notifications.",
            "",
            "Now do these yourself, in this order:",
            "  1. Restart the server. Until then it still uses the old keys.",
            "  2. Run `owner-login set` for a new password, authenticator and recovery codes.",
            "  3. Sign out and in again at each AI provider this server uses, such as Claude, Codex and Antigravity. End the old sign-in on the provider's own website too, as a copied one keeps working.",
            ...(providers.length > 0 ? [`     Set up here: ${providers.join(", ")}.`] : []),
            "  4. Replace every key and token you gave this server: provider API keys, MCP servers and connectors, GitHub or GitLab, and environment variables.",
            "  5. Delete and create again each routine with a webhook, as its address is a secret.",
            "  6. Link other T3 environments again, and remove this server's old link there.",
            "  7. Turn notifications on again on each device, and share pages again.",
            "  8. Check the bots, their rules, shared memories and routines for anything you did not write.",
            "",
          ].join("\n"),
        );
      }),
    ),
  ),
);

const statusCommand = Command.make("status", authLocationFlags).pipe(
  Command.withDescription("Show whether the owner login is on."),
  Command.withHandler((flags) =>
    withSecrets(
      flags,
      OwnerLogin.status.pipe(
        Effect.flatMap((status) =>
          Console.log(
            status === null
              ? "Owner login is off.\n"
              : [
                  `Owner login is on, set ${DateTime.formatIso(DateTime.makeUnsafe(status.createdAt))}.`,
                  `${status.recoveryCodesLeft} recovery codes left.`,
                  ...(status.wrongCodesWithPassword > 0
                    ? [
                        `${status.wrongCodesWithPassword} recent sign-ins had the right password and a wrong code. If that was not you, run \`owner-login set\` with a new password.`,
                      ]
                    : []),
                  "",
                ].join("\n"),
          ),
        ),
      ),
    ),
  ),
);

export const ownerLoginCommand = Command.make("owner-login").pipe(
  Command.withDescription(
    "Turn the owner's password sign-in on or off, reset it, or lock everyone out after a break-in.",
  ),
  Command.withSubcommands([setCommand, disableCommand, statusCommand, rotateKeysCommand]),
);
