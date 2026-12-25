import { Link } from "@tanstack/react-router";
import { PlusIcon, UsersIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";

import { RelativeTime } from "../components/RelativeTime";
import { Button } from "../components/ui/button";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { cn } from "../lib/utils";
import { BotAvatar } from "./BotAvatar";
import { BotPageFrame, BotsUnavailable } from "./BotPageFrame";
import { previewLine } from "./bots.logic";
import { openBotDialog } from "./botDialogs";
import { BOT_TEMPLATES } from "./botTemplates";
import { type BotEntry, useBotEntries, useBotEnvironments, useBotsLoadState } from "./state";
import { BOT_STATUS_LABELS, useBotPresence } from "./useBotPresence";

export function BotsPage() {
  const gt = useGT();
  const bots = useBotEntries();
  const loadState = useBotsLoadState();
  const environments = useBotEnvironments().filter(({ environmentId }) =>
    bots.some((entry) => entry.environmentId === environmentId),
  );
  return (
    <BotPageFrame
      area="bots"
      header={
        <>
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium">
            <T>Bots</T>
          </h1>
          {bots.length > 0 ? (
            <>
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label={gt`New room`}
                onClick={() => openBotDialog({ kind: "create-room" })}
              >
                <UsersIcon />
                <span className="max-sm:hidden">
                  <T>New room</T>
                </span>
              </Button>
              <Button size="sm" onClick={() => openBotDialog({ kind: "create-bot" })}>
                <PlusIcon />
                <T>New bot</T>
              </Button>
            </>
          ) : null}
        </>
      }
    >
      {loadState !== "ready" ? (
        <BotsUnavailable state={loadState} />
      ) : (
        <WorkspacePageContainer width="readable">
          {bots.length === 0 ? (
            <div className="flex flex-col items-start gap-4 pt-4 sm:pt-10">
              <div className="flex max-w-xl flex-col gap-2">
                <h2 className="text-2xl font-semibold tracking-tight text-balance">
                  <T>Who do you need on the team?</T>
                </h2>
                <p className="text-sm text-muted-foreground">
                  <T>
                    Pick a starting point and make it yours, or start from nothing. Each bot
                    remembers what you tell it and keeps working while you are away.
                  </T>
                </p>
              </div>
              <Button onClick={() => openBotDialog({ kind: "create-bot" })}>
                <PlusIcon />
                <T>Start from nothing</T>
              </Button>
            </div>
          ) : (
            environments.map(({ environmentId, label }) => (
              <BotGroup
                key={environmentId}
                label={environments.length > 1 ? label : null}
                bots={bots.filter((entry) => entry.environmentId === environmentId)}
              />
            ))
          )}
          <Templates heading={bots.length > 0} />
        </WorkspacePageContainer>
      )}
    </BotPageFrame>
  );
}

function BotGroup({ label, bots }: { label: string | null; bots: ReadonlyArray<BotEntry> }) {
  return (
    <section className="flex flex-col gap-2">
      {label === null ? null : (
        <h2 className="truncate text-xs font-medium text-muted-foreground">{label}</h2>
      )}
      <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60">
        {bots.map((entry) => (
          <BotRow key={entry.bot.id} entry={entry} />
        ))}
      </ul>
    </section>
  );
}

function BotRow({ entry }: { entry: BotEntry }) {
  const gt = useGT();
  const m = useMessages();
  const { bot } = entry;
  const presence = useBotPresence(entry);
  const quiet = presence.status === "available" || presence.status === "paused";
  return (
    <li>
      <Link
        to="/bots/$botId"
        params={{ botId: bot.id }}
        className="flex min-w-0 items-center gap-3 px-3.5 py-3 outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <BotAvatar avatar={bot.avatar} size="md" status={presence.status} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-sm font-medium">{bot.name}</span>
            <span className="min-w-0 truncate text-xs text-muted-foreground">{bot.title}</span>
          </span>
          <span
            className={cn(
              "truncate text-xs",
              presence.unread ? "font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {presence.request ??
              (presence.status === "stuck" ? presence.error : null) ??
              (presence.lastActiveAt === null
                ? gt`Say hello to get started.`
                : previewLine(bot.brief))}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5 text-xs text-muted-foreground">
          <span className={cn(!quiet && "font-medium text-foreground")}>
            {m(BOT_STATUS_LABELS[presence.status])}
          </span>
          {presence.lastActiveAt ? (
            <span className="tabular-nums">
              <RelativeTime timestamp={presence.lastActiveAt} />
            </span>
          ) : null}
        </span>
      </Link>
    </li>
  );
}

function Templates({ heading }: { heading: boolean }) {
  const m = useMessages();
  return (
    <section className="flex flex-col gap-3">
      <h2 className={cn("text-sm font-medium", !heading && "sr-only")}>
        <T>Add another</T>
      </h2>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {BOT_TEMPLATES.map((template) => (
          <li key={template.id}>
            <button
              type="button"
              onClick={() => openBotDialog({ kind: "create-bot", templateId: template.id })}
              className="flex h-full w-full cursor-pointer items-start gap-3 rounded-xl border border-border/60 bg-card/40 p-3.5 text-left outline-none transition-colors hover:border-border hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <BotAvatar avatar={template.avatar} size="md" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium">{m(template.title)}</span>
                <span className="text-xs text-pretty text-muted-foreground">
                  {m(template.pitch)}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
