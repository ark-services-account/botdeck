import { useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type {
  Bot,
  BotActivity,
  BotId,
  BotInboxItem,
  BotRoom,
  BotRule,
  BotsSnapshot,
  EnvironmentId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect } from "react";

import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { environmentPresentations } from "../state/presentation";
import { environmentProjects } from "../state/projects";
import { serverEnvironment } from "../state/server";
import { environmentThreadShells } from "../state/threads";
import { setBotThreadLookup } from "./botThreads";
import {
  buildHiddenBotScope,
  isBotThread,
  NOTHING_REMEMBERED,
  type HiddenBotScope,
} from "./bots.logic";

export interface BotEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
}

export interface BotEntry {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
}

export interface RoomEntry {
  readonly environmentId: EnvironmentId;
  readonly room: BotRoom;
}

export interface InboxEntry {
  readonly environmentId: EnvironmentId;
  readonly item: BotInboxItem;
  readonly bot: Bot | null;
}

const held = <A>(label: string, read: (get: Atom.AtomContext) => A) =>
  Atom.make(read).pipe(Atom.withEquality(Equal.equals), Atom.withLabel(`web-bots:${label}`));

/** Every environment in the catalog, in the order the app lists them. */
const botEnvironmentsAtom = held("environments", (get): ReadonlyArray<BotEnvironment> =>
  [...get(environmentPresentations.presentationsAtom)].map(([environmentId, presentation]) => ({
    environmentId,
    label: presentation.entry.target.label,
    connected: presentation.connection.phase === "connected",
  })),
);

const liveAtom = (environmentId: EnvironmentId) =>
  serverEnvironment.botsLive({ environmentId, input: {} });

const liveListAtom = environmentAtomList("web-bots:live", liveAtom);

interface EnvironmentBots {
  readonly environmentId: EnvironmentId;
  readonly snapshot: BotsSnapshot | null;
  readonly failed: boolean;
}

/** One snapshot per environment. An environment that cannot serve bots counts as failed, not empty. */
const environmentBotsAtom = held("snapshots", (get): ReadonlyArray<EnvironmentBots> => {
  const ids = get(botEnvironmentsAtom).map(({ environmentId }) => environmentId);
  const results = get(liveListAtom(environmentIdsKey(ids)));
  return ids.map((environmentId, index) => {
    const result = results[index]!;
    return {
      environmentId,
      snapshot: AsyncResult.getOrElse(result, () => null),
      failed: result._tag === "Failure",
    };
  });
});

const bySortOrder = (left: Bot, right: Bot) =>
  left.sortOrder - right.sortOrder || left.name.localeCompare(right.name);

export const botEntriesAtom = held("entries", (get): ReadonlyArray<BotEntry> =>
  get(environmentBotsAtom).flatMap(({ environmentId, snapshot }) =>
    [...(snapshot?.bots ?? [])].sort(bySortOrder).map((bot) => ({ environmentId, bot })),
  ),
);

const byLastMessage = (left: BotRoom, right: BotRoom) =>
  (right.lastMessageAt ?? right.createdAt).localeCompare(left.lastMessageAt ?? left.createdAt);

export const roomEntriesAtom = held("rooms", (get): ReadonlyArray<RoomEntry> =>
  get(environmentBotsAtom).flatMap(({ environmentId, snapshot }) =>
    [...(snapshot?.rooms ?? [])].sort(byLastMessage).map((room) => ({ environmentId, room })),
  ),
);

export type RecentChat =
  | { readonly kind: "bot"; readonly entry: BotEntry; readonly at: string }
  | { readonly kind: "room"; readonly entry: RoomEntry; readonly at: string };

const RECENT_CHATS = 6;

type ActiveShell = {
  readonly latestRun: {
    readonly completedAt: string | null;
    readonly requestedAt: string | null;
  } | null;
};

/** When a bot last did something, or null when nobody has written to it yet. */
export const botLastActiveAt = (shell: ActiveShell | null) =>
  shell?.latestRun?.completedAt ?? shell?.latestRun?.requestedAt ?? null;

