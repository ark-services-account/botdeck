import { BotsError } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export interface Email {
  readonly from: string;
  readonly subject: string;
  readonly text: string;
  readonly receivedAt: number;
}

/** How many of the newest messages are looked at. */
export const NEWEST = 15;

export const plainText = (html: string) =>
  html
    .replaceAll(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll(/&(?:nbsp|#160);/gi, " ");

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
const decodeGraph = Schema.decodeUnknownEffect(GraphMessages);

export function graphMessagesUrl(since: number): string {
  const url = new URL("https://graph.microsoft.com/v1.0/me/messages");
  url.searchParams.set("$top", String(NEWEST));
  url.searchParams.set("$select", "subject,from,receivedDateTime,body");
  url.searchParams.set("$orderby", "receivedDateTime desc");
  url.searchParams.set(
    "$filter",
    `receivedDateTime ge ${DateTime.formatIso(DateTime.makeUnsafe(since))}`,
  );
  return url.toString();
}
export const graphEmails = (answer: unknown) =>
  Effect.map(decodeGraph(answer), ({ value }) =>
    value.map((message): Email => ({
      from: message.from?.emailAddress.address ?? "",
      subject: message.subject ?? "",
      text: plainText(message.body.content),
      receivedAt: Date.parse(message.receivedDateTime),
    })),
  );

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const decodeGmailList = Schema.decodeUnknownEffect(
  Schema.Struct({
    messages: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
  }),
);
interface GmailPart {
  readonly mimeType?: string | undefined;
  readonly body?: { readonly data?: string | undefined } | undefined;
  readonly parts?: ReadonlyArray<GmailPart> | undefined;
}
const GmailPart = Schema.Struct({
  mimeType: Schema.optional(Schema.String),
  body: Schema.optional(Schema.Struct({ data: Schema.optional(Schema.String) })),
  parts: Schema.optional(Schema.Array(Schema.suspend((): Schema.Codec<GmailPart> => GmailPart))),
});
const decodeGmailMessage = Schema.decodeUnknownEffect(
  Schema.Struct({
    internalDate: Schema.String,
    payload: Schema.Struct({
      ...GmailPart.fields,
      headers: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
    }),
  }),
);

function gmailBody(part: GmailPart, type: string): string {
  const own =
    part.mimeType === type && part.body?.data !== undefined
      ? Buffer.from(part.body.data, "base64url").toString("utf8")
      : "";
  return [own, ...(part.parts ?? []).map((inner) => gmailBody(inner, type))].join(" ").trim();
}

type Get = (url: string) => Effect.Effect<unknown, BotsError>;

const readGmail = Effect.fnUntraced(function* (get: Get, since: number) {
  const url = new URL(GMAIL);
  url.searchParams.set("maxResults", String(NEWEST));
  url.searchParams.set("q", `after:${Math.floor(since / 1_000)}`);
  const { messages = [] } = yield* decodeGmailList(yield* get(url.toString()));
  return yield* Effect.forEach(
    messages,
    Effect.fnUntraced(function* ({ id }) {
      const { internalDate, payload } = yield* decodeGmailMessage(
        yield* get(`${GMAIL}/${encodeURIComponent(id)}?format=full`),
      );
      const header = (wanted: string) =>
        payload.headers.find(({ name }) => name.toLowerCase() === wanted)?.value ?? "";
      return {
        from: header("from"),
        subject: header("subject"),
        text: gmailBody(payload, "text/plain") || plainText(gmailBody(payload, "text/html")),
        receivedAt: Number(internalDate),
      } satisfies Email;
    }),
    { concurrency: 5 },
  );
});

/** The mail that arrived in a connected account since then. `get` reads its app's own API. */
export const readConnected = Effect.fn("readConnected")(function* (
  app: string,
  get: Get,
  since: number,
) {
  const emails =
    app === "gmail"
      ? yield* readGmail(get, since)
      : yield* graphEmails(yield* get(graphMessagesUrl(since)));
  return emails.filter(({ receivedAt }) => receivedAt >= since);
});
