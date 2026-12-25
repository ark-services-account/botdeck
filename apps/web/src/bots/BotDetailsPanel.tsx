import type { ScopedThreadRef } from "@t3tools/contracts";
import { AppWindowIcon, FolderIcon, SquareTerminalIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { type ComponentProps, useState } from "react";

import { ThreadDetailsCard } from "../components/chat/ThreadDetailsCard";
import { RelativeTime } from "../components/RelativeTime";
import { Button } from "../components/ui/button";
import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import { useCanManageBots } from "./botCommands";
import { openBotDialog } from "./botDialogs";
import { BotMemorySection } from "./BotMemorySection";
import { BotRoutinesSection } from "./BotRoutinesSection";
import { BotRulesSection } from "./BotRulesSection";
import { SectionNote } from "./BotSectionParts";
import { type BotEntry, useBotActivity } from "./state";

type Section = "brief" | "memory" | "routines" | "rules" | "computer";

export interface BotComputerActions {
  readonly onOpenBrowser: (() => void) | undefined;
  readonly onOpenFiles: (() => void) | undefined;
  readonly onOpenTerminal: (() => void) | undefined;
}

/** Stands in for `ThreadDetailsPanel` on bot threads, in the same card. */
export function BotDetailsPanel({
  entry,
  threadRef,
  anchor,
  handle,
  ...computer
}: {
  entry: BotEntry | null;
  threadRef: ScopedThreadRef;
} & BotComputerActions &
  Pick<ComponentProps<typeof ThreadDetailsCard>, "anchor" | "handle">) {
  const gt = useGT();
  const [picked, setPicked] = useState<Section | null>("brief");
  const open = entry ? picked : "computer";
  // One open at a time, so all five headers stay in reach.
  const sections: ReadonlyArray<readonly [Section, string]> = [
    ...(entry
      ? ([
          ["brief", gt`Brief`],
          ["memory", gt`Memory`],
          ["routines", gt`Routines`],
          ["rules", gt`Rules`],
        ] as const)
      : []),
    ["computer", gt`Computer`],
  ];
  return (
    <ThreadDetailsCard
      threadRef={threadRef}
      anchor={anchor}
      handle={handle}
      contentKey={open ?? "closed"}
    >
      {() => (
        <div className="flex flex-col p-1.5">
          {sections.map(([section, title]) => (
            <section key={section} className="flex flex-col">
              <CollapsibleSectionHeader
                variant="panel"
                expanded={open === section}
                onClick={() => setPicked(open === section ? null : section)}
              >
                {title}
              </CollapsibleSectionHeader>
              {open === section ? (
                <div className="px-2 pt-1 pb-3">
                  {entry && section === "brief" ? <BriefSection entry={entry} /> : null}
                  {entry && section === "memory" ? (
                    <BotMemorySection key={entry.bot.id} entry={entry} />
                  ) : null}
                  {entry && section === "routines" ? (
                    <BotRoutinesSection key={entry.bot.id} entry={entry} />
                  ) : null}
                  {entry && section === "rules" ? (
                    <BotRulesSection key={entry.bot.id} entry={entry} />
                  ) : null}
                  {section === "computer" ? <ComputerSection {...computer} /> : null}
                </div>
              ) : null}
            </section>
          ))}
        </div>
      )}
    </ThreadDetailsCard>
  );
}

function BriefSection({ entry }: { entry: BotEntry }) {
  const { environmentId, bot } = entry;
  const canManage = useCanManageBots(environmentId);
  const activity = useBotActivity(environmentId)
    .filter(({ botId }) => botId === bot.id)
    .slice(0, 5);
  return (
    <div className="flex flex-col gap-3">
      {bot.brief ? (
        <p className="line-clamp-8 text-sm whitespace-pre-wrap wrap-anywhere">{bot.brief}</p>
      ) : (
        <SectionNote>
          <T>No brief yet. Say what this bot is for and how you like things done.</T>
        </SectionNote>
      )}
      {canManage ? (
        <div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => openBotDialog({ kind: "edit-bot", entry })}
          >
            <T>Edit bot</T>
          </Button>
        </div>
      ) : null}
      {activity.length > 0 ? (
        <section className="flex flex-col gap-2 border-t border-border/60 pt-3">
          <h2 className="text-xs font-medium">
            <T>Lately</T>
          </h2>
          <ul className="flex flex-col gap-2">
            {activity.map((item) => (
              <li key={item.id} className="text-xs text-muted-foreground wrap-anywhere">
                {item.text}
                {" · "}
                <RelativeTime timestamp={item.createdAt} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function ComputerSection({ onOpenBrowser, onOpenFiles, onOpenTerminal }: BotComputerActions) {
  return (
    <div className="flex flex-col gap-3">
      <SectionNote>
        <T>
          All your bots share one computer. Watch the browser and take control when a site needs you
          to sign in. The sign-in stays for every bot.
        </T>
      </SectionNote>
      <div className="flex flex-col items-stretch gap-1.5">
        <ComputerButton onClick={onOpenBrowser}>
          <AppWindowIcon />
          <T>Browser</T>
        </ComputerButton>
        <ComputerButton onClick={onOpenFiles}>
          <FolderIcon />
          <T>Files</T>
        </ComputerButton>
        <ComputerButton onClick={onOpenTerminal}>
          <SquareTerminalIcon />
          <T>Terminal</T>
        </ComputerButton>
      </div>
      {onOpenBrowser && onOpenFiles && onOpenTerminal ? null : (
        <SectionNote>
          <T>Anything greyed out is not available on this computer or to your sign-in.</T>
        </SectionNote>
      )}
    </div>
  );
}

function ComputerButton({
  onClick,
  children,
}: {
  onClick: (() => void) | undefined;
  children: React.ReactNode;
}) {
  return (
    <Button variant="outline" size="sm-touch" disabled={!onClick} onClick={onClick}>
      {children}
    </Button>
  );
}
