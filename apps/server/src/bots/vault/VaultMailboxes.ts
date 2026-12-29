// oxlint-disable effecttsgo/global-date -- ImapFlow takes and gives plain dates.
// The server reads one-time codes from the person's mailbox itself. Neither a message nor a code
// is given to a bot: the only way out of here is into a page, through `VaultUse`.
import {
  BotsError,
  type VaultMailbox,
  type VaultMailboxConnectInput,
  type VaultMicrosoftFinishInput,
  type VaultMicrosoftStartInput,
  type VaultMicrosoftStartResult,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ImapFlow } from "imapflow";
import PostalMime from "postal-mime";
import { getDomain } from "tldts";

import * as BotVault from "./BotVault.ts";
import { emailCode } from "./emailCode.ts";
import { isUnder } from "./vaultSites.ts";

const MICROSOFT = "https://login.microsoftonline.com";
const MICROSOFT_SCOPE = "openid profile email offline_access https://graph.microsoft.com/Mail.Read";
/** Nothing listens here. The person copies the address their browser ends on. */
const MICROSOFT_REDIRECT = "http://localhost";
const SIGN_IN_TTL_MS = 15 * 60_000;
const NEWEST = 15;
const MESSAGE_BYTES_MAX = 512 * 1024;
const READ_TIMEOUT = "20 seconds";
/** An email often takes a while to arrive. Seconds between looks. */
const WAITS = [0, 4, 5, 6, 8, 10, 12];

interface Email {
  readonly from: string;
  readonly subject: string;
  readonly text: string;
  readonly receivedAt: number;
}

export type CodeSearch =
  | { readonly found: true; readonly code: string }
  /** `otherSenders`: hosts that sent something like a code meanwhile, but are not expected to. */
  | { readonly found: false; readonly otherSenders: ReadonlyArray<string> };

export class VaultMailboxes extends Context.Service<
  VaultMailboxes,
  {
    readonly connect: (input: VaultMailboxConnectInput) => Effect.Effect<VaultMailbox, BotsError>;
    readonly startMicrosoft: (
      input: VaultMicrosoftStartInput,
    ) => Effect.Effect<VaultMicrosoftStartResult, BotsError>;
    readonly finishMicrosoft: (
      input: VaultMicrosoftFinishInput,
    ) => Effect.Effect<VaultMailbox, BotsError>;
    /** Waits up to a minute for an unused code from one of `senders` that arrived after `since`. */
    readonly findCode: (input: {
      readonly senders: ReadonlyArray<string>;
      readonly since: number;
      readonly used: ReadonlySet<string>;
    }) => Effect.Effect<CodeSearch, BotsError>;
  }
>()("t3/bots/vault/VaultMailboxes") {}

const refuse = (message: string) => new BotsError({ code: "invalid", message });

const TokenReply = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  id_token: Schema.optional(Schema.String),
});
const IdClaims = Schema.fromJsonString(
  Schema.Struct({
    preferred_username: Schema.optional(Schema.String),
    email: Schema.optional(Schema.String),
  }),
);
const decodeClaims = Schema.decodeUnknownEffect(IdClaims);
const GraphMessages = Schema.Struct({
  value: Schema.Array(
    Schema.Struct({
      subject: Schema.NullOr(Schema.String),
      receivedDateTime: Schema.String,
      from: Schema.optional(
        Schema.NullOr(Schema.Struct({ emailAddress: Schema.Struct({ address: Schema.String }) })),
      ),
      body: Schema.Struct({ content: Schema.String }),
    }),
  ),
});

