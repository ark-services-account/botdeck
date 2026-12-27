import type { Bot, BotId, BotsSnapshot, EnvironmentId, ServerProvider } from "@t3tools/contracts";

export interface HiddenBotScope {
  /** `environmentId:projectId` of each environment's bot computer. */
  readonly projectKeys: ReadonlySet<string>;
  /** `environmentId:threadId` of home and room threads. */
  readonly threadKeys: ReadonlySet<string>;
}

/** The scope as last seen, so bot threads do not flash up in ordinary lists while a page loads. */
export interface RememberedBotScope {
  readonly projectKeys: ReadonlyArray<string>;
  readonly threadKeys: ReadonlyArray<string>;
}

export const NOTHING_REMEMBERED: RememberedBotScope = { projectKeys: [], threadKeys: [] };

// The server roots the shared computer in its state folder. The path is known as soon as projects
// are, so a device that has never opened the app does not list the computer while bots load.
const COMPUTER_ROOT = /[\\/](?:userdata|dev)[\\/]computer[\\/]?$/;

const scopedId = (environmentId: string, id: string) => `${environmentId}:${id}`;

export function isBotThread(
  scope: HiddenBotScope,
  thread: {
    readonly environmentId: string;
    readonly id: string;
    readonly projectId: string | null;
  },
): boolean {
  return (
    scope.threadKeys.has(scopedId(thread.environmentId, thread.id)) ||
    (thread.projectId !== null &&
      scope.projectKeys.has(scopedId(thread.environmentId, thread.projectId)))
  );
}

export function buildHiddenBotScope(
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly snapshot: Pick<BotsSnapshot, "bots" | "computerProjectId" | "roomThreadIds"> | null;
  }>,
  /** Stands in for environments whose bots have not arrived yet. */
  remembered: RememberedBotScope = NOTHING_REMEMBERED,
  projects: ReadonlyArray<{
    readonly environmentId: string;
    readonly id: string;
    readonly workspaceRoot: string;
  }> = [],
): HiddenBotScope {
  const projectKeys = new Set<string>();
  const threadKeys = new Set<string>();
  for (const { environmentId, snapshot } of environments) {
    if (snapshot === null) {
      const mine = (key: string) => key.startsWith(scopedId(environmentId, ""));
      for (const key of remembered.projectKeys.filter(mine)) projectKeys.add(key);
      for (const key of remembered.threadKeys.filter(mine)) threadKeys.add(key);
      continue;
    }
    if (snapshot.computerProjectId !== null)
      projectKeys.add(scopedId(environmentId, snapshot.computerProjectId));
    for (const bot of snapshot.bots) threadKeys.add(scopedId(environmentId, bot.threadId));
    for (const threadId of snapshot.roomThreadIds)
      threadKeys.add(scopedId(environmentId, threadId));
  }
  for (const { environmentId, id, workspaceRoot } of projects)
    if (COMPUTER_ROOT.test(workspaceRoot)) projectKeys.add(scopedId(environmentId, id));
  return { projectKeys, threadKeys };
}

export function withoutBotProjects<
  P extends { readonly environmentId: string; readonly id: string },
>(projects: ReadonlyArray<P>, scope: HiddenBotScope): ReadonlyArray<P> {
  if (scope.projectKeys.size === 0) return projects;
  return projects.filter(
    ({ environmentId, id }) => !scope.projectKeys.has(scopedId(environmentId, id)),
  );
}

export function withoutBotThreads<
  T extends { readonly environmentId: string; readonly id: string; readonly projectId: string },
>(threads: ReadonlyArray<T>, scope: HiddenBotScope): ReadonlyArray<T> {
  if (scope.projectKeys.size === 0 && scope.threadKeys.size === 0) return threads;
  return threads.filter((thread) => !isBotThread(scope, thread));
}

type Mentionable = Pick<Bot, "id" | "name"> | typeof EVERYONE;

export interface MentionQuery {
  /** Index of the `@`. */
  readonly start: number;
  readonly query: string;
}

/** The mention being typed at the caret, or null. Names can hold spaces, so a query can too. */
export function mentionAtCaret(
  text: string,
  caret: number,
  names: ReadonlyArray<string>,
): MentionQuery | null {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("@");
  if (start === -1 || (start > 0 && !/[\s(]/.test(before[start - 1]!))) return null;
  const query = before.slice(start + 1).toLowerCase();
  if (query.includes("\n")) return null;
  return names.some((name) => name.toLowerCase().startsWith(query)) ? { start, query } : null;
}

/** `@everyone` asks each member of a room. */
export const EVERYONE = { id: "everyone", name: "everyone" } as const;

export type MessageSegment =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "mention"; readonly text: string; readonly bot: Mentionable };

