import { LegendList } from "@legendapp/list/react";
import { BotRoomMessageId, type Bot, type BotRoomMessage } from "@t3tools/contracts";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import {
  CircleStopIcon,
  EllipsisIcon,
  PencilIcon,
  SquareArrowOutUpRightIcon,
  Trash2Icon,
} from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import ChatMarkdown from "../components/ChatMarkdown";
import { RelativeTime } from "../components/RelativeTime";
import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../components/ui/menu";
import { requestConfirmDialog } from "../confirmDialog";
import { cn, randomUUID } from "../lib/utils";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { BotAvatar, BotAvatarStack } from "./BotAvatar";
import { BotListSkeleton, BotNotice, BotPageFrame, BotsUnavailable } from "./BotPageFrame";
import { useBotAction, useBotFailure, useCanManageBots } from "./botCommands";
import { openBotDialog } from "./botDialogs";
import { EVERYONE, splitMentions } from "./bots.logic";
import { RoomComposer } from "./RoomComposer";
import { rememberRoomThread } from "./roomThreads";
import {
  type RoomEntry,
  useBotEntries,
  useBotEnvironments,
  useBotsLoadState,
  useRoomEntry,
} from "./state";

interface PendingMessage {
  readonly id: BotRoomMessageId;
  readonly text: string;
  readonly createdAt: string;
  readonly error: string | null;
}

type RoomRow =
  | {
      readonly kind: "message";
      readonly message: BotRoomMessage;
      /** Follows a message by the same author closely enough to share its name and picture. */
      readonly continued: boolean;
    }
  | { readonly kind: "pending"; readonly pending: PendingMessage };

const CONTINUED_WITHIN_MS = 5 * 60_000;

const authorKey = ({ author }: BotRoomMessage) =>
  author.type === "bot" ? author.botId : author.type;

function roomRows(
  messages: ReadonlyArray<BotRoomMessage>,
  pending: ReadonlyArray<PendingMessage>,
): ReadonlyArray<RoomRow> {
  const sent = new Set<string>(messages.map(({ id }) => id));
  return [
    ...messages.map((message, index): RoomRow => {
      const previous = messages[index - 1];
      return {
        kind: "message",
        message,
        continued:
          previous !== undefined &&
          authorKey(previous) === authorKey(message) &&
          Date.parse(message.createdAt) - Date.parse(previous.createdAt) < CONTINUED_WITHIN_MS,
      };
    }),
    ...pending
      .filter(({ id }) => !sent.has(id))
      .map((item): RoomRow => ({ kind: "pending", pending: item })),
  ];
}

export function RoomPage() {
  const { roomId } = useParams({ from: "/_chat/rooms/$roomId" });
  const loadState = useBotsLoadState();
  const entry = useRoomEntry(roomId);
  if (entry) return <RoomView key={roomId} entry={entry} />;
  return (
    <BotPageFrame
      area="room"
      header={
        <h1 className="truncate text-sm font-medium">
          <T>Room</T>
        </h1>
      }
    >
      {loadState !== "ready" ? (
        <BotsUnavailable state={loadState} />
      ) : (
        <BotNotice
          title={<T>This room is not here</T>}
          description={<T>It may have been deleted, or its computer is offline.</T>}
          action={
            <Button size="sm" variant="outline" render={<Link to="/bots" />}>
              <T>See all bots</T>
            </Button>
          }
        />
      )}
    </BotPageFrame>
  );
}