/** Bot chats and rooms together, newest first. Quiet shells, so a streaming reply moves nothing. */
const recentChatsAtom = held("recent", (get): ReadonlyArray<RecentChat> =>
  [
    ...get(botEntriesAtom).flatMap((entry): ReadonlyArray<RecentChat> => {
      const at = botLastActiveAt(
        get(
          environmentThreadShells.quietThreadShellAtom({
            environmentId: entry.environmentId,
            threadId: entry.bot.threadId,
          }),
        ),
      );
      return at === null ? [] : [{ kind: "bot", entry, at }];
    }),
    ...get(roomEntriesAtom).flatMap((entry): ReadonlyArray<RecentChat> =>
      entry.room.lastMessageAt ? [{ kind: "room", entry, at: entry.room.lastMessageAt }] : [],
    ),
  ]
    .sort((left, right) => right.at.localeCompare(left.at))
    .slice(0, RECENT_CHATS),
);

const inboxEntriesAtom = held("inbox", (get): ReadonlyArray<InboxEntry> =>
  get(environmentBotsAtom)
    .flatMap(({ environmentId, snapshot }) =>
      (snapshot?.inbox ?? []).map((item) => ({
        environmentId,
        item,
        bot: snapshot?.bots.find((bot) => bot.id === item.botId) ?? null,
      })),
    )
    .sort((left, right) => left.item.createdAt.localeCompare(right.item.createdAt)),
);

const inboxCountAtom = held("inbox-count", (get) => get(inboxEntriesAtom).length);

const botEntryAtom = Atom.family((botId: string) =>
  held(
    `entry:${botId}`,
    (get): BotEntry | null => get(botEntriesAtom).find(({ bot }) => bot.id === botId) ?? null,
  ),
);

const botThreadAtom = Atom.family((botId: string) =>
  held(`thread:${botId}`, (get): ScopedThreadRef | null => {
    const entry = get(botEntryAtom(botId));
    return entry && { environmentId: entry.environmentId, threadId: entry.bot.threadId };
  }),
);

const roomEntryAtom = Atom.family((roomId: string) =>
  held(
    `room:${roomId}`,
    (get): RoomEntry | null => get(roomEntriesAtom).find(({ room }) => room.id === roomId) ?? null,
  ),
);

const botByThreadAtom = Atom.family((key: string) =>
  held(
    `by-thread:${key}`,
    (get): BotEntry | null =>
      get(botEntriesAtom).find(
        ({ environmentId, bot }) => threadKey({ environmentId, threadId: bot.threadId }) === key,
      ) ?? null,
  ),
);

const botRequestAtom = Atom.family((botId: string) =>
  held(
    `request:${botId}`,
    (get) => get(inboxEntriesAtom).find(({ item }) => item.botId === botId)?.item.summary ?? null,
  ),
);

const NO_RULES: ReadonlyArray<BotRule> = Object.freeze([]);
const NO_ACTIVITY: ReadonlyArray<BotActivity> = Object.freeze([]);

export const snapshotAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => AsyncResult.getOrElse(get(liveAtom(environmentId)), () => null)).pipe(
    Atom.withLabel(`web-bots:snapshot:${environmentId}`),
  ),
);

const rulesAtom = Atom.family((environmentId: EnvironmentId) =>
  held(`rules:${environmentId}`, (get) => get(snapshotAtom(environmentId))?.rules ?? NO_RULES),
);

const activityAtom = Atom.family((environmentId: EnvironmentId) =>
  held(
    `activity:${environmentId}`,
    (get) => get(snapshotAtom(environmentId))?.activity ?? NO_ACTIVITY,
  ),
);

const EMPTY_ENTRY_ATOM = Atom.make(null).pipe(Atom.withLabel("web-bots:none"));

const REMEMBERED_SCOPE_KEY = "botdeck:hidden-bot-scope:v1";
const RememberedScopeSchema = Schema.Struct({
  projectKeys: Schema.Array(Schema.String),
  threadKeys: Schema.Array(Schema.String),
});

