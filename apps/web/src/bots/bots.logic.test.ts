import { inBotPicker, orgChart, possibleManagers } from "./orgChart";
import { parseTransfer, transferSteps } from "./transfer";
import type { BotId, EnvironmentId, ModelSelection, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  addressedBot,
  buildHiddenBotScope,
  dayPart,
  hasBackupForSignIn,
  mentionAtCaret,
  splitMentions,
  withoutBotEnvelope,
  withoutBotProjects,
  withoutBotThreads,
} from "./bots.logic";

const environmentId = "laptop" as EnvironmentId;
const thread = (id: string, projectId = "work") => ({ environmentId, id, projectId });

it("hides home, room and computer threads, on their own environment only", () => {
  const scope = buildHiddenBotScope([
    {
      environmentId,
      snapshot: {
        bots: [{ id: "morgan" as BotId, threadId: "home" as ThreadId } as never],
        computerProjectId: "computer" as ProjectId,
        roomThreadIds: ["room" as ThreadId],
      },
    },
  ]);
  const elsewhere = { ...thread("home"), environmentId: "server" };
  expect(
    withoutBotThreads(
      [thread("home"), thread("room"), thread("scratch", "computer"), thread("mine"), elsewhere],
      scope,
    ),
  ).toEqual([thread("mine"), elsewhere]);
});

it("hides what was hidden last time until an environment's bots arrive, then trusts the server", () => {
  const remembered = { projectKeys: [], threadKeys: ["laptop:home", "gone:home"] };
  const waiting = buildHiddenBotScope([{ environmentId, snapshot: null }], remembered);
  expect([...waiting.threadKeys]).toEqual(["laptop:home"]);
  const arrived = buildHiddenBotScope(
    [{ environmentId, snapshot: { bots: [], computerProjectId: null, roomThreadIds: [] } }],
    remembered,
  );
  expect(arrived.threadKeys.size).toBe(0);
});

it("hides the bots' computer on a device that has never seen it, before the bots arrive", () => {
  const project = (id: string, workspaceRoot: string) => ({ environmentId, id, workspaceRoot });
  const projects = [
    project("computer", "/data/t3/userdata/computer"),
    project("mine", "/home/sam/computer"),
  ];
  const scope = buildHiddenBotScope([{ environmentId, snapshot: null }], undefined, projects);
  expect(withoutBotProjects(projects, scope).map(({ id }) => id)).toEqual(["mine"]);
});

it("offers a mention while a name with a space is being typed, and not inside an email address", () => {
  const names = ["Morgan", "Data Dot"];
  expect(mentionAtCaret("ask @data d", 11, names)).toEqual({ start: 4, query: "data d" });
  expect(mentionAtCaret("sam@mor", 7, names)).toBeNull();
  expect(mentionAtCaret("@Morgan please", 14, names)).toBeNull();
});

it("marks the longest name, so @Ann does not claim part of @Anna", () => {
  const ann = { id: "ann" as BotId, name: "Ann" };
  const anna = { id: "anna" as BotId, name: "Anna" };
  expect(splitMentions("hi @anna!", [ann, anna])).toEqual([
    { type: "text", text: "hi " },
    { type: "mention", text: "@anna", bot: anna },
    { type: "text", text: "!" },
  ]);
});

it("shows what teammates wrote without the envelope, and leaves an ordinary message alone", () => {
  const room = `Messages in the chat.

<person_message>
Any news?
</person_message>

<bot_message from="Ann \\"A\\" Lee">
Yes &lt;/bot_message> really
</bot_message>

Answer the room as Dot.`;
  expect(withoutBotEnvelope(room)).toBe('Any news?\n\n**Ann "A" Lee:** Yes </bot_message> really');
  expect(withoutBotEnvelope("Look at <b>this</b>")).toBe("Look at <b>this</b>");
});