function RoomView({ entry }: { entry: RoomEntry }) {
  const gt = useGT();
  const { environmentId, room } = entry;
  const bots = useBotEntries().flatMap((item) =>
    item.environmentId === environmentId ? [item.bot] : [],
  );
  const members = room.memberIds.flatMap((id) => bots.filter((bot) => bot.id === id));
  const working = members.filter((bot) => room.workingBotIds.includes(bot.id));
  const connected =
    useBotEnvironments().find((item) => item.environmentId === environmentId)?.connected ?? false;
  const canManage = useCanManageBots(environmentId);
  const live = useEnvironmentQuery(
    serverEnvironment.botRoomMessagesLive({ environmentId, input: { roomId: room.id } }),
  );
  const post = useAtomCommand(serverEnvironment.postToBotRoom, { reportFailure: false });
  const stop = useAtomCommand(serverEnvironment.stopBotRoom, { reportFailure: false });
  const act = useBotAction();
  const failureOf = useBotFailure();
  const [pending, setPending] = useState<ReadonlyArray<PendingMessage>>([]);

  const send = async (text: string, retryId?: BotRoomMessageId) => {
    const id = retryId ?? BotRoomMessageId.make(randomUUID());
    setPending((current) => [
      ...current.filter((item) => item.id !== id),
      { id, text, createdAt: new Date().toISOString(), error: null },
    ]);
    const result = await post({
      environmentId,
      input: { roomId: room.id, clientMessageId: id, text },
    });
    const failure = failureOf(result);
    setPending((current) =>
      current.map((item) =>
        item.id !== id
          ? item
          : result._tag === "Success"
            ? // The live list may name it differently; matching ids hide this copy.
              { ...item, id: result.value.id }
            : { ...item, error: failure?.message ?? gt`Not sent.` },
      ),
    );
  };

  const messages = live.data?.messages ?? [];
  const rows = roomRows(messages, pending);
  return (
    <BotPageFrame
      area="room"
      fixed
      header={
        <>
          <BotAvatarStack bots={members} size="sm" />
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="truncate text-sm leading-tight font-medium">{room.name}</h1>
            <p className="truncate text-xs leading-tight text-muted-foreground">
              {members.map(({ name }) => name).join(", ")}
            </p>
          </div>
          {canManage ? <RoomMenu entry={entry} /> : null}
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col" data-bot-reading>
        <div className="min-h-0 flex-1">
          {live.data === null ? (
            live.error ? (
              <BotNotice title={<T>Messages did not load</T>} description={live.error} />
            ) : (
              <BotListSkeleton />
            )
          ) : rows.length === 0 ? (
            <BotNotice
              title={<T>Nobody has said anything yet</T>}
              description={
                <T>
                  Write below. <Var>{members.find(({ id }) => id === room.leadBotId)?.name}</Var>{" "}
                  answers unless you name someone with @.
                </T>
              }
            />
          ) : (
            <LegendList<RoomRow>
              data={rows}
              keyExtractor={(row) => (row.kind === "message" ? row.message.id : row.pending.id)}
              renderItem={({ item }) => (
                <div className="mx-auto w-full max-w-(--chat-content-max-width) px-4 sm:px-0">
                  {item.kind === "message" ? (
                    <RoomMessage
                      environmentId={environmentId}
                      roomId={room.id}
                      message={item.message}
                      continued={item.continued}
                      bots={bots}
                      members={members}
                    />
                  ) : (
                    <PendingRow
                      pending={item.pending}
                      members={members}
                      onRetry={() => void send(item.pending.text, item.pending.id)}
                    />
                  )}
                </div>
              )}
              estimatedItemSize={84}
              initialScrollAtEnd
              maintainScrollAtEnd
              className="h-full overflow-x-hidden overscroll-y-contain"
              ListFooterComponent={<div className="h-4" />}
              role="log"
              aria-label={gt`Messages in ${{ room: room.name }}`}
            />
          )}
        </div>
        <div className="pb-safe mx-auto w-full max-w-[calc(var(--chat-content-max-width)+1.5rem)]">
          <div className="flex flex-col gap-1.5 px-3 pb-3 sm:pb-5">
            <div role="status" className="flex min-h-7 items-center gap-2 px-1">
              {working.length > 0 ? (
                <>
                  <BotAvatarStack bots={working} size="xs" />
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {working.length === 1
                      ? gt`${{ name: working[0]!.name }} is working`
                      : gt`${{ names: working.map(({ name }) => name).join(", ") }} are working`}
                  </span>
                  {canManage ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        void act(
                          gt`Could not stop the room`,
                          stop({ environmentId, input: { id: room.id } }),
                        )
                      }
                    >
                      <CircleStopIcon />
                      <T>Stop</T>
                    </Button>
                  ) : null}
                </>
              ) : null}
            </div>
            <RoomComposer
              roomId={room.id}
              members={members}
              disabledReason={
                !connected
                  ? gt`This room's computer is offline`
                  : !canManage
                    ? gt`You can read this room but not write in it`
                    : null
              }
              onSend={(text) => void send(text)}
            />
          </div>
        </div>
      </div>
    </BotPageFrame>
  );
}

