import {
  type Bot,
  type BotAvatar,
  BotCreateInput,
  BotId,
  type BotIdInput,
  botsAbove,
  BOTS_MAX,
  type BotsAck,
  BotsError,
  type BotsSnapshot,
  type BotUpdateInput,
  CommandId,
  ProjectId,
  ScheduledTaskError,
  ThreadId,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../orchestration-v2/UserFacingErrors.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import * as BotContributions from "./BotContributions.ts";
import * as BotIdentity from "./BotIdentity.ts";
import { allowPatternProblem } from "./BotRuleMatcher.ts";
import * as BotStore from "./BotStore.ts";

export class BotService extends Context.Service<
  BotService,
  {
    readonly create: (input: BotCreateInput) => Effect.Effect<Bot, BotsError>;
    /** The person's change, or one they approved. */
    readonly update: (input: BotUpdateInput) => Effect.Effect<Bot, BotsError>;
    /**
     * A bot's own change to one below it in the org chart. Null, with nothing changed, when it is
     * not above that bot, so the person has to approve the change first.
     */
    readonly updateBelow: (
      by: BotId,
      input: Pick<BotUpdateInput, "id" | "title" | "brief">,
    ) => Effect.Effect<Bot | null, BotsError>;
    /** Stops the bot's work, deletes its routines and archives its chat. Its folder stays. */
    readonly delete: (input: BotIdInput) => Effect.Effect<BotsAck, BotsError>;
    readonly list: () => Effect.Effect<ReadonlyArray<Bot>, BotsError>;
    readonly get: (id: BotId) => Effect.Effect<Bot, BotsError>;
    readonly findByName: (name: string) => Effect.Effect<Bot | null, BotsError>;
    /** The bot that works in this thread: its home thread, or its thread in a room. */
    readonly findByThread: (threadId: ThreadId) => Effect.Effect<Bot | null, BotsError>;
    /**
     * The bot with a home thread that can take a message. A person can archive or delete the home
     * thread like any other; call this before sending to one, so the bot has a new one by then.
     */
    readonly withHome: (id: BotId) => Effect.Effect<Bot, BotsError>;
    readonly snapshot: () => Effect.Effect<BotsSnapshot, BotsError>;
    readonly subscribe: () => Stream.Stream<BotsSnapshot, BotsError>;
    /**
     * Runs alone among everything that changes bots and their threads' settings. Not reentrant:
     * never call `create`, `update`, `delete` or `withHome` inside it.
     */
    readonly exclusively: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }
>()("t3/bots/BotService") {}

const COMPUTER_TITLE = "Bots' computer";
const DEFAULT_AVATARS: ReadonlyArray<string> = ["🦊", "🐙", "🦉", "🐝", "🦦", "🐢", "🦜", "🐳"];
const AVATAR_COLORS = 12;
/** How long after creating a bot the same request again is a retry, not a second bot. */
const RETRY_WINDOW_MS = 2 * 60_000;

const encodeCreateInput = Schema.encodeEffect(Schema.fromJsonString(BotCreateInput));
const isDispatchError = Schema.is(Orchestrator.OrchestratorDispatchError);
const isBusyError = Schema.is(Orchestrator.OrchestratorProviderSelectionBusyError);
const isScheduledTaskError = Schema.is(ScheduledTaskError);
const isBotsError = Schema.is(BotsError);

/** The part of an orchestration refusal that is written for a person, when there is one. */
function refusal(cause: unknown): string | undefined {
  if (isDispatchError(cause) && typeof cause.cause === "string") {
    return userFacingDispatchErrorMessage(cause.cause);
  }
  return isScheduledTaskError(cause) ? cause.message : undefined;
}

const failingWith =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, BotsError, R> =>
    Effect.mapError(effect, (cause) => {
      if (isBotsError(cause)) return cause;
      if (isBusyError(cause)) {
        return new BotsError({
          code: "invalid",
          message: `${message} The bot is working. Stop it or wait for it to finish, then try again.`,
          cause,
        });
      }
      const detail = refusal(cause);
      return new BotsError({
        code: "internal",
        message: detail === undefined ? message : `${message} ${detail}`,
        cause,
      });
    });

const notFound = () => new BotsError({ code: "not_found", message: "That bot does not exist." });
const nameTaken = (name: string) =>
  new BotsError({ code: "name_taken", message: `There is already a bot called ${name}.` });

const invalid = (message: string) => new BotsError({ code: "invalid", message });

type Place = Pick<Bot, "reportsTo" | "group">;

/** Where a bot goes in the org chart, or why it cannot go there. `id` is null for a new bot. */
const placeOf = Effect.fnUntraced(function* (
  bots: ReadonlyArray<Bot>,
  id: BotId | null,
  current: Place,
  wanted: { readonly reportsTo?: BotId | null; readonly group?: string | null },
) {
  const { reportsTo = current.reportsTo, group = current.group } = wanted;
  if (reportsTo === null) return { reportsTo, group } satisfies Place;
  if (wanted.group != null) {
    return yield* invalid("A sub-bot is listed under the bot it reports to, not in a group.");
  }
  if (wanted.reportsTo !== undefined) {
    const manager = bots.find((bot) => bot.id === reportsTo);
    if (manager === undefined) {
      return yield* invalid("The bot it should report to does not exist.");
    }
    if (manager.id === id) return yield* invalid("A bot cannot report to itself.");
    if (id !== null && botsAbove(bots, manager.id).includes(id)) {
      return yield* invalid(`${manager.name} is already below this bot in the org chart.`);
    }
  }
  return { reportsTo, group: null } satisfies Place;
});

const toBot = ({ slug: _slug, ...bot }: BotStore.BotRecord): Bot => bot;

/** A folder name for the bot, readable where the name allows it. */
const slugFor = (name: string) =>
  name
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "") || "bot";

