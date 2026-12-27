import type { EnvironmentId } from "@t3tools/contracts";
import { Link, useParams, useRouterState } from "@tanstack/react-router";
import {
  BrainIcon,
  PanelsTopLeftIcon,
  CircleAlertIcon,
  SquarePenIcon,
  InboxIcon,
  PlusIcon,
} from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";

import { CollapsibleSectionHeader } from "../components/ui/collapsible-section-header";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../components/ui/sidebar";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";
import { cn } from "../lib/utils";
import { BotAvatar, BotAvatarStack } from "./BotAvatar";
import { openBotDialog } from "./botDialogs";
import { previewLine } from "./bots.logic";
import { GeneralHistory } from "./GeneralComposer";
import { focusHomeComposer } from "./HomeComposer";
import {
  type BotEntry,
  type RoomEntry,
  useBotEntries,
  useBotEnvironments,
  useInboxCount,
  useRoomEntries,
  useRoomMembers,
  useBotsLoadState,
} from "./state";
import { BOT_STATUS_LABELS, useBotPresence } from "./useBotPresence";

const Expanded = Schema.Boolean;

export const useSidebarSection = (section: "bots" | "rooms" | "threads", expanded = true) =>
  useLocalStorage(`t3code:sidebar-section:${section}:v1`, expanded, Expanded);

