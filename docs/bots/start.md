# Start using BotDeck

[Download the release](https://github.com/ark-services-account/botdeck/releases/latest) for the machines you want to use. The computer runs the agents, holds the browser and saves files. It stays on when you close the Windows client.

## Computer

If you already run BotDeck, use your existing HTTPS address. For a new computer, use a dedicated Linux host or Ubuntu virtual machine with systemd, Docker Engine, Compose, Git, iptables and Landlock on Linux 6.12 or newer. Allow 8 GB of memory and 20 GB of free disk. See [self-hosting](self-hosting.md) for requirements and recovery.

Download the Linux script, compare its SHA-256 with the release checksums, then run it in Bash as a user with Docker and sudo access.

```sh
bash install-computer.sh
```

The script checks the host, clones the release under `~/botdeck` and builds the isolated container. It refuses to overwrite an existing computer. Follow [the private HTTPS and pairing steps](self-hosting.md#install). Keep the address private. For updates on this release checkout, fetch tags, switch to the desired tag and run `deploy/bots/scripts/update.sh`. Back up before moving machines.

## Windows

Check the SHA-256 of the x64 setup file with `Get-FileHash` in PowerShell. This build is unsigned. Only proceed if the source and hash match. Install for your user and paste your one-time pairing link, or use the private HTTPS address and sign in. Ctrl+L lets you change computers. The client remembers the address and browser session. Uninstalling the client leaves your server data in place.

## Chat and files

Use **Settings → Providers** to connect a subscription. Choose a model on **New chat**. Every general chat starts with its own history and asks for approval before running commands. Reopen recent chats from the sidebar. Restore archived chats from **Settings → Archive**.

Choose **Message a bot** to continue a bot's conversation. Its details hold its brief, memories, rules and routines. General chats and bots share the same computer. Open **Computer** in chat details to use the browser, files or terminal.

Ask for a report saved as `shared/report.md` or a page saved as `shared/report.html`. Open **Artifacts** to review or download it. HTML previews are static. Use Files to edit or remove a file.

The usage bar shows the first reported subscription window. Open it for the other limits. Context shows how much of the current conversation the model can use. Providers supply different figures. Where available, **Compact** summarises earlier context. **Auto at 85%** requests this when the chat is open, focused and idle on this device. Providers can also compact on their own. Summarising can use more of your subscription.

## Sub-bots, groups and the org chart

A bot can lead other bots. Point at a bot in the sidebar and open its menu to add a sub-bot, choose who it reports to, put it in a group, pause it or delete it. Sub-bots fold away under the bot that leads them. Groups are headings for the bots at the top.

Ask the lead for a result and it can hand the parts to its sub-bots. You can still message any bot yourself, and any bot can message any other. One message from you allows 12 messages between bots, counting replies, so passing work through three sub-bots and back uses six.

A bot can rewrite the title and brief of the bots below it without asking you. The change shows in the bot's details, where you can keep it or put yours back. To change itself, a bot above it or a bot elsewhere in the chart, it waits for your approval.

Open **Org chart** and drag a bot by its handle onto its new lead. Its own sub-bots, chat, memory and routines stay with it. Drop it at the top of the chart to remove its lead. You can also use the bot's **Reports to** menu.

Use the eye to choose which bots appear in **New chat**, **Message a bot** and the command palette. By default, only top-level bots appear there. You can always reach every bot through the sidebar and the chart. Hiding a bot leaves its routines running.

General chats appear under **Recent chats**. Each starts a thread on the shared computer when you send your first message. **Projects and threads** lists your separate coding work. **Rooms** keeps conversations with several bots together, independently of who reports to whom.

## Vault

Open **Settings → Vault** to save logins and bank cards for your bots. Then ask for the result, such as "sign in to LinkedIn Ads and download last month's report". The bot signs in through BotDeck's browser. It never sees the password or card number, because BotDeck types it in.

- **Logins.** Enter the website of the sign-in page. The password is only typed there. Choose every bot or only some. Bots sign in without asking, so routines work while you are away. Tick **Ask me first** to approve each sign-in.
- **Bank cards.** You approve every payment and see the site, the amount and the reason first. The amount is what the bot reports, so check the browser if you are unsure. If you leave the security code out, the bot asks you for it in a private card.
- **Use email 2FA where available** makes the bot choose email when a site offers several ways to confirm.
- **Allow to scan inbox** lets BotDeck find the code in your email and type it in. Without it, the bot asks you for the code. Codes from an app or a text message always come from you.

BotDeck only accepts codes from the website's own email address. If a site sends them from another one, add it under **Codes also come from**. For a card, enter your bank's.

General chats cannot use the vault, only bots can. BotDeck never shows a saved password again, so keep your own copy. Backups include the vault and its key, so protect them like passwords.

### Import passwords from Chrome

1. In Chrome, open **Google Password Manager**, then **Settings**, and choose **Download file** beside **Export passwords**.
2. In the Vault choose **Import CSV** and pick the file. CSV files from Edge, Firefox, Safari, Bitwarden and 1Password work too.
3. Untick any login your bots do not need, and choose which bots may use the rest.
4. Delete the CSV file. Anyone who opens it can read every password in it.

A login that is already in the Vault only gets its new password. It keeps its bots and settings. App passwords, passkeys and notes are not imported, and Chrome does not export bank cards.

### Connect a mailbox

**Outlook, Microsoft 365 and Gmail.** Connect the account in [Connectors](#connectors). BotDeck then looks there for codes by itself, for the bots that may use that account. Those bots can also read the mailbox directly, codes included, whether or not **Allow to scan inbox** is ticked. To keep a mailbox from a bot, untick that bot in Connectors, or connect the mailbox in the Vault instead.

**iCloud, Yahoo and most others.** Create an app password in your account's security settings and enter it under **Connect mailbox** in the Vault. This works for Gmail too. Bots cannot open a mailbox connected this way.

**Microsoft 365 without Composio.** This needs an app registration in Microsoft Entra:

1. Open the app, then **Authentication**. Add the platform **Mobile and desktop applications** with the address `http://localhost`.
2. Under **API permissions**, add the delegated Microsoft Graph permission **Mail.Read**. Your organisation may need an administrator to approve it.
3. In the Vault choose **Connect mailbox**, then **Microsoft 365**, and enter the app's client ID and tenant ID.
4. Sign in with Microsoft. Your browser ends on a `http://localhost` page that does not load. Copy its whole address and paste it into BotDeck.

## Connectors

Open **Settings → Connectors** to connect your accounts in other apps, such as Microsoft 365, Gmail, HubSpot or Slack. Bots then work in them directly, without the browser. Ask for the result, such as "find the invoices in my work Outlook from last week".

BotDeck uses [Composio](https://composio.dev) for this. Composio keeps the sign-ins and passes on what bots read and send.

1. Create an account at [platform.composio.dev](https://platform.composio.dev), copy your project's API key and paste it into **Connectors**. You do this once.
2. Choose an app and **Connect**. Name the account and choose which bots may use it.
3. Open the sign-in page, sign in, and come back.

**Microsoft 365** covers mail, calendar, contacts, files, notes and tasks in one sign-in. Connect Microsoft Teams and SharePoint as well if bots need those. Choose Outlook or OneDrive instead to give bots only that part. A work account may need an administrator to approve Composio first.

**Several accounts.** Connect the same app again for each account, and give each a clear name. Your browser may sign in with the first account by itself. If so, copy the link into a private window. The list shows who each account is signed in as, where the app says.

**Ask me before changes** is on for each new account. Bots read without asking, and you approve each email, edit or deletion first. Routines wait until you do, so switch it off for an account that a routine works in alone.

General chats cannot use connected accounts, only bots can. Disconnecting an account removes it from Composio. To withdraw the permission as well, remove Composio in that app's own security settings.

To sign in through your own app registration, create an auth config in Composio with a name that starts with `BotDeck`. New sign-ins for that app then use it.

## What a chat is using

Open the details panel at the top right of a chat. It shows the computer the chat runs on, how full the chat's context is, and how much of each subscription you have used and when it resets. In a bot chat or general chat you can also open the browser, files and terminal from there.

When the context fills up, choose **Compact now**, or turn on **Compact at 85%** to have it done for you while the chat is open.

## Switch workspace

If you open BotDeck through a team sign-in, the menu at the top of the sidebar moves between your own BotDeck and each workspace you belong to. It does not appear on a private address, such as a Tailscale one, because nobody is signed in to a team account there.

## Versions and updates

The version sits beside the name in the sidebar. Click it to read what changed.

The computer can update itself when no bot is working. **Settings → About → Automatic updates** shows what an update is waiting for and lets you install it at once or pause updates. It appears once the person who runs the computer has [turned it on](./self-hosting.md#automatic-updates).

Pages in the background refresh by themselves. When the computer moves to a new version while you are looking at one, it shows **New updates are available**. Choose **What's new** to read about it first, or **Update now** to refresh. If you close the message, **Update** stays beside the version. Unsent messages are kept.

The first time you open this version, BotDeck asks whether to show what's new after each update. Your answer applies to that device. Change it in **Settings → About**.

## Shared brain

General chat automatically receives the shared memories on its computer, including in existing chats when you next send a message. Private bot memories stay separate. If the list is too long, facts matching your message and recent updates take priority. **Add to chat** still lets you quote a specific fact in a draft.

Open **Settings → Shared brain** to view, add, edit or forget shared memories. Changes appear on connected devices. If a memory changed while you were editing it, copy your draft, cancel and review the latest version before saving.

Chats with a guest link receive no new shared memories while the link is open. Sharing a chat or forgetting a fact does not erase earlier messages or context the model has already received.

**On this device** opens a local Markdown folder. Review an excerpt before sharing a copy. The folder picker alone does not synchronise files. A separate sync client can use the shared memory API to keep a designated set of notes in sync. General chats do not automatically receive private notes.

### Upgrading from 0.1.0

If **Shared brain** only offers **Open brain folder**, update the computer that runs BotDeck and reload the client. The Windows app loads the interface from that computer. You can keep the existing Windows installation.

| Folder viewer in 0.1.0                         | Shared memory on the updated computer                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| ![Folder picker](screenshots/brain-folder.png) | ![Shared memories with a separate local folder picker](screenshots/brain-shared.png) |

## Switch from Grokbot

Open **Settings → Switch from Grokbot**. Copy the prompt, give it to your existing agent and review its JSON reply before pasting it. Check the destination, model, briefs, routines and optional memories. Select **Bring them across**. Each new bot starts supervised. Credentials, permissions and chat history stay behind.

Routines arrive paused, because the originals keep running until you stop them. Turn off the original, then resume the routine in the bot's details. Any routine that does not fit a timetable here is listed so you can set it up by hand.

If you brought bots over before routines were included, copy the new prompt and do it again. Bots you already have keep their brief and gain only the routines they are missing. Use **Advanced settings** for coding and administration options.
