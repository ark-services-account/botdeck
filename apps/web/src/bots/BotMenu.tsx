import type { BotId, BotUpdateInput } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  EllipsisIcon,
  FolderIcon,
  FolderPlusIcon,
  NetworkIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { T, useGT } from "gt-react";
import type { ComponentProps } from "react";

import { Button } from "../components/ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../components/ui/menu";
import { requestConfirmDialog } from "../confirmDialog";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useBotAction, useCanManageBots } from "./botCommands";
import { openBotDialog } from "./botDialogs";
import { groupNames, possibleManagers } from "./orgChart";
import { type BotEntry, useBotEntries } from "./state";

/** Stands for "nobody" and "no group". No bot id or group name is empty. */
const NONE = "";

/** Everything that can be done to a bot, wherever it is shown. Nothing for a read-only session. */
export function BotMenu({
  entry,
  size = "icon-xs",
}: {
  entry: BotEntry;
  size?: ComponentProps<typeof Button>["size"];
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, bot } = entry;
  const canManage = useCanManageBots(environmentId);
  const entries = useBotEntries();
  const openThread = useThreadRouteRef();
  const update = useAtomCommand(serverEnvironment.updateBot, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.deleteBot, { reportFailure: false });
  const act = useBotAction();
  if (!canManage) return null;

  const managers = possibleManagers(entries, entry);
  const groups = groupNames(entries.filter((other) => other.environmentId === environmentId));
  const change = (changes: Omit<BotUpdateInput, "id">) =>
    void act(
      gt`Could not change ${{ name: bot.name }}`,
      update({ environmentId, input: { id: bot.id, ...changes } }),
    );
  const deleteBot = async () => {
    const leads = entries.some((other) => other.bot.reportsTo === bot.id);
    const message = [
      gt`Delete ${{ name: bot.name }}?`,
      gt`Its memory and routines are deleted for good. Its chat moves to the archive, and its files stay.`,
      ...(leads ? [gt`Its sub-bots are kept and move up to its place.`] : []),
    ].join("\n");
    if (!(
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message)
    ))
      return;
    const wasOpen =
      openThread?.threadId === bot.threadId && openThread.environmentId === environmentId;
    const done = await act(
      gt`Could not delete ${{ name: bot.name }}`,
      remove({ environmentId, input: { id: bot.id } }),
    );
    if (done && wasOpen) void navigate({ to: "/bots" });
  };

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size={size}
            variant="ghost-muted"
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
        <MenuItem onClick={() => openBotDialog({ kind: "create-bot", manager: entry })}>
          <PlusIcon />
          <T>Add sub-bot</T>
        </MenuItem>
        {managers.length === 0 ? null : (
          <MenuSub>
            <MenuSubTrigger>
              <NetworkIcon />
              <T>Reports to</T>
            </MenuSubTrigger>
            <MenuSubPopup>
              <MenuRadioGroup
                value={bot.reportsTo ?? NONE}
                onValueChange={(value) =>
                  change({ reportsTo: value === NONE ? null : (value as BotId) })
                }
              >
                <MenuRadioItem value={NONE} closeOnClick>
                  <T>Nobody</T>
                </MenuRadioItem>
                {managers.map((manager) => (
                  <MenuRadioItem key={manager.bot.id} value={manager.bot.id} closeOnClick>
                    {manager.bot.name}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuSubPopup>
          </MenuSub>
        )}
        {bot.reportsTo !== null ? null : (
          <MenuSub>
            <MenuSubTrigger>
              <FolderIcon />
              <T>Group</T>
            </MenuSubTrigger>
            <MenuSubPopup>
              {groups.length === 0 ? null : (
                <>
                  <MenuRadioGroup
                    value={bot.group ?? NONE}
                    onValueChange={(value) => change({ group: value === NONE ? null : value })}
                  >
                    <MenuRadioItem value={NONE} closeOnClick>
                      <T>No group</T>
                    </MenuRadioItem>
                    {groups.map((name) => (
                      <MenuRadioItem key={name} value={name} closeOnClick>
                        {name}
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                  <MenuSeparator />
                </>
              )}
              <MenuItem
                onClick={() =>
                  openBotDialog({ kind: "group", environmentId, name: null, first: bot.id })
                }
              >
                <FolderPlusIcon />
                <T>Create group</T>
              </MenuItem>
            </MenuSubPopup>
          </MenuSub>
        )}
        <MenuItem onClick={() => change({ paused: !bot.paused })}>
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
