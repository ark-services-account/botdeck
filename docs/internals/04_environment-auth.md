# Environment authentication

The environment issues its own sessions and enforces their capabilities. Cloud identity and relay
credentials belong to a separate trust boundary, described in [T3 Connect](./06_t3-connect.md). A relay
token is never an environment login. See [SECURITY.md](../../SECURITY.md) for the overall threat
model.

## Public workspaces

The [invite-only workspace](../bots/workspace.md) uses a separate database. An environment grant
can carry shell access. There is no exchange of member cookies, Google identities, Composio
connections or companion links for environment sessions. Shared bots grant access to profiles.
Chats and personal connections remain scoped to the member and workspace. Companion links follow
the person across workspaces and can only answer that person's requests on the paired device.

The optional [gateway](../../deploy/bots/workspace/Caddyfile) shares an HTTPS origin. It routes
account paths directly to the workspace. Every other request to the computer, including a socket
upgrade, needs a live workspace session for the account ID pinned by the host. Email and team
roles can change and never grant this access. The computer then applies its normal authentication
and permissions. The check receives the workspace cookie and no computer credentials. The gateway
strips the workspace cookies before forwarding to the computer. Keep the workspace route list
explicit because the two services both own paths under `/api/auth/`.

Cookie filtering does not isolate scripts or browser storage on one origin. Both clients and the
workspace operator must be trusted with any computer sessions in that browser. Use separate
origins if that trust does not hold. Workspace sign-out blocks new computer requests but cannot
terminate an upgraded socket. Use the computer's session revocation to end existing access.

## Scoped sessions and delegation

- **Narrowing only.** Pairing delegates a set of scopes. Exchanging a bootstrap credential can
  narrow a grant, never widen it. Client labels and device metadata have no authorization role.
- **`access:write` hands out what the session holds and revokes anything.** Every route that
  returns a credential to the caller requires `access:write` and every scope that credential
  carries: a pairing link, an MCP sign-in approval, a link code from a linked environment, and a
  guest link (which reads a thread). Revoking is not capped by the caller's scopes. Admitting a
  T3 Connect device is not delegation; see [T3 Connect](./06_t3-connect.md).
- **Why the default grant includes management scopes.** `terminal:operate` and
  `orchestration:operate` already grant OS-user execution (which can invoke `t3 auth session issue`),
  so withholding access or relay management from the default grant would not be a real boundary.
  Narrower clients receive explicit scopes.
- **No recoverable secrets in read models.** Only the creation response returns a raw pairing
  credential; access listings expose metadata only.
- **DPoP binding.** Browser cookies, bearer tokens, and DPoP tokens share the scoped session model.
  DPoP binds tokens to a client proof key; an invalid proof must fail rather than fall back to
  bearer auth. Plain paired DPoP sessions renew in place so live sockets and Sharing & access rows
  stay stable; T3 Connect, CLI, and desktop sessions never self-renew so revoking/unlinking cuts
  them off.
- **WebSocket tickets and per-RPC authorization.** Bearer and DPoP clients mint short-lived tickets
  over authenticated HTTP so long-lived tokens never appear in socket URLs. DPoP RPC tickets stay
  proof-key bound at upgrade. A successful handshake grants no extra authority: every RPC declares
  and checks its required scope in [`RpcAuthorization.ts`](../../apps/server/src/auth/RpcAuthorization.ts).
- **Secret references need `providers:manage`.** A request that names a secret for the server to
  read needs `providers:manage` on top of its method's scope, whether the reference is saved in
  settings or used once, as in a secret request answered with a reference. Typed values need only
  the method's scope. Clients hide the secret provider picker from sessions without it.
- **Project scripts need `orchestration:operate`.** The host runs a saved project script itself,
  on worktree creation and on settle, so saving one needs `orchestration:operate` on top of
  `settings:write`, whether it arrives in a settings patch or a project update. A scheduled
  task's gate script is the same kind of host command and rides on the task's
  `orchestration:operate` save; agents cannot set one because MCP `schedule_task` omits it.
- **Backward-compatible scope evolution.** Token exchange intersects requested scopes with the
  pairing grant, dropping retired/unknown names and failing before consuming a link if none remain.
  Stored grants are never expanded when scopes split. Auth responses preserve legacy `scopes`
  alongside exact `permissions` so older clients and servers stay compatible.

## Non-standard principals

