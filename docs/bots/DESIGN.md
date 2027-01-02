# How bots are designed

BotDeck is a self-hosted workspace of named AI bots that run on the owner's own ChatGPT (Codex),
Claude and Gemini (Antigravity) subscriptions. It is an unofficial fork of T3 Code v0.1.17, and "T3"
below means the code that came from there.

This page has the words we use, the rules that must hold and the reasons behind the main choices.
For running BotDeck, read [the self-hosting guide](./self-hosting.md).

## Words

- **Bot**: name, avatar, title, brief, memory, model, fallbacks and permission mode.
- **Home thread**: a bot's one lasting chat with the person. It is an ordinary T3 thread.
- **Computer**: the one project all bots share, in `<data folder>/userdata/computer`. It is not a Git
  repository. `shared/` is for passing files between bots, and `bots/<slug>/` is each bot's own folder.
  Bots also share the server's browser profile, so sign-ins carry over. Bots are not a security
  boundary from each other.
- **Sub-bot**: a bot that reports to another one. It is a full bot with its own chat, brief and memory.
- **Org chart**: who reports to whom. Only the person changes it. **Above** and **below** follow it all
  the way, not only one step.
- **Group**: a heading for bots that report to nobody. It has no effect on what a bot may do.
- **Room**: a group chat of a person and bots. Each member has one hidden thread per room.
- **Routine**: a scheduled task bound to a bot's home thread. It uses T3's `ScheduledTaskService`.
- **Inbox**: open approvals and questions from all bot threads.
- **Vault**: logins and bank cards the bots may use in the browser, and mailboxes the server may read
  codes from.
- **Connector**: an account in another app, such as Outlook, that the person signed in to and bots may
  use through its API.
- **Hop**: one message to a bot that another bot set off.
- **Chain**: everything that follows from one message by the person, or from one routine.

## Rules that must hold

These are binding. A change that breaks one needs a maintainer's agreement and an edit to this page in
the same pull request.

1. **Every provider is equal.** Codex, Claude and Antigravity each get identity, memory and tools. No
   check of a provider's name outside an adapter.
2. **Never read, copy or forward a provider's credentials.** Antigravity only ever runs as Google's
   unmodified program over ACP, the way T3 does it.
3. **No runaway spend.** A person's message starts a chain with a budget of 12 hops. Every
   bot-to-bot message, room mention and wake-up for a reply spends one. At zero the message is not
   sent, a notice is written and the activity log records it. A budget is stored in SQLite, survives
   a restart and is passed on by chain id. Routines start their own chain, so a routine a bot makes
   for itself runs at most every 15 minutes, and a bot can hold at most 20. The person's own routines
   have no limit. Paused bots receive nothing from bots.
4. **Text from another bot, a web page or a room is wrapped and labelled as such.** It never looks
   like the person wrote it.
5. **Bot tables have their own migrations** (the `bot_migrations` table, in
   [`BotDatabase.ts`](../../apps/server/src/bots/BotDatabase.ts)). Never add to
   `persistence/Migrations.ts`. Its runner skips ids below the highest one recorded, so ours would
   make later T3 migrations silently not run.
6. **Edits to T3's files stay tiny and are marked `// bots:`,** so that merges stay cheap. New code
   goes in new files.
7. **Failure is visible.** Nothing is swallowed. A bot that cannot run says why in its chat.
8. **Bots stay out of the server's own files.** In the container, every program the server starts goes
   through the launcher in [`confinement`](../../apps/server/src/confinement). A new place that starts
   a process must use it too.
9. **A bot changes only the bots below it without asking.** Changing itself, a bot above it or any other
   bot waits for the person. It can change a title and brief, never a model, permission or place in the
   chart. The server decides this from the stored chart. The change names the bot that made it and
   keeps what the person had until they settle it.
