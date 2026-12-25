import {
  type Bot,
  type BotId,
  type BotRoom,
  BotRoomId,
  type BotRoomIdInput,
  BotRoomMessage,
  BotRoomMessageId,
  type BotRoomMessagesInput,
  type BotRoomPostInput,
  type BotRoomSaveInput,
  BotsError,
  CommandId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts";
import { BRAND } from "@t3tools/shared/branding";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { withoutParentSpan } from "../serverActivation.ts";
import * as BotChains from "./BotChains.ts";
import * as BotContributions from "./BotContributions.ts";
import * as BotStore from "./BotStore.ts";
import { makeBotTurns } from "./BotTurns.ts";
import { clip, mentionedIn, NOTHING_TO_ADD, quoteMessage, tooLong } from "./botText.ts";

const MESSAGES_SENT = 200;
const PREVIEW_CHARACTERS = 160;
/** What a member reads of the messages it missed: about 6,000 tokens, newest first. */
const CATCH_UP_CHARACTERS = 24_000;
const CATCH_UP_MESSAGE_CHARACTERS = 6_000;
const CATCH_UP_MESSAGES = 100;

export interface RoomPost {
  readonly id: BotRoomMessageId;
  readonly roomId: BotRoomId;
  readonly bot: Pick<Bot, "id" | "name">;
  readonly text: string;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly chainId: string;
}

/** The part of rooms that needs no person: what a member reads, and what it says. */
export class BotRoomTurns extends Context.Service<
  BotRoomTurns,
  {
    /**
     * The member's thread for the room, made if it is not there, and the messages it has not read
     * yet. Null when the bot has left the room.
     */
    readonly prepare: (
      delivery: BotChains.Delivery,
    ) => Effect.Effect<{ readonly threadId: ThreadId; readonly text: string } | null, BotsError>;
    /**
     * Posts for a bot and wakes the members it mentions, one hop each. Whoever could not be woken
     * is named in a notice. Null when the bot is not in the room, or its chain was stopped.
     */
    readonly post: (
      post: RoomPost,
    ) => Effect.Effect<{ readonly woke: ReadonlyArray<string> } | null, BotsError>;
    readonly notice: (roomId: BotRoomId, text: string) => Effect.Effect<void, BotsError>;
    /** The member that works in this thread, or null for any other thread. */
    readonly memberOf: (
      threadId: ThreadId,
    ) => Effect.Effect<{ readonly roomId: BotRoomId; readonly botId: BotId } | null, BotsError>;
    readonly named: (
      name: string,
      botId: BotId,
    ) => Effect.Effect<Pick<BotRoom, "id" | "name"> | null, BotsError>;
  }
>()("t3/bots/BotRooms/BotRoomTurns") {}

const isBotsError = Schema.is(BotsError);
const failingWith =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, BotsError, R> =>
    Effect.mapError(effect, (cause) =>
      isBotsError(cause) ? cause : new BotsError({ code: "internal", message, cause }),
    );
const invalid = (message: string) => new BotsError({ code: "invalid", message });
const notFound = () => new BotsError({ code: "not_found", message: "That room does not exist." });

const list = (names: ReadonlyArray<string>) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const MessageRow = Schema.Struct({
  sequence: Schema.Int,
  id: BotRoomMessageId,
  roomId: BotRoomId,
  authorType: Schema.Literals(["person", "bot", "notice"]),
  authorBotId: Schema.NullOr(Schema.String),
  text: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(MessageRow));
const decodeMessage = Schema.decodeUnknownEffect(BotRoomMessage);
const toMessage = (row: typeof MessageRow.Type) =>
  decodeMessage({
    id: row.id,
    roomId: row.roomId,
    author:
      row.authorType === "bot" ? { type: "bot", botId: row.authorBotId } : { type: row.authorType },
    text: row.text,
    threadId: row.threadId,
    runId: row.runId,
    createdAt: row.createdAt,
  });

interface Member {
  readonly botId: BotId;
  readonly threadId: ThreadId | null;
  readonly lastSeen: number;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* BotStore.BotStore;
  const chains = yield* BotChains.BotChains;
  const turns = yield* makeBotTurns;
  const { threads, commandId } = turns;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  const now = Effect.map(DateTime.now, DateTime.formatIso);
  // Changing a room touches its rows, its members' threads and work in progress. One at a time,
  // and never abandoned halfway because a client went away.
  const lock = yield* Semaphore.make(1);
  const exclusively = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    lock.withPermit(Effect.uninterruptible(effect));

  const messageColumns = sql.literal(`
    sequence, message_id AS "id", room_id AS "roomId", author_type AS "authorType",
    author_bot_id AS "authorBotId", text, thread_id AS "threadId", run_id AS "runId",
    created_at AS "createdAt"
  `);

  const membersOf = Effect.fn("BotRooms.membersOf")(function* (roomId: BotRoomId) {
    return yield* sql<Member>`
      SELECT bot_id AS "botId", thread_id AS "threadId", last_seen_sequence AS "lastSeen"
      FROM bot_room_members WHERE room_id = ${roomId} ORDER BY position, bot_id
    `;
  });
  const roomRow = Effect.fn("BotRooms.roomRow")(function* (roomId: BotRoomId) {
    const rows = yield* sql<{ readonly name: string; readonly leadBotId: BotId }>`
      SELECT name, lead_bot_id AS "leadBotId" FROM bot_rooms WHERE room_id = ${roomId}
    `;
    return rows[0] ?? null;
  });
  const requireRoom = Effect.fn("BotRooms.requireRoom")(function* (roomId: BotRoomId) {
    const room = yield* roomRow(roomId);
    return room === null ? yield* notFound() : room;
  });

  const listRooms = Effect.fn("BotRooms.list")(function* () {
    const rooms = yield* sql<{
      readonly id: string;
      readonly name: string;
      readonly leadBotId: BotId;
      readonly createdAt: string;
      readonly lastMessageAt: string | null;
      readonly preview: string | null;
    }>`
      SELECT bot_rooms.room_id AS "id", name, lead_bot_id AS "leadBotId",
        bot_rooms.created_at AS "createdAt", latest.created_at AS "lastMessageAt",
        substr(latest.text, 1, ${PREVIEW_CHARACTERS * 2}) AS "preview"
      FROM bot_rooms LEFT JOIN bot_room_messages AS latest ON latest.sequence = (
        SELECT MAX(sequence) FROM bot_room_messages WHERE room_id = bot_rooms.room_id
      )
      ORDER BY bot_rooms.created_at, bot_rooms.room_id
    `;
    const members = yield* sql<{ readonly roomId: string; readonly botId: BotId }>`
      SELECT room_id AS "roomId", bot_id AS "botId" FROM bot_room_members ORDER BY position, bot_id
    `;
    const working = yield* sql<{ readonly roomId: string; readonly botId: BotId }>`
      SELECT DISTINCT room_id AS "roomId", to_bot_id AS "botId" FROM bot_deliveries
      WHERE room_id IS NOT NULL AND status IN ('pending', 'sent')
    `;
    const inRoom = (rows: typeof members, id: string) =>
      rows.filter((row) => row.roomId === id).map((row) => row.botId);
    return rooms.map((room): BotRoom => ({
      id: BotRoomId.make(room.id),
      name: room.name,
      leadBotId: room.leadBotId,
      memberIds: inRoom(members, room.id),
      workingBotIds: inRoom(working, room.id),
      lastMessageAt: room.lastMessageAt,
      lastMessagePreview: clip(
        (room.preview ?? "").replaceAll(/\s+/g, " ").trim(),
        PREVIEW_CHARACTERS,
      ),
      createdAt: room.createdAt,
    }));
  }, failingWith("Could not read the rooms."));

  const threadIds = Effect.fn("BotRooms.threadIds")(function* () {
    const rows = yield* sql<{ readonly threadId: ThreadId }>`
      SELECT thread_id AS "threadId" FROM bot_room_members WHERE thread_id IS NOT NULL
      ORDER BY thread_id
    `;
    return rows.map((row) => row.threadId);
  }, failingWith("Could not read the rooms."));

  /** Null when the id is taken, which a repeated post relies on. */
  const insertMessage = Effect.fn("BotRooms.insertMessage")(function* (message: {
    readonly id: BotRoomMessageId;
    readonly roomId: BotRoomId;
    readonly author: { readonly type: "person" | "notice" } | { type: "bot"; botId: BotId };
    readonly text: string;
    readonly threadId?: ThreadId;
    readonly runId?: RunId | null;
    readonly chainId?: string;
  }) {
    const rows = yield* sql`
      INSERT INTO bot_room_messages (
        message_id, room_id, author_type, author_bot_id, text, thread_id, run_id, chain_id,
        created_at
      ) VALUES (
        ${message.id}, ${message.roomId}, ${message.author.type},
        ${message.author.type === "bot" ? message.author.botId : null}, ${message.text},
        ${message.threadId ?? null}, ${message.runId ?? null}, ${message.chainId ?? null},
        ${yield* now}
      )
      ON CONFLICT (message_id) DO NOTHING RETURNING ${messageColumns}
    `.pipe(Effect.flatMap(decodeRows));
    return rows[0] === undefined ? null : yield* toMessage(rows[0]);
  });

  const notice = Effect.fn("BotRooms.notice")(function* (roomId: BotRoomId, text: string) {
    if ((yield* roomRow(roomId)) === null) return;
    yield* insertMessage({
      id: BotRoomMessageId.make(`bot-room-message:${yield* random.uuidV4()}`),
      roomId,
      author: { type: "notice" },
      text,
    });
    yield* store.notifyChanged;
  }, failingWith("Could not write in the room."));

  /** The member's thread id, saved before the thread exists so its first turn knows the bot. */
  const reserveThread = Effect.fn("BotRooms.reserveThread")(function* (
    roomId: BotRoomId,
    member: Pick<Member, "botId" | "threadId">,
  ) {
    if (member.threadId !== null) return member.threadId;
    const threadId = ThreadId.make(`bot-room-thread:${yield* random.uuidV4()}`);
    yield* sql`
      UPDATE bot_room_members SET thread_id = ${threadId}, last_seen_sequence = 0
      WHERE room_id = ${roomId} AND bot_id = ${member.botId}
    `;
    return threadId;
  });

  /** Asks a member to read the room and answer. The person's messages cost no hop. */
  const wakeMember = Effect.fn("BotRooms.wakeMember")(function* (
    message: {
      readonly id: BotRoomMessageId;
      readonly roomId: BotRoomId;
      readonly chainId: string;
    },
    from: { readonly botId: BotId; readonly threadId: ThreadId } | null,
    member: Member,
  ) {
    return yield* chains.enqueue({
      id: `${message.id}:${member.botId}`,
      chainId: message.chainId,
      kind: "room",
      fromBotId: from?.botId ?? null,
      fromThreadId: from?.threadId ?? null,
      toBotId: member.botId,
      threadId: yield* reserveThread(message.roomId, member),
      roomId: message.roomId,
      roomMessageId: message.id,
      wantsReply: false,
      text: null,
    });
  });

  const namesOf = Effect.fn("BotRooms.namesOf")(function* (members: ReadonlyArray<Member>) {
    const bots = new Map((yield* store.list()).map((bot) => [bot.id, bot]));
    return members.flatMap((member) => {
      const bot = bots.get(member.botId);
      return bot === undefined ? [] : [{ ...member, name: bot.name, paused: bot.paused }];
    });
  });

  const post = Effect.fn("BotRooms.post")(
    function* (input: BotRoomPostInput) {
      const { roomId, clientMessageId: id, text } = input;
      const room = yield* requireRoom(roomId);
      const posted = yield* insertMessage({ id, roomId, author: { type: "person" }, text });
      if (posted === null) {
        const rows = yield* sql`
          SELECT ${messageColumns} FROM bot_room_messages WHERE message_id = ${id}
        `.pipe(Effect.flatMap(decodeRows));
        const earlier = rows[0];
        if (earlier?.roomId !== roomId || earlier.authorType !== "person") {
          return yield* invalid("That message id is already in use. Send the message again.");
        }
        return yield* toMessage(earlier);
      }
      const chainId = `bot-chain:${id}`;
      yield* chains.start({ id: chainId, origin: "person", threadId: null, roomId });
      const members = yield* namesOf(yield* membersOf(roomId));
      const mentioned = mentionedIn(text, members);
      const asked =
        mentioned.length > 0
          ? mentioned
          : members.filter((member) => member.botId === room.leadBotId);
      yield* Effect.forEach(asked, (member) => wakeMember({ id, roomId, chainId }, null, member), {
        discard: true,
      });
      return posted;
    },
    sql.withTransaction,
    failingWith("Could not post in the room."),
    Effect.tap(() => Effect.andThen(store.notifyChanged, chains.wake)),
    Effect.uninterruptible,
  );

  const postAs: BotRoomTurns["Service"]["post"] = Effect.fn("BotRooms.postAs")(
    function* ({ id, roomId, bot, text, threadId, runId, chainId }) {
      const members = yield* membersOf(roomId);
      if (!members.some((member) => member.botId === bot.id)) return null;
      if ((yield* chains.find(chainId))?.stopped !== false) return null;
      const posted = yield* insertMessage({
        id,
        roomId,
        author: { type: "bot", botId: bot.id },
        text: tooLong(text),
        threadId,
        runId,
        chainId,
      });
      if (posted === null) return { woke: [] };
      const woke: Array<string> = [];
      const paused: Array<string> = [];
      const unaffordable: Array<string> = [];
      const others = (yield* namesOf(members)).filter((member) => member.botId !== bot.id);
      for (const member of mentionedIn(text, others)) {
        if (member.paused) {
          paused.push(member.name);
          continue;
        }
        const outcome = yield* wakeMember(
          { id, roomId, chainId },
          { botId: bot.id, threadId },
          member,
        );
        if (outcome === "queued") woke.push(member.name);
        if (outcome === "exhausted") unaffordable.push(member.name);
      }
      const problems = [
        ...(paused.length === 0
          ? []
          : [
              `${list(paused)} ${paused.length === 1 ? "is" : "are"} paused, so ${bot.name}'s message did not wake ${paused.length === 1 ? "it" : "them"}.`,
            ]),
        ...(unaffordable.length === 0
          ? []
          : [
              `${bot.name} could not bring in ${list(unaffordable)}. Bots have used all ${BotChains.HOP_BUDGET} hand-offs your last message allows. Write in the room to carry on.`,
            ]),
      ];
      for (const [index, problem] of problems.entries()) {
        yield* insertMessage({
          id: BotRoomMessageId.make(`${id}:notice:${index}`),
          roomId,
          author: { type: "notice" },
          text: problem,
        });
        yield* store.recordActivity({ botId: bot.id, type: "message-stopped", text: problem });
      }
      if (woke.length > 0) {
        const room = yield* requireRoom(roomId);
        yield* store.recordActivity({
          botId: bot.id,
          type: "message-sent",
          text: `${bot.name} brought in ${list(woke)} in ${room.name}.`,
        });
      }
      return { woke };
    },
    sql.withTransaction,
    failingWith("Could not post in the room."),
    Effect.tap(() => store.notifyChanged),
  );

  const createThread = Effect.fn("BotRooms.createThread")(function* (
    bot: Bot,
    room: string,
    threadId: ThreadId,
  ) {
    // A bot can be on a fallback model for now; its chat has the one it really uses.
    const home = yield* threads.getThreadShell(bot.threadId);
    yield* threads.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId: bot.projectId,
      title: `${bot.name} in ${room}`,
      titleRenamed: true,
      modelSelection: home?.modelSelection ?? bot.modelSelection,
      runtimeMode: home?.runtimeMode ?? bot.runtimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "server",
    });
    yield* threads.dispatch({
      type: "thread.auto-settle.set",
      commandId: CommandId.make(`${threadId}:keep-open`),
      threadId,
      enabled: false,
    });
  });

  const memberThread = Effect.fn("BotRooms.memberThread")(function* (
    roomId: BotRoomId,
    room: string,
    bot: Bot,
    member: Member,
  ) {
    const reserved = yield* reserveThread(roomId, member);
    const shell = yield* threads.getThreadShell(reserved);
    if (shell === null) {
      yield* createThread(bot, room, reserved);
      return reserved;
    }
    if (shell.archivedAt === null && shell.deletedAt == null) return reserved;
    // A person can close a room thread like any other. The new one reads the room from the start.
    const next = yield* reserveThread(roomId, { ...member, threadId: null });
    yield* createThread(bot, room, next);
    return next;
  });

  const prepare: BotRoomTurns["Service"]["prepare"] = Effect.fn("BotRooms.prepare")(function* (
    delivery,
  ) {
    if (delivery.roomId === null) return null;
    const roomId = delivery.roomId;
    const room = yield* roomRow(roomId);
    const members = yield* namesOf(yield* membersOf(roomId));
    const me = members.find((member) => member.botId === delivery.toBotId);
    const bot = yield* store.find(delivery.toBotId);
    if (room === null || me === undefined || bot === null) return null;
    const threadId = yield* memberThread(roomId, room.name, bot, me);
    const seen = (yield* membersOf(roomId)).find((member) => member.botId === bot.id)?.lastSeen;

    const unseen = yield* sql`
        SELECT ${messageColumns} FROM bot_room_messages
        WHERE room_id = ${roomId} AND author_type <> 'notice'
          AND (sequence > ${seen ?? 0} OR message_id = ${delivery.roomMessageId})
          AND (thread_id IS NULL OR thread_id <> ${threadId})
        ORDER BY sequence DESC LIMIT ${CATCH_UP_MESSAGES + 1}
      `.pipe(Effect.flatMap(decodeRows));
    const names = new Map((yield* store.list()).map((other) => [other.id as string, other.name]));
    const shown: Array<string> = [];
    let characters = 0;
    let left = 0;
    for (const row of unseen) {
      const asking = row.id === delivery.roomMessageId;
      const text = asking ? row.text : clip(row.text, CATCH_UP_MESSAGE_CHARACTERS);
      characters += asking ? 0 : text.length;
      if (!asking && (characters > CATCH_UP_CHARACTERS || shown.length >= CATCH_UP_MESSAGES)) {
        left++;
        continue;
      }
      shown.unshift(
        quoteMessage(
          row.authorType === "person" ? null : (names.get(row.authorBotId ?? "") ?? "a former bot"),
          text,
        ),
      );
    }
    yield* sql`
        UPDATE bot_deliveries SET seen_from = ${seen ?? 0} WHERE delivery_id = ${delivery.id}
      `;
    yield* sql`
        UPDATE bot_room_members SET last_seen_sequence = MAX(last_seen_sequence, ${unseen[0]?.sequence ?? 0})
        WHERE room_id = ${roomId} AND bot_id = ${bot.id}
      `;
    const asker =
      delivery.fromBotId === null ? null : (names.get(delivery.fromBotId) ?? "another bot");
    const text = [
      `Messages in the group chat "${room.name}", passed on by ${BRAND.name}. Members: the person, ${members
        .map((member) => (member.botId === room.leadBotId ? `${member.name} (lead)` : member.name))
        .join(", ")}.`,
      ...(left === 0 ? [] : ["(Older messages you have not read are left out.)"]),
      ...shown,
      `${asker === null ? "The person is asking you." : `${asker}, another bot, mentioned you. The person did not write that. If ${asker} is waiting for your answer, write @${asker} in it, because ${asker} does not see it otherwise.`} Answer the room as ${bot.name}: what you say last in this turn is posted there. To bring in another member, write @ and their name, which starts work for them, so do it only when you need them. If you need what they say to finish, ask them to write @${bot.name} in their answer. If you have nothing useful to add, answer with only: ${NOTHING_TO_ADD}`,
    ].join("\n\n");
    return { threadId, text };
  }, failingWith("Could not open the bot's side of the room."));

  /** Stopping delegated work takes a moment, and a thread with some still running stays open. */
  const archiveLater = (threadIds: ReadonlyArray<ThreadId>) =>
    Effect.forEach(
      threadIds,
      (threadId) =>
        Effect.gen(function* () {
          if ((yield* turns.liveThread(threadId)) === null) return;
          yield* threads.dispatch({
            type: "thread.archive",
            commandId: yield* commandId,
            threadId,
          });
        }).pipe(
          Effect.retry(Schedule.max([Schedule.spaced("250 millis"), Schedule.recurs(20)])),
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not close a bot's side of a room.", { threadId }, cause),
          ),
        ),
      { discard: true },
    ).pipe(withoutParentSpan, Effect.forkIn(scope), Effect.asVoid);

  /** Ends the turns behind deliveries that were just marked stopped, then all else in `threadIds`. */
  const haltWork = Effect.fn("BotRooms.haltWork")(function* (
    stopped: ReadonlyArray<BotChains.Delivery>,
    threadIds: ReadonlyArray<ThreadId>,
    reason: string,
  ) {
    for (const delivery of stopped) {
      const { waiting } = yield* turns.halt(delivery, reason);
      if (waiting) yield* chains.giveBack(delivery.id);
    }
    for (const threadId of threadIds) {
      if ((yield* turns.liveThread(threadId)) === null) continue;
      yield* threads.dispatch({
        type: "thread.stop",
        commandId: yield* commandId,
        threadId,
        reason,
      });
    }
  });

  const threadsOf = (members: ReadonlyArray<Member>) =>
    members.flatMap((member) => (member.threadId === null ? [] : [member.threadId]));

  const removeMember = Effect.fn("BotRooms.removeMember")(function* (
    roomId: BotRoomId,
    member: Member,
    reason: string,
  ) {
    const stopped = yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          DELETE FROM bot_room_members WHERE room_id = ${roomId} AND bot_id = ${member.botId}
        `;
        return yield* chains.stopMember(roomId, member.botId);
      }),
    );
    yield* haltWork(stopped, threadsOf([member]), reason);
    yield* archiveLater(threadsOf([member]));
  });

  const save = Effect.fn("BotRooms.save")(
    function* (input: BotRoomSaveInput) {
      const memberIds = [...new Set(input.memberIds)];
      if (!memberIds.includes(input.leadBotId)) {
        return yield* invalid("The lead has to be a member of the room.");
      }
      const known = new Set((yield* store.list()).map((bot) => bot.id));
      if (memberIds.some((id) => !known.has(id))) {
        return yield* invalid(
          "One of those bots does not exist any more. Choose the members again.",
        );
      }
      const others = (yield* listRooms()).filter((room) => room.id !== input.id);
      const key = BotStore.botNameKey(input.name);
      if (others.some((room) => BotStore.botNameKey(room.name) === key)) {
        return yield* new BotsError({
          code: "name_taken",
          message: `There is already a room called ${input.name}.`,
        });
      }
      const id = input.id ?? BotRoomId.make(`bot-room:${yield* random.uuidV4()}`);
      const at = yield* now;
      if (input.id !== undefined) yield* requireRoom(id);
      const before = yield* membersOf(id);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            INSERT INTO bot_rooms (room_id, name, lead_bot_id, created_at, updated_at)
            VALUES (${id}, ${input.name}, ${input.leadBotId}, ${at}, ${at})
            ON CONFLICT (room_id) DO UPDATE SET name = excluded.name,
              lead_bot_id = excluded.lead_bot_id, updated_at = excluded.updated_at
          `;
          yield* Effect.forEach(
            memberIds,
            (botId, position) => sql`
              INSERT INTO bot_room_members (room_id, bot_id, position, created_at)
              VALUES (${id}, ${botId}, ${position}, ${at})
              ON CONFLICT (room_id, bot_id) DO UPDATE SET position = excluded.position
            `,
            { discard: true },
          );
        }),
      );
      for (const member of before) {
        if (memberIds.includes(member.botId)) continue;
        yield* removeMember(id, member, `The bot was taken out of ${input.name}.`);
      }
      const room = (yield* listRooms()).find((candidate) => candidate.id === id);
      return room ?? (yield* notFound());
    },
    failingWith("Could not save the room."),
    Effect.tap(() => store.notifyChanged),
    exclusively,
  );

  const removeRoom = Effect.fn("BotRooms.removeRoom")(function* (roomId: BotRoomId, name: string) {
    const members = yield* membersOf(roomId);
    const stopped = yield* chains.stopRoom(roomId);
    yield* sql`DELETE FROM bot_rooms WHERE room_id = ${roomId}`;
    yield* haltWork(stopped, threadsOf(members), `The room ${name} was deleted.`);
    yield* archiveLater(threadsOf(members));
  });
  const remove = Effect.fn("BotRooms.delete")(
    function* ({ id }: BotRoomIdInput) {
      const room = yield* requireRoom(id);
      yield* removeRoom(id, room.name);
      return { ok: true } as const;
    },
    failingWith("Could not delete the room."),
    Effect.tap(() => store.notifyChanged),
    exclusively,
  );

  const stop = Effect.fn("BotRooms.stop")(
    function* ({ id }: BotRoomIdInput) {
      const room = yield* requireRoom(id);
      const members = yield* membersOf(id);
      const working = (yield* listRooms()).find((candidate) => candidate.id === id)?.workingBotIds;
      const stopped = yield* chains.stopRoom(id);
      yield* haltWork(stopped, threadsOf(members), `The person stopped ${room.name}.`);
      if ((working?.length ?? 0) > 0) yield* notice(id, "You stopped the work in this room.");
      return { ok: true } as const;
    },
    failingWith("Could not stop the room."),
    Effect.tap(() => store.notifyChanged),
    exclusively,
  );

  const removeBot = Effect.fn("BotRooms.removeBot")(
    function* (botId: BotId) {
      const bot = yield* store.find(botId);
      const name = bot?.name ?? "The bot";
      // Whoever still waits for this bot is told, instead of waiting for ever.
      for (const delivery of yield* chains.openTo(botId)) {
        yield* chains.settle(delivery.id, { status: "failed", error: "The bot was deleted." });
        if (!delivery.wantsReply || delivery.fromBotId === null || delivery.fromThreadId === null) {
          continue;
        }
        const asker = yield* store.find(delivery.fromBotId);
        if (asker === null || asker.paused || asker.id === botId) continue;
        const member = yield* memberOf(delivery.fromThreadId);
        yield* chains.enqueue({
          id: `${delivery.id}:reply`,
          chainId: delivery.chainId,
          kind: "reply",
          fromBotId: botId,
          fromThreadId: delivery.threadId,
          toBotId: asker.id,
          threadId: delivery.fromThreadId,
          roomId: member?.roomId ?? null,
          roomMessageId: null,
          wantsReply: false,
          text: `${name} was deleted before it could answer.`,
        });
      }
      for (const room of yield* listRooms()) {
        if (!room.memberIds.includes(botId)) continue;
        const next = room.memberIds.find((id) => id !== botId);
        if (next === undefined) {
          yield* removeRoom(room.id, room.name);
          continue;
        }
        if (room.leadBotId === botId) {
          yield* sql`UPDATE bot_rooms SET lead_bot_id = ${next} WHERE room_id = ${room.id}`;
        }
        const member = (yield* membersOf(room.id)).find((candidate) => candidate.botId === botId);
        if (member !== undefined) yield* removeMember(room.id, member, `${name} was deleted.`);
      }
      yield* chains.wake;
    },
    failingWith("Could not take the bot out of its rooms."),
    Effect.tap(() => store.notifyChanged),
    exclusively,
  );

  const memberOf: BotRoomTurns["Service"]["memberOf"] = Effect.fn("BotRooms.memberOf")(function* (
    threadId,
  ) {
    const rows = yield* sql<{ readonly roomId: BotRoomId; readonly botId: BotId }>`
        SELECT room_id AS "roomId", bot_id AS "botId" FROM bot_room_members
        WHERE thread_id = ${threadId}
      `;
    return rows[0] ?? null;
  }, failingWith("Could not read the rooms."));
  const named: BotRoomTurns["Service"]["named"] = Effect.fn("BotRooms.named")(
    function* (name, botId) {
      const key = BotStore.botNameKey(name);
      const room = (yield* listRooms()).find(
        (candidate) =>
          BotStore.botNameKey(candidate.name) === key && candidate.memberIds.includes(botId),
      );
      return room ?? null;
    },
  );

  const newest = Effect.fn("BotRooms.newest")(function* (roomId: BotRoomId) {
    yield* requireRoom(roomId);
    const rows = yield* sql<{ readonly sequence: number | null }>`
      SELECT MAX(sequence) AS "sequence" FROM bot_room_messages WHERE room_id = ${roomId}
    `;
    return rows[0]?.sequence ?? 0;
  }, failingWith("Could not read the room."));
  const messages = Effect.fn("BotRooms.messages")(function* (roomId: BotRoomId) {
    const rows = yield* sql`
      SELECT ${messageColumns} FROM bot_room_messages WHERE room_id = ${roomId}
      ORDER BY sequence DESC LIMIT ${MESSAGES_SENT}
    `.pipe(Effect.flatMap(decodeRows));
    return { messages: yield* Effect.forEach(rows.toReversed(), toMessage) };
  }, failingWith("Could not read the room."));
  // Messages are only ever added, so the newest one's number says whether there is any to send.
  const subscribeMessages = ({ roomId }: BotRoomMessagesInput) =>
    store.changes.pipe(
      Stream.mapEffect(() => newest(roomId)),
      Stream.changes,
      Stream.mapEffect(() => messages(roomId)),
    );

  return Context.make(
    BotContributions.BotRooms,
    BotContributions.BotRooms.of({
      list: listRooms,
      threadIds,
      save,
      delete: remove,
      subscribeMessages,
      post,
      stop,
      removeBot,
    }),
  ).pipe(
    Context.add(BotRoomTurns, BotRoomTurns.of({ prepare, post: postAs, notice, memberOf, named })),
  );
});

export const layer = Layer.effectContext(make).pipe(Layer.provideMerge(BotChains.layer));