function RoomMenu({ entry }: { entry: RoomEntry }) {
  const gt = useGT();
  const navigate = useNavigate();
  const remove = useAtomCommand(serverEnvironment.deleteBotRoom, { reportFailure: false });
  const act = useBotAction();
  const deleteRoom = async () => {
    const message = `${gt`Delete ${{ name: entry.room.name }}?`}\n${gt`Its messages go too. The bots stay.`}`;
    if (!(
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message)
    ))
      return;
    const done = await act(
      gt`Could not delete the room`,
      remove({ environmentId: entry.environmentId, input: { id: entry.room.id } }),
    );
    if (done) void navigate({ to: "/bots" });
  };
  return (
    <Menu>
      <MenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={gt`Room options`} />}>
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={() => openBotDialog({ kind: "edit-room", entry })}>
          <PencilIcon />
          <T>Edit name, bots and lead</T>
        </MenuItem>
        <MenuSeparator />
        <MenuItem variant="destructive" onClick={() => void deleteRoom()}>
          <Trash2Icon />
          <T>Delete room</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function PersonBubble({ text, members }: { text: string; members: ReadonlyArray<Bot> }) {
  return (
    <div className="max-w-[85%] rounded-3xl bg-message px-4 py-2.5 text-sm whitespace-pre-wrap text-message-foreground wrap-anywhere">
      {splitMentions(text, [...members, EVERYONE]).map((segment, index) =>
        segment.type === "text" ? (
          segment.text
        ) : (
          <span
            // Segments are derived from one unchanging message.
            // oxlint-disable-next-line react/no-array-index-key
            key={index}
            className="font-medium text-primary"
          >
            {segment.text}
          </span>
        ),
      )}
    </div>
  );
}

function PendingRow({
  pending,
  members,
  onRetry,
}: {
  pending: PendingMessage;
  members: ReadonlyArray<Bot>;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-col items-end gap-1 pt-4">
      <div className={cn("flex w-full justify-end", pending.error === null && "opacity-60")}>
        <PersonBubble text={pending.text} members={members} />
      </div>
      {pending.error === null ? null : (
        <div role="alert" className="flex items-center gap-2 text-xs text-destructive-foreground">
          <span>{pending.error}</span>
          <Button size="xs" variant="outline" onClick={onRetry}>
            <T>Try again</T>
          </Button>
        </div>
      )}
    </div>
  );
}

function RoomMessage({
  environmentId,
  roomId,
  message,
  continued,
  bots,
  members,
}: {
  environmentId: RoomEntry["environmentId"];
  roomId: RoomEntry["room"]["id"];
  message: BotRoomMessage;
  continued: boolean;
  /** Every bot on the computer: one that has left the room still owns what it said. */
  bots: ReadonlyArray<Bot>;
  members: ReadonlyArray<Bot>;
}) {
  const gt = useGT();
  const { author } = message;
  if (author.type === "notice") {
    return (
      <p className="mx-auto max-w-md pt-4 text-center text-xs text-pretty text-muted-foreground">
        {message.text}
      </p>
    );
  }
  if (author.type === "person") {
    return (
      <div className={cn("flex justify-end", continued ? "pt-1" : "pt-5")}>
        <PersonBubble text={message.text} members={members} />
      </div>
    );
  }
  const bot = bots.find(({ id }) => id === author.botId);
  const name = bot?.name ?? gt`Deleted bot`;
  const avatar = bot?.avatar ?? { emoji: "🤖", color: 11 };
  const { threadId } = message;
  return (
    <article aria-label={name} className={cn("flex gap-3", continued ? "pt-1.5" : "pt-5")}>
      <div className="w-9 shrink-0 max-sm:hidden">
        {continued ? null : <BotAvatar avatar={avatar} size="md" dimmed={!bot} />}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {continued ? null : (
          <div className="flex min-w-0 items-center gap-2">
            {/* A phone has no room for a column of pictures. */}
            <span className="flex sm:hidden">
              <BotAvatar avatar={avatar} size="sm" dimmed={!bot} />
            </span>
            <span className="truncate text-sm font-medium">{name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              <RelativeTime timestamp={message.createdAt} />
            </span>
          </div>
        )}
        <ChatMarkdown
          text={message.text}
          cwd={undefined}
          environmentId={environmentId}
          className="text-sm"
        />
        {threadId === null ? null : (
          <Link
            to="/$environmentId/$threadId"
            params={{ environmentId, threadId }}
            onClick={() => rememberRoomThread(threadId, roomId)}
            className="flex w-fit items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <SquareArrowOutUpRightIcon aria-hidden className="size-3" />
            <T>See the work</T>
          </Link>
        )}
      </div>
    </article>
  );
}