/** Keeps the scope for the next page load, which draws cached threads before the bots arrive. */
export function useRememberHiddenBotScope(): void {
  const scope = useAtomValue(hiddenBotScopeAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes to browser storage, not state
  useEffect(() => {
    writeLocalStorageValue(
      REMEMBERED_SCOPE_KEY,
      { projectKeys: [...scope.projectKeys], threadKeys: [...scope.threadKeys] },
      NOTHING_REMEMBERED,
      RememberedScopeSchema,
    );
  }, [scope]);
}

/** What ordinary project and thread lists leave out: the bots' computer, home and room threads. */
export const hiddenBotScopeAtom = held("hidden-scope", (get): HiddenBotScope =>
  buildHiddenBotScope(
    get(environmentBotsAtom),
    readLocalStorageValue(REMEMBERED_SCOPE_KEY, NOTHING_REMEMBERED, RememberedScopeSchema),
    get(environmentProjects.projectsAtom),
  ),
);

export type BotsLoadState = "loading" | "ready" | "offline" | "failed";

const loadStateAtom = held("load-state", (get): BotsLoadState => {
  const environments = get(botEnvironmentsAtom);
  const loaded = get(environmentBotsAtom);
  if (loaded.some(({ snapshot }) => snapshot !== null)) return "ready";
  if (environments.length > 0 && environments.every(({ connected }) => !connected))
    return "offline";
  if (loaded.length > 0 && loaded.every(({ failed }) => failed)) return "failed";
  return "loading";
});

setBotThreadLookup((botId) => appAtomRegistry.get(botThreadAtom(botId)));

export const useBotEnvironments = () => useAtomValue(botEnvironmentsAtom);
export const useBotEntries = () => useAtomValue(botEntriesAtom);
export const useRoomEntries = () => useAtomValue(roomEntriesAtom);
export const useRecentChats = () => useAtomValue(recentChatsAtom);
export const useInboxEntries = () => useAtomValue(inboxEntriesAtom);
export const useInboxCount = () => useAtomValue(inboxCountAtom);
export const useBotsLoadState = () => useAtomValue(loadStateAtom);
/** What the bot has waited on longest, or null when it needs nothing. */
export const useBotRequest = (botId: BotId) => useAtomValue(botRequestAtom(botId));
export const useBotRules = (environmentId: EnvironmentId) => useAtomValue(rulesAtom(environmentId));
export const useBotActivity = (environmentId: EnvironmentId) =>
  useAtomValue(activityAtom(environmentId));

export function useBotEntry(botId: string | null | undefined): BotEntry | null {
  return useAtomValue(botId ? botEntryAtom(botId) : EMPTY_ENTRY_ATOM);
}

export function useBotThreadRef(botId: string | null | undefined): ScopedThreadRef | null {
  return useAtomValue(botId ? botThreadAtom(botId) : EMPTY_ENTRY_ATOM);
}

export function useRoomMembers({ environmentId, room }: RoomEntry): ReadonlyArray<Bot> {
  const bots = useBotEntries();
  return room.memberIds.flatMap((id) =>
    bots.flatMap((item) =>
      item.environmentId === environmentId && item.bot.id === id ? [item.bot] : [],
    ),
  );
}

export function useRoomEntry(roomId: string): RoomEntry | null {
  return useAtomValue(roomEntryAtom(roomId));
}

/** The bot whose home thread this is, or null for every other thread. */
export function useBotForThread(ref: ScopedThreadRef | null): BotEntry | null {
  return useAtomValue(ref === null ? EMPTY_ENTRY_ATOM : botByThreadAtom(threadKey(ref)));
}

/** Whether the thread is work the bots do on their shared computer, a home thread included. */
export function useIsBotThread(ref: ScopedThreadRef | null, projectId: string | null): boolean {
  return useAtomValue(
    hiddenBotScopeAtom,
    (scope) =>
      ref !== null &&
      isBotThread(scope, { environmentId: ref.environmentId, id: ref.threadId, projectId }),
  );
}
