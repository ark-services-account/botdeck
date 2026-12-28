import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { T, useMessages } from "gt-react";

import { Button } from "../components/ui/button";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { cn } from "../lib/utils";
import { BotAvatar } from "./BotAvatar";
import { openBotDialog } from "./botDialogs";
import { BotMenu } from "./BotMenu";
import { BotNotice, BotPageFrame, BotsUnavailable } from "./BotPageFrame";
import { orgChart, type OrgNode } from "./orgChart";
import { type BotEntry, useBotEntries, useBotEnvironments, useBotsLoadState } from "./state";
import { BOT_STATUS_LABELS, useBotPresence } from "./useBotPresence";

type Node = OrgNode<BotEntry>;

export function OrgChartPage() {
  const loadState = useBotsLoadState();
  const bots = useBotEntries();
  return (
    <BotPageFrame
      area="org-chart"
      header={
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
          <h1 className="truncate text-sm font-medium">
            <T>Org chart</T>
          </h1>
          <Button size="sm" variant="ghost" onClick={() => openBotDialog({ kind: "create-bot" })}>
            <PlusIcon />
            <T>New bot</T>
          </Button>
        </div>
      }
    >
      {loadState !== "ready" ? (
        <BotsUnavailable state={loadState} />
      ) : bots.length === 0 ? (
        <BotNotice
          title={<T>No bots yet</T>}
          description={<T>Add a bot, then add sub-bots for it to lead.</T>}
        />
      ) : (
        <Charts bots={bots} />
      )}
    </BotPageFrame>
  );
}

function Charts({ bots }: { bots: ReadonlyArray<BotEntry> }) {
  const environments = useBotEnvironments().filter(({ environmentId }) =>
    bots.some((entry) => entry.environmentId === environmentId),
  );
  return (
    <div className="flex flex-col gap-8 p-4 sm:p-6">
      <p className="max-w-prose text-sm text-muted-foreground">
        <T>
          Any bot can message any other. A bot can change the title and brief of the bots below it.
          To change any other bot, it asks you first. Use a bot's menu to choose who it reports to.
        </T>
      </p>
      {environments.map(({ environmentId, label }) => (
        <section key={environmentId} className="flex flex-col gap-6">
          {environments.length > 1 ? <h2 className="text-sm font-medium">{label}</h2> : null}
          {orgChart(bots.filter((entry) => entry.environmentId === environmentId)).map(
            ({ name, nodes }) => (
              <div key={name ?? ""} className="flex flex-col gap-3">
                {name === null ? null : (
                  <h3 className="text-xs font-medium text-muted-foreground">{name}</h3>
                )}
                <div className="overflow-x-auto pb-2">
                  <ul className="flex w-max min-w-full flex-col gap-6 sm:flex-row sm:flex-wrap">
                    {nodes.map((node) => (
                      <li key={node.entry.bot.id}>
                        <Branch node={node} />
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ),
          )}
        </section>
      ))}
    </div>
  );
}

/**
 * Side by side where a branch splits again and there is room. Bots with nobody below them are
 * stacked instead, so a lead with ten of them does not make the chart ten cards wide.
 */
function Branch({ node: { entry, reports } }: { node: Node }) {
  const wide = useMediaQuery("sm");
  if (reports.length === 0) return <Card entry={entry} />;
  if (wide && reports.some((node) => node.reports.length > 0)) {
    return (
      <div className="flex w-max flex-col items-center">
        <Card entry={entry} />
        <span aria-hidden className="h-4 border-s border-input" />
        <ul className="flex items-start">
          {reports.map((node, index) => (
            <li
              key={node.entry.bot.id}
              className={cn(
                "relative flex flex-col items-center px-3 before:h-4 before:border-s before:border-input",
                reports.length > 1 &&
                  "after:absolute after:top-0 after:border-t after:border-input",
                index === 0 ? "after:start-1/2 after:end-0" : "after:start-0",
                index === reports.length - 1 ? "after:end-1/2" : "after:end-0",
              )}
            >
              <Branch node={node} />
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      <Card entry={entry} />
      <ul className="ms-6 flex flex-col">
        {reports.map((node) => (
          <li
            key={node.entry.bot.id}
            // The curve ends half way down the card: 0.5rem of space and half of its 3.5rem.
            className="relative ps-5 pt-2 before:absolute before:start-0 before:top-0 before:h-9 before:w-5 before:rounded-es-lg before:border-s before:border-b before:border-input not-last:after:absolute not-last:after:inset-y-0 not-last:after:start-0 not-last:after:border-s not-last:after:border-input"
          >
            <Branch node={node} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Card({ entry }: { entry: BotEntry }) {
  const m = useMessages();
  const { bot } = entry;
  const { status } = useBotPresence(entry);
  return (
    <div className="flex h-14 w-68 items-center gap-1 rounded-xl border border-border bg-card pe-2 hover:bg-accent/60">
      <Link
        to="/bots/$botId"
        params={{ botId: bot.id }}
        className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-xl ps-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <BotAvatar avatar={bot.avatar} size="sm" status={status} dimmed={bot.paused} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{bot.name}</span>
          <span
            className={cn(
              "truncate text-xs",
              status === "needs-you"
                ? "font-medium text-warning-foreground"
                : "text-muted-foreground",
            )}
          >
            {(status === "available" ? bot.title.trim() : "") || m(BOT_STATUS_LABELS[status])}
          </span>
        </span>
      </Link>
      <BotMenu entry={entry} />
    </div>
  );
}
