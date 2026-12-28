import { Link, useLocation } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { RelativeTime } from "../components/RelativeTime";
import { cn } from "../lib/utils";
import { BotAvatar, BotAvatarStack } from "./BotAvatar";
import { openBotDialog } from "./botDialogs";
import { dayPart, previewLine } from "./bots.logic";
import { BOT_TEMPLATES } from "./botTemplates";
import { GeneralComposer } from "./GeneralComposer";
import { HomeComposer } from "./HomeComposer";
import { botsBelow, orgChart } from "./orgChart";
import { type BotEntry, type RoomEntry, useRecentChats, useRoomMembers } from "./state";
import { BOT_STATUS_LABELS, useBotPresence } from "./useBotPresence";

/** Two to a row on a phone and five beside a desk, with a short last row kept in the middle. */
const cardClass = "w-[calc((100%-0.625rem)/2)] sm:w-[calc((100%-2.5rem)/5)]";

const rowClass =
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-safe:transition-colors";

/** Where somebody with bots starts: say something, pick a bot, or go back to a chat. */
export function BotHome({ bots }: { bots: ReadonlyArray<BotEntry> }) {
  const location = useLocation();
  const [recipient, setRecipient] = useState<typeof location | null>(null);
  const direct = recipient === location;
  return (
    <div className="mx-auto flex w-full max-w-[45rem] flex-col gap-10 px-4 pt-8 sm:pt-20 pb-16 sm:px-6">
      <div className="flex flex-col gap-6">
        <div className="flex flex-col items-center gap-4">
          <img src="/icon.svg" width="48" height="48" alt="BotDeck" />
          <Greeting />
        </div>
        {bots.length > 0 && (
          <div className="mx-auto flex rounded-full bg-muted p-1">
            {[false, true].map((value) => (
              <button
                key={String(value)}
                type="button"
                aria-pressed={direct === value}
                onClick={() => setRecipient(value ? location : null)}
                className="cursor-pointer rounded-full px-4 py-1.5 text-sm text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm"
              >
                {value ? <T>Message a bot</T> : <T>General chat</T>}
              </button>
            ))}
          </div>
        )}
        {direct && bots.length > 0 ? <HomeComposer bots={bots} /> : <GeneralComposer />}
      </div>
      {bots.length > 0 && <BotCards bots={bots} />}
      <RecentChats />
      <MoreBots />
    </div>
  );
}

function Greeting() {
  const [part] = useState(() => dayPart(new Date().getHours()));
  return (
    <h1 className="font-reading text-center text-3xl leading-tight tracking-tight text-balance sm:text-4xl">
      {part === "morning" ? (
        <T>Good morning</T>
      ) : part === "afternoon" ? (
        <T>Good afternoon</T>
      ) : (
        <T>Good evening</T>
      )}
    </h1>
  );
}

/** Only the bots at the top of the org chart. The rest are counted on the card of the bot above. */
function BotCards({ bots }: { bots: ReadonlyArray<BotEntry> }) {
  const gt = useGT();
  const groups = [...new Set(bots.map(({ environmentId }) => environmentId))].flatMap((id) =>
    orgChart(bots.filter(({ environmentId }) => environmentId === id)).map((group) => ({
      ...group,
      key: `${id}:${group.name ?? ""}`,
    })),
  );
  return (
    <section aria-label={gt`Your bots`} className="flex flex-col gap-5">
      {groups.map(({ key, name, nodes }) => (
        <div key={key} className="flex flex-col gap-2.5">
          {name === null ? null : (
            <h2 className="px-3 text-xs font-medium text-muted-foreground">{name}</h2>
          )}
          <ul className="flex flex-wrap justify-center gap-2.5">
            {nodes.map(({ entry }) => (
              <BotCard key={entry.bot.id} entry={entry} below={botsBelow(bots, entry).length} />
            ))}
            {key === groups.at(-1)?.key ? <NewBotCard /> : null}
          </ul>
        </div>
      ))}
    </section>
  );
}

function NewBotCard() {
  return (
    <li className={cardClass}>
      <button
        type="button"
        onClick={() => openBotDialog({ kind: "create-bot" })}
        className={cn(
          rowClass,
          "flex h-full w-full cursor-pointer flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-input px-3 py-4 text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground",
        )}
      >
        <span className="flex size-12 items-center justify-center rounded-full bg-accent">
          <PlusIcon aria-hidden className="size-5" />
        </span>
        <T>New bot</T>
      </button>
    </li>
  );
}

function BotCard({ entry, below }: { entry: BotEntry; below: number }) {
  const gt = useGT();
  const m = useMessages();
  const { bot } = entry;
  const { status, unread } = useBotPresence(entry);
  const quiet = status === "available";
  return (
    <li className={cardClass}>
      <Link
        to="/bots/$botId"
        params={{ botId: bot.id }}
        className={cn(
          rowClass,
          "flex h-full flex-col items-center gap-2.5 rounded-2xl border border-border bg-card px-3 py-4 text-center hover:bg-accent/60",
        )}
      >
        <BotAvatar avatar={bot.avatar} size="lg" status={status} dimmed={bot.paused} />
        <span className="flex w-full min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center justify-center gap-1.5">
            <span className="truncate text-sm font-medium">{bot.name}</span>
            {unread ? (
              <span className="size-2 shrink-0 rounded-full bg-primary">
                <span className="sr-only">
                  <T>New message</T>
                </span>
              </span>
            ) : null}
          </span>
          <span
            className={cn(
              "line-clamp-2 text-xs text-balance",
              status === "needs-you"
                ? "font-medium text-warning-foreground"
                : "text-muted-foreground",
            )}
          >
            {(quiet ? bot.title.trim() : "") || m(BOT_STATUS_LABELS[status])}
          </span>
          {below === 0 ? null : (
            <span className="text-xs text-muted-foreground">
              {below === 1 ? gt`1 sub-bot` : gt`${{ count: below }} sub-bots`}
            </span>
          )}
        </span>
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

const recentClass = cn(
  rowClass,
  "flex min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 hover:bg-accent/60",
);

function RecentBot({ entry, at }: { entry: BotEntry; at: string }) {
  const m = useMessages();
  const { bot } = entry;
  const { request, status } = useBotPresence(entry);
  return (
    <li>
      <Link to="/bots/$botId" params={{ botId: bot.id }} className={recentClass}>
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
      <Link to="/rooms/$roomId" params={{ roomId: room.id }} className={recentClass}>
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

function MoreBots() {
  const m = useMessages();
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="px-3 text-xs font-medium text-muted-foreground">
        <T>Bot templates</T>
      </h2>
      <ul className="flex flex-wrap gap-2 px-1">
        {BOT_TEMPLATES.map((template) => (
          <li key={template.id}>
            <button
              type="button"
              onClick={() => openBotDialog({ kind: "create-bot", templateId: template.id })}
              className={cn(
                rowClass,
                "flex min-h-9 cursor-pointer items-center gap-2 rounded-full border border-border px-3 text-sm text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <span aria-hidden>{template.avatar.emoji}</span>
              {m(template.title)}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
