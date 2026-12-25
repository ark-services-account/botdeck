import {
  BotId,
  BotRoomId,
  BotRoomMessageId,
  BotsError,
  MessageId,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as BotDatabase from "./BotDatabase.ts";

/** How many times bots may wake each other on the strength of one message from the person. */
export const HOP_BUDGET = 12;
/** How many threads and messages the same work may start with T3's own tools. */
export const START_BUDGET = 40;
/** How long a finished chain is kept, so a late follow-up still finds what it belongs to. */
const CHAIN_KEPT_DAYS = 30;

const DeliveryRow = Schema.Struct({
  id: Schema.String,
  chainId: Schema.String,
  /** `room` asks a member to answer in its room; `reply` brings back an answer asked for. */
  kind: Schema.Literals(["message", "reply", "room"]),
  /** Null for the person. */
  fromBotId: Schema.NullOr(BotId),
  fromThreadId: Schema.NullOr(ThreadId),
  toBotId: BotId,
  threadId: ThreadId,
  messageId: MessageId,
  /** Set when the turn happens in a member's room thread, so what it ends with is posted there. */
  roomId: Schema.NullOr(BotRoomId),
  roomMessageId: Schema.NullOr(BotRoomMessageId),
  wantsReply: Schema.BooleanFromBit,
  text: Schema.NullOr(Schema.String),
});
export type Delivery = typeof DeliveryRow.Type;
const decodeDeliveries = Schema.decodeUnknownEffect(Schema.Array(DeliveryRow));

export type NewDelivery = Omit<Delivery, "messageId">;

/** Every message id made here, so other code can tell a bot's message from any other agent's. */
const deliveryMessageId = (deliveryId: string) => MessageId.make(`bot-message:${deliveryId}`);

export class BotChains extends Context.Service<
  BotChains,
  {
    /** Ticks once on subscribing, then whenever a delivery waits to go out. */
    readonly waiting: Stream.Stream<void>;
    /** Call once whatever made the deliveries has committed. */
    readonly wake: Effect.Effect<void>;

    /** Does nothing when the chain exists, so naming it after what started it is safe to repeat. */
    readonly start: (chain: {
      readonly id: string;
      readonly origin: "person" | "routine";
      readonly threadId: ThreadId | null;
      readonly roomId: BotRoomId | null;
    }) => Effect.Effect<void, BotsError>;
    readonly find: (
      id: string,
    ) => Effect.Effect<{ readonly hopsLeft: number; readonly stopped: boolean } | null, BotsError>;
    /**
     * Spends one hop and records the message to deliver, together or not at all. A message from
     * the person is free. Nothing is recorded when the chain has no hops left or was stopped.
     */
    readonly enqueue: (
      delivery: NewDelivery,
    ) => Effect.Effect<"queued" | "exhausted" | "stopped", BotsError>;

    /** Takes `count` of the threads and messages this chain may start with T3's own tools. */
    readonly spendStarts: (
      id: string,
      count: number,
    ) => Effect.Effect<"spent" | "exhausted" | "stopped", BotsError>;

    readonly pending: () => Effect.Effect<ReadonlyArray<Delivery>, BotsError>;
    /** Handed to a bot, whose turn for it has not ended as far as we know. */
    readonly underway: (threadId?: ThreadId) => Effect.Effect<ReadonlyArray<Delivery>, BotsError>;
    /** The same, for messages from bots to bots that are paused now. */
    readonly underwayToPaused: () => Effect.Effect<ReadonlyArray<Delivery>, BotsError>;
    readonly openTo: (botId: BotId) => Effect.Effect<ReadonlyArray<Delivery>, BotsError>;
    readonly byMessage: (messageId: MessageId) => Effect.Effect<Delivery | null, BotsError>;
    /** False when the delivery was stopped, or settled, since it was read. */
    readonly markSent: (id: string, threadId: ThreadId) => Effect.Effect<boolean, BotsError>;
    readonly settle: (
      id: string,
      outcome: { readonly status: "done" | "failed"; readonly error: string | null },
    ) => Effect.Effect<boolean, BotsError>;

    /** Makes what a turn that never started was going to read unread again. */
    readonly giveBack: (id: string) => Effect.Effect<void, BotsError>;

    /** Ends every chain at work in the room, and returns the deliveries that were still open. */
    readonly stopRoom: (roomId: BotRoomId) => Effect.Effect<ReadonlyArray<Delivery>, BotsError>;
    /** Drops a member's open work for the room without ending the chains it belongs to. */
    readonly stopMember: (
      roomId: BotRoomId,
      botId: BotId,
    ) => Effect.Effect<ReadonlyArray<Delivery>, BotsError>;
  }
>()("t3/bots/BotChains") {}

const failing = Effect.mapError(
  (cause: unknown) =>
    new BotsError({ code: "internal", message: "Could not save the bots' messages.", cause }),
);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const ticks = yield* PubSub.sliding<void>(1);
  const wake = PubSub.publish(ticks, undefined).pipe(Effect.asVoid);
  const waiting: BotChains["Service"]["waiting"] = Stream.unwrap(
    Effect.map(PubSub.subscribe(ticks), (subscription) =>
      Stream.concat(Stream.succeed(undefined), Stream.fromSubscription(subscription)),
    ),
  );
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const columns = sql.literal(`
    delivery_id AS "id", chain_id AS "chainId", kind, from_bot_id AS "fromBotId",
    from_thread_id AS "fromThreadId", to_bot_id AS "toBotId", thread_id AS "threadId",
    message_id AS "messageId", room_id AS "roomId", room_message_id AS "roomMessageId",
    wants_reply AS "wantsReply", text
  `);

  const start: BotChains["Service"]["start"] = Effect.fn("BotChains.start")(function* (chain) {
    const at = yield* now;
    yield* sql`
      INSERT INTO bot_chains (chain_id, origin, thread_id, room_id, hops_left, starts_left, created_at, updated_at)
      VALUES (${chain.id}, ${chain.origin}, ${chain.threadId}, ${chain.roomId}, ${HOP_BUDGET}, ${START_BUDGET}, ${at}, ${at})
      ON CONFLICT (chain_id) DO NOTHING
    `.pipe(failing);
  });

  const find = Effect.fn("BotChains.find")(function* (id: string) {
    const rows = yield* sql<{ readonly hopsLeft: number; readonly stoppedAt: string | null }>`
      SELECT hops_left AS "hopsLeft", stopped_at AS "stoppedAt" FROM bot_chains
      WHERE chain_id = ${id}
    `.pipe(failing);
    const [row] = rows;
    return row === undefined ? null : { hopsLeft: row.hopsLeft, stopped: row.stoppedAt !== null };
  });

  const enqueue: BotChains["Service"]["enqueue"] = Effect.fn("BotChains.enqueue")(
    function* (delivery) {
      const at = yield* now;
      const cost = delivery.fromBotId === null ? 0 : 1;
      const spent = yield* sql`
        UPDATE bot_chains SET hops_left = hops_left - ${cost}, updated_at = ${at}
        WHERE chain_id = ${delivery.chainId} AND stopped_at IS NULL AND hops_left >= ${cost}
        RETURNING chain_id
      `;
      if (spent.length === 0) {
        const chain = yield* find(delivery.chainId);
        return chain === null || chain.stopped ? ("stopped" as const) : ("exhausted" as const);
      }
      yield* sql`
        INSERT INTO bot_deliveries (
          delivery_id, chain_id, kind, from_bot_id, from_thread_id, to_bot_id, thread_id,
          message_id, room_id, room_message_id, wants_reply, text, status, created_at, updated_at
        ) VALUES (
          ${delivery.id}, ${delivery.chainId}, ${delivery.kind}, ${delivery.fromBotId},
          ${delivery.fromThreadId}, ${delivery.toBotId}, ${delivery.threadId},
          ${deliveryMessageId(delivery.id)}, ${delivery.roomId}, ${delivery.roomMessageId},
          ${delivery.wantsReply ? 1 : 0}, ${delivery.text}, 'pending', ${at}, ${at}
        )
      `;
      return "queued" as const;
    },
    sql.withTransaction,
    failing,
  );

  const spendStarts: BotChains["Service"]["spendStarts"] = Effect.fn("BotChains.spendStarts")(
    function* (id, count) {
      const spent = yield* sql`
        UPDATE bot_chains SET starts_left = starts_left - ${count}, updated_at = ${yield* now}
        WHERE chain_id = ${id} AND stopped_at IS NULL AND starts_left >= ${count}
        RETURNING chain_id
      `.pipe(failing);
      if (spent.length > 0) return "spent" as const;
      const chain = yield* find(id);
      return chain === null || chain.stopped ? ("stopped" as const) : ("exhausted" as const);
    },
  );

  const pending = Effect.fn("BotChains.pending")(function* () {
    return yield* sql`
      SELECT ${columns} FROM bot_deliveries WHERE status = 'pending' ORDER BY created_at, rowid
    `.pipe(Effect.flatMap(decodeDeliveries), failing);
  });
  const underway: BotChains["Service"]["underway"] = Effect.fn("BotChains.underway")(
    function* (threadId) {
      return yield* sql`
        SELECT ${columns} FROM bot_deliveries
        WHERE status = 'sent' ${threadId === undefined ? sql`` : sql`AND thread_id = ${threadId}`}
        ORDER BY created_at, rowid
      `.pipe(Effect.flatMap(decodeDeliveries), failing);
    },
  );
  const underwayToPaused = Effect.fn("BotChains.underwayToPaused")(function* () {
    return yield* sql`
      SELECT ${columns} FROM bot_deliveries
      WHERE status = 'sent' AND from_bot_id IS NOT NULL
        AND to_bot_id IN (SELECT bot_id FROM bots WHERE paused = 1)
    `.pipe(Effect.flatMap(decodeDeliveries), failing);
  });
  const openTo = Effect.fn("BotChains.openTo")(function* (botId: BotId) {
    return yield* sql`
      SELECT ${columns} FROM bot_deliveries
      WHERE status IN ('pending', 'sent') AND to_bot_id = ${botId}
    `.pipe(Effect.flatMap(decodeDeliveries), failing);
  });
  const byMessage = Effect.fn("BotChains.byMessage")(function* (messageId: MessageId) {
    const rows = yield* sql`
      SELECT ${columns} FROM bot_deliveries WHERE message_id = ${messageId}
    `.pipe(Effect.flatMap(decodeDeliveries), failing);
    return rows[0] ?? null;
  });

  const markSent = Effect.fn("BotChains.markSent")(function* (id: string, threadId: ThreadId) {
    const rows = yield* sql`
      UPDATE bot_deliveries SET status = 'sent', thread_id = ${threadId}, updated_at = ${yield* now}
      WHERE delivery_id = ${id} AND status = 'pending' RETURNING delivery_id
    `.pipe(failing);
    return rows.length > 0;
  });
  const settle: BotChains["Service"]["settle"] = Effect.fn("BotChains.settle")(function* (
    id,
    { status, error },
  ) {
    const rows = yield* sql`
        UPDATE bot_deliveries SET status = ${status}, error = ${error}, updated_at = ${yield* now}
        WHERE delivery_id = ${id} AND status IN ('pending', 'sent') RETURNING delivery_id
      `.pipe(failing);
    return rows.length > 0;
  });

  const giveBack = Effect.fn("BotChains.giveBack")(function* (id: string) {
    yield* sql`
      UPDATE bot_room_members SET last_seen_sequence = MIN(last_seen_sequence, (
        SELECT seen_from FROM bot_deliveries WHERE delivery_id = ${id}
      ))
      WHERE thread_id = (
        SELECT thread_id FROM bot_deliveries WHERE delivery_id = ${id} AND seen_from IS NOT NULL
      )
    `.pipe(failing);
  });

  const stopRoom = Effect.fn("BotChains.stopRoom")(
    function* (roomId: BotRoomId) {
      const at = yield* now;
      yield* sql`
        UPDATE bot_chains SET stopped_at = ${at}, updated_at = ${at}
        WHERE stopped_at IS NULL AND (
          room_id = ${roomId} OR chain_id IN (
            SELECT chain_id FROM bot_deliveries
            WHERE room_id = ${roomId} AND status IN ('pending', 'sent')
          )
        )
      `;
      return yield* sql`
        UPDATE bot_deliveries SET status = 'stopped', updated_at = ${at}
        WHERE status IN ('pending', 'sent')
          AND chain_id IN (SELECT chain_id FROM bot_chains WHERE stopped_at = ${at})
        RETURNING ${columns}
      `.pipe(Effect.flatMap(decodeDeliveries));
    },
    sql.withTransaction,
    failing,
  );
  const stopMember = Effect.fn("BotChains.stopMember")(function* (roomId: BotRoomId, botId: BotId) {
    return yield* sql`
      UPDATE bot_deliveries SET status = 'stopped', updated_at = ${yield* now}
      WHERE status IN ('pending', 'sent') AND room_id = ${roomId} AND to_bot_id = ${botId}
      RETURNING ${columns}
    `.pipe(Effect.flatMap(decodeDeliveries), failing);
  });

  const keptSince = DateTime.formatIso(
    DateTime.subtract(yield* DateTime.now, { days: CHAIN_KEPT_DAYS }),
  );
  yield* sql`
    DELETE FROM bot_chains WHERE updated_at < ${keptSince} AND chain_id NOT IN (
      SELECT chain_id FROM bot_deliveries WHERE status IN ('pending', 'sent')
    )
  `.pipe(
    Effect.catchCause((cause) => Effect.logWarning("Could not clear old bot messages.", cause)),
  );

  return BotChains.of({
    waiting,
    wake,
    start,
    find,
    enqueue,
    spendStarts,
    pending,
    underway,
    underwayToPaused,
    openTo,
    byMessage,
    markSent,
    settle,
    giveBack,
    stopRoom,
    stopMember,
  });
});

export const layer = Layer.effect(BotChains, make).pipe(Layer.provide(BotDatabase.layer));
