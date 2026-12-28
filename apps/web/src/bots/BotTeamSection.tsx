import { Link } from "@tanstack/react-router";
import { NetworkIcon, PlusIcon } from "lucide-react";
import { T, useMessages } from "gt-react";

import { Button } from "../components/ui/button";
import { BotAvatar } from "./BotAvatar";
import { useCanManageBots } from "./botCommands";
import { openBotDialog } from "./botDialogs";
import { BotMenu } from "./BotMenu";
import { SectionNote } from "./BotSectionParts";
import { type BotEntry, useBotEntries } from "./state";
import { BOT_STATUS_LABELS, useBotPresence } from "./useBotPresence";

/** Who the bot leads and who leads it. */
export function BotTeamSection({ entry }: { entry: BotEntry }) {
  const { environmentId, bot } = entry;
  const canManage = useCanManageBots(environmentId);
  const team = useBotEntries().filter((other) => other.environmentId === environmentId);
  const manager = team.find((other) => other.bot.id === bot.reportsTo);
  const reports = team.filter((other) => other.bot.reportsTo === bot.id);
  return (
    <div className="flex flex-col gap-3">
      <SectionNote>
        <T>It can hand work to these bots, and change their title and brief without asking you.</T>
      </SectionNote>
      {reports.length === 0 ? (
        <SectionNote>
          <T>No sub-bots yet.</T>
        </SectionNote>
      ) : (
        <ul className="flex flex-col gap-1">
          {reports.map((report) => (
            <TeamRow key={report.bot.id} entry={report} />
          ))}
        </ul>
      )}
      {manager === undefined ? null : (
        <div className="flex flex-col gap-1">
          <h2 className="text-xs font-medium">
            <T>Reports to</T>
          </h2>
          <ul>
            <TeamRow entry={manager} />
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {canManage ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => openBotDialog({ kind: "create-bot", manager: entry })}
          >
            <PlusIcon />
            <T>Add sub-bot</T>
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" render={<Link to="/org-chart" />}>
          <NetworkIcon />
          <T>Org chart</T>
        </Button>
      </div>
    </div>
  );
}

function TeamRow({ entry }: { entry: BotEntry }) {
  const m = useMessages();
  const { bot } = entry;
  const { status } = useBotPresence(entry);
  return (
    <li className="flex items-center gap-1">
      <Link
        to="/bots/$botId"
        params={{ botId: bot.id }}
        className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <BotAvatar avatar={bot.avatar} size="sm" status={status} dimmed={bot.paused} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm">{bot.name}</span>
          <span className="truncate text-xs text-muted-foreground">
            {(status === "available" ? bot.title.trim() : "") || m(BOT_STATUS_LABELS[status])}
          </span>
        </span>
      </Link>
      <BotMenu entry={entry} />
    </li>
  );
}