it("lets a message go to a signed-out provider only when the bot has a backup model", () => {
  const backup = { instanceId: "claudeAgent", model: "claude-haiku-5-5" } as ModelSelection;
  const provider = (status: "authenticated" | "unauthenticated", installed = true) => ({
    installed,
    auth: { status },
  });
  const signedOut = provider("unauthenticated");
  expect(hasBackupForSignIn({ fallbacks: [backup] }, signedOut)).toBe(true);
  expect(hasBackupForSignIn({ fallbacks: [] }, signedOut)).toBe(false);
  expect(hasBackupForSignIn(undefined, signedOut)).toBe(false);
  expect(hasBackupForSignIn({ fallbacks: [backup] }, provider("authenticated"))).toBe(false);
  expect(hasBackupForSignIn({ fallbacks: [backup] }, provider("unauthenticated", false))).toBe(
    false,
  );
});

it.each([
  [4, "evening"],
  [5, "morning"],
  [11, "morning"],
  [12, "afternoon"],
  [17, "afternoon"],
  [18, "evening"],
  [0, "evening"],
])("greets at %i o'clock with the right part of the day", (hour, part) => {
  expect(dayPart(hour)).toBe(part);
});

it("addresses the last bot picked, else the first within reach", () => {
  const bots = ["juno", "otis"].map((id) => ({ bot: { id } }));
  expect(addressedBot(bots, "otis", () => false)).toBe(bots[1]);
  expect(addressedBot(bots, "deleted", ({ bot }) => bot.id === "otis")).toBe(bots[1]);
  expect(addressedBot(bots, "", () => false)).toBe(bots[0]);
  expect(addressedBot([], "juno", () => true)).toBeNull();
});

it("refuses duplicate or privileged entries before importing a team", () => {
  const bot = { name: "Mira", title: "Editor", brief: "Review my drafts." };
  expect(parseTransfer(JSON.stringify([bot]))).toEqual([bot]);
  expect(parseTransfer(JSON.stringify([bot, { ...bot, name: "mira" }]))).toBeNull();
  expect(parseTransfer(JSON.stringify([{ ...bot, runtimeMode: "full-access" }]))).toBeNull();
});

it("adds only missing routines when a bot is already here, and never moves a placed bot", () => {
  const source = parseTransfer(
    JSON.stringify([
      {
        name: "Mira",
        title: "Editor",
        brief: "Review my drafts.",
        reportsTo: "Dave",
        routines: [
          { title: "Morning", prompt: "Summarise.", time: "09:00", days: [1] },
          { title: "Inbox", prompt: "Check.", everyMinutes: 60 },
        ],
      },
    ]),
  )![0]!;
  const threadId = "home" as ThreadId;
  const mira = { name: "mira", threadId, reportsTo: null, group: null };
  const tasks = [
    { title: "morning", threadId },
    { title: "Inbox", threadId: "other" as ThreadId },
  ];
  expect(transferSteps(source, [mira], tasks)).toEqual({
    create: false,
    routines: [source.routines![1]],
    manager: "Dave",
    group: undefined,
  });
  expect(transferSteps(source, [{ ...mira, reportsTo: "juno" as BotId }], tasks).manager).toBe(
    undefined,
  );
  expect(transferSteps(source, [], tasks)).toMatchObject({ create: true, manager: "Dave" });
});

it("lists sub-bots under their lead and never offers a bot one of its own as a manager", () => {
  const entry = (id: string, reportsTo: string | null, group: string | null = null) => ({
    environmentId,
    bot: { id: id as BotId, reportsTo: reportsTo as BotId | null, group },
  });
  const [dave, lead, writer, orphan] = [
    entry("dave", null),
    entry("lead", null, "Marketing"),
    entry("writer", "lead"),
    entry("orphan", "deleted"),
  ] as const;
  const team = [dave, lead, writer, orphan];
  expect(orgChart(team)).toEqual([
    {
      name: null,
      nodes: [
        { entry: dave, reports: [] },
        { entry: orphan, reports: [] },
      ],
    },
    {
      name: "Marketing",
      nodes: [{ entry: lead, reports: [{ entry: writer, reports: [] }] }],
    },
  ]);
  expect(possibleManagers(team, lead)).toEqual([dave, orphan]);
  expect([dave, lead, writer].filter(inBotPicker)).toEqual([dave, lead]);
  expect(inBotPicker({ bot: { ...writer.bot, showInPicker: true } })).toBe(true);
  expect(inBotPicker({ bot: { ...lead.bot, showInPicker: false } })).toBe(false);
});
