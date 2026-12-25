# Bots: design

A self-hosted workspace of named AI teammates that run on the owner's own ChatGPT (Codex), Claude
and Gemini (Antigravity) subscriptions. It is an unofficial fork of T3 Code (tag v0.1.17). `BotDeck`
is a placeholder name: product name, colours and icons live in one branding module.

Product reference: Grok Bot. Look reference: OpenBot's web app (MIT, `~/.t3/scratch/2026-12-25-goal-right-my-goal-is-b68f39ef/ref/openbot`, folders `app/`,
`docs/`). Borrow layout ideas and MIT code with attribution in `third-party-licenses`. Never copy
from duskbot (noncommercial licence) and never use Grok, OpenBot, CopilotKit or T3 logos or names as
our branding.

## Words

- **Bot**: name, avatar, title, brief, memory, model, fallbacks, permission mode.
- **Home thread**: a bot's one persistent chat with the person. An ordinary T3 thread.
- **Computer**: the ONE project all bots share. Root `<T3 home>/userdata/computer`, not a Git repo.
  `shared/` is for hand-offs, `bots/<slug>/` is each bot's own folder. Bots also share T3's server
  browser profile, so logins carry over. Bots are not a security boundary from each other.
- **Room**: a group chat of a person and bots. Each member has one hidden thread per room.
- **Routine**: a T3 scheduled task bound to a bot's home thread. Reuse `ScheduledTaskService`.
- **Inbox**: pending approvals and questions across all bot threads.
- **Hop**: one bot-triggered message to a bot.

## Rules that must hold

1. Provider-neutral. Codex, Claude and Antigravity each get identity, memory and tools. No check of
   a provider's name outside an adapter.
2. Never read, copy or forward a provider's credentials. Antigravity only ever runs as Google's
   unmodified runtime over ACP, as T3 already does it.
3. No runaway spend. A person's message starts a chain with a hop budget (12). Every bot-to-bot
   message, room mention and reply wake spends one. At zero the message is not sent, a notice is
   written and the activity log records it. A budget is stored in SQLite, survives restart, and is
   passed on by chain id. Routines start their own chain, so a routine a bot makes for itself runs
   at most every 15 minutes and a bot can hold at most 20. The person's own routines are not limited. Paused bots receive nothing from bots.
4. Text from another bot, a web page or a room is wrapped and labelled as such, never as the person.
5. Bot tables have their OWN migration track (`bot_migrations` table, `apps/server/src/bots/BotDatabase.ts`).
   Never add to `persistence/Migrations.ts`: its runner skips ids below the highest recorded, so
   ours would make later upstream migrations silently not run.
6. Keep edits to upstream files tiny and marked `// bots:` so upstream merges stay cheap. New code
   goes in new files.
7. Failure is visible. Nothing is swallowed: a bot that cannot run says why in its chat.
8. Follow the root AGENTS.md and docs/internals. British English in user-facing copy. No em dashes.

## Server modules (`apps/server/src/bots/`)

| File                    | Owner                                            | What it holds                                                                                    |
| ----------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `BotDatabase.ts`        | core                                             | migration track, all bot tables including rooms, chains, rules, activity                         |
| `BotStore.ts`           | core                                             | rows for bots, memories, rules, activity; `changes: Stream<void>` that ticks on any bot write    |
| `BotService.ts`         | core                                             | create/update/delete/list, `snapshot`, `subscribe`, `findByThread(threadId)`, `findByName(name)` |
| `BotIdentity.ts`        | core                                             | `instructionsForThread(threadId): Effect<string \| null>`                                        |
| `BotMemory.ts`          | core                                             | list/save/delete/subscribe                                                                       |
| `BotMessaging.ts`       | teamwork                                         | bot-to-bot messages, chains and hop budget                                                       |
| `BotRooms.ts`           | teamwork                                         | rooms, mentions, posting, stop                                                                   |
| `BotFallback.ts`        | resilience                                       | model fallback when a subscription hits its limit or loses sign-in                               |
| `BotInbox.ts`           | resilience                                       | inbox and approval rules                                                                         |
| `../mcp/toolkits/bots/` | teamwork (messaging, rooms), core (memory, self) | tools                                                                                            |

`BotService.snapshot` composes what other modules contribute through small `Context.Service`s with
empty default layers in `BotContributions.ts` (`rooms`, `inbox`, `roomThreadIds`), so every module
builds and tests alone.

Identity: `ProviderAdapterRuntimePolicy` gains an optional `bot: { instructions: string }`, filled in
`RuntimePolicy.ts` through `BotIdentity`. Claude appends it to its system prompt, Codex sends it as
extra `additionalContext` entries (each under 4,000 bytes), ACP puts it in the instruction prefix. A
changed brief or memory must reach the next turn on all three without losing the conversation.
Claude Code replays a conversation's first system prompt on resume, so bot sessions set
`systemPrompt.snapshot: false`. Without it, edits never arrive.
For bot threads, leave out T3's pull request linking and coding orchestration text.
Instructions hold: who the bot is, the brief, how the computer is laid out, teammates (name and
title only), rooms, the memory list, and when to ask first (sending, publishing, buying, deleting,
changing anything live).

Tools: `bot_remember`, `bot_forget`, `bot_memories`, `bot_team`, `bot_message`, `bot_room_post`,
`bot_update_self` (title and brief, asks first), and existing T3 tools `schedule_task`,
`request_secret`, `preview_*`. Only bot threads list `bot_*` tools. Each declares its access level.

Fallback: when a run on a bot thread ends in a usage-limit or signed-out failure, move the thread to
the next usable entry of `fallbacks` with a context hand-off, resend the interrupted message once,
record activity, and try the bot's own model again after the limit resets (or 30 minutes). Never
resend after the run already produced side effects: continue with "carry on" instead. Must not fight
T3's own `autoArmLimitRecovery`.

Rules: when a bot's run asks for approval, `ask` rules leave it for the person; else a matching
`allow` rule answers it once and records activity. Match on the real command or tool name, never on
text the model wrote about it. A compound command only matches `allow` if every part does.

## Web (`apps/web/src/bots/`)

- Sidebar: Bots, then Rooms, then T3's normal project threads (collapsible). Inbox with a count.
- `/bots`: home; empty state with templates. `/bots/$botId`: chat. `/rooms/$roomId`. `/inbox`.
- A bot's chat reuses T3's `ChatView` for its home thread, with a bot header (avatar, name, title,
  model, status) and a details panel: Brief, Memory, Routines, Rules, Computer.
- Works at 390 px wide, by keyboard and in light and dark.

## Surfaces out of scope for this release

Native mobile and Electron apps still open bot threads as ordinary threads. The installable web app
is the phone client.

## Working in this checkout

Several agents share `~/code/botdeck`. Edit only files your brief names. Commit only your own paths:
`git commit -m "..." -- <paths>` (retry if the index is locked); never `git add -A`, stash, reset,
checkout or rebase. Load tools with `. ~/.config/vite-plus/env`. Check with `vp run check <paths>` and
`vp test run <files>`. Run heavy commands under
`systemd-run --user --scope --quiet --collect -p MemoryMax=4G timeout -k 10 540 <cmd>`. Disk is tight:
no extra checkouts, no `vp i`, delete your build output, stop if `df /` shows under 7 GB free.
Never touch `~/.t3`, `~/.duskbot`, `~/.claude*`, `~/.codex`, or any process you did not start. Lab
servers use `--home-dir` under the session scratchpad and a port in your brief's range.
