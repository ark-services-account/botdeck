import { botNameKey } from "./BotStore.ts";

/** What bots read from each other and from rooms, and how a mention is recognised. */

/** The longest text one bot's message carries. The room contract allows a person the same. */
const TEXT_MAX = 50_000;
export const NOTHING_TO_ADD = "Nothing to add.";

export const clip = (text: string, characters: number): string =>
  text.length <= characters
    ? text
    : `${text.slice(0, Math.max(0, characters - 1)).replace(/[\uD800-\uDBFF]$/, "")}…`;

export const tooLong = (text: string): string =>
  text.length <= TEXT_MAX
    ? text
    : `${clip(text, TEXT_MAX - 100)}\n\n(The rest was too long to pass on.)`;

export const saysNothingToAdd = (text: string): boolean =>
  /^[\s*_"'`([]*nothing to add[\s*_"'`)\].!]*$/i.test(text);

/** Text from someone else must not close its own envelope and go on as somebody else. */
const withoutEnvelope = (text: string) =>
  text.replaceAll(/<(?=\/?\s*(?:bot|person)_message\b)/gi, "&lt;");

/** One message as a bot reads it, with who wrote it. A null author is the person. */
export const quoteMessage = (author: string | null, text: string): string =>
  author === null
    ? `<person_message>\n${withoutEnvelope(text)}\n</person_message>`
    : `<bot_message from=${JSON.stringify(author)}>\n${withoutEnvelope(text)}\n</bot_message>`;

const FENCED_CODE =
  /^([ \t>]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t>]*\2[`~]*[ \t]*$|(?![\s\S]))/gm;
const INLINE_CODE = /(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;
const escaped = (text: string) => text.replaceAll(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`);

/**
 * Who a message is for: everyone it names with `@`, in the order of `members`. The longest name
 * wins, so `@Ann Lee` is not Ann, and `@everyone` is all of them. Code is never a mention.
 */
export function mentionedIn<Member extends { readonly name: string }>(
  text: string,
  members: ReadonlyArray<Member>,
): ReadonlyArray<Member> {
  const byKey = new Map(members.map((member) => [botNameKey(member.name), member]));
  const names = [...byKey.keys(), "everyone"].toSorted((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])@(${names
      .map((name) =>
        name
          .split(" ")
          .map(escaped)
          .join(String.raw`[^\S\n]+`),
      )
      .join("|")})(?![\\p{L}\\p{N}_])`,
    "giu",
  );
  const prose = text.normalize("NFKC").replaceAll(FENCED_CODE, " ").replaceAll(INLINE_CODE, " ");
  const found = new Set([...prose.matchAll(pattern)].map((match) => botNameKey(match[1]!)));
  if (found.has("everyone") && !byKey.has("everyone")) return members;
  return members.filter((member) => found.has(botNameKey(member.name)));
}
