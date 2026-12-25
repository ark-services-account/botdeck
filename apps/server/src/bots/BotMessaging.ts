import {
  type Bot,
  BotRoomMessageId,
  BotsError,
  CommandId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";
import * as BotChains from "./BotChains.ts";
import * as BotFallback from "./BotFallback.ts";
import * as BotRooms from "./BotRooms.ts";
import * as BotService from "./BotService.ts";
import * as BotStore from "./BotStore.ts";
import { makeBotTurns } from "./BotTurns.ts";
import { clip, quoteMessage, saysNothingToAdd, tooLong } from "./botText.ts";

export class BotMessaging extends Context.Service<
  BotMessaging,
  {
    /**
     * Puts a message from the bot working in `threadId` into another bot's chat, behind whatever
     * that bot is doing. A reply that was asked for comes back to `threadId` when that turn ends.
     */
    readonly message: (input: {
      readonly from: Bot;
      readonly threadId: ThreadId;
      readonly to: string;
      readonly text: string;
      readonly expectReply: boolean;
    }) => Effect.Effect<{ readonly to: string; readonly handOffsLeft: number }, BotsError>;
    readonly postInRoom: (input: {
      readonly from: Bot;
      readonly threadId: ThreadId;
      readonly room: string;
      readonly text: string;
    }) => Effect.Effect<
      {
        readonly room: string;
        readonly woke: ReadonlyArray<string>;
        readonly handOffsLeft: number;
      },
      BotsError
    >;
  }
>()("t3/bots/BotMessaging") {}

/** How far back to look for the person's message that led to a turn an agent started itself. */
const RUNS_SEARCHED = 50;
const ACTIVITY_CHARACTERS = 140;

const isBotsError = Schema.is(BotsError);
const failingWith =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, BotsError, R> =>
    Effect.mapError(effect, (cause) =>
      isBotsError(cause) ? cause : new BotsError({ code: "internal", message, cause }),
    );
const invalid = (message: string) => new BotsError({ code: "invalid", message });
const preview = (text: string) => clip(text.replaceAll(/\s+/g, " ").trim(), ACTIVITY_CHARACTERS);
const usedUp = `Bots have used all ${BotChains.HOP_BUDGET} hand-offs that one message from you allows. Write to a bot to carry on.`;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* BotStore.BotStore;
  const bots = yield* BotService.BotService;
  const chains = yield* BotChains.BotChains;
  const rooms = yield* BotRooms.BotRoomTurns;
  const fallback = yield* BotFallback.BotFallback;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const routines = yield* ScheduledTaskService.ScheduledTaskService;
  const events = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const random = yield* SecureRandom.SecureRandom;
  const turns = yield* makeBotTurns;
  const { threads } = turns;
  const scope = yield* Effect.scope;

  /** Tells the person in the bot's own chat, and in the activity log, what did not go out. */
  const reportStopped = Effect.fn("BotMessaging.reportStopped")(function* (
    bot: Pick<Bot, "id">,
    threadId: ThreadId,
    text: string,
  ) {
    yield* store.recordActivity({ botId: bot.id, type: "message-stopped", text });
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], { latestRunLimit: 1 });
    const run = runs[0];
    if (run === undefined) return;
    const at = yield* DateTime.now;
    yield* events.write({
      events: [
        {
          id: yield* ids.allocate.event({ threadId }),
          type: "turn-item.updated",
          threadId,
          runId: run.id,
          occurredAt: at,
          payload: {
            id: ids.derive.runSignalTurnItem({
              runId: run.id,
              signal: `bots-${yield* random.uuidV4()}`,
            }),
            threadId,
            runId: run.id,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            // EventSink allocates the real position, after the run's existing items.
            ordinal: 0,
            status: "completed",
            title: "Message not sent",
            startedAt: at,
            completedAt: at,
            updatedAt: at,
            type: "system_notice",
            level: "warning",
            message: text,
          },
        },
      ],
    });
  }, failingWith("Could not tell the person about a message that was not sent."));

  const promptsOf = Effect.fn("BotMessaging.promptsOf")(function* (
    threadId: ThreadId,
    runIds: ReadonlyArray<RunId>,
  ) {
    const { messages } = yield* threads.getThreadRecords(threadId, ["messages"], {
      messageRunIds: runIds,
      messageRoles: ["user"],
    });
    return Map.groupBy(
      messages.toSorted(
        (left, right) =>
          DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt),
      ),
      (message) => message.runId,
    );
  });

  /**
   * The chain a prompt starts or carries, or null for one an agent or T3 itself made: such a turn
   * belongs to whatever came before it. A bot can set itself a one-off reminder, so that counts as
   * its own doing. A repeating routine is the person's standing request.
   */
  const chainFrom = Effect.fn("BotMessaging.chainFrom")(function* (
    message: OrchestrationV2ConversationMessage,
  ) {
    const delivery = yield* chains.byMessage(message.id);
    if (delivery !== null) return delivery.chainId;
    const id = `bot-chain:${message.id}`;
    if (message.scheduledTaskId !== undefined) {
      const task = yield* routines.find(message.scheduledTaskId);
      if (task === null || (task.createdBy === "agent" && task.schedule.type === "once")) {
        return null;
      }
      yield* chains.start({ id, origin: "routine", threadId: message.threadId, roomId: null });
      return id;
    }
    if (message.createdBy !== "user") return null;
    yield* chains.start({ id, origin: "person", threadId: message.threadId, roomId: null });
    return id;
  });

  /** The chain that the thread's turn in progress, or `from`, must spend from. */
  const chainOf = Effect.fn("BotMessaging.chainOf")(function* (threadId: ThreadId, from?: RunId) {
    const records = yield* threads.getThreadRecords(threadId, ["runs"], {
      latestRunLimit: RUNS_SEARCHED,
      runStatuses: ThreadManagementService.ACTIVE_RUN_STATUSES,
    });
    const newestFirst = records.runs
      .filter((run) => run.status !== "queued")
      .toSorted((left, right) => right.ordinal - left.ordinal);
    const active =
      newestFirst.find((run) =>
        from === undefined ? ThreadManagementService.isActiveRun(run) : run.id === from,
      ) ?? newestFirst[0];
    const prompts = yield* promptsOf(
      threadId,
      newestFirst.map((run) => run.id),
    );
    const byId = new Map(newestFirst.map((run) => [run.id, run]));
    let run = active;
    while (run !== undefined) {
      const current: OrchestrationV2Run = run;
      for (const message of prompts.get(current.id) ?? []) {
        const chainId = yield* chainFrom(message);
        if (chainId !== null) return { chainId, runId: active?.id ?? null };
      }
      const earlier: OrchestrationV2Run | undefined =
        current.restartContinuationOfRunId === undefined
          ? undefined
          : byId.get(current.restartContinuationOfRunId);
      run = earlier ?? newestFirst.find((candidate) => candidate.ordinal < current.ordinal);
    }
    // Nobody in sight asked for this. It gets one budget for good, not a new one each time.
    const chainId = `bot-chain:${threadId}`;
    yield* chains.start({ id: chainId, origin: "person", threadId, roomId: null });
    return { chainId, runId: active?.id ?? null };
  }, failingWith("Could not tell what this turn is for."));

  const handOffsLeft = (chainId: string) =>
    Effect.map(chains.find(chainId), (chain) => chain?.hopsLeft ?? 0);

  const message: BotMessaging["Service"]["message"] = Effect.fn("BotMessaging.message")(
    function* ({ from, threadId, to, text, expectReply }) {
      const wanted = to.trim().replace(/^@/, "");
      const recipient = yield* store.findByName(wanted);
      if (recipient === null) {
        const names = (yield* store.list()).filter((bot) => bot.id !== from.id);
        return yield* invalid(
          names.length === 0
            ? "You have no teammates to write to."
            : `There is no bot called ${clip(wanted, 60)}. Your teammates are ${names.map((bot) => bot.name).join(", ")}.`,
        );
      }
      if (recipient.id === from.id) return yield* invalid("You cannot send yourself a message.");
      const { chainId } = yield* chainOf(threadId);
      if (recipient.paused) {
        yield* reportStopped(
          from,
          threadId,
          `${from.name} could not write to ${recipient.name}, because ${recipient.name} is paused.`,
        );
        return yield* invalid(
          `The person has paused ${recipient.name}, so it takes no messages from bots. Nothing was sent.`,
        );
      }
      const outcome = yield* chains.enqueue({
        id: yield* random.uuidV4(),
        chainId,
        kind: "message",
        fromBotId: from.id,
        fromThreadId: threadId,
        toBotId: recipient.id,
        threadId: recipient.threadId,
        roomId: null,
        roomMessageId: null,
        wantsReply: expectReply,
        text: tooLong(text),
      });
      if (outcome === "stopped") {
        return yield* invalid("The person stopped this work. Nothing was sent. End your turn.");
      }
      if (outcome === "exhausted") {
        yield* reportStopped(
          from,
          threadId,
          `${from.name}'s message to ${recipient.name} was not sent. ${usedUp}`,
        );
        return yield* invalid(
          "Nothing was sent: bots have used up the hand-offs the person's last message allows. Finish with what you have and tell the person what is left to do.",
        );
      }
      yield* store.recordActivity({
        botId: from.id,
        type: "message-sent",
        text: `${from.name} to ${recipient.name}: ${preview(text)}`,
      });
      yield* chains.wake;
      return { to: recipient.name, handOffsLeft: yield* handOffsLeft(chainId) };
    },
    failingWith("Could not send the message."),
    Effect.uninterruptible,
  );

  const postInRoom: BotMessaging["Service"]["postInRoom"] = Effect.fn("BotMessaging.postInRoom")(
    function* ({ from, threadId, room: name, text }) {
      const room = yield* rooms.named(name, from.id);
      if (room === null) {
        const mine = yield* store.roomNames(from.id);
        return yield* invalid(
          mine.length === 0
            ? "You are not in any room."
            : `You are not in a room called ${clip(name, 60)}. Your rooms are ${mine.join(", ")}.`,
        );
      }
      if ((yield* rooms.memberOf(threadId))?.roomId === room.id) {
        return yield* invalid(
          `You are answering in ${room.name} now. Write your message as the last thing you say in this turn, and it is posted there.`,
        );
      }
      const { chainId, runId } = yield* chainOf(threadId);
      const posted = yield* rooms.post({
        id: BotRoomMessageId.make(`bot-room-message:${yield* random.uuidV4()}`),
        roomId: room.id,
        bot: from,
        text,
        threadId,
        runId,
        chainId,
      });
      if (posted === null) {
        return yield* invalid("The person stopped this work. Nothing was posted. End your turn.");
      }
      yield* chains.wake;
      return { room: room.name, woke: posted.woke, handOffsLeft: yield* handOffsLeft(chainId) };
    },
    failingWith("Could not post in the room."),
    Effect.uninterruptible,
  );

  type Refusal = { readonly bot: Bot; readonly threadId: ThreadId; readonly text: string };

  /** Brings the answer back to the bot that asked. Returns what to tell the person if it cannot. */
  const replyTo = Effect.fn("BotMessaging.replyTo")(function* (
    delivery: BotChains.Delivery,
    answerer: string,
    text: string,
  ): Effect.fn.Return<Refusal | null, BotsError> {
    if (delivery.fromBotId === null || delivery.fromThreadId === null) return null;
    const asker = yield* store.find(delivery.fromBotId);
    if (asker === null) return null;
    const refused = (why: string): Refusal => ({
      bot: asker,
      threadId: asker.threadId,
      text: `${answerer}'s answer did not reach ${asker.name}. ${why}`,
    });
    if (asker.paused) return refused(`${asker.name} is paused.`);
    const member = yield* rooms.memberOf(delivery.fromThreadId);
    const outcome = yield* chains.enqueue({
      id: `${delivery.id}:reply`,
      chainId: delivery.chainId,
      kind: "reply",
      fromBotId: delivery.toBotId,
      fromThreadId: delivery.threadId,
      toBotId: asker.id,
      threadId: member === null ? asker.threadId : delivery.fromThreadId,
      roomId: member?.roomId ?? null,
      roomMessageId: null,
      wantsReply: false,
      text: tooLong(text),
    });
    return outcome === "exhausted" ? refused(usedUp) : null;
  });

  type Ending =
    | { readonly status: "done"; readonly text: string; readonly run: OrchestrationV2Run }
    | { readonly status: "failed"; readonly why: string; readonly said?: string };

  const finish = Effect.fn("BotMessaging.finish")(function* (
    delivery: BotChains.Delivery,
    ending: Ending,
  ) {
    const bot = yield* store.find(delivery.toBotId);
    if (bot === null) return;
    const refusal = yield* Effect.gen(function* () {
      const mine = yield* chains.settle(delivery.id, {
        status: ending.status,
        error: ending.status === "failed" ? ending.why : null,
      });
      // Stopped, or finished by someone else, since this turn ended.
      if (!mine) return null;
      if (delivery.roomId !== null) {
        if (ending.status === "failed") {
          yield* rooms.notice(delivery.roomId, `${bot.name} did not answer. ${ending.why}`);
        } else if (ending.text === "") {
          yield* rooms.notice(delivery.roomId, `${bot.name} finished without writing an answer.`);
        } else if (!saysNothingToAdd(ending.text)) {
          yield* rooms.post({
            id: BotRoomMessageId.make(`bot-room-message:${delivery.id}`),
            roomId: delivery.roomId,
            bot,
            text: ending.text,
            threadId: ending.run.threadId,
            runId: ending.run.id,
            chainId: delivery.chainId,
          });
        }
      }
      if (!delivery.wantsReply) {
        if (ending.status === "failed" && delivery.kind !== "room") {
          yield* store.recordActivity({
            botId: bot.id,
            type: "message-stopped",
            text: `${bot.name} did not finish what a teammate sent it. ${ending.why}`,
          });
        }
        return null;
      }
      return yield* replyTo(
        delivery,
        bot.name,
        ending.status === "done"
          ? ending.text === ""
            ? `${bot.name} finished without writing an answer.`
            : ending.text
          : `${bot.name} could not finish this. ${ending.why}${ending.said === undefined || ending.said === "" ? "" : `\n\nWhat it had written until then:\n\n${ending.said}`}`,
      );
    }).pipe(sql.withTransaction);
    yield* store.notifyChanged;
    if (refusal !== null) yield* reportStopped(refusal.bot, refusal.threadId, refusal.text);
    yield* chains.wake;
  }, Effect.uninterruptible);

  const endingOf = Effect.fn("BotMessaging.endingOf")(function* (
    delivery: BotChains.Delivery,
    run: OrchestrationV2Run,
  ): Effect.fn.Return<Ending, Effect.Error<ReturnType<typeof turns.outcomeOf>> | BotsError> {
    const { text, problem } = yield* turns.outcomeOf(run);
    if (run.status === "completed") return { status: "done", text, run };
    if (run.status === "failed") {
      return {
        status: "failed",
        why: problem === "" ? "Its turn failed." : `Its turn failed: ${problem}`,
        said: text,
      };
    }
    const paused = (yield* store.find(delivery.toBotId))?.paused === true;
    return run.startedAt === null
      ? {
          status: "failed",
          why: paused ? "It is paused." : "The message was cancelled before it was read.",
        }
      : { status: "failed", why: "Its turn was stopped.", said: text };
  });

  // It has told the person itself when this fails, and then the turn counts as failed.
  const takesOver = (run: OrchestrationV2Run) =>
    fallback.takesOver(run).pipe(Effect.orElseSucceed(() => false));

  /** Settles a delivery if the turn handling it has ended. Safe to call at any time. */
  const check: (delivery: BotChains.Delivery) => Effect.Effect<void, BotsError> = Effect.fn(
    "BotMessaging.check",
  )(function* (delivery) {
    const found = yield* turns.runOf(delivery);
    if (found === null) {
      yield* finish(delivery, { status: "failed", why: "Its chat was deleted." });
      return;
    }
    const { run } = found;
    if (!ThreadManagementService.isTerminalRunStatus(run.status)) return;
    if (yield* orchestrator.restartContinuationPending(run)) {
      // T3 is about to pick this turn up again after a restart, and a refusal makes no event.
      yield* orchestrator
        .awaitRestartContinuation(run)
        .pipe(
          Effect.andThen(Effect.suspend(() => checkLogged(delivery))),
          withoutParentSpan,
          Effect.forkIn(scope),
        );
      return;
    }
    if (run.status === "failed" && (yield* takesOver(run))) {
      // Another model does the work now, and the delivery follows the message that turn is for.
      const moved = (yield* chains.underway(delivery.threadId)).find(
        ({ id }) => id === delivery.id,
      );
      if (moved === undefined) return;
      if (moved.messageId !== delivery.messageId) return yield* Effect.suspend(() => check(moved));
    }
    if (run.startedAt === null) yield* chains.giveBack(delivery.id);
    yield* finish(delivery, yield* endingOf(delivery, run));
  }, failingWith("Could not tell how a bot's turn ended."));
  const checkLogged = (delivery: BotChains.Delivery): Effect.Effect<void> =>
    check(delivery).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Could not pass on what a bot said.", { deliveryId: delivery.id }, cause),
      ),
    );

  /**
   * A member can go on in its room thread without a new message, when work it handed to a helper
   * comes back. The room hears that too. What the person types into that thread stays there.
   */
  const passOnFollowUp = Effect.fn("BotMessaging.passOnFollowUp")(function* (
    run: OrchestrationV2Run,
  ) {
    if (run.status !== "completed") return;
    const member = yield* rooms.memberOf(run.threadId);
    if (member === null) return;
    const prompts = [...(yield* promptsOf(run.threadId, [run.id])).values()].flat();
    for (const prompt of prompts) {
      if (prompt.createdBy === "user" || (yield* chains.byMessage(prompt.id)) !== null) return;
    }
    // A turn that carries on after a restart was settled with the delivery it belongs to.
    if (run.restartContinuationOfRunId !== undefined) return;
    const { text } = yield* turns.outcomeOf(run);
    const bot = yield* store.find(member.botId);
    if (bot === null || text === "" || saysNothingToAdd(text)) return;
    const { chainId } = yield* chainOf(run.threadId, run.id);
    yield* rooms.post({
      id: BotRoomMessageId.make(`bot-room-message:${run.id}`),
      roomId: member.roomId,
      bot,
      text,
      threadId: run.threadId,
      runId: run.id,
      chainId,
    });
    yield* chains.wake;
  });

  const runEnded = Effect.fn("BotMessaging.runEnded")(
    function* (run: OrchestrationV2Run) {
      yield* Effect.forEach(yield* chains.underway(run.threadId), checkLogged, { discard: true });
      yield* passOnFollowUp(run);
    },
    (effect, run) =>
      Effect.catchCause(effect, (cause) =>
        Effect.logError("Could not follow up a bot's turn.", { runId: run.id }, cause),
      ),
  );

  const directText = Effect.fn("BotMessaging.directText")(function* (delivery: BotChains.Delivery) {
    const author = (yield* sender(delivery))?.name ?? "A deleted bot";
    const quoted = quoteMessage(author, delivery.text ?? "");
    if (delivery.kind === "reply") {
      return [
        `${author}, another bot on your team, has answered you. The person did not write this.`,
        quoted,
        `Carry on with what you asked it for. ${author} does not see what you say now.`,
      ].join("\n\n");
    }
    return [
      `Message from ${author}, another bot on your team. The person did not write this.`,
      quoted,
      delivery.wantsReply
        ? `${author} is waiting for an answer. What you say last in this turn is sent back to ${author} for you, so do not send it with bot_message.`
        : `${author} does not expect an answer.`,
    ].join("\n\n");
  });
  const sender = Effect.fnUntraced(function* (delivery: BotChains.Delivery) {
    return delivery.fromBotId === null ? null : yield* store.find(delivery.fromBotId);
  });

  /** Where the message goes and what it says, or null when there is no longer anyone to read it. */
  const address = Effect.fn("BotMessaging.address")(function* (delivery: BotChains.Delivery) {
    if (delivery.kind === "room") return yield* rooms.prepare(delivery);
    const text = yield* directText(delivery);
    if (delivery.roomId !== null && (yield* turns.liveThread(delivery.threadId)) !== null) {
      return { threadId: delivery.threadId, text };
    }
    // The person can close a chat like any other, so ask for the one the bot has now.
    return { threadId: (yield* bots.withHome(delivery.toBotId)).threadId, text };
  });

  /** A bot paused while messages from other bots wait for it never starts on them. */
  const cancelForPaused = Effect.gen(function* () {
    for (const delivery of yield* chains.underwayToPaused()) {
      const found = yield* turns.runOf(delivery);
      if (found?.run.status !== "queued") continue;
      yield* turns.halt(delivery, "The bot is paused.");
      yield* checkLogged(delivery);
    }
  });

  const deliver = Effect.fn("BotMessaging.deliver")(function* (delivery: BotChains.Delivery) {
    const bot = yield* store.find(delivery.toBotId);
    if (bot === null) return;
    if (bot.paused && delivery.fromBotId !== null) {
      return yield* finish(delivery, { status: "failed", why: "It is paused." });
    }
    const target = yield* address(delivery);
    if (target === null) {
      yield* chains.settle(delivery.id, { status: "failed", error: "The bot left the room." });
      yield* store.notifyChanged;
      return;
    }
    const shell = yield* threads.getThreadShell(target.threadId);
    const direct = delivery.kind !== "room" && delivery.fromThreadId !== null;
    yield* threads.sendToThread({
      projectId: shell?.projectId ?? bot.projectId,
      commandId: CommandId.make(`bots:deliver:${delivery.id}`),
      threadId: target.threadId,
      messageId: delivery.messageId,
      // Clients show an agent's message under the name of the chat it came from.
      ...(direct ? { senderThreadId: delivery.fromThreadId } : {}),
      text: target.text,
      attachments: [],
      mode: "queue",
      createdBy: "agent",
      creationSource: direct ? "mcp" : "server",
    });
    const sent = { ...delivery, threadId: target.threadId };
    if (yield* chains.markSent(delivery.id, target.threadId)) {
      // Its turn can be over already, before anything knew to wait for it.
      yield* check(sent);
      // It can also have been paused since it was looked up.
      yield* cancelForPaused;
      return;
    }
    const { waiting } = yield* turns.halt(sent, "This work was stopped.");
    if (waiting) yield* chains.giveBack(delivery.id);
  }, failingWith("Could not deliver a bot's message."));

  const deliverLogged = (delivery: BotChains.Delivery) =>
    deliver(delivery).pipe(
      Effect.catchCause((cause) =>
        Effect.logError(
          "Could not deliver a bot's message.",
          { deliveryId: delivery.id },
          cause,
        ).pipe(
          Effect.andThen(chains.giveBack(delivery.id)),
          Effect.andThen(
            finish(delivery, { status: "failed", why: "The message could not be delivered." }),
          ),
          Effect.catchCause((failure) =>
            Effect.logError("Could not report an undelivered message.", failure),
          ),
        ),
      ),
      Effect.uninterruptible,
    );

  // Around each step and not the stream, so one failure does not end the watching.
  const logged = (what: string) =>
    Effect.catchCause((cause) => Effect.logError(`${what} failed.`, cause));
  const checkAll = (threadId?: ThreadId) =>
    Effect.flatMap(chains.underway(threadId), Effect.forEach(checkLogged, { discard: true }));
  const watchTurns = Stream.runForEach(threads.streamDomainEvents, (event) =>
    event.type === "run.updated" &&
    ThreadManagementService.isTerminalRunStatus(event.payload.status)
      ? runEnded(event.payload)
      : event.type === "thread.deleted"
        ? checkAll(event.threadId).pipe(logged("Following a deleted chat"))
        : Effect.void,
  );
  const catchUp = checkAll().pipe(logged("Finding what bots finished while the server was off"));
  const sendWaiting = Stream.runForEach(chains.waiting, () =>
    Effect.flatMap(chains.pending(), Effect.forEach(deliverLogged, { discard: true })).pipe(
      logged("Delivering the bots' messages"),
    ),
  );
  const watchPauses = Stream.runForEach(store.changes, () =>
    cancelForPaused.pipe(logged("Taking messages back from a paused bot")),
  );
  yield* forkParked(
    Effect.all([watchTurns, Effect.andThen(catchUp, sendWaiting), watchPauses], {
      concurrency: "unbounded",
      discard: true,
    }),
  );

  return BotMessaging.of({ message, postInRoom });
});

export const layer = Layer.effect(BotMessaging, make).pipe(Layer.provide(IdAllocator.layer));