/** Splits `@name` mentions out of a message. The longest name wins, so "Ann Lee" beats "Ann". */
export function splitMentions(
  text: string,
  bots: ReadonlyArray<Mentionable>,
): ReadonlyArray<MessageSegment> {
  const longestFirst = [...bots].sort((a, b) => b.name.length - a.name.length);
  const lower = text.toLowerCase();
  const segments: MessageSegment[] = [];
  let plainFrom = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== "@" || (index > 0 && /[\p{L}\p{N}]/u.test(text[index - 1]!))) continue;
    const bot = longestFirst.find(({ name }) => {
      const end = index + 1 + name.length;
      return (
        lower.startsWith(name.toLowerCase(), index + 1) && !/[\p{L}\p{N}]/u.test(text[end] ?? "")
      );
    });
    if (!bot) continue;
    const end = index + 1 + bot.name.length;
    if (index > plainFrom) segments.push({ type: "text", text: text.slice(plainFrom, index) });
    segments.push({ type: "mention", text: text.slice(index, end), bot });
    plainFrom = end;
    index = end - 1;
  }
  if (plainFrom < text.length) segments.push({ type: "text", text: text.slice(plainFrom) });
  return segments;
}

/** Keeps the lead a member: the first member left takes over when the lead is removed. */
export function toggleRoomMember(
  members: ReadonlyArray<BotId>,
  leadBotId: BotId | null,
  botId: BotId,
): { readonly memberIds: ReadonlyArray<BotId>; readonly leadBotId: BotId | null } {
  const memberIds = members.includes(botId)
    ? members.filter((id) => id !== botId)
    : [...members, botId];
  return {
    memberIds,
    leadBotId:
      leadBotId !== null && memberIds.includes(leadBotId) ? leadBotId : (memberIds[0] ?? null),
  };
}

export type BotStatus = "needs-you" | "working" | "stuck" | "paused" | "offline" | "available";

/** What the person most needs to know, first match wins. */
export function resolveBotStatus(input: {
  readonly connected: boolean;
  readonly needsYou: boolean;
  readonly working: boolean;
  readonly failed: boolean;
  readonly paused: boolean;
}): BotStatus {
  if (!input.connected) return "offline";
  if (input.needsYou) return "needs-you";
  if (input.working) return "working";
  if (input.failed) return "stuck";
  return input.paused ? "paused" : "available";
}

/** The first line of a brief as plain text, for one-line previews. */
export function previewLine(markdown: string): string {
  const line = markdown
    .split("\n")
    .map((text) =>
      text
        .replace(/^\s*(?:[#>]+|[-*+]|\d+\.)\s+/, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[*_`~]{1,3}(\S(?:.*?\S)?)[*_`~]{1,3}/g, "$1")
        .trim(),
    )
    .find((text) => text !== "" && !/^(?:`{3}|-{3}|\|)/.test(text));
  return (line ?? "").slice(0, 200);
}

/**
 * What the person and teammates wrote, without the lines the server puts round it for the bot that
 * reads it. `directText`, `prepare` and `quoteMessage` on the server write that envelope.
 */
export function withoutBotEnvelope(text: string): string {
  const said = [
    ...text.matchAll(
      /^<(person|bot)_message(?: from=("(?:[^"\\]|\\.)*"))?>\n([\s\S]*?)\n<\/\1_message>$/gm,
    ),
  ];
  if (said.length === 0) return text;
  return said
    .map(([, , from, words = ""]) => {
      const plain = words.replaceAll(/&lt;(?=\/?\s*(?:bot|person)_message\b)/gi, "<");
      return from === undefined || said.length === 1
        ? plain
        : `**${String(JSON.parse(from))}:** ${plain}`;
    })
    .join("\n\n");
}

/**
 * Whether a message may go to a signed-out provider all the same. The server notices the lost
 * sign-in only when it tries, and then hands the message to the bot's next model.
 */
export const hasBackupForSignIn = (
  bot: Pick<Bot, "fallbacks"> | undefined,
  provider: Pick<ServerProvider, "installed" | "auth"> | undefined,
): boolean =>
  bot !== undefined &&
  bot.fallbacks.length > 0 &&
  provider?.installed === true &&
  provider.auth.status === "unauthenticated";

export const dayPart = (hour: number): "morning" | "afternoon" | "evening" =>
  hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 18 ? "afternoon" : "evening";

/** Who the home screen writes to: the last bot picked, else the first whose computer is there. */
export const addressedBot = <E extends { readonly bot: { readonly id: string } }>(
  bots: ReadonlyArray<E>,
  lastBotId: string,
  isConnected: (entry: E) => boolean,
): E | null =>
  bots.find(({ bot }) => bot.id === lastBotId) ?? bots.find(isConnected) ?? bots[0] ?? null;
