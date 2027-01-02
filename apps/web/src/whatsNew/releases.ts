/** What people are told about a version of BotDeck. The build also publishes these for open pages. */
export interface Release {
  /** Two decimals, one step up each time: 1.09, 1.10, then 1.99, 2.00. */
  readonly version: string;
  readonly date: string;
  readonly changes: ReadonlyArray<string>;
}

/** Newest first. The first entry is the version this source builds. */
export const RELEASES: readonly [Release, ...Release[]] = [
  {
    version: "1.11",
    date: "2027-01-02",
    changes: [
      "BotDeck can now update itself when no bot is working. It saves your data first and goes back to the version before if something is wrong.",
      "See what an update is waiting for, install it straight away or switch this off in Settings, under About.",
      "Pages left open in the background move to the new version by themselves.",
    ],
  },
  {
    version: "1.10",
    date: "2027-01-02",
    changes: [
      "The sidebar is shorter: New chat, Inbox, Artifacts and Org chart. Shared brain, Vault and Connectors are now in Settings.",
      "The details panel on the right shows the computer, this chat's context and how much of each subscription is used. Browser, Files and Terminal open from there too.",
      "If you sign in with a team account, switch between your BotDeck and your workspaces at the top of the sidebar.",
    ],
  },
  {
    version: "1.09",
    date: "2026-12-31",
    changes: [
      "Bots now find emailed login codes in the Outlook, Microsoft 365 and Gmail accounts you connected in Connectors. You no longer need to connect the mailbox again in the Vault.",
    ],
  },
  {
    version: "1.08",
    date: "2026-12-31",
    changes: [
      "Connect Microsoft 365, Outlook, Teams, Google, HubSpot and hundreds of other apps in the new Connectors page, and choose which bots may use them.",
      "Connect as many accounts of one app as you like, such as two Microsoft accounts. Name each one so bots pick the right one.",
      "Bots ask you before they send or change anything in a connected account. You can switch that off for each account.",
    ],
  },
  {
    version: "1.07",
    date: "2026-12-30",
    changes: [
      "Import your saved passwords into the Vault from a CSV file, such as the one Chrome exports. Pick which logins to bring in and which bots may use them.",
    ],
  },
  {
    version: "1.06",
    date: "2026-12-29",
    changes: [
      "Save logins and bank cards in the new Vault, and choose which bots may use them. Bots sign in and pay for you without seeing the password or card number.",
      "Bots can use emailed login codes. Tick Allow to scan inbox on a login, and connect your mailbox in the Vault.",
      "You approve the site and amount before a bot pays with a saved card.",
    ],
  },
  {
    version: "1.05",
    date: "2026-12-28",
    changes: [
      "Drag a bot onto its new lead in the org chart. Its chat, memory and sub-bots stay with it.",
      "Use the eye beside a bot to show or hide it in New chat. The full team stays in the sidebar.",
    ],
  },
  {
    version: "1.04",
    date: "2026-12-28",
    changes: [
      "On hosts with team sign-in, the computer owner opens their usual BotDeck after signing in.",
      "Choose Workspace in the sidebar to manage invitations and share bot profiles. Each person keeps their own chats and sign-ins.",
    ],
  },
  {
    version: "1.03",
    date: "2026-12-28",
    changes: [
      "The BotDeck version is shown at the top of the sidebar. Click it to see what changed.",
      "When a new version is out, a message at the top of the page lets you read about it or update straight away.",
      "You choose whether BotDeck tells you what's new after each update.",
      "A half-written message on the home screen or in a room is still there after a refresh.",
    ],
  },
  {
    version: "1.02",
    date: "2026-12-28",
    changes: [
      "Bots can have sub-bots, and you can sort bots into groups.",
      "The new org chart shows who reports to whom.",
      "A lead bot can rewrite the briefs of the bots below it. You can keep the change or put yours back.",
      "Switching from Grokbot now brings your routines across. They arrive paused.",
    ],
  },
  {
    version: "1.01",
    date: "2026-12-28",
    changes: [
      "Shared brain keeps facts that every bot on the computer can use, on all your devices.",
      "General chat now knows what is in the shared brain.",
    ],
  },
  {
    version: "1.00",
    date: "2026-12-27",
    changes: [
      "Start a general chat without choosing a bot.",
      "Connect to your BotDeck computer from the Windows app.",
    ],
  },
];

/** Where a build publishes its version, so a page left open can see that a newer one is live. */
export const RELEASE_FILE = "botdeck-release.json";