/** Home threads are numbered, so finding a lost one again never makes two. */
const homeThreadId = (id: BotId, number: number) => ThreadId.make(`${id}:home:${number}`);
const homeThreadNumber = (threadId: ThreadId) =>
  Number(/:home:(\d+)$/.exec(threadId)?.[1] ?? Number.NaN) || 0;

const make = Effect.gen(function* () {
  const store = yield* BotStore.BotStore;
  const rooms = yield* BotContributions.BotRooms;
  const inbox = yield* BotContributions.BotInbox;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const routines = yield* ScheduledTaskService.ScheduledTaskService;
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const folders = yield* BotIdentity.computerFolders;
  // Creating, changing, deleting and finding a bot's home again each touch several stores. One at
  // a time, and never abandoned halfway because a client went away.
  const lock = yield* Semaphore.make(1);
  const exclusively = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    lock.withPermit(Effect.uninterruptible(effect));

  const commandId = Effect.map(random.uuidV4(), (id) => CommandId.make(`bots:${id}`));
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const ensureComputer = Effect.fn("BotService.ensureComputer")(function* () {
    yield* Effect.forEach(
      [folders.shared, folders.bots],
      (folder) => fileSystem.makeDirectory(folder, { recursive: true }),
      { discard: true },
    );
    const { project } = yield* projects.bootstrap({
      commandId: yield* commandId,
      projectId: ProjectId.make(yield* random.uuidV4()),
      title: COMPUTER_TITLE,
      workspaceRoot: folders.root,
    });
    if ((yield* store.computerProjectId()) !== project.id) {
      yield* store.setComputerProjectId(project.id);
    }
    return project.id;
  }, failingWith("Could not set up the bots' computer."));

  const liveThread = Effect.fn("BotService.liveThread")(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId);
    return shell !== null && shell.deletedAt == null && shell.archivedAt === null ? shell : null;
  });

  const createHomeThread = Effect.fn("BotService.createHomeThread")(function* (bot: Bot) {
    yield* threads.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${bot.threadId}:create`),
      threadId: bot.threadId,
      projectId: bot.projectId,
      title: bot.name,
      titleRenamed: true,
      modelSelection: bot.modelSelection,
      runtimeMode: bot.runtimeMode,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "server",
    });
    // A bot is one long chat, so a quiet week must not file it away as finished work.
    yield* threads.dispatch({
      type: "thread.auto-settle.set",
      commandId: CommandId.make(`${bot.threadId}:keep-open`),
      threadId: bot.threadId,
      enabled: false,
    });
  });

  const deleteUnusedThread = Effect.fn("BotService.deleteUnusedThread")(function* (
    threadId: ThreadId,
  ) {
    if ((yield* liveThread(threadId)) === null) return;
    yield* threads.dispatch({
      type: "thread.delete",
      commandId: yield* commandId,
      threadId,
      onlyIfUnused: true,
    });
  });

  /** Takes back what creating the bot had made so far. The row goes last, so a crash can retry. */
  const undoCreate = Effect.fn("BotService.undoCreate")(function* (bot: BotStore.BotRecord) {
    yield* deleteUnusedThread(bot.threadId);
    const folder = folders.forBot(bot.slug);
    if (
      (yield* fileSystem.exists(folder)) &&
      (yield* fileSystem.readDirectory(folder)).length === 0
    ) {
      yield* fileSystem.remove(folder, { recursive: true });
    }
    yield* store.remove(bot.id);
  });
  const undoCreateLogged = (bot: BotStore.BotRecord) =>
    undoCreate(bot).pipe(
      Effect.catchCause((cause) =>
        // Startup tries again, and until then the name stays taken.
        Effect.logWarning("Could not undo a bot that was not finished.", { botId: bot.id }, cause),
      ),
    );

  /** A folder nobody has: a deleted bot leaves its folder behind for the person. */
  const freeSlug = Effect.fn("BotService.freeSlug")(function* (
    name: string,
    taken: ReadonlySet<string>,
  ) {
    const base = slugFor(name);
    for (let number = 1; ; number++) {
      const slug = number === 1 ? base : `${base}-${number}`;
      if (!taken.has(slug) && !(yield* fileSystem.exists(folders.forBot(slug)))) return slug;
    }
  });

  const requireProvider = Effect.fn("BotService.requireProvider")(function* (
    projectId: ProjectId,
    selection: Bot["modelSelection"],
  ) {
    yield* threads
      .assertProviderInstanceEnabled({
        projectId,
        commandId: yield* commandId,
        instanceId: selection.instanceId,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new BotsError({
              code: "invalid",
              message: "That model's account is not set up here, or is turned off. Choose another.",
              cause,
            }),
        ),
      );
  });

  const create = Effect.fn("BotService.create")(
    function* (input: BotCreateInput) {
      const existing = yield* store.list();
      const createKey = yield* encodeCreateInput(input);
      const createdAt = yield* now;
      const nameKey = BotStore.botNameKey(input.name);
      const namesake = existing.find((bot) => BotStore.botNameKey(bot.name) === nameKey);
      if (namesake !== undefined) {
        // The reply to a first request can be lost. Asking again just after it means that bot.
        const age = Date.parse(createdAt) - Date.parse(namesake.createdAt);
        const untouched = namesake.updatedAt === namesake.createdAt;
        if (
          untouched &&
          age < RETRY_WINDOW_MS &&
          (yield* store.createKey(namesake.id)) === createKey
        ) {
          return toBot(namesake);
        }
        return yield* nameTaken(namesake.name);
      }
      const unfinished = yield* store.reserved();
      yield* Effect.forEach(unfinished, undoCreateLogged, { discard: true });
      if (existing.length >= BOTS_MAX) {
        return yield* new BotsError({
          code: "limit",
          message: `You can have ${BOTS_MAX} bots. Delete one to make room.`,
        });
      }

      const place = yield* placeOf(existing, null, { reportsTo: null, group: null }, input);
      const projectId = yield* ensureComputer();
      yield* requireProvider(projectId, input.modelSelection);
      const id = BotId.make(`bot:${yield* random.uuidV4()}`);
      const sortOrder = Math.max(-1, ...existing.map((bot) => bot.sortOrder)) + 1;
      const avatar: BotAvatar = {
        emoji: DEFAULT_AVATARS[sortOrder % DEFAULT_AVATARS.length]!,
        color: sortOrder % AVATAR_COLORS,
      };
      const bot: BotStore.BotRecord = {
        id,
        slug: yield* freeSlug(input.name, new Set(existing.map((other) => other.slug))),
        name: input.name,
        title: input.title ?? "",
        brief: input.brief ?? "",
        avatar: input.avatar ?? avatar,
        modelSelection: input.modelSelection,
        fallbacks: input.fallbacks ?? [],
        fallbackState: null,
        runtimeMode: input.runtimeMode ?? "auto",
        paused: false,
        showInPicker: null,
        projectId,
        threadId: homeThreadId(id, 1),
        sortOrder,
        ...place,
        edited: null,
        createdAt,
        updatedAt: createdAt,
      };
      yield* store.reserve(bot, createKey);
      yield* Effect.gen(function* () {
        yield* fileSystem.makeDirectory(folders.forBot(bot.slug), { recursive: true });
        yield* createHomeThread(bot);
        yield* store.activate(bot.id);
      }).pipe(Effect.onError(() => undoCreateLogged(bot)));
      return toBot(bot);
    },
    failingWith("Could not create the bot."),
    exclusively,
  );

  const requireBot = Effect.fn("BotService.requireBot")(function* (id: BotId) {
    const bot = yield* store.find(id);
    return bot === null ? yield* notFound() : bot;
  });

  /** The bot, with a new home thread if a person archived or deleted the last one. */
  const recoverHome = Effect.fn("BotService.recoverHome")(function* (bot: BotStore.BotRecord) {
    if ((yield* liveThread(bot.threadId)) !== null) return bot;
    const projectId = yield* ensureComputer();
    let number = homeThreadNumber(bot.threadId) + 1;
    // A crash between making the thread and saving it leaves one that nobody has used: take it.
    while ((yield* threads.getThreadShell(homeThreadId(bot.id, number))) !== null) {
      if ((yield* liveThread(homeThreadId(bot.id, number))) !== null) break;
      number++;
    }
    const next = { ...bot, projectId, threadId: homeThreadId(bot.id, number) };
    if ((yield* liveThread(next.threadId)) === null) yield* createHomeThread(next);
    yield* routines.rebindThread({ from: bot.threadId, to: next.threadId, projectId });
    return yield* store.update(bot.id, { projectId, threadId: next.threadId });
  }, failingWith("Could not give the bot a new chat."));

  const withHome: BotService["Service"]["withHome"] = Effect.fn("BotService.withHome")(function* (
    id,
  ) {
    const bot = yield* requireBot(id);
    return toBot(yield* recoverHome(bot));
  }, exclusively);

  type Settings = Pick<Bot, "name" | "modelSelection" | "runtimeMode">;
  /** Brings the bot's threads from one set of settings to another. */
  const applyToThreads = Effect.fn("BotService.applyToThreads")(function* (
    bot: BotStore.BotRecord,
    from: Settings,
    to: Settings,
  ) {
    const threadIds = yield* store.threadIds(bot.id);
    // Model and permissions first: a working bot can refuse those, a new title it cannot.
    if (from.modelSelection !== to.modelSelection) {
      for (const threadId of threadIds) {
        if ((yield* liveThread(threadId)) === null) continue;
        yield* threads.dispatch({
          type: "thread.model-selection.set",
          commandId: yield* commandId,
          threadId,
          modelSelection: to.modelSelection,
        });
      }
    }
    if (from.runtimeMode !== to.runtimeMode) {
      for (const threadId of threadIds) {
        if ((yield* liveThread(threadId)) === null) continue;
        yield* threads.dispatch({
          type: "thread.runtime-mode.set",
          commandId: yield* commandId,
          threadId,
          runtimeMode: to.runtimeMode,
        });
      }
    }
    if (from.name !== to.name) {
      yield* threads.dispatch({
        type: "thread.metadata.update",
        commandId: yield* commandId,
        threadId: bot.threadId,
        title: to.name,
      });
    }
  });

  const resumeRoutines = Effect.fn("BotService.resumeRoutines")(function* (id: BotId) {
    for (const taskId of yield* store.pausedRoutines(id)) {
      const task = yield* routines.find(taskId);
      if (task !== null && !task.enabled) {
        yield* routines.setEnabled({ id: taskId, enabled: true });
      }
    }
    yield* store.setPausedRoutines(id, []);
  });
  const pauseRoutines = Effect.fn("BotService.pauseRoutines")(function* (id: BotId) {
    const threadIds = new Set(yield* store.threadIds(id));
    const { tasks } = yield* routines.list();
    const running = tasks.filter(
      (task) => task.enabled && task.threadId !== null && threadIds.has(task.threadId),
    );
    if (running.length === 0) return;
    // Noted before any is turned off, so nothing stays off without a record of why. A pause that
    // failed half way may have left some noted already.
    const noted = new Set([
      ...(yield* store.pausedRoutines(id)),
      ...running.map((task) => task.id),
    ]);
    yield* store.setPausedRoutines(id, [...noted]);
    yield* Effect.forEach(running, (task) => routines.setEnabled({ id: task.id, enabled: false }), {
      discard: true,
    }).pipe(
      Effect.onError(() =>
        resumeRoutines(id).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not turn a bot's routines back on.", { botId: id }, cause),
          ),
        ),
      ),
    );
  });

  const update = Effect.fn("BotService.update")(
    function* ({ id, paused, ...changes }: BotUpdateInput) {
      const bot = yield* recoverHome(yield* requireBot(id));
      const place = yield* placeOf(yield* store.list(), id, bot, changes);
      if (changes.name !== undefined) {
        const namesake = yield* store.findByName(changes.name);
        if (namesake !== null && namesake.id !== id) return yield* nameTaken(namesake.name);
      }
      // The chat can be on another model than the bot's own, after a fallback or a change made in
      // the chat itself. Choosing a model here always means the chat too.
      const home = yield* threads.getThreadShell(bot.threadId);
      const from: Settings = {
        name: bot.name,
        modelSelection: home?.modelSelection ?? bot.modelSelection,
        runtimeMode: home?.runtimeMode ?? bot.runtimeMode,
      };
      // During a fallback the form still sends the bot's own model back. That is not a choice.
      const newModel =
        changes.modelSelection !== undefined &&
        !modelSelectionsEqual(
          changes.modelSelection,
          bot.fallbackState === null ? from.modelSelection : bot.modelSelection,
        )
          ? changes.modelSelection
          : undefined;
      // Editing the list can move the fallback in use, or take it away, which ends the fallback.
      const inUse = bot.fallbackState && bot.fallbacks[bot.fallbackState.index];
      const index =
        inUse == null || changes.fallbacks === undefined
          ? bot.fallbackState?.index
          : changes.fallbacks.findIndex((entry) => modelSelectionsEqual(entry, inUse));
      const endsFallback = newModel !== undefined || index === -1;
      if (newModel !== undefined) yield* requireProvider(bot.projectId, newModel);
      const to: Settings = {
        name: changes.name ?? from.name,
        modelSelection: newModel ?? (index === -1 ? bot.modelSelection : from.modelSelection),
        runtimeMode: changes.runtimeMode ?? from.runtimeMode,
      };
      yield* applyToThreads(bot, from, to).pipe(
        Effect.onError(() =>
          applyToThreads(bot, to, from).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not undo a bot's change.", { botId: id }, cause),
            ),
          ),
        ),
      );
      if (paused === true && !bot.paused) yield* pauseRoutines(id);
      if (paused === false && bot.paused) yield* resumeRoutines(id);
      return toBot(
        yield* store.update(id, {
          ...changes,
          ...place,
          // The person has now written or approved this text, so it is theirs.
          ...(changes.title === undefined && changes.brief === undefined ? {} : { edited: null }),
          ...(paused === undefined ? {} : { paused }),
          // A model the person has just chosen is the one to use, whatever the last one ran into.
          ...(endsFallback
            ? { fallbackState: null }
            : bot.fallbackState === null || index === undefined
              ? {}
              : { fallbackState: { ...bot.fallbackState, index } }),
        }),
      );
    },
    failingWith("Could not change the bot."),
    exclusively,
  );

  const updateBelow: BotService["Service"]["updateBelow"] = Effect.fn("BotService.updateBelow")(
    function* (by, { id, title, brief }) {
      const bot = yield* requireBot(id);
      const team = yield* store.list();
      const author = team.find((other) => other.id === by);
      // Read here, under the lock, so a bot the person has just moved is no longer in reach.
      if (author === undefined || !botsAbove(team, id).includes(by)) return null;
      const next = { title: title ?? bot.title, brief: brief ?? bot.brief };
      const changed = [
        ...(next.title === bot.title ? [] : ["title"]),
        ...(next.brief === bot.brief ? [] : ["brief"]),
      ];
      if (changed.length === 0) return toBot(bot);
      const updated = yield* store.update(id, {
        ...next,
        edited: {
          by: author.name,
          at: yield* now,
          // Kept over any number of changes: it is the person's version, not the one before.
          title: bot.edited?.title ?? bot.title,
          brief: bot.edited?.brief ?? bot.brief,
        },
      });
      yield* store.recordActivity({
        botId: id,
        type: "bot-changed",
        text: `${author.name} changed the ${changed.join(" and ")} of ${bot.name}.`,
      });
      return toBot(updated);
    },
    failingWith("Could not change the bot."),
    exclusively,
  );

  /** Stopping delegated work takes a moment, and a thread with some still running stays open. */
  const archive = Effect.fn("BotService.archive")(
    function* (threadId: ThreadId) {
      if ((yield* liveThread(threadId)) === null) return;
      yield* threads.dispatch({ type: "thread.archive", commandId: yield* commandId, threadId });
    },
    Effect.retry(Schedule.max([Schedule.spaced("250 millis"), Schedule.recurs(20)])),
  );

  const remove = Effect.fn("BotService.delete")(
    function* ({ id }: BotIdInput) {
      const bot = yield* requireBot(id);
      const threadIds = yield* store.threadIds(id);
      // Routines first, so none starts new work behind the stop.
      yield* Effect.forEach(threadIds, routines.deleteForThread, { discard: true });
      for (const threadId of threadIds) {
        if ((yield* liveThread(threadId)) === null) continue;
        yield* threads.dispatch({
          type: "thread.stop",
          commandId: yield* commandId,
          threadId,
          reason: `${bot.name} was deleted.`,
        });
      }
      yield* rooms.removeBot(id);
      yield* archive(bot.threadId);
      yield* store.remove(id);
      return { ok: true } as const;
    },
    failingWith("Could not delete the bot."),
    exclusively,
  );

  const list = Effect.fn("BotService.list")(function* () {
    return (yield* store.list()).map(toBot);
  });
  const get = Effect.fn("BotService.get")(function* (id: BotId) {
    return toBot(yield* requireBot(id));
  });
  const findByName = Effect.fn("BotService.findByName")(function* (name: string) {
    const bot = yield* store.findByName(name);
    return bot === null ? null : toBot(bot);
  });
  const findByThread = Effect.fn("BotService.findByThread")(function* (threadId: ThreadId) {
    const bot = yield* store.findByThread(threadId);
    return bot === null ? null : toBot(bot);
  });

  const snapshot = Effect.fn("BotService.snapshot")(function* () {
    return {
      bots: yield* list(),
      rooms: yield* rooms.list(),
      rules: (yield* store.listRules()).map((rule) => {
        const problem = rule.effect === "allow" ? allowPatternProblem(rule.pattern) : null;
        return problem === null ? rule : { ...rule, problem };
      }),
      inbox: yield* inbox.list(),
      activity: yield* store.listActivity(),
      computerProjectId: yield* store.computerProjectId(),
      roomThreadIds: yield* rooms.threadIds(),
    } satisfies BotsSnapshot;
  });
  const subscribe: BotService["Service"]["subscribe"] = () =>
    store.changes.pipe(Stream.mapEffect(snapshot));

  const logged = (message: string) =>
    Effect.catchCause((cause) => Effect.logWarning(message, cause));
  yield* forkParked(
    Effect.gen(function* () {
      // General chats share the computer even before the first bot exists.
      yield* ensureComputer().pipe(exclusively, logged("Could not prepare the chat computer."));
      yield* store
        .reserved()
        .pipe(
          Effect.flatMap(Effect.forEach(undoCreateLogged, { discard: true })),
          exclusively,
          logged("Could not clear up unfinished bots."),
        );
      const watch = threads.streamDomainEvents.pipe(
        Stream.filter(
          (event) => event.type === "thread.archived" || event.type === "thread.deleted",
        ),
        Stream.runForEach((event) =>
          store.findByThread(event.threadId).pipe(
            Effect.flatMap((bot) =>
              bot !== null && bot.threadId === event.threadId ? withHome(bot.id) : Effect.void,
            ),
            // Deleted meanwhile: that is what closed its chat.
            Effect.catchIf(
              (error) => error.code === "not_found",
              () => Effect.void,
            ),
            logged("Could not give a bot a new chat."),
          ),
        ),
      );
      // For chats closed while the server was off.
      const check = store
        .list()
        .pipe(
          Effect.flatMap(Effect.forEach((bot) => withHome(bot.id), { discard: true })),
          logged("Could not check the bots' chats."),
        );
      // A paused bot, or the person, can still make a routine or turn one on.
      const keepPaused = routines.subscribeList().pipe(
        Stream.runForEach(() =>
          store.list().pipe(
            Effect.flatMap(
              Effect.forEach((bot) => (bot.paused ? pauseRoutines(bot.id) : Effect.void), {
                discard: true,
              }),
            ),
            exclusively,
            logged("Could not pause a bot's new routine."),
          ),
        ),
        logged("New routines of paused bots are no longer paused."),
      );
      yield* Effect.all([watch, check, keepPaused], { concurrency: 3, discard: true });
    }).pipe(logged("The bots' chats are no longer watched.")),
  );

  return BotService.of({
    create,
    update,
    updateBelow,
    delete: remove,
    list,
    get,
    findByName,
    findByThread,
    withHome,
    snapshot,
    subscribe,
    exclusively,
  });
});

export const layer = Layer.effect(BotService, make);
