import { BRAND } from "@t3tools/shared/branding";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Command, GlobalFlag, Prompt } from "effect/cli";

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

const setCommand = Command.make("set", authLocationFlags).pipe(
  Command.withDescription(
    "Set or reset the owner password, authenticator and recovery codes. Asks for the password, or reads it from standard input. It never takes it as an argument.",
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
        yield* Console.log(
          [
            "Recovery codes. Each works once in place of a code from the app. They are not shown again:",
            "",
            ...draft.recoveryCodes.map((code) => `  ${code}`),
            "",
            "Owner login is on. A running server uses it from the next sign-in.",
            "Browsers that are already paired stay signed in. To remove one, use `auth session list` and `auth session revoke`.",
            "",
          ].join("\n"),
        );
      }),
    ),
  ),
);

const disableCommand = Command.make("disable", authLocationFlags).pipe(
  Command.withDescription("Turn the owner login off and delete its password, key and codes."),
  Command.withHandler((flags) =>
    withSecrets(
      flags,
      OwnerLogin.disable.pipe(
        Effect.flatMap((wasOn) =>
          Console.log(
            wasOn
              ? "Owner login is off. Browsers that are already signed in stay signed in.\n"
              : "Owner login was already off.\n",
          ),
        ),
      ),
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
    "Let the owner sign in to the web app with a password and an authenticator code. Off until set here.",
  ),
  Command.withSubcommands([setCommand, disableCommand, statusCommand]),
);
