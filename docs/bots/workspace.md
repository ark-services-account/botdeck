# Run an invite-only BotDeck workspace

The public workspace has its own sign-in, chat history, bot profiles and database. It works
independently of the [owner's computer](self-hosting.md), which holds the owner's shell, browser
and subscriptions. You can keep the computer private or add the optional owner gateway below.

## Build the shared web client

From the repository root with dependencies installed, run `(cd apps/web && vp build --config vite.team.config.mjs)` before each image build. Include the generated `deploy/bots/workspace/public/team-assets` directory in the build context. The team client uses the original web client's BotDeck home, templates, composer, sidebar, theme and settings components. It has its own member-scoped data source. The owner's private client continues to come from the computer installation.

## Start the service

Use one instance of the `workspace` service. The process holds open requests to linked computers
in memory. From `deploy/bots/workspace`, supply the following settings through your deployment's
secret store. Keep credentials out of the checkout and the web bundle.

| Setting                                    | Purpose                                                                                                                                                           |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOTDECK_ORIGIN`                           | Public HTTPS origin, for example `https://bots.example.com`. Use a dedicated hostname.                                                                            |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional Google web OAuth client. Register the exact redirect URI `https://bots.example.com/api/auth/callback`.                                                   |
| `BOTDECK_KEY_ENCRYPTION`                   | Optional base64 encoding of 32 random bytes. Keep it stable and back it up separately. Required to store and use workspace API keys.                              |
| `COMPOSIO_API_KEY`                         | Optional Composio project key with connected account read/write and proxy execution access. Allow the callback `https://bots.example.com/?connections=1`.         |
| `COMPOSIO_<TOOLKIT>_AUTH_CONFIG_ID`        | Enable each desired toolkit with its existing OAuth configuration ID. Replace `<TOOLKIT>` with `OUTLOOK`, `GMAIL`, `MICROSOFT_TEAMS`, `SHARE_POINT` or `HUBSPOT`. |

Replace the example origin in both callbacks. Enable only the read permissions you need.
Google sign-in identifies a person. Connecting Gmail or another service needs separate consent.

```sh
docker compose up -d --build workspace
curl -fsS http://127.0.0.1:3220/api/state
```

The signed-out response advertises whether Google sign-in is available. For a standalone workspace,
point every path on the public hostname to `127.0.0.1:3220` through your HTTPS proxy. Keep the
private server's volume and environment credentials out of this service. Allow long-running
requests, preserve the public Host header, disable response caching and keep cookies, query strings
and request bodies out of proxy logs.

## Give the owner access to the original computer

On Linux, the optional gateway shares the public address with the computer on loopback port 3210.
Only use this if you trust both web clients and the workspace operator with the owner's browser
session. Keep the standalone setup if the two clients need separate browser storage and origins.

1. Invite the computer owner and have them sign in at `/account`. Verify the account with the
   owner directly. In that signed-in browser, open `/api/state` and take just the `user.id` value.
   Set `BOTDECK_OWNER_ACCOUNT_ID` to that ID in the workspace deployment settings. Never use an
   email address or an organisation role. Without a matching ID the gateway denies computer access.
2. Start the profile from `deploy/bots/workspace` with
   `docker compose --profile gateway up -d --build`. Caddy listens only on `127.0.0.1:3221`.
   Route **all** public paths through that port. Keep the original port private. Preserve the
   public Host header, HTTPS at the edge and WebSocket upgrades.
3. In a fresh browser check that `/` leads to sign-in and a team member stays in the workspace.
   Confirm that the member cannot access computer APIs or open its WebSocket. The owner opens
   the original app at `/` and the team workspace at `/account`. A new browser still needs normal
   computer pairing. Open any private pairing link after signing in as the owner.

If replacing an edge access policy, keep it in place until these checks pass. Then change both
the policy and the tunnel's token requirement for this hostname and repeat the checks. To roll
back, point the proxy at the standalone workspace on port 3220. Reinstate both edge checks before
ever routing traffic directly to the computer.

Signing out of the workspace blocks new computer requests. To close existing computer connections
or retire a paired browser, revoke its session under **Sharing & access** on the computer. To
disable the gateway, switch traffic to the standalone workspace, stop the gateway service, clear
`BOTDECK_OWNER_ACCOUNT_ID` and recreate the workspace container.

## Invite people

To invite a new person to create an individual or team workspace, run this once from
`deploy/bots/workspace`, using their email address.

```sh
docker compose exec -e BOTDECK_INVITE=person@example.com workspace node server.mjs
```

Give the printed link privately to that person. The link works once for the specified address
and expires after seven days. Issuing a replacement invalidates the previous link for that
address and destination. With a password, possession of the invitation is the proof of access.
Send it to the intended mailbox. Google requires the invited address on the verified account.
Use the same sign-in method on later visits.

To add someone to an existing team, create an invitation in the organisation settings. Existing
users sign in with their current account and accept the invitation. Team administrators can
cancel outstanding team invitations or remove members. Removal ends access to that workspace.
The person's own account and other workspaces remain available.

## Share work

- Administrators can manage the team's bot profiles and assign chat or management access to a
  single bot or its current branch. Check grants again after moving or adding bots. Management
  lets a member edit the bot's profile, which affects future prompts for everyone using it.
- Each person has their own conversations. Administrators can see usage and activity, including
  who used the workspace. Chat text stays private to the account in the app. The host operator
  can read the database, so protect the data volume and its backups. Stop the service before
  taking a file copy of the full volume, including SQLite's journal files.
- A personal connector belongs to one person in one workspace. A company connector lets **every
  member** request up to five email subjects, team names, followed sites or company names. Use a
  suitable shared account. BotDeck verifies the connection with Composio before reading. Disconnect
  blocks local use immediately and requests revocation from Composio. If the provider is offline,
  retry disconnect or check outstanding revocations in Composio.
- A workspace administrator can add an OpenAI API key and set a monthly US dollar cap. Setting
  the cap to zero stops new requests. Removing or replacing the key preserves the month's usage.
  Each turn reserves a conservative amount, then settles against the reported tokens at
  [GPT-5.4 mini standard rates](https://developers.openai.com/api/docs/models/gpt-5.4-mini).
  Unconfirmed charges stay reserved until the next UTC month. The cap covers this workspace's
  API calls only. Check actual invoices and changes to published prices with the provider.

## Use a subscription on your computer

Install Node.js 26 and the selected provider's CLI. Sign in locally and follow the computer
setup for Windows, macOS or Linux. Download the companion from your own workspace and run it
from a terminal in the download folder.

```sh
node companion.mjs https://bots.example.com
```

Enter a one-time code you generated yourself. The companion saves its device link under
`~/.botdeck/links`. Keep that folder private. Leave the terminal open and read the full prompt,
including the bot's brief and recent conversation, before approving each request. Press Enter
to decline. The provider receives approved prompts and the reply returns to the workspace.
The companion supports chat and leaves provider credentials on your computer. It requires no
inbound port. Stop it with Ctrl+C and remove the link in BotDeck to revoke access.
