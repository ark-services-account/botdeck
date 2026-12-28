import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";

import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { BotAvatar } from "./BotAvatar";
import { BotMenu } from "./BotMenu";
import { useBotModelLabel } from "./BotModels";
import { useRoomOfThread } from "./roomThreads";
import type { BotEntry } from "./state";
import { BOT_STATUS_LABELS, useBotPresence } from "./useBotPresence";

/** Stands in for `ChatHeader` on a bot's home thread and on the work threads behind its rooms. */
export function BotChatHeader({
  entry,
  threadRef,
  threadTitle,
  rightPanelOpen,
}: {
  entry: BotEntry | null;
  threadRef: ScopedThreadRef;
  threadTitle: string;
  rightPanelOpen: boolean;
}) {
  return (
    // Clear of the panel buttons that lie over the end of the header, as in `ChatHeader`.
    <div className={cn("flex min-w-0 flex-1", rightPanelOpen ? "pr-7" : "pr-9")}>
      {entry ? (
        <HomeHeader entry={entry} />
      ) : (
        <WorkHeader threadRef={threadRef} title={threadTitle} />
      )}
    </div>
  );
}

function HomeHeader({ entry }: { entry: BotEntry }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, bot } = entry;
  const { status } = useBotPresence(entry);
  const backup = bot.fallbackState === null ? undefined : bot.fallbacks[bot.fallbackState.index];
  const model = useBotModelLabel(environmentId, backup ?? bot.modelSelection);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <BotAvatar avatar={bot.avatar} size="sm" status={status} />
      <div className="flex min-w-0 flex-1 flex-col">
        <h1 className="flex min-w-0 items-baseline gap-2 text-sm leading-tight">
          <span className="shrink-0 truncate font-medium">{bot.name}</span>
          <span className="truncate text-xs text-muted-foreground max-sm:hidden">{bot.title}</span>
        </h1>
        <p className="truncate text-xs leading-tight text-muted-foreground">
          <span className={cn(status === "needs-you" && "text-warning-foreground")}>
            {m(BOT_STATUS_LABELS[status])}
          </span>
          {" · "}
          {backup ? (
            <Tooltip>
              <TooltipTrigger render={<span />}>{gt`${{ model }} as backup`}</TooltipTrigger>
              <TooltipPopup>{bot.fallbackState?.reason}</TooltipPopup>
            </Tooltip>
          ) : (
            model
          )}
        </p>
      </div>
      <BotMenu entry={entry} size="icon-sm" />
    </div>
  );
}

function WorkHeader({ threadRef, title }: { threadRef: ScopedThreadRef; title: string }) {
  const gt = useGT();
  const roomId = useRoomOfThread(threadRef.threadId);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={roomId ? gt`Back to the room` : gt`New chat`}
        render={roomId ? <Link to="/rooms/$roomId" params={{ roomId }} /> : <Link to="/bots" />}
      >
        <ArrowLeftIcon />
      </Button>
      <h1 className="truncate text-sm font-medium">{title}</h1>
    </div>
  );
}
