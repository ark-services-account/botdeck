import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, EllipsisIcon, FolderIcon, PencilIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import * as Schema from "effect/Schema";

import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { SidebarMenuButton, SidebarMenuItem } from "../components/ui/sidebar";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";
import { cn } from "../lib/utils";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { BotAvatar } from "./BotAvatar";
import { useBotAction, useCanManageBots } from "./botCommands";
import { openBotDialog } from "./botDialogs";
import { BotMenu } from "./BotMenu";
import { type OrgGroup, orgChart, type OrgNode } from "./orgChart";
import { TwoLines, useCloseMobileSidebar } from "./sidebarParts";
import { type BotEntry, useInboxEntries } from "./state";
import { BOT_STATUS_LABELS, useBotPresence } from "./useBotPresence";

type Node = OrgNode<BotEntry>;

const OpenStates = Schema.Record(Schema.String, Schema.Boolean);

/** What the person has opened or closed, by bot id or group. Absent until they touch it. */
function useOpenState(key: string, initial: boolean) {
  const [states, setStates] = useLocalStorage("botdeck:sidebar-tree:v1", {}, OpenStates);
  const open = states[key] ?? initial;
  return [open, () => setStates((current) => ({ ...current, [key]: !open }))] as const;
}

const everyone = (nodes: ReadonlyArray<Node>): ReadonlyArray<BotEntry> =>
  nodes.flatMap(({ entry, reports }) => [entry, ...everyone(reports)]);

/** Clear of the row until it is pointed at or focused, and always there on a touch screen. */
const revealed =
  "w-0 shrink-0 overflow-hidden opacity-0 focus-within:w-7 focus-within:opacity-100 has-data-popup-open:w-7 has-data-popup-open:opacity-100 pointer-coarse:w-7 pointer-coarse:opacity-100";

/** One computer's bots: groups, and sub-bots folded away under the bot they report to. */
export function BotTree({ entries }: { entries: ReadonlyArray<BotEntry> }) {
  return orgChart(entries).map((group) =>
    group.name === null ? (
      group.nodes.map((node) => <BotBranch key={node.entry.bot.id} node={node} />)
    ) : (
      <GroupBranch
        key={`group:${group.name}`}
        group={group}
        name={group.name}
        environmentId={group.nodes[0]!.entry.environmentId}
      />
    ),
  );
}

