import type { BotEdit, ScopedThreadRef } from "@t3tools/contracts";
import { AppWindowIcon, FolderIcon, SquareTerminalIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { type ComponentProps, useState } from "react";

import { ThreadDetailsCard } from "../components/chat/ThreadDetailsCard";
import { RelativeTime } from "../components/RelativeTime";
import { Button } from "../components/ui/button";
import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useBotAction, useCanManageBots } from "./botCommands";
import { openBotDialog } from "./botDialogs";
import { BotMemorySection } from "./BotMemorySection";
import { BotRoutinesSection } from "./BotRoutinesSection";
import { BotRulesSection } from "./BotRulesSection";
import { SectionNote } from "./BotSectionParts";
import { BotTeamSection } from "./BotTeamSection";
import { ThreadStatus } from "./ComputerStatus";
import { type BotEntry, useBotActivity } from "./state";

type Section = "brief" | "team" | "memory" | "routines" | "rules";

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
  // A change by another bot waits in the brief, so that opens by itself.
  const [open, setOpen] = useState<Section | null>(entry?.bot.edited ? "brief" : null);
  // One open at a time, so every header stays in reach.
  const sections: ReadonlyArray<readonly [Section, string]> = entry
    ? [
        ["brief", gt`Brief`],
        ["team", gt`Sub-bots`],
        ["memory", gt`Memory`],
        ["routines", gt`Routines`],
        ["rules", gt`Rules`],
      ]
    : [];
  return (
    <ThreadDetailsCard
      threadRef={threadRef}
      anchor={anchor}
      handle={handle}
      contentKey={open ?? "closed"}
    >
      {() => (
        <>
          <ThreadStatus threadRef={threadRef}>
            <ComputerButtons {...computer} />
          </ThreadStatus>
          <div className="flex flex-col p-1.5 empty:hidden">
            {sections.map(([section, title]) => (
              <section key={section} className="flex flex-col">
                <CollapsibleSectionHeader
                  variant="panel"
                  expanded={open === section}
                  onClick={() => setOpen(open === section ? null : section)}
                >
                  {title}
                </CollapsibleSectionHeader>
                {open === section ? (
                  <div className="px-2 pt-1 pb-3">
                    {entry && section === "brief" ? <BriefSection entry={entry} /> : null}
                    {entry && section === "team" ? <BotTeamSection entry={entry} /> : null}
                    {entry && section === "memory" ? (
                      <BotMemorySection key={entry.bot.id} entry={entry} />
                    ) : null}
                    {entry && section === "routines" ? (
                      <BotRoutinesSection key={entry.bot.id} entry={entry} />
                    ) : null}
                    {entry && section === "rules" ? (
                      <BotRulesSection key={entry.bot.id} entry={entry} />
                    ) : null}
                  </div>
                ) : null}
              </section>
            ))}
          </div>
        </>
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
      {bot.edited ? <EditedNote entry={entry} edited={bot.edited} /> : null}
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

/** Another bot rewrote this one, so the person can see what they had and take it back. */
function EditedNote({ entry, edited }: { entry: BotEntry; edited: BotEdit }) {
  const gt = useGT();
  const { environmentId, bot } = entry;
  const canManage = useCanManageBots(environmentId);
  const update = useAtomCommand(serverEnvironment.updateBot, { reportFailure: false });
  const act = useBotAction();
  const [busy, setBusy] = useState(false);
  const settle = async ({ title, brief }: { readonly title: string; readonly brief: string }) => {
    setBusy(true);
    await act(
      gt`Could not change ${{ name: bot.name }}`,
      update({ environmentId, input: { id: bot.id, title, brief } }),
    );
    setBusy(false);
  };
  return (
    <section className="flex flex-col gap-2 border-b border-border/60 pb-3">
      <p className="text-xs text-pretty">
        {gt`${{ name: edited.by }} changed the title or brief.`}{" "}
        <RelativeTime timestamp={edited.at} />
      </p>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">
          <T>What you had</T>
        </summary>
        <div className="mt-2 flex flex-col gap-1 whitespace-pre-wrap wrap-anywhere">
          {edited.title ? <p className="font-medium">{edited.title}</p> : null}
          <p>{edited.brief || <T>No brief.</T>}</p>
        </div>
      </details>
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void settle(bot)}>
            <T>Keep the change</T>
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void settle(edited)}>
            <T>Put mine back</T>
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function ComputerButtons({ onOpenBrowser, onOpenFiles, onOpenTerminal }: BotComputerActions) {
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-3 gap-1.5">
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
    <button
      type="button"
      disabled={!onClick}
      onClick={onClick}
      className="flex min-w-0 cursor-pointer flex-col items-center gap-1.5 rounded-lg border border-border/60 bg-foreground/[0.03] px-1 py-2.5 font-medium outline-none hover:bg-foreground/[0.07] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4 [&_svg]:text-muted-foreground"
    >
      {children}
    </button>
  );
}
