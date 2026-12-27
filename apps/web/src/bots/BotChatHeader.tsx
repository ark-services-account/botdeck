import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  EllipsisIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react";
import { T, useGT, useMessages } from "gt-react";

import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../components/ui/menu";
import { requestConfirmDialog } from "../confirmDialog";
import { cn } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { BotAvatar } from "./BotAvatar";
import { useBotAction, useCanManageBots } from "./botCommands";
import { openBotDialog } from "./botDialogs";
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
  const canManage = useCanManageBots(environmentId);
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
      {canManage ? <HomeMenu entry={entry} /> : null}
    </div>
  );
}

function HomeMenu({ entry }: { entry: BotEntry }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, bot } = entry;
  const update = useAtomCommand(serverEnvironment.updateBot, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.deleteBot, { reportFailure: false });
  const act = useBotAction();
  const deleteBot = async () => {
    const message = `${gt`Delete ${{ name: bot.name }}?`}\n${gt`Its memory and routines are deleted for good. Its chat moves to the archive, and its files stay.`}`;
    if (!(
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message)
    ))
      return;
    const done = await act(
      gt`Could not delete ${{ name: bot.name }}`,
      remove({ environmentId, input: { id: bot.id } }),
    );
    if (done) void navigate({ to: "/bots" });
  };
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Options for ${{ name: bot.name }}`}
          />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => openBotDialog({ kind: "edit-bot", entry })}>
          <PencilIcon />
          <T>Edit</T>
        </MenuItem>
        <MenuItem
          onClick={() =>
            void act(
              gt`Could not change ${{ name: bot.name }}`,
              update({ environmentId, input: { id: bot.id, paused: !bot.paused } }),
            )
          }
        >
          {bot.paused ? <PlayIcon /> : <PauseIcon />}
          {bot.paused ? <T>Resume</T> : <T>Pause</T>}
        </MenuItem>
        <MenuSeparator />
        <MenuItem variant="destructive" onClick={() => void deleteBot()}>
          <Trash2Icon />
          <T>Delete</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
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