const plainText = (html: string) =>
  html
    .replaceAll(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll(/&(?:nbsp|#160);/gi, " ");

/** Whether an address belongs to a site, as `no-reply@mail.acme.com` does to `login.acme.com`. */
function isFrom(address: string, senders: ReadonlyArray<string>): boolean {
  const host = senderHost(address);
  if (host === null) return false;
  const domain = getDomain(host, { allowPrivateDomains: true });
  return (
    isUnder(host, senders) ||
    (domain !== null &&
      senders.some((site) => getDomain(site, { allowPrivateDomains: true }) === domain))
  );
}
const senderHost = (address: string) => /@([^@\s>]+)>?$/.exec(address)?.[1]?.toLowerCase() ?? null;

type ImapAccess = Extract<BotVault.MailboxAccess, { readonly kind: "imap" }>;
type MicrosoftAccess = Extract<BotVault.MailboxAccess, { readonly kind: "microsoft" }>;

/** Runs `use` on a signed-in connection that is closed whatever happens, an interrupt included. */
const withImap = <A>(access: ImapAccess, use: (client: ImapFlow) => Promise<A>) =>
  Effect.tryPromise({
    try: async (signal) => {
      const client = new ImapFlow({
        host: access.host,
        port: 993,
        secure: true,
        auth: { user: access.user, pass: access.password },
        logger: false,
        disableAutoIdle: true,
      });
      // Without a listener a dropped connection would end the server.
      client.on("error", () => {});
      const close = () => client.close();
      signal.addEventListener("abort", close, { once: true });
      try {
        await client.connect();
        return await use(client);
      } finally {
        signal.removeEventListener("abort", close);
        client.close();
      }
    },
    catch: (cause) =>
      cause instanceof Error && "authenticationFailed" in cause
        ? refuse(
            "The mail server refused that address and password. Gmail and iCloud need an app password.",
          )
        : refuse(`The mail server ${access.host} could not be read.`),
  });

const readImap = (access: ImapAccess, since: number) =>
  withImap(access, async (client): Promise<ReadonlyArray<Email>> => {
    // Read-only, so looking does not mark anything as read.
    await client.mailboxOpen("INBOX", { readOnly: true });
    // IMAP searches by day, in the mail server's own time zone.
    const uids = await client.search({ since: new Date(since - 86_400_000) }, { uid: true });
    if (!uids || uids.length === 0) return [];
    const emails: Array<Email> = [];
    for await (const message of client.fetch(
      uids.slice(-NEWEST),
      { envelope: true, internalDate: true, source: { maxLength: MESSAGE_BYTES_MAX } },
      { uid: true },
    )) {
      const receivedAt = new Date(message.internalDate ?? 0).getTime();
      if (receivedAt < since || message.source === undefined) continue;
      const parsed = await PostalMime.parse(message.source);
      emails.push({
        from: message.envelope?.from?.[0]?.address ?? "",
        subject: message.envelope?.subject ?? "",
        text: parsed.text ?? plainText(parsed.html ?? ""),
        receivedAt,
      });
    }
    return emails;
  });

const make = Effect.gen(function* () {
  const vault = yield* BotVault.BotVault;
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  // One token exchange at a time: each use of a Microsoft refresh token replaces it.
  const reading = yield* Semaphore.make(1);
  let signIn:
    | (VaultMicrosoftStartInput & {
        readonly state: string;
        readonly verifier: string;
        readonly startedAt: number;
      })
    | undefined;

  const microsoftToken = Effect.fnUntraced(function* (
    app: { readonly clientId: string; readonly tenant: string },
    grant: Record<string, string>,
  ) {
    const response = yield* http.execute(
      HttpClientRequest.post(
        `${MICROSOFT}/${encodeURIComponent(app.tenant)}/oauth2/v2.0/token`,
      ).pipe(
        HttpClientRequest.bodyUrlParams({
          client_id: app.clientId,
          scope: MICROSOFT_SCOPE,
          ...grant,
        }),
      ),
    );
    if (response.status !== 200) {
      return yield* refuse(
        "Microsoft refused the sign-in. Check the app's settings, then connect the mailbox again.",
      );
    }
    return yield* HttpClientResponse.schemaBodyJson(TokenReply)(response);
  });

  const readMicrosoft = Effect.fnUntraced(function* (
    mailbox: VaultMailbox,
    access: MicrosoftAccess,
    since: number,
  ) {
    const token = yield* microsoftToken(access, {
      grant_type: "refresh_token",
      refresh_token: access.refreshToken,
    });
    if (token.refresh_token !== undefined && token.refresh_token !== access.refreshToken) {
      yield* vault.updateMailbox(mailbox.id, {
        access: { ...access, refreshToken: token.refresh_token },
        problem: null,
      });
    }
    const url = new URL("https://graph.microsoft.com/v1.0/me/messages");
    url.searchParams.set("$top", String(NEWEST));
    url.searchParams.set("$select", "subject,from,receivedDateTime,body");
    url.searchParams.set("$orderby", "receivedDateTime desc");
    url.searchParams.set(
      "$filter",
      `receivedDateTime ge ${DateTime.formatIso(DateTime.makeUnsafe(since))}`,
    );
    const response = yield* http.execute(
      HttpClientRequest.get(url).pipe(
        HttpClientRequest.bearerToken(token.access_token),
        HttpClientRequest.setHeader("prefer", 'outlook.body-content-type="text"'),
      ),
    );
    if (response.status !== 200) {
      return yield* refuse("Microsoft did not let BotDeck read this mailbox.");
    }
    const { value } = yield* HttpClientResponse.schemaBodyJson(GraphMessages)(response);
    return value.map((message): Email => ({
      from: message.from?.emailAddress.address ?? "",
      subject: message.subject ?? "",
      text: message.body.content,
      receivedAt: Date.parse(message.receivedDateTime),
    }));
  });

  const isBotsError = Schema.is(BotsError);
  /** One mailbox that cannot be read is noted on it, and the others are still looked in. */
  const readAll = Effect.fnUntraced(function* (since: number) {
    const mailboxes = yield* vault.openMailboxes();
    const read = yield* Effect.forEach(
      mailboxes,
      ({ mailbox, access }) =>
        (access.kind === "imap"
          ? readImap(access, since)
          : readMicrosoft(mailbox, access, since)
        ).pipe(
          Effect.timeout(READ_TIMEOUT),
          Effect.matchEffect({
            onSuccess: (emails) =>
              Effect.as(
                mailbox.problem === null
                  ? Effect.void
                  : vault.updateMailbox(mailbox.id, { problem: null }),
                emails,
              ),
            onFailure: (cause) => {
              const problem = isBotsError(cause) ? cause.message : "The mailbox did not answer.";
              return Effect.as(
                mailbox.problem === problem
                  ? Effect.void
                  : vault.updateMailbox(mailbox.id, { problem }),
                null,
              );
            },
          }),
        ),
      { concurrency: "unbounded" },
    );
    if (read.length === 0) {
      return yield* refuse("No mailbox is connected. The person can connect one in the Vault.");
    }
    if (read.every((emails) => emails === null)) {
      return yield* refuse("No connected mailbox could be read. The Vault says why.");
    }
    return read.flatMap((emails) => emails ?? []);
  }, reading.withPermit);

  const findCode: VaultMailboxes["Service"]["findCode"] = Effect.fn("VaultMailboxes.findCode")(
    function* ({ senders, since, used }) {
      let otherSenders: ReadonlyArray<string> = [];
      for (const seconds of WAITS) {
        yield* Effect.sleep(`${seconds} seconds`);
        const withCode = (yield* readAll(since))
          .toSorted((left, right) => right.receivedAt - left.receivedAt)
          .flatMap((email) => {
            const code = emailCode(email);
            return code === null || used.has(code) ? [] : [{ from: email.from, code }];
          });
        const match = withCode.find(({ from }) => isFrom(from, senders));
        if (match !== undefined) return { found: true, code: match.code };
        otherSenders = [...new Set(withCode.flatMap(({ from }) => senderHost(from) ?? []))];
      }
      return { found: false, otherSenders };
    },
  );

  const connect: VaultMailboxes["Service"]["connect"] = Effect.fn("VaultMailboxes.connect")(
    function* ({ address, host, password }) {
      if (!/^[a-z\d.-]+$/i.test(host)) {
        return yield* refuse("Enter the mail server's name, such as imap.gmail.com.");
      }
      const typed = Redacted.value(password);
      const access = {
        kind: "imap",
        host,
        user: address,
        // Google shows app passwords in groups of four letters, and takes them without the gaps.
        password: /^(?:[a-z]{4} ){3}[a-z]{4}$/i.test(typed) ? typed.replaceAll(" ", "") : typed,
      } as const;
      yield* withImap(access, async () => {}).pipe(
        Effect.timeoutOrElse({
          duration: READ_TIMEOUT,
          orElse: () => Effect.fail(refuse(`The mail server ${host} did not answer.`)),
        }),
      );
      return yield* vault.saveMailbox(address, access);
    },
  );

  const startMicrosoft: VaultMailboxes["Service"]["startMicrosoft"] = Effect.fn(
    "VaultMailboxes.startMicrosoft",
  )(
    function* ({ clientId, tenant }) {
      const text = (bytes: number) => Effect.map(random.randomBytes(bytes), Base64Url.encode);
      const verifier = yield* text(32);
      const state = yield* text(16);
      const challenge = yield* digest.digest(Digest.sha256, new TextEncoder().encode(verifier));
      signIn = {
        clientId,
        tenant,
        state,
        verifier,
        startedAt: yield* Clock.currentTimeMillis,
      };
      const url = new URL(`${MICROSOFT}/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`);
      url.search = new URLSearchParams({
        client_id: clientId,
        response_type: "code",
        redirect_uri: MICROSOFT_REDIRECT,
        scope: MICROSOFT_SCOPE,
        state,
        code_challenge: Base64Url.encode(challenge),
        code_challenge_method: "S256",
        prompt: "select_account",
      }).toString();
      return { url: url.toString() };
    },
    Effect.mapError(
      (cause) =>
        new BotsError({
          code: "internal",
          message: "Could not start the Microsoft sign-in.",
          cause,
        }),
    ),
  );

  const finishMicrosoft: VaultMailboxes["Service"]["finishMicrosoft"] = Effect.fn(
    "VaultMailboxes.finishMicrosoft",
  )(
    function* ({ callbackUrl }) {
      const attempt = signIn;
      if (
        attempt === undefined ||
        (yield* Clock.currentTimeMillis) - attempt.startedAt > SIGN_IN_TTL_MS
      ) {
        return yield* refuse("That sign-in has run out. Start it again.");
      }
      const pasted = Redacted.value(callbackUrl).trim();
      const params = URL.canParse(pasted) ? new URL(pasted).searchParams : new URLSearchParams();
      const code = params.get("code");
      if (params.get("state") !== attempt.state || code === null) {
        return yield* refuse(
          "That is not the address from this sign-in. Copy the whole address, starting with http://localhost.",
        );
      }
      signIn = undefined;
      const token = yield* microsoftToken(attempt, {
        grant_type: "authorization_code",
        code,
        redirect_uri: MICROSOFT_REDIRECT,
        code_verifier: attempt.verifier,
      });
      if (token.refresh_token === undefined || token.id_token === undefined) {
        return yield* refuse("Microsoft did not allow BotDeck to stay signed in. Try again.");
      }
      // Straight from Microsoft over TLS, so its signature needs no check.
      const payload = Buffer.from(token.id_token.split(".")[1] ?? "", "base64url").toString("utf8");
      const claims = yield* decodeClaims(payload);
      return yield* vault.saveMailbox(
        claims.preferred_username ?? claims.email ?? "Microsoft mailbox",
        {
          kind: "microsoft",
          clientId: attempt.clientId,
          tenant: attempt.tenant,
          refreshToken: token.refresh_token,
        },
      );
    },
    Effect.mapError((cause) =>
      isBotsError(cause)
        ? cause
        : new BotsError({
            code: "internal",
            message: "Microsoft could not be reached. Try again.",
            cause,
          }),
    ),
  );

  return VaultMailboxes.of({ connect, startMicrosoft, finishMicrosoft, findCode });
});

export const layer = Layer.effect(VaultMailboxes, make);