- **Guest links are not sessions.** [GuestShareService](../../apps/server/src/guest/GuestShareService.ts)
  issues HMAC tokens bound to one share in the thread projection—never `SessionStore` rows—so no
  RPC, WebSocket, or MCP route can accept one. Closing, replacing, or archiving the share revokes
  every token. Guest routes also require T3 Connect to still serve the link's hostname (never rely
  on the request `Host` header alone).
- **MCP clients (`mcp-client`) are a separate audience.** Outside agents authenticate on `/mcp` via
  PKCE OAuth ([McpOAuth](../../apps/server/src/auth/McpOAuth.ts)), with stateless client
  registration so unauthenticated callers cannot grow server state. Users grant read-only access or
  a runtime-mode ceiling rather than raw scopes. Every non-`/mcp` HTTP and WebSocket route rejects
  `mcp-client` sessions (except the read-only thread relay and client-pairing routes restricted to
  [peer links](./05_remote.md#peer-links)). Every MCP tool must statically declare its access level in
  [`McpToolAccess.ts`](../../apps/server/src/mcp/McpToolAccess.ts), and thread-only tools must still
  refuse outside callers in handlers—hiding from tool listings is only discovery. A workflow run
  picks its own modes, so only a caller at the broadest mode a thread may run in here (full access,
  or an administrator's ceiling below it) can start or change runs, change what workflows store, or
  read webhook paths. Narrower callers can still read runs.
- **A project's worktree layout commands run only as a person approved them.** The commands come
  from the project folder's `t3.json` and run as the server's OS user, so each runs only after a
  client session holding `terminal:operate` approved its exact text for that project.
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts) is the only place they run and
  checks the approval, managed policy, and who asked at every run. Recording an approval is a
  client RPC only: `t3code/no-layout-command-approval-writes` keeps the write side out of every
  other module, MCP tools included. For an agent's own worktree request, a thread below Full access
  gets neither these commands nor the project's setup script, approved or not. The asking thread's
  modes are read when each is about to run, a thread recorded above the administrator's
  `maxRuntimeMode` is not in Full access, and neither is an asking thread that can no longer be
  read. A command that waited for another one's turn is checked again, who asked, file and
  approval, before it starts; one refused then ran nothing, so the project's `remove` does not run
  for it either.
- **A repository's push hooks run for an agent below Full access only as a person approved
  them.** `pull_request_create` pushes as the server's OS user, and Git would run the checkout's
  `pre-push` and `reference-transaction` hooks, which the agent may have written. By the rule
  above for who is in Full access, a thread below it gets every Git command of that call with
  hooks off (`GitVcsDriver.RepositoryHooks`), except the push itself once a person approved the
  hooks by a digest of their contents. Hooks are the files in the hooks directory and the ones
  Git's configuration defines (`hook.<name>.command` with `hook.<name>.event`, which Git 2.54 and
  later run, read from every configuration file Git reads and whatever those include). Off means
  `-c core.hooksPath=/dev/null` on the command line, which every supported Git honors, and
  `hook.<name>.enabled=false` for each configured hook. The driver reads the hooks again as its
  last step before starting that push. If they are not the approved ones, nothing is pushed and
  the person is asked about the hooks as they are now; if none is left to run, the push goes ahead
  with hooks off and no request. A hook file or a setting that cannot be read (anything but a
  missing file) fails the push: unknown never counts as no hook.
  The approved push gets a hooks directory of its own for as long as it runs, made under
  `push-hooks` in the server's state directory (outside every checkout, and not the system temp
  directory), holding one launcher per approved hook that starts the hook by its own path (so
  husky's `$0`-relative lookups still work); a file that appears among the repository's hooks
  during the push is not run, and every configured hook but the approved ones is disabled. Git
  skips a hook file it may not execute and pushes without it, so before Git starts the driver
  writes one more script there the same way and runs it. Unless that script ran and exited 0
  (the directory is on a `noexec` mount, the run was refused, or it did not end in time), nothing
  is pushed and the tool says the hooks could not be started. That is checked for the launchers
  only: a hook the launcher cannot start in turn fails the push in Git, as any failing hook does.
  Windows has no such permission and is not checked. The digest covers what it names and no more: each configured
  hook's name, command and the points of the push that start it, each hook file Git starts and, where that file is the shim husky 9
  and Vite+ install (`. "$(dirname "$0")/h"`), the runner `h` beside it and the script of the
  hook's name one directory up, such as `.husky/pre-push`. A named file edited after that last
  read and before Git starts it runs as edited, as does a configured hook added in that time.
  Only hooks are limited: other programs Git's configuration can name for a push, such as
  `core.sshCommand`, a credential helper or a remote helper, run as configured.
  The tool asks by MCP elicitation
  ([`McpClientInput`](../../apps/server/src/mcp/McpClientInput.ts)): a sessionless client is
  answered with the request and calls the tool again with the reply, so a handler that asks must
  be safe to run from the start twice. It reads that reply before any push
  (`McpClientInput.answered`): a decline pushes nothing, whatever the hooks are by then. A call
  asks at most three times; the request's state carries the count, so it holds across a
  sessionless client's calls. A client that cannot be asked gets the push with hooks off.
  The Claude and Codex adapters never answer a request T3 Code's own tool made, whatever the
  turn's runtime mode and whatever was allowed for the session: it always reaches the person.
  In those threads the approval is the person's answer in the app, not the client's reply. The
  request is kept with the thread's MCP session under an id of its own and the state it was
  asked for; the adapter, which receives the person's pending-request response, leaves the
  answer with the thread's requests that ask that message; and the tool pushes only when the
  request the reply names (by the id in its state) holds an approval for that state. That reads
  the request once and ends it. A reply of "accept" for a request the person did not approve,
  or one that is gone because the server restarted or the thread's session was replaced, pushes
  nothing: the tool fails saying T3 Code has no approval from the person, and the next call
  asks again. A decline or cancel in the reply pushes nothing whatever the app recorded.
  For a client T3 Code shows no request for (an outside MCP client that declared elicitation,
  or a provider whose adapter does not pass on the person's answer), the client's reply is all
  there is and is taken as the person's answer.
  What those files go on to run, such as a package script or a file they source, is not part of
  the digest, so an approval is for the named files and not for everything the push executes.
- **Peer-link client pairing.** Only a full-access peer link may mint a one-time client pairing on
  the linked environment (since full-access agents can already run `t3 auth pairing create`). The
  linked side enforces this itself, and the operation stays a human-triggered RPC/HTTP route rather
  than an MCP tool. The same route mints a code that links another environment at a chosen access
  level, and the linking side's RPC requires the caller to hold that level's scopes.

### Desktop frontend selection

The [native picker](../../apps/desktop/src/window/DesktopFrontendPicker.ts) authorizes code and future edits to run with the desktop bridge and the existing app origin. Keep this decision outside renderer IPC, synced settings, deep links and agent tools. The desktop preference pins a canonical build folder or a development server origin and worktree public key. A URL alone cannot establish which checkout now owns a port.

The [Vite plugin](../../apps/web/vite/desktopFrontend.ts) keeps its signing key outside the served tree. The [desktop proxy](../../apps/desktop/src/electron/FrontendServer.ts) verifies fresh proofs for the connection and assets before serving them on the desktop origin. Vite hot reload notifications use the normal WebSocket, so use a trusted network. After a disconnect, the desktop keeps the override and reconnects only to the same pinned key. Once it installs the new instance, new requests reject the old one; per-request challenges already stop replayed proofs. The renderer can check whether an override is active and restore the bundled frontend. Only the native picker can select a new source.

### Reusable dev credential

Web development servers can accept a fixed `T3CODE_DEV_AUTH_TOKEN` across worktrees and ports on one
hostname (see the [development runbook](../operations/00_development.md#reusable-dev-credential)). It
grants administrative access and is ignored by desktop and non-development servers.

Each environment hashes the value into its own database record and keeps independent SQLite state,
signing keys, and revocation state. Normal credentials always take precedence: a rejected normal
credential never falls back to the reusable dev credential.

## Owner login

This fork can sign the owner in with a password and a TOTP code, for browsers that cannot be paired from the host. It is off until someone runs `owner-login set` on the host, and only that command can set or reset it. The code is in [`auth/ownerLogin`](../../apps/server/src/auth/ownerLogin).

- **Off means absent.** Both routes are `POST` and fail with the router's own "route not found", so a probe sees the same answer as for any unknown path. The pairing page does not change.
- **No new kind of session.** A successful login creates a pairing link and spends it at once. The browser gets the session, scopes, listing and revocation every paired browser gets.
- **One answer for every failure.** A wrong password, a wrong or used code, a wait and a foreign origin all return the same `401`. The server log records the address, never what was typed.
- **Codes work once.** The last accepted TOTP step is stored, so that code and older ones are refused, also after a restart. Recovery codes are stored as salted hashes.
- **Storage.** `ServerSecretStore` holds two entries. The CLI writes `owner-login` (scrypt hash, TOTP secret and recovery hashes), and the server writes `owner-login-state` (used codes, failures, known browsers and addresses).
- **Changing it signs everyone out.** `owner-login set` and `disable` revoke every session, paired device and unused pairing link, unless given `--keep-sessions`. A running server reads the database again every 5 seconds, so open connections end too. `owner-login rotate-keys` also deletes the signing keys and prints what else to renew after a break-in.

Attempts count before the password is checked, and the counts survive a restart. A stranger must not be able to use up the owner's turn, so visitors are kept apart ([`loginThrottle.ts`](../../apps/server/src/auth/ownerLogin/loginThrottle.ts)). A browser that has signed in before holds a cookie. It proves nothing, and only gives that browser limits of its own. All other visitors share four lanes, which together allow about 110,000 attempts a day:

| Lane                                                           | At once | Then one every |
| -------------------------------------------------------------- | ------- | -------------- |
| An address the owner has signed in from                        | 5       | 30 seconds     |
| First attempt in an hour from a network (IPv4 /16 or IPv6 /32) | 10      | 1 second       |
| Early attempts from an address, or an address nobody can tell  | 10      | 5 seconds      |
| An address that keeps being wrong                              | 5       | 30 seconds     |

Two limits also apply to each visitor, with a doubling wait after five free tries: one address (an IPv6 /56 is one address) waits up to 15 minutes, and the right password with a wrong code up to 1 hour.

The limits only cover this login. Paired devices and pairing links keep working. Someone with addresses in very many networks can still keep out a new browser at a new address while the attack lasts. The owner then uses a known browser, a known address or a pairing link.

### Client addresses behind a proxy

`X-Forwarded-For` counts only when the connection comes from loopback or from `T3CODE_TRUSTED_GATEWAY`, and then only its last entry, which is the one the proxy added. The variable takes addresses and ranges separated by commas, or `default-route` for the gateway a container sees. A value that cannot be read is logged and trusts nobody. `CF-Connecting-IP` is never read, because any client can send it.

Trust a gateway only if strangers cannot reach the server's port without going through the proxy, or they can write that last entry themselves. If no trusted proxy is set, every visitor may seem to come from one address. The server then warns once in its log, and a stranger can keep out any browser that is not known. The proxy must pass on the browser's `Host`, and must send `X-Forwarded-Proto: https` when it ends TLS. Without them the same-origin check refuses the login.

## The environment is the filesystem boundary

Projects are organizational boundaries, not filesystem sandboxes. `filesystem:read` permits reading
any file the server's OS user can read (for example, artifacts an agent writes in a temp directory,
or a folder a worktree links in from outside it). Writes stay inside the workspace root, symlinks
included; see [`WorkspaceFileSystem.ts`](../../apps/server/src/workspace/WorkspaceFileSystem.ts).

Signed asset URLs are bearer credentials for a single canonical file, rechecked by device/inode
identity on serve ([`AssetAccess.ts`](../../apps/server/src/assets/AssetAccess.ts)). They never
grant access to sibling files, with one exception: the URL of an HTML page opened from a workspace
also serves the files that page loads (styles, scripts, images, media, fonts and other pages) from
the page's own folder and the folders below it. It serves no hidden file, and no file that a link
in that folder points to outside it. Because `filesystem:read` is checked only at mint time, an
issued URL remains valid until it expires even if the session or grant is revoked.

## Web push

`apps/server/src/push/` sends a notification to a browser with no tab open. The routes under `/api/push/` need a signed-in session that can read threads, and a matching `Origin`. Each subscription belongs to the session that made it and is deleted once that session is revoked or expires, or when the push service answers 404 or 410.

- **What it says:** the thread's title and one fixed phrase. A new thread's title can be the first line of its first message. The payload is encrypted for the browser (RFC 8291), so Google, Apple or Mozilla sees which device it is for and when, not what it says.
- **When it is sent:** `ThreadPush.ts` uses the same rules as the phone apps (`AgentAwarenessRelay.ts`), five seconds late so a passing state does not alert. A finished or failed run counts only if a person started it. It stays quiet when `lastVisitedAt` shows a focused client saw the thread. A client reports a busy thread at most once a minute, so with the thread open somewhere a question or approval can take about 70 seconds to alert.
- **Where it may post:** `https` on the standard port, at a public address, checked again at connect time. Redirects are not followed.
- **Keys:** the VAPID pair is made on first use and kept in the server's secret store. Losing it only means each device signs up again on its next visit. Set `BRAND.pushContact` to a real address before you go public.
- **The service worker** (`apps/web/public/sw.js`) has no `fetch` handler and no cache, so it cannot serve an old build.
