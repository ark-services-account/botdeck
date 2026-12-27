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

## Shared brain

Open **Shared brain** and choose the Markdown folder you already sync with your other tools. Find notes by file name or folder. Reopen the folder after a reload or to see new files. Browsers without a folder picker may require a computer. This viewer does not run a sync service.

Review an excerpt and remove sensitive content. **Add to chat** appends a quotation to the general chat draft for you to check before sending. To give all bots a fact, choose **Share with every bot**. This saves a copy in their shared memory on the selected computer. Later changes to the note do not change that copy. A bot's **Memory** section lets you edit or forget it. Use **Download as markdown** on a memory to save it back into your synced folder. General chats do not automatically receive private notes.

## Switch from Grokbot

Open **Settings → Switch from Grokbot**. Copy the prompt, give it to your existing agent and review its JSON reply before pasting it. Check the destination, model, briefs and optional memories. Select **Create new bots**. Existing names are skipped. Each bot starts supervised. Credentials, schedules, permissions and chat history stay behind. Use **Advanced settings** for coding and administration options.