/** Inbox, bots and rooms above the project threads. While the sidebar is searched it lists only matches. */
export function BotSidebar({
  query,
  excludedEnvironmentIds,
}: {
  query: string;
  excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
}) {
  const search = query.trim().toLowerCase();
  const shown = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    !excludedEnvironmentIds.has(environmentId);
  const bots = useBotEntries()
    .filter(shown)
    .filter(({ bot }) => `${bot.name} ${bot.title}`.toLowerCase().includes(search));
  const rooms = useRoomEntries()
    .filter(shown)
    .filter(({ room }) => room.name.toLowerCase().includes(search));
  const [botsOpen, setBotsOpen] = useSidebarSection("bots");
  const [roomsOpen, setRoomsOpen] = useSidebarSection("rooms");
  const gt = useGT();
  const searching = search !== "";
  const loadState = useBotsLoadState();

  return (
    <div className="flex flex-col gap-1 pb-2">
      {searching ? null : (
        <>
          <LibraryLinks />
          <InboxLink />
        </>
      )}
      <GeneralHistory query={search} excluded={excludedEnvironmentIds} />
      {searching && bots.length === 0 ? null : (
        <Section
          title={<T>Bots</T>}
          open={searching || botsOpen}
          onToggle={() => setBotsOpen(!botsOpen)}
          addLabel={gt`New bot`}
          onAdd={() => openBotDialog({ kind: "create-bot" })}
        >
          {bots.length === 0 && loadState === "loading" ? null : bots.length === 0 ? (
            <SidebarMenuItem>
              <SidebarMenuButton onClick={() => openBotDialog({ kind: "create-bot" })}>
                {loadState === "ready" ? <PlusIcon /> : <CircleAlertIcon />}
                <span>
                  {loadState === "ready" ? (
                    <T>Add your first bot</T>
                  ) : (
                    <T>Bots cannot be reached</T>
                  )}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : (
            <ByEnvironment entries={bots}>
              {(entry) => <BotRow key={entry.bot.id} entry={entry} />}
            </ByEnvironment>
          )}
        </Section>
      )}
      {(searching ? rooms : bots).length === 0 && rooms.length === 0 ? null : (
        <Section
          title={<T>Rooms</T>}
          open={searching || roomsOpen}
          onToggle={() => setRoomsOpen(!roomsOpen)}
          addLabel={gt`New room`}
          onAdd={() => openBotDialog({ kind: "create-room" })}
        >
          {rooms.length === 0 ? (
            <SidebarMenuItem>
              <SidebarMenuButton onClick={() => openBotDialog({ kind: "create-room" })}>
                <PlusIcon />
                <span>
                  <T>Put bots in a room together</T>
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : (
            <ByEnvironment entries={rooms}>
              {(entry) => <RoomRow key={entry.room.id} entry={entry} />}
            </ByEnvironment>
          )}
        </Section>
      )}
    </div>
  );
}

function Section({
  title,
  open,
  onToggle,
  addLabel,
  onAdd,
  children,
}: {
  title: ReactNode;
  open: boolean;
  onToggle: () => void;
  addLabel: string;
  onAdd: () => void;
  children: ReactNode;
}) {
  return (
    <section>
      <div className="flex items-center gap-0.5">
        <div className="min-w-0 flex-1">
          <CollapsibleSectionHeader expanded={open} onClick={onToggle}>
            {title}
          </CollapsibleSectionHeader>
        </div>
        <Button size="icon-xs" variant="ghost-muted" aria-label={addLabel} onClick={onAdd}>
          <PlusIcon />
        </Button>
      </div>
      {open ? <SidebarMenu>{children}</SidebarMenu> : null}
    </section>
  );
}

/** Rows under their computer's name once more than one computer has some. */
function ByEnvironment<E extends { readonly environmentId: EnvironmentId }>({
  entries,
  children,
}: {
  entries: ReadonlyArray<E>;
  children: (entry: E) => ReactNode;
}) {
  const environments = useBotEnvironments().filter(({ environmentId }) =>
    entries.some((entry) => entry.environmentId === environmentId),
  );
  if (environments.length < 2) return entries.map(children);
  return environments.map(({ environmentId, label }) => (
    <li key={environmentId}>
      <p className="truncate px-2 pt-1.5 pb-0.5 text-xs text-sidebar-muted-foreground">{label}</p>
      <ul className="flex flex-col gap-px">
        {entries.filter((entry) => entry.environmentId === environmentId).map(children)}
      </ul>
    </li>
  ));
}

function useCloseMobileSidebar() {
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return () => {
    if (isMobile) setOpenMobile(false);
  };
}

/** The top row of the sidebar: the home screen, with its message box ready to type in. */
export function HomeLink() {
  const close = useCloseMobileSidebar();
  const active = useRouterState({ select: (state) => state.location.pathname === "/bots" });
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={active}
          render={
            <Link
              to="/bots"
              onClick={() => {
                close();
                focusHomeComposer();
              }}
            />
          }
        >
          <SquarePenIcon />
          <span className="flex-1 truncate">
            <T>New chat</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function LibraryLinks() {
  const close = useCloseMobileSidebar();
  return (
    <SidebarMenu>
      {[false, true].map((brain) => (
        <SidebarMenuItem key={String(brain)}>
          <SidebarMenuButton
            onClick={() => {
              close();
              openBotDialog({ kind: "library", brain });
            }}
          >
            {brain ? <BrainIcon /> : <PanelsTopLeftIcon />}
            <span>{brain ? <T>Shared brain</T> : <T>Artifacts</T>}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}

function InboxLink() {
  const gt = useGT();
  const count = useInboxCount();
  const close = useCloseMobileSidebar();
  const active = useRouterState({ select: (state) => state.location.pathname === "/inbox" });
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={active}
          render={
            <Link
              to="/inbox"
              onClick={close}
              aria-label={count > 0 ? gt`Inbox, ${{ count }} waiting for you` : gt`Inbox`}
            />
          }
        >
          <InboxIcon />
          <span className="flex-1 truncate">
            <T>Inbox</T>
          </span>
          {count > 0 ? <Badge>{count > 99 ? "99+" : count}</Badge> : null}
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function BotRow({ entry }: { entry: BotEntry }) {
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
    <SidebarMenuItem>
      <SidebarMenuButton
        size="lg"
        isActive={active}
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
        <TwoLines title={bot.name} line={line} strong={unread || presence.status === "needs-you"} />
        {unread ? <span aria-hidden className="size-2 shrink-0 rounded-full bg-primary" /> : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function TwoLines({ title, line, strong }: { title: string; line: string; strong: boolean }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-sm leading-tight text-sidebar-foreground">{title}</span>
      <span
        className={cn(
          "truncate text-xs leading-tight",
          strong ? "font-medium text-sidebar-foreground" : "font-normal",
        )}
      >
        {line}
      </span>
    </span>
  );
}

function RoomRow({ entry }: { entry: RoomEntry }) {
  const gt = useGT();
  const close = useCloseMobileSidebar();
  const { room } = entry;
  const roomId = useParams({ strict: false, select: (params) => params.roomId });
  const members = useRoomMembers(entry);
  const line =
    room.workingBotIds.length > 0
      ? gt`Working`
      : previewLine(room.lastMessagePreview) || members.map(({ name }) => name).join(", ");
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        size="lg"
        isActive={roomId === room.id}
        render={<Link to="/rooms/$roomId" params={{ roomId: room.id }} onClick={close} />}
      >
        <BotAvatarStack bots={members} size="xs" />
        <TwoLines title={room.name} line={line} strong={false} />
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}