10. **A bot never gets a secret from the vault.** The server types it into the page. See
    [The vault](#the-vault). The same goes for a connector's sign-in and the Composio key.
11. Follow [AGENTS.md](../../AGENTS.md) and the docs in `docs/internals`. Words on screen are British
    English, without em dashes.

## Server modules (`apps/server/src/bots/`)

| File                    | What it holds                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| `BotDatabase.ts`        | Migrations and all bot tables, including rooms, chains, rules and activity                          |
| `BotStore.ts`           | Rows for bots, memories, rules and activity. `changes: Stream<void>` ticks on any bot write         |
| `BotService.ts`         | create, update, delete, list, `snapshot`, `subscribe`, `findByThread(threadId)`, `findByName(name)` |
| `BotIdentity.ts`        | `instructionsForThread(threadId): Effect<string \| null>`                                           |
| `BotMemory.ts`          | List, save, delete and subscribe                                                                    |
| `BotChains.ts`          | Chains and their hop budget                                                                         |
| `BotLimits.ts`          | Whose limits a thread works under, so a bot cannot get round its own through a thread it starts     |
| `BotMessaging.ts`       | Messages between bots                                                                               |
| `BotRooms.ts`           | Rooms, mentions, posting and stop                                                                   |
| `BotFallback.ts`        | Switching model when a subscription hits its limit or is signed out                                 |
| `BotInbox.ts`           | Inbox and approval rules                                                                            |
| `BotRuleMatcher.ts`     | Which rule decides an approval                                                                      |
| `vault/`                | The vault: see below                                                                                |
| `connectors/`           | Accounts in other apps: see below                                                                   |
| `../mcp/toolkits/bots/` | The tools bots can call                                                                             |

`BotService.snapshot` puts together what the other modules add through small `Context.Service`s with
empty default layers in `BotContributions.ts` (`rooms`, `inbox`, `roomThreadIds`). Each module builds
and tests alone.

### Identity

`ProviderAdapterRuntimePolicy` has an optional `bot: { instructions: string }`, filled in
`RuntimePolicy.ts` through `BotIdentity`. Claude appends it to its system prompt, Codex sends it as
extra `additionalContext` entries (each under 4,000 bytes), ACP puts it in the instruction prefix. A
changed brief or memory must reach the next turn on all three without losing the conversation.
Claude Code replays a conversation's first system prompt on resume, so bot sessions set
`systemPrompt.snapshot: false`. Without it, edits never arrive.
Bot threads leave out T3's pull request linking and coding orchestration text.
The instructions hold: who the bot is, the brief, how the computer is laid out, teammates (name,
title and place in the org chart), rooms, the memory list, and when to ask first (sending, publishing, buying, deleting,
changing anything live).

### Tools

`bot_vault`, `bot_vault_fill`, `bot_connectors`, `bot_connector_tools`, `bot_connector_run`, `bot_remember`, `bot_forget`, `bot_memories`, `bot_team`, `bot_message`, `bot_room_post`,
`bot_update_self` (title and brief, asks first), `bot_update` (another bot's title and brief, asks
first unless that bot is below; with neither it reads them, so bots can read each other's briefs), and existing T3 tools `schedule_task`,
`request_secret`, `preview_*`. Only bot threads list `bot_*` tools. Each declares its access level.

### The vault

A bot can be talked into things by a page or an email, so the design assumes the bot asking is
hostile. `bot_vault` lists names (a few at a time, as an imported vault can hold hundreds), `bot_vault_fill` fills boxes in, and neither returns a secret.

- **Where it goes.** A password goes only into a password box, on https, where both the page and the
  frame are on a host the person saved. The address comes from the browser, never from the page. A
  card goes to the site the person approved, or a frame in it, since shops use their payment
  company's frame.
- **Reading it back.** A filled tab takes no script, no selector other than an `aria-ref`, no copying
  and no dragging until it loads another document. A tab a bot ran script on takes no secret until
  then. Both cover every tab of the site, because `window.open` lets tabs reach each other. New
  browser tools must go through `guarded` in `vaultPage.ts`.
- **Asking.** Every payment needs the person's yes in the app, whatever the bot's permission mode or
  rules say. The yes covers one card, site, amount and purpose for ten minutes. The amount is only
  what the bot claims, which is why there is no spending limit to switch the question off: it could
  not be enforced.
- **Codes.** The server reads the mailbox itself and types the code in. The bot sees neither. It looks
  in the Vault's mailboxes and in the connected mail accounts that bot may use. A bot can read those
  accounts through their tools anyway, so this gives it nothing new, and only the Vault's own
  mailboxes keep codes from a bot.
- **At rest.** Secrets are encrypted with a key in the server's `secrets` folder. That protects a
  copy of the database, not a copy of the whole data folder, such as a backup. Clients can replace a
  secret but never read one.

### Connectors

[Composio](https://composio.dev) runs the OAuth sign-ins, keeps the tokens and calls the apps. We chose
it over an app registration for each provider because the person would have to make and maintain those.
The price is that a third party holds the sign-ins and sees what goes through them.

- **Many accounts of one app.** An account here is one sign-in with a name, its bots and its rules. A
  bot always names the account, and nothing falls back to a default one. Signing in again gives a new
  account at Composio, which takes the place of the old one here, so the bots keep the same id.
- **Asking.** Only a tool Composio marks as reading, and as nothing else, runs without a question. The
  person can switch the question off for an account. A yes covers one tool with exactly those
  arguments, whatever the bot's permission mode or rules say.
- **Staying inside the account.** A tool must belong to the account's own app. Composio also has tools
  that run code or reach other apps.
- **What comes back** is other people's text and is labelled so.
- **The key** is a file in the server's `secrets` folder. It may be shared with other things the
  person runs, so our accounts have their own user id at Composio, and removing one never revokes the
  grant at the app: that can sign the person out of everything else that uses Composio.

### Fallback

When a run on a bot thread ends in a usage-limit or signed-out failure, the thread moves to
the next usable entry of `fallbacks` with a context hand-off. The interrupted message is sent again once,
activity is recorded, and the bot's own model gets another try after the limit resets (or 30 minutes). If
the run already did something, the message is never sent again: the bot is told to carry on. This
must not fight T3's own `autoArmLimitRecovery`.

### Approval rules

When a bot's run asks for approval, `ask` rules leave it for the person; else a matching
`allow` rule answers it once and records activity. Match on the real command or tool name, never on
text the model wrote about it. A compound command only matches `allow` if every part does.

### Updates

The container cannot replace itself, and giving it the Docker socket would hand a hostile bot the
host. So a timer on the host installs updates, and the server only says when.

- **Two files.** They talk through `userdata/host-update`, which bots cannot reach. The host writes
  what is on offer, the server writes which version may go in. The host reads that as data and never
  runs any of it.
- **The answer expires.** The server renews it every few seconds. A server that hangs or is too old to
  know about updates therefore never lets one in.
- **Short waits.** A bot's routine may run every 15 minutes, so the quiet time and the gap before a
  routine together have to stay well below that, or an update never gets in.
- **The host's own files stay.** `compose.yaml`, the firewall and the scripts run on the host, some as
  root. A build that changes them waits for a person.

## Web (`apps/web/src/bots/`)

- Sidebar: new chat, inbox, artifacts, org chart, recent general chats, bots (groups, with sub-bots folded under their lead), rooms and collapsible coding projects. Behind a team sign-in, a menu at the top switches workspace. Things you set up once, such as the shared brain, vault and connectors, belong in Settings.
- `/bots`: home with a general composer and templates. `/bots/$botId`: chat. `/rooms/$roomId`. `/inbox`. `/org-chart`. `/settings/brain`, `/settings/vault` and `/settings/connectors`.
- A bot's chat reuses T3's `ChatView` for its home thread, with a bot header (avatar, name, title,
  model, status) and a details panel: the computer, context and subscription use, then Brief, Sub-bots,
  Memory, Routines and Rules.
- General chats are supervised threads with a `chat-` id on the shared computer. They have no bot identity. Home can also address a named bot. Coding controls stay out of bot chats: the browser, files and terminal are in the
  details panel, and how hard a model thinks is inside the model picker.
- The look is `apps/web/src/bots/look.css`. It covers only the default look, so a chosen theme wins.
  Keep text at 4.5:1 or better; `look.test.ts` checks it. Bot replies use `--font-reading`, a stack
  of serifs already on the device.
- Works at 390 px wide, by keyboard and in light and dark.

## Not covered

The inherited mobile and desktop apps open bot threads as ordinary threads. The installable web app is
the phone client.
