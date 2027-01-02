import { useNavigate } from "@tanstack/react-router";
import {
  BrainIcon,
  PanelsTopLeftIcon,
  BotIcon,
  FolderPlusIcon,
  InboxIcon,
  NetworkIcon,
  PlusIcon,
  MegaphoneIcon,
  UsersIcon,
  VaultIcon,
  CableIcon,
} from "lucide-react";
import { useGT } from "gt-react";

import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "../components/CommandPalette.logic";
import { BotAvatar, BotAvatarStack } from "./BotAvatar";
import { setWhatsNewOpen } from "../whatsNew/state";
import { openBotDialog } from "./botDialogs";
import { inBotPicker } from "./orgChart";
import { useBotEntries, useInboxCount, useRoomEntries } from "./state";

/** Everything about bots the command palette offers. */
export function useBotPaletteItems(): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const navigate = useNavigate();
  const bots = useBotEntries();
  const rooms = useRoomEntries();
  const inbox = useInboxCount();
  return [
    {
      kind: "action",
      value: "action:artifacts",
      searchTerms: ["artifacts", "files", "computer"],
      title: gt`Artifacts`,
      icon: <PanelsTopLeftIcon className={ITEM_ICON_CLASS} />,
      run: async () => openBotDialog({ kind: "artifacts" }),
    },
    {
      kind: "action",
      value: "action:brain",
      searchTerms: ["brain", "memory", "notes"],
      title: gt`Shared brain`,
      icon: <BrainIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/brain" });
      },
    },
    ...bots.filter(inBotPicker).map(({ bot }): CommandPaletteActionItem => ({
      kind: "action",
      value: `bot:${bot.id}`,
      searchTerms: [bot.name, bot.title, "bot", "message", "chat"],
      title: gt`Message ${{ name: bot.name }}`,
      description: bot.title,
      icon: <BotAvatar avatar={bot.avatar} size="xs" />,
      run: async () => {
        await navigate({ to: "/bots/$botId", params: { botId: bot.id } });
      },
    })),
    ...rooms.map(({ environmentId, room }): CommandPaletteActionItem => ({
      kind: "action",
      value: `room:${room.id}`,
      searchTerms: [room.name, "room", "group", "chat"],
      title: gt`Open room ${{ name: room.name }}`,
      icon: (
        <BotAvatarStack
          size="xs"
          bots={bots.flatMap((entry) =>
            entry.environmentId === environmentId && entry.bot.id === room.leadBotId
              ? [entry.bot]
              : [],
          )}
        />
      ),
      run: async () => {
        await navigate({ to: "/rooms/$roomId", params: { roomId: room.id } });
      },
    })),
    {
      kind: "action",
      value: "action:whats-new",
      searchTerms: ["whats new", "version", "update", "release notes", "changelog"],
      title: gt`What's new`,
      icon: <MegaphoneIcon className={ITEM_ICON_CLASS} />,
      run: async () => setWhatsNewOpen(true),
    },
    {
      kind: "action",
      value: "action:bots-inbox",
      searchTerms: ["inbox", "approvals", "questions", "waiting", "needs you"],
      title: inbox > 0 ? gt`Open inbox (${{ count: inbox }})` : gt`Open inbox`,
      icon: <InboxIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/inbox" });
      },
    },
    {
      kind: "action",
      value: "action:vault",
      searchTerms: ["vault", "passwords", "logins", "bank cards", "2fa", "mailbox"],
      title: gt`Vault`,
      icon: <VaultIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/vault" });
      },
    },
    {
      kind: "action",
      value: "action:connectors",
      searchTerms: ["connectors", "accounts", "integrations", "microsoft", "outlook", "composio"],
      title: gt`Connectors`,
      icon: <CableIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/connectors" });
      },
    },
    {
      kind: "action",
      value: "action:org-chart",
      searchTerms: ["org chart", "sub-bots", "team", "reports to", "hierarchy"],
      title: gt`Org chart`,
      icon: <NetworkIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/org-chart" });
      },
    },
    {
      kind: "action",
      value: "action:bots",
      searchTerms: ["new chat", "general", "bots", "team", "teammates", "templates"],
      title: gt`New chat`,
      icon: <BotIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/bots" });
      },
    },
    {
      kind: "action",
      value: "action:new-bot",
      searchTerms: ["new bot", "create", "add", "teammate"],
      title: gt`New bot`,
      icon: <PlusIcon className={ITEM_ICON_CLASS} />,
      run: async () => openBotDialog({ kind: "create-bot" }),
    },
    ...(bots.length > 0
      ? [
          {
            kind: "action",
            value: "action:new-group",
            searchTerms: ["new group", "create", "group bots", "folder"],
            title: gt`New group`,
            icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
            run: async () =>
              openBotDialog({
                kind: "group",
                environmentId: bots[0]!.environmentId,
                name: null,
              }),
          } satisfies CommandPaletteActionItem,
          {
            kind: "action",
            value: "action:new-room",
            searchTerms: ["new room", "create", "group chat"],
            title: gt`New room`,
            icon: <UsersIcon className={ITEM_ICON_CLASS} />,
            run: async () => openBotDialog({ kind: "create-room" }),
          } satisfies CommandPaletteActionItem,
        ]
      : []),
  ];
}