function GroupBranch({
  group: { nodes },
  name,
  environmentId,
}: {
  group: OrgGroup<BotEntry>;
  name: string;
  environmentId: EnvironmentId;
}) {
  const [open, toggle] = useOpenState(`group:${environmentId}:${name}`, true);
  return (
    <li>
      <div className="group/bot-row flex items-center gap-0.5">
        <div className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            expanded={open}
            onClick={toggle}
            accessory={open ? undefined : <Waiting entries={everyone(nodes)} />}
          >
            {name}
          </CollapsibleSectionHeader>
        </div>
        <div className={cn(revealed, "group-hover/bot-row:w-7 group-hover/bot-row:opacity-100")}>
          <GroupMenu name={name} environmentId={environmentId} nodes={nodes} />
        </div>
      </div>
      {open ? (
        <ul className="flex flex-col gap-1">
          {nodes.map((node) => (
            <BotBranch key={node.entry.bot.id} node={node} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function GroupMenu({
  name,
  environmentId,
  nodes,
}: {
  name: string;
  environmentId: EnvironmentId;
  nodes: ReadonlyArray<Node>;
}) {
  const gt = useGT();
  const update = useAtomCommand(serverEnvironment.updateBot, { reportFailure: false });
  const act = useBotAction();
  if (!useCanManageBots(environmentId)) return null;
  const ungroup = async () => {
    for (const { entry } of nodes) {
      const input = { id: entry.bot.id, group: null };
      const done = await act(gt`Could not ungroup ${{ name }}`, update({ environmentId, input }));
      if (!done) return;
    }
  };
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button size="icon-xs" variant="ghost-muted" aria-label={gt`Options for ${{ name }}`} />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem
          onClick={() => openBotDialog({ kind: "group", environmentId, name, first: undefined })}
        >
          <PencilIcon />
          <T>Edit group</T>
        </MenuItem>
        <MenuItem onClick={() => void ungroup()}>
          <FolderIcon />
          <T>Ungroup</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** A folded-away bot that needs the person still shows, on the row that hides it. */
function Waiting({ entries }: { entries: ReadonlyArray<BotEntry> }) {
  const gt = useGT();
  const hidden = new Set(entries.map(({ bot }) => bot.id));
  const count = useInboxEntries().filter(({ item }) => hidden.has(item.botId)).length;
  return count === 0 ? null : (
    <Badge>
      <span className="sr-only">{gt`Waiting for you:`}</span>
      {count}
    </Badge>
  );
}

function BotBranch({ node: { entry, reports } }: { node: Node }) {
  const gt = useGT();
  const { bot } = entry;
  const routeThread = useThreadRouteRef();
  const below = everyone(reports);
  const holdsOpenChat = below.some(
    (other) =>
      other.bot.threadId === routeThread?.threadId &&
      other.environmentId === routeThread.environmentId,
  );
  const [open, toggle] = useOpenState(bot.id, holdsOpenChat);
  if (reports.length === 0) {
    return (
      <SidebarMenuItem>
        <BotRow entry={entry} />
      </SidebarMenuItem>
    );
  }
  return (
    <SidebarMenuItem>
      <BotRow entry={entry} highlighted={!open && holdsOpenChat}>
        {open ? null : <Waiting entries={below} />}
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={open}
          aria-label={gt`Sub-bots of ${{ name: bot.name }}`}
          onClick={toggle}
        >
          {below.length}
          <ChevronDownIcon
            aria-hidden
            className={cn("transition-transform", !open && "-rotate-90")}
          />
        </Button>
      </BotRow>
      {open ? (
        <ul className="ms-4 mt-1 flex flex-col gap-1 border-s border-sidebar-border ps-1">
          {reports.map((node) => (
            <BotBranch key={node.entry.bot.id} node={node} />
          ))}
        </ul>
      ) : null}
    </SidebarMenuItem>
  );
}

export function BotRow({
  entry,
  highlighted = false,
  children,
}: {
  entry: BotEntry;
  highlighted?: boolean;
  children?: React.ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const close = useCloseMobileSidebar();
  const { bot, environmentId } = entry;
  const presence = useBotPresence(entry);
  const routeThread = useThreadRouteRef();
  const active =
    routeThread?.threadId === bot.threadId && routeThread.environmentId === environmentId;
  const status = m(BOT_STATUS_LABELS[presence.status]);
  const unread = presence.unread && !active;
  const line =
    presence.status === "available" || presence.status === "offline"
      ? bot.title.trim() || status
      : status;
  return (
    <div className="group/bot-row flex items-center gap-0.5">
      <div className="min-w-0 flex-1">
        <SidebarMenuButton
          size="lg"
          isActive={active || highlighted}
          render={
            <Link
              to="/bots/$botId"
              params={{ botId: bot.id }}
              onClick={close}
              aria-label={
                unread
                  ? gt`${{ name: bot.name }}, ${{ status }}, new message`
                  : gt`${{ name: bot.name }}, ${{ status }}`
              }
            />
          }
        >
          <BotAvatar avatar={bot.avatar} size="sm" status={presence.status} dimmed={bot.paused} />
          <TwoLines
            title={bot.name}
            line={line}
            strong={unread || presence.status === "needs-you"}
          />
          {unread ? <span aria-hidden className="size-2 shrink-0 rounded-full bg-primary" /> : null}
        </SidebarMenuButton>
      </div>
      <div className={cn(revealed, "group-hover/bot-row:w-7 group-hover/bot-row:opacity-100")}>
        <BotMenu entry={entry} />
      </div>
      {children}
    </div>
  );
}
