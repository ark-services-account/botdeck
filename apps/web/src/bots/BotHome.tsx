import { Link, useLocation } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { RelativeTime } from "../components/RelativeTime";
import { BotAvatar, BotAvatarStack } from "./BotAvatar";
import { openBotDialog } from "./botDialogs";
import { previewLine } from "./bots.logic";
import {
  HomeGreeting,
  HomeTabs,
  HomeNewBotCard,
  HomeCard,
  HomeTemplates,
  homeCardClass,
  homeCardLinkClass,
  homeRecentClass,
} from "./BotHomeView";
import { GeneralComposer } from "./GeneralComposer";
import { HomeComposer } from "./HomeComposer";
import { botsBelow, groupNames, inBotPicker } from "./orgChart";
import { type BotEntry, type RoomEntry, useRecentChats, useRoomMembers } from "./state";
import { BOT_STATUS_LABELS, useBotPresence } from "./useBotPresence";

/** Where somebody with bots starts: say something, pick a bot, or go back to a chat. */
export function BotHome({ bots }: { bots: ReadonlyArray<BotEntry> }) {
  const location = useLocation();
  const [recipient, setRecipient] = useState<typeof location | null>(null);
  const direct = recipient === location;
  const choices = bots.filter(inBotPicker);
  return (
    <div className="mx-auto flex w-full max-w-[45rem] flex-col gap-10 px-4 pt-8 sm:pt-20 pb-16 sm:px-6">
      <div className="flex flex-col gap-6">
        <HomeGreeting />
        {choices.length > 0 && (
          <HomeTabs direct={direct} onChange={(value) => setRecipient(value ? location : null)} />
        )}
        {direct && choices.length > 0 ? <HomeComposer bots={choices} /> : <GeneralComposer />}
      </div>
      {bots.length > 0 && <BotCards bots={bots} choices={choices} />}
      <RecentChats />
      <HomeTemplates
        onPick={(template) => openBotDialog({ kind: "create-bot", templateId: template.id })}
      />
    </div>
  );
}

function BotCards({
  bots,
  choices,
}: {
  bots: ReadonlyArray<BotEntry>;
  choices: ReadonlyArray<BotEntry>;
}) {
  const gt = useGT();
  const groups = [...new Set(choices.map(({ environmentId }) => environmentId))].flatMap((id) => {
    const team = choices.filter(({ environmentId }) => environmentId === id);
    return [null, ...groupNames(team)].flatMap((name) => {
      const entries = team.filter(({ bot }) => bot.group === name);
      return entries.length ? [{ name, entries, key: `${id}:${name ?? ""}` }] : [];
    });
  });
  return (
    <section aria-label={gt`Your bots`} className="flex flex-col gap-5">
      {!groups.length && (
        <ul className="flex justify-center">
          <HomeNewBotCard onClick={() => openBotDialog({ kind: "create-bot" })} />
        </ul>
      )}
      {groups.map(({ key, name, entries }) => (
        <div key={key} className="flex flex-col gap-2.5">
          {name === null ? null : (
            <h2 className="px-3 text-xs font-medium text-muted-foreground">{name}</h2>
          )}
          <ul className="flex flex-wrap justify-center gap-2.5">
            {entries.map((entry) => (
              <BotCard key={entry.bot.id} entry={entry} below={botsBelow(bots, entry).length} />
            ))}
            {key === groups.at(-1)?.key ? (
              <HomeNewBotCard onClick={() => openBotDialog({ kind: "create-bot" })} />
            ) : null}
          </ul>
        </div>
      ))}
    </section>
  );
}

function BotCard({ entry, below }: { entry: BotEntry; below: number }) {
  const gt = useGT();
  const m = useMessages();
  const { bot } = entry;
  const { status, unread } = useBotPresence(entry);
  const quiet = status === "available";
  return (
    <li className={homeCardClass}>
      <Link to="/bots/$botId" params={{ botId: bot.id }} className={homeCardLinkClass}>
        <HomeCard
          avatar={bot.avatar}
          name={bot.name}
          title={(quiet ? bot.title.trim() : "") || m(BOT_STATUS_LABELS[status])}
          status={status}
          unread={unread}
          dimmed={bot.paused}
        >
          {below === 0 ? null : (
            <span className="text-xs text-muted-foreground">
              {below === 1 ? gt`1 sub-bot` : gt`${{ count: below }} sub-bots`}
            </span>
          )}
        </HomeCard>
      </Link>
    </li>
  );
}

function RecentChats() {
  const recent = useRecentChats();
  if (recent.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h2 className="px-3 text-xs font-medium text-muted-foreground">
        <T>Recent chats</T>
      </h2>
      <ul className="flex flex-col">
        {recent.map((chat) =>
          chat.kind === "bot" ? (
            <RecentBot key={chat.entry.bot.id} entry={chat.entry} at={chat.at} />
          ) : (
            <RecentRoom key={chat.entry.room.id} entry={chat.entry} at={chat.at} />
          ),
        )}
      </ul>
    </section>
  );
}

function RecentBot({ entry, at }: { entry: BotEntry; at: string }) {
  const m = useMessages();
  const { bot } = entry;
  const { request, status } = useBotPresence(entry);
  return (
    <li>
      <Link to="/bots/$botId" params={{ botId: bot.id }} className={homeRecentClass}>
        <span className="flex w-10 shrink-0 justify-center">
          <BotAvatar avatar={bot.avatar} size="sm" />
        </span>
        <RecentLines
          title={bot.name}
          line={request ?? (status === "available" ? bot.title : m(BOT_STATUS_LABELS[status]))}
          at={at}
        />
      </Link>
    </li>
  );
}

function RecentRoom({ entry, at }: { entry: RoomEntry; at: string }) {
  const { room } = entry;
  return (
    <li>
      <Link to="/rooms/$roomId" params={{ roomId: room.id }} className={homeRecentClass}>
        <span className="flex w-10 shrink-0 justify-center">
          <BotAvatarStack bots={useRoomMembers(entry)} size="xs" />
        </span>
        <RecentLines title={room.name} line={previewLine(room.lastMessagePreview)} at={at} />
      </Link>
    </li>
  );
}

function RecentLines({ title, line, at }: { title: ReactNode; line: string; at: string }) {
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium">{title}</span>
        <span className="truncate text-sm text-muted-foreground">{line}</span>
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        <RelativeTime timestamp={at} />
      </span>
    </>
  );
}
