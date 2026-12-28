const root = document.querySelector("#app");
const notice = document.querySelector("#notice");
const params = new URLSearchParams(location.search);
let invite = new URLSearchParams(location.hash.slice(1)).get("invite") || "";
if (invite || params.size) history.replaceState(null, "", "/");
let data = {},
  page = "",
  step = 0,
  bot = "",
  chat = "",
  turns = [],
  source = "",
  editId = "",
  link = "",
  pairing = null;
let mode = "personal",
  provider = "claude",
  os = /Win/.test(navigator.platform)
    ? "Windows"
    : /Mac/.test(navigator.platform)
      ? "macOS"
      : "Linux";
let draft = "",
  pending = "",
  result = null,
  working = false;
const marker = Symbol();
const escape = (value) =>
  value?.[marker] ??
  (Array.isArray(value)
    ? value.map(escape).join("")
    : String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;"));
const html = (parts, ...values) => ({
  [marker]: parts.reduce((s, p, i) => s + escape(values[i - 1]) + p, ""),
});
const opt = (value, label, current) =>
  html`<option value="${value}" ${value === current ? "selected" : ""}>${label}</option>`;
const button = (action, label, id = "", style = "") =>
  html`<button type="button" data-action="${action}" data-id="${id}" class="${style}">
    ${label}
  </button>`;
const go = (dest, label, style = "") => button("go", label, dest, style);
const brand = () =>
  html`<button type="button" data-action="home" class="brand">
    <img src="/icon.svg" alt="" width="36" height="36" />BotDeck
  </button>`;
const date = (n) =>
  new Date(n).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const admin = () => data.me?.role !== "member";
const team = () => data.space?.kind === "team";
const findBot = (id) => data.bots?.find((b) => b.id === id);
const providerName = (id) => data.providers.find((p) => p.id === id)?.name;
const show = (text) => {
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(show.timer);
  show.timer = setTimeout(() => (notice.hidden = true), 6500);
};
async function request(url, body) {
  const res = await fetch(
    url,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  );
  if (!res.headers.get("content-type")?.includes("application/json")) {
    throw new Error("BotDeck couldn’t reach the workspace. Please try again.");
  }
  const json = await res.json();
  if (!res.ok) {
    if (
      res.status === 401 &&
      data.user &&
      url.startsWith("/api/workspace/") &&
      !(await (await fetch("/api/state")).json()).user
    )
      location.replace("/");
    throw new Error(json.error || "Please try again.");
  }
  return json;
}
const api = (op, body = {}) =>
  request("/api/workspace/" + op, { workspaceId: data.space?.id, ...body });
const auth = (op, body = {}) => request("/api/auth/" + op, body);
async function load() {
  const previous = data;
  data = await request("/api/state");
  if (previous.space?.id !== data.space?.id || previous.user?.id !== data.user?.id) {
    chat = bot = editId = draft = source = link = "";
    pairing = result = null;
    turns = [];
    step = 0;
  }
  if (data.space) {
    const valid = (id) =>
      id === "company"
        ? data.connections.configured
        : data.devices.some((device) => device.id === id);
    if (!source) source = data.me.source;
    if (source && !valid(source)) source = "";
    else if (!source)
      source =
        data.devices.find((d) => d.online)?.id || (data.connections.configured ? "company" : "");
    if (bot && !findBot(bot)) {
      chat = bot = draft = "";
      turns = [];
    }
  }
  document.documentElement.dataset.theme = data.me?.theme || "system";
}
function start() {
  return !data.user
    ? invite
      ? "register"
      : "landing"
    : invite
      ? "accept"
      : !data.space
        ? "create"
        : !data.me.setup
          ? "setup"
          : "chat";
}
function navigate(dest) {
  page = dest;
  notice.hidden = true;
  link = "";
  result = null;
  pairing = null;
  if (dest === "setup") step = 0;
  render();
  window.scrollTo(0, 0);
  root.querySelector("h1,h2")?.focus({ preventScroll: true });
}
function face(i = 0) {
  return html`<svg aria-hidden="true" viewBox="0 0 120 116" class="robot tone${i % 3}">
    <g fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round">
      <path d="M60 31V15" />
      <circle cx="60" cy="10" r="6" fill="var(--shell)" />
      <rect x="4" y="51" width="112" height="30" rx="10" fill="var(--shell)" />
      <rect x="13" y="27" width="94" height="75" rx="27" fill="var(--shell)" />
      <rect x="23" y="42" width="74" height="46" rx="19" fill="#122b30" />
      <path d="M26 43q7-10 21-9" stroke="#fff" opacity=".65" />
      ${i % 3 === 1 ? html`<path d="M37 64q5-10 10 0M73 64q5-10 10 0" stroke="#fff6d9" />` : html`<path d="M42 58v9m36-9v9" stroke="#fff6d9" stroke-width="7" />`}
      <path d="M54 72q6 7 12 0" stroke="#fff6d9" stroke-width="3" />
    </g>
  </svg>`;
}
const demos = [
  [
    "Pip",
    "Research",
    "Find the strongest ideas in these notes.",
    "I found three themes. Faster replies came up in 12 of the 15 interviews.",
  ],
  [
    "Kit",
    "Planning",
    "Turn Friday’s notes into a plan.",
    "I’ve grouped the work into three milestones. Shall we start with the launch checklist?",
  ],
  [
    "Bea",
    "Writing",
    "Draft an update for our team.",
    "Here’s a shorter draft with the launch date and next steps at the top.",
  ],
];
let demo = 1;
function landing() {
  const example = demos[demo];
  return html`<div class="site">
    <header>
      ${brand()}
      <nav><a href="#how">How it works</a><a href="#teams">For teams</a></nav>
      <div class="row">
        ${go("login", "Sign in", "quiet")}${go("register", "Get started  ↗", "primary")}
      </div>
    </header>
    <section class="hero">
      <article>
        <div class="eyebrow"><span class="dot"></span> Personal &amp; shared workspaces</div>
        <h1>An AI team<br /><em>of your own.</em></h1>
        <p>
          Give each bot a job, connect your favourite AI subscriptions and chat in one place. Work
          solo or bring your team along.
        </p>
        <div class="row">
          ${go("register", "Get started  →", "primary big")}<a href="#how">See how it works ↓</a>
        </div>
        <small>Invite only · Bring your own models</small>
      </article>
      <div class="scene" aria-label="Example bot conversations">
        <div class="spark">✳</div>
        <div class="spark second">✧</div>
        <div class="deck">
          ${demos.map(([name, job], i) => button("demo", html`${face(i)}<b>${name}</b><small>${job}</small>`, i, "card c" + i + (demo === i ? " picked" : "")))}
        </div>
        <div class="example" aria-live="polite">
          <div class="label">Example chat</div>
          <div class="bubble">${example[2]}</div>
          <div class="reply">
            ${face(demo)}
            <div>
              <b>${example[0]}</b>
              <p>${example[3]}</p>
            </div>
          </div>
        </div>
        <small>Choose a bot to see a different example</small>
      </div>
    </section>
    <section id="how">
      <div class="label">How it works</div>
      <h2>Start with what you already use.</h2>
      <div class="features">
        ${[
          [
            "01",
            "Connect your models",
            "Use your own Claude, ChatGPT or Gemini subscription on a linked computer, or choose a company-funded model.",
          ],
          [
            "02",
            "Give a bot a brief",
            "Start from scratch or bring instructions from another assistant. Review the brief before you share it.",
          ],
          [
            "03",
            "Choose where to work",
            "Use chat in your browser. Link a Mac, Windows or Linux computer when you want to run a local provider.",
          ],
        ].map(
          ([n, t, p]) =>
            html`<article>
              <span>${n}</span>
              <h3>${t}</h3>
              <p>${p}</p>
            </article>`,
        )}
      </div>
    </section>
    <section id="teams">
      <div>
        <div class="label">For teams</div>
        <h2>Share the bot.<br />Keep your chats private.</h2>
        <p>
          Invite colleagues, choose who can chat or manage each bot and set a monthly API budget.
          Link personal or shared company apps through Composio.
        </p>
        ${go("register", "Set up a team  →", "primary")}
      </div>
      <div class="mini">${face(0)}${face(2)}</div>
    </section>
    <footer>${brand()}<small>Private by invitation</small></footer>
  </div>`;
}
function signIn() {
  const join = page === "register";
  return html`<div class="centred">
    <section class="panel narrow">
      ${brand()}
      <h1>${join ? "Use your invitation" : "Welcome back"}</h1>
      <p>
        ${join ? "Sign up with the email address on your invitation." : "Sign in to your BotDeck workspace."}
      </p>
      <form id="identity">
        ${join && !invite ? html`<label>Invitation link or code<input name="invite" required autocomplete="off" placeholder="Paste your invitation" /></label>` : ""}
        ${
          data.google
            ? html`<button type="button" data-action="google">
                  <b class="google">G</b> Continue with Google
                </button>
                <div class="or">or</div>`
            : ""
        }
        <label
          >Email address<input
            type="email"
            autocomplete="username"
            name="email"
            required
            placeholder="you@example.com"
        /></label>
        <label
          >Password<input
            type="password"
            name="password"
            minlength="${join ? 15 : 1}"
            maxlength="256"
            required
            autocomplete="${join ? "new-password" : "current-password"}"
        /></label>
        ${join ? html`<small>Use at least 15 characters. A few unrelated words work well.</small>` : ""}
        <button class="primary">${join ? "Create account" : "Sign in"} →</button>
      </form>
      ${go(join ? "login" : "register", join ? "Already have an account? Sign in" : "Have an invitation? Create an account", "quiet full")}
    </section>
  </div>`;
}
function choose() {
  return html`<form id="create">
    <h1>Are you setting up for individual use or team/organisation use?</h1>
    <div class="choices">
      ${[
        ["personal", "Individual", "A private space for your own bots."],
        ["team", "Team or organisation", "Invite people and share selected bots."],
      ].map(([id, title, copy]) =>
        button(
          "kind",
          html`<strong>${title}</strong><small>${copy}</small>`,
          id,
          mode === id ? "selected" : "",
        ),
      )}
    </div>
    <label
      >${mode === "team" ? "Organisation name" : "Workspace name"}<input
        name="name"
        required
        maxlength="80"
        value="${mode === "personal" ? "My workspace" : ""}"
    /></label>
    <button class="primary">Create workspace →</button>
  </form>`;
}
function sources() {
  return html`<select name="source" aria-label="Model connection">
    ${opt("", "Choose a connection", source)}
    ${data.connections.configured ? opt("company", data.connections.model + " · Workspace API", source) : ""}
    ${data.devices.map((d) => opt(d.id, providerName(d.provider) + " · " + d.name + (d.online ? "" : " (offline)"), source))}
  </select>`;
}
function models() {
  return html`<p>
      Use a subscription on your computer, or use a workspace API key for chat without a computer.
    </p>
    <div class="choices">
      ${data.providers.map((p, i) => button("provider", html`${face(i)}<strong>${p.name}</strong>`, p.id, provider === p.id ? "selected" : ""))}
    </div>
    <small>You’ll sign in on your computer. Your subscription credentials stay there.</small>
    ${data.connections.configured || data.devices.length ? html`<label>Default for chat${sources()}</label>` : ""}
    ${
      admin()
        ? html`<details>
            <summary>${data.connections.configured ? "Manage" : "Add"} a workspace API key</summary>
            ${budget()}
          </details>`
        : ""
    }`;
}
function preferences() {
  return html`<form id="preferences">
    <label
      >How should your bots reply?<textarea
        name="preference"
        rows="4"
        maxlength="600"
        placeholder="Keep answers short. Use British English and include links to sources."
      >
${data.me.preference}</textarea>
    </label>
    <label
      >Appearance<select name="theme">
        ${["system", "light", "dark"].map((t) => opt(t, t === "system" ? "Match this device" : t[0].toUpperCase() + t.slice(1), data.me.theme))}
      </select></label
    >
    ${page === "setup" ? "" : html`<label>Default for chat${sources()}</label><button class="primary">Save preferences</button>`}
  </form>`;
}
function botForm() {
  const b = findBot(editId);
  return html`<form id="profile">
    ${
      b
        ? ""
        : html`<p>
              Import a BotDeck profile, an agent JSON file, or a Markdown or text brief. Only the
              fields below will be saved.
            </p>
            <label
              >Import instructions (optional)<input type="file" id="import" accept=".json,.md,.txt"
            /></label>`
    }
    <label
      >Name<input name="name" required maxlength="64" value="${b?.name}" placeholder="Pip"
    /></label>
    <label
      >Role<input name="title" maxlength="100" value="${b?.title}" placeholder="Research assistant"
    /></label>
    <label
      >Brief<textarea
        name="brief"
        rows="5"
        maxlength="6000"
        required
        placeholder="Describe what this bot should do. Leave out passwords and private data."
      >
${b?.brief}</textarea>
    </label>
    ${
      admin() && data.bots.length
        ? html`<label
            >Reports to<select name="parent">
              ${opt("", "No one", b?.parent)}${data.bots.filter((x) => x.id !== editId).map((x) => opt(x.id, x.name, b?.parent))}
            </select></label
          >`
        : ""
    }
    <button class="primary">${b ? "Save changes" : "Add bot"}</button>
  </form>`;
}
function computer() {
  const p = data.providers.find((p) => p.id === provider);
  const directory = os === "Windows" ? 'Set-Location "$HOME\\Downloads"' : 'cd "$HOME/Downloads"';
  const commands = [directory, "node ./companion.mjs " + location.origin].join("\n");
  return html`<p>
      Use a subscription from your own computer. You’ll confirm each request in its terminal.
    </p>
    ${data.devices.map(
      (d) =>
        html`<div class="item">
          <div>
            <b>${d.name}</b
            ><small>${providerName(d.provider)} · ${d.online ? "Online" : "Offline"}</small>
          </div>
          ${button("unpair", "Unlink", d.id)}
        </div>`,
    )}
    <div class="choices">
      ${["Windows", "macOS", "Linux"].map((s) => button("os", s, s, os === s ? "selected" : ""))}
    </div>
    <label
      >Subscription<select id="provider">
        ${data.providers.map((x) => opt(x.id, x.name, p.id))}
      </select></label
    >
    <ol>
      <li>
        Install
        <a href="https://nodejs.org/en/download" target="_blank" rel="noreferrer">Node.js 26</a> and
        ${p.name} for ${os}. Open
        ${os === "Windows" ? "PowerShell" : os === "macOS" ? "Terminal in Applications → Utilities" : "a terminal (Ctrl + Alt + T)"}
        and sign in.<code>${p.login}</code>
      </li>
      <li>
        <a href="/companion.mjs" download>Download the BotDeck companion</a> to Downloads. Run these
        commands on that computer.<code>${commands}</code>
      </li>
      <li>
        ${pairing ? html`Enter this private code in the terminal before ${date(pairing.expires)}.<code>${pairing.code}</code>` : button("pair", "Get a link code")}
        Keep the companion running while you chat.
      </li>
    </ol>
    <div class="row">
      ${button("checkDevice", "Check connection")}${pairing ? button("pair", "New code", "", "quiet") : ""}
    </div>`;
}
const stages = ["Models", "Preferences", "Import", "Computer"];
function setup() {
  return html`<div class="row steps">
      ${stages.map((s, i) => html`<span class="${i <= step ? "done" : ""}">${s}</span>`)}
    </div>
    <small>${data.space.name} · Step ${step + 1} of 4</small>
    <h1>${["Connect your models", "Make it yours", "Bring your bots", "Link a computer"][step]}</h1>
    ${[models, preferences, () => (admin() ? html`${data.bots.map((b) => html`<div class="item">✓ ${b.name} added</div>`)}${botForm()}` : html`<p>Your admin can share bot profiles with you. Your chats stay private. You can also create a personal workspace for your own bots.</p>`), computer][step]()}
    <div class="bottom">
      ${step ? button("prev", "Back", "", "quiet") : ""}${button("skip", "Skip setup", "", "quiet")}${button("next", step === 3 ? "Open chat →" : step === 2 ? "Continue without importing →" : "Continue →", "", "primary")}
    </div>`;
}

const labels = {
  gmail: "Gmail",
  outlook: "Microsoft Outlook",
  microsoft_teams: "Microsoft Teams",
  share_point: "SharePoint",
  hubspot: "HubSpot",
};
function connectors() {
  return html`<h1>Connectors</h1>
    <p>
      Composio handles sign-in. You decide when to fetch up to five items and whether to bring them
      into a chat.
    </p>
    ${["personal", ...(team() ? ["company"] : [])].map(
      (scope) =>
        html`<section class="box">
          <h2>${scope === "company" ? "Company apps" : "My apps"}</h2>
          <p>
            ${scope === "company" ? "Everyone in this organisation can read these results. Only connect accounts approved for the whole team." : "Only you can use these connections."}
          </p>
          ${data.connections.connectors
            .filter((x) => x.scope === scope)
            .map((c) => {
              const id = scope + "/" + c.provider;
              const manage = admin() || scope === "personal";
              return html`<div class="item">
                  <div>
                    <strong>${labels[c.provider]}</strong
                    ><small>${c.available ? c.status : "Not configured"}</small>
                  </div>
                  <div class="row">
                    ${c.status === "active" ? button("read", "View recent", id) : ""}
                    ${c.available && manage ? (c.status === "disconnected" ? button("connect", "Connect", id) : html`${c.status === "pending" ? button("refresh", "Check", id) : ""}${button("disconnect", "Disconnect", id, "quiet")}`) : ""}
                  </div>
                </div>
                ${
                  result?.id === id
                    ? html`<div class="inset">
                        <ul>
                          ${result.items.map((item) => html`<li>${item}</li>`)}
                        </ul>
                        ${result.items.length ? button("attach", "Add to new chat") : "Nothing found"}
                      </div>`
                    : ""
                }`;
            })}
        </section>`,
    )}`;
}
function budget() {
  const c = data.connections;
  return html`<div class="box">
    <h2>Workspace API</h2>
    <p>${c.model} · ${c.month} UTC</p>
    <strong>$${c.spentUsd.toFixed(4)} of $${c.budgetUsd.toFixed(2)}</strong>
    <progress value="${c.spentUsd}" max="${c.budgetUsd || 1}"></progress>
    <small
      >${c.requests} requests · ${c.inputTokens} input tokens · ${c.outputTokens} output tokens ·
      $${c.heldUsd.toFixed(4)} reserved</small
    >
    <p>
      New messages stop when the remaining budget cannot cover the maximum cost. This limit only
      covers the workspace key. Your own subscriptions are separate.
    </p>
    ${
      c.available
        ? html`<form id="billing">
            <label
              >${c.configured ? "Replace OpenAI API key (optional)" : "OpenAI API key"}<input
                type="password"
                autocomplete="off"
                name="key"
                ${c.configured ? "" : "required"}
            /></label>
            <label
              >Monthly limit in US dollars<input
                type="number"
                min="0"
                max="1000000"
                step=".01"
                name="budgetUsd"
                required
                value="${c.budgetUsd}"
            /></label>
            <button class="primary">Save limit and key</button
            >${c.configured ? button("removeKey", "Remove key", "", "danger") : ""}
          </form>`
        : "Key storage has not been configured on this server."
    }
  </div>`;
}
function organisation() {
  const members = data.members;
  return html`<h1>${team() ? "Organisation" : "Usage"}</h1>
    <div class="stats">
      ${[
        [members.length, "Members"],
        [members.filter((m) => Date.now() - m.seen < 7 * 86400000).length, "Active in 7 days"],
        [members.reduce((n, m) => n + m.replies, 0), "Replies in 30 days"],
      ].map(([v, k]) => html`<div><strong>${v}</strong><small>${k}</small></div>`)}
    </div>
    ${
      team()
        ? html`<section class="box">
            <h2>People</h2>
            <p>
              Admins can manage all bots, invitations, shared apps and the API budget. Chats remain
              private.
            </p>
            ${members.map(
              (m) =>
                html`<div class="item">
                  <div>
                    <strong>${m.email}</strong
                    ><small>${m.role} · ${m.replies} replies · Last seen ${date(m.seen)}</small>
                  </div>
                  ${
                    m.id !== data.user.id && m.role !== "owner"
                      ? html`<div class="row">
                          ${data.me.role === "owner" ? button(m.role === "admin" ? "demote" : "promote", m.role === "admin" ? "Make member" : "Make admin", m.id) : ""}
                          ${data.me.role === "owner" || m.role === "member" ? button("remove", "Remove", m.id, "danger") : ""}
                        </div>`
                      : ""
                  }
                </div>`,
            )}
            <form id="invite">
              <label
                >Invite a colleague<input
                  type="email"
                  name="email"
                  required
                  placeholder="colleague@example.com" /></label
              ><button class="primary">Create private invitation</button>
            </form>
            ${
              link
                ? html`<div class="inset">
                    <p>
                      Send this one-use link privately to the named person. It expires in seven
                      days.
                    </p>
                    <input
                      aria-label="Invitation"
                      readonly
                      value="${link}"
                    />${button("copy", "Copy link")}
                  </div>`
                : ""
            }
            ${data.invites.map(
              (x) =>
                html`<div class="item">
                  <div>${x.email}<small>Expires ${date(x.expires)}</small></div>
                  ${button("cancel", "Revoke", x.id)}
                </div>`,
            )}
          </section>`
        : ""
    }
    ${budget()}
    <section class="box">
      <h2>Recent activity</h2>
      <p>The latest 100 events. Message contents stay private.</p>
      ${data.activity.map(
        (a) =>
          html`<div class="item">
            <div>${a.event}<small>${a.email}</small></div>
            <small>${date(a.time)}</small>
          </div>`,
      )}
    </section>`;
}
function chart() {
  function branch(parent) {
    return data.bots
      .filter((b) => b.parent === parent)
      .map(
        (b) =>
          html`<div class="branch">
            <div class="item">
              <div class="row">
                ${face(data.bots.indexOf(b))}
                <div><strong>${b.name}</strong><small>${b.title}</small></div>
              </div>
              <div class="row">
                ${button("bot", "Chat", b.id)}${admin() || b.level === "manage" ? button("edit", "Manage", b.id) : button("edit", "View brief", b.id)}
              </div>
            </div>
            ${branch(b.id)}
          </div>`,
      );
  }
  return html`<h1>Bot chart</h1>
    <p>
      ${admin() ? "Group bots by who they report to. Open Manage to edit a profile or share it." : "Here are the profiles shared with you. Only you can see your chats."}
    </p>
    ${admin() ? button("edit", "+ New or imported bot", "", "primary") : ""}
    <section class="box">${data.bots.length ? branch(null) : "No bots here yet."}</section>`;
}
function profile() {
  const b = findBot(editId);
  return html`${go("bots", "← Bot chart", "quiet")}
    <h1>${b ? b.name : "New bot"}</h1>
    ${admin() || b?.level === "manage" ? botForm() : html`<p class="prose">${b?.brief}</p>`}
    ${
      b && admin() && team()
        ? html`<section class="box">
            <h2>Who has access?</h2>
            <p>
              Managers can change the brief for everyone. A branch includes current sub-bots. Future
              additions need their own grant.
            </p>
            ${data.members
              .filter((m) => m.role === "member")
              .map(
                (m) =>
                  html`<form class="grant">
                    <input type="hidden" name="user" value="${m.id}" /><strong>${m.email}</strong>
                    <div class="row">
                      <select name="level" aria-label="Access">
                        ${["none", "chat", "manage"].map((l) => opt(l, { none: "No access", chat: "Chat", manage: "Manage" }[l], data.grants.find((g) => g.profile === editId && g.user === m.id)?.level || "none"))}
                      </select>
                      <label class="row"><input type="checkbox" name="branch" />Whole branch</label
                      ><button>Apply</button>
                    </div>
                  </form>`,
              )}
            ${go("organisation", "Manage people", "quiet")}
          </section>`
        : ""
    }
    ${b ? button("export", "Export profile") : ""}${b && admin() ? button("deleteBot", "Delete bot", b.id, "danger") : ""}`;
}
function settings() {
  return html`<h1>Preferences</h1>
    ${preferences()}
    <div class="box">
      <h2>Account</h2>
      <p>${data.user.email}</p>
      ${
        data.method === "password"
          ? html`<details>
              <summary>Change password</summary>
              <form id="password">
                <label
                  >Current password<input
                    type="password"
                    name="currentPassword"
                    autocomplete="current-password"
                    required
                /></label>
                <label
                  >New password, at least 15 characters<input
                    type="password"
                    name="password"
                    minlength="15"
                    maxlength="256"
                    autocomplete="new-password"
                    required /></label
                ><button>Change password</button>
              </form>
            </details>`
          : "Signed in with Google"
      }
      <div class="row">
        ${go("setup", "Run setup again")}${go("create", "New workspace")}${button("logout", "Sign out")}
      </div>
    </div>`;
}
function conversation() {
  const b = findBot(bot);
  return html`<div class="conversation">
    <div class="bar">
      <b>${b?.name || "General chat"}</b
      >${chat ? button("deleteChat", "Delete chat", chat, "quiet") : button("new", "New chat", "", "quiet")}
    </div>
    <div class="messages">
      ${
        turns.length || pending
          ? html`${turns.map(
              (t) =>
                html`<div class="bubble prose">${t.question}</div>
                  <div class="answer prose">${t.reply}</div>`,
            )}${
              pending
                ? html`<div class="bubble prose">${pending}</div>
                    <p role="status">
                      ${source === "company" ? "Working on a reply…" : "Confirm the request on your computer…"}
                    </p>`
                : ""
            }`
          : html`<div class="empty">
              ${b ? face(data.bots.indexOf(b)) : html`<img src="/icon.svg" alt="" width="52" height="52" />`}
              <h1>${b ? "Chat with " + b.name : "What’s on your mind?"}</h1>
              <p>${b?.title || "Only you can see this conversation."}</p>
              ${b ? button("edit", "Review brief", b.id, "quiet") : data.bots.slice(0, 5).map((x) => button("bot", x.name, x.id))}
            </div>`
      }
    </div>
    <form id="message">
      <textarea
        required
        aria-label="Message"
        name="text"
        rows="3"
        maxlength="8000"
        placeholder="Message ${b?.name || "BotDeck"}…"
      >
${draft}</textarea>
      <div class="row">
        ${sources()}<button class="primary" ${pending ? "disabled" : ""}>Send ↑</button>
      </div>
    </form>
    ${!source ? html`<div class="hint">${go("computer", "Link a computer", "quiet")}${admin() ? go("organisation", "Set up an API key", "quiet") : ""}</div>` : ""}
  </div>`;
}
function shell() {
  const views = {
    chat: conversation,
    bots: chart,
    edit: profile,
    settings,
    computer: () =>
      html`<h1>My computers</h1>
        ${computer()}`,
    connections: connectors,
    organisation,
  };
  return html`<div class="shell">
    <aside>
      ${brand()}<select id="workspace" aria-label="Workspace">
        ${data.spaces.map((w) => opt(w.id, w.name, data.space.id))}
      </select>
      ${button("new", "+ New chat", "", "primary")}
      <nav>
        ${[["bots", "Bot chart"], ["connections", "Connectors"], ["computer", "Computers"], ...(admin() ? [["organisation", team() ? "Organisation" : "Usage & budget"]] : []), ["settings", "Preferences"]].map(([id, t]) => go(id, t, page === id ? "active" : "quiet"))}
      </nav>
      <div class="recent">
        <small>Recent chats</small
        >${data.chats.map((c) => button("chat", c.title, c.id, chat === c.id ? "active" : "quiet"))}
      </div>
      ${button("logout", "Sign out", "", "quiet")}
    </aside>
    <div class="mobilebar">
      ${button("menu", "☰ Menu", "", "quiet")}${brand()}${button("new", "+ Chat", "", "quiet")}
    </div>
    <section class="${page === "chat" ? "mainchat" : "content"}">${views[page]()}</section>
  </div>`;
}
function render() {
  let view;
  if (!data.user) view = page === "landing" ? landing() : signIn();
  else if (["create", "setup", "accept"].includes(page))
    view = html`<div class="centred">
      <section class="panel">
        <div class="bar">${brand()}${button("logout", "Sign out", "", "quiet")}</div>
        ${
          page === "create"
            ? choose()
            : page === "setup"
              ? setup()
              : html`<h1>Join this workspace?</h1>
                  <p>
                    You’re signed in as ${data.user.email}. Your other workspaces will stay
                    separate.
                  </p>
                  ${button("accept", "Accept invitation", "", "primary")}${button("dismiss", "Dismiss")}`
        }
        ${page === "create" && data.space ? go("chat", "Cancel", "quiet") : ""}
      </section>
    </div>`;
  else view = shell();
  root.innerHTML = escape(view);
  const heading = root.querySelector("h1,h2");
  if (heading) heading.tabIndex = -1;
  const messages = root.querySelector(".messages");
  if (messages) messages.scrollTop = messages.scrollHeight;
}

function extract(value) {
  return invite || value?.trim().split("#invite=").at(-1) || undefined;
}
async function guarded(task) {
  if (working) return;
  working = true;
  notice.hidden = true;
  try {
    await task();
  } catch (e) {
    show(e.message);
  } finally {
    working = false;
  }
}
async function submitted(form) {
  const fields = Object.fromEntries(new FormData(form));
  switch (form.id) {
    case "identity": {
      await auth(page === "login" ? "login" : "register", {
        ...fields,
        invite: extract(fields.invite),
      });
      if (page === "register") invite = "";
      await load();
      navigate(start());
      return;
    }
    case "create":
      await api("create", { ...fields, kind: mode });
      await load();
      navigate("setup");
      return;
    case "message": {
      if (!fields.source) throw new Error("Link a computer or choose a workspace API key first.");
      source = fields.source;
      pending = fields.text;
      draft = "";
      render();
      try {
        const response = await api("send", { text: fields.text, profile: bot, chat, source });
        chat = response.id;
        turns = (await api("history", { id: chat })).turns;
        await load();
      } catch (error) {
        draft = fields.text;
        throw error;
      } finally {
        pending = "";
        render();
        root.querySelector("#message textarea")?.focus();
      }
      return;
    }
    case "profile": {
      const added = await api("saveBot", { id: editId, ...fields });
      await load();
      if (page === "setup") {
        step++;
        render();
      } else {
        editId = added.id;
        render();
        show("Profile saved.");
      }
      return;
    }
    case "billing":
      await api("configure", {
        budgetUsd: Number(fields.budgetUsd),
        key: fields.key.trim() || undefined,
      });
      break;
    case "preferences":
      source = fields.source;
      await api("settings", fields);
      break;
    case "invite":
      link = location.origin + "/#invite=" + (await api("invite", fields)).invite;
      break;
    case "password":
      await auth("password", fields);
      break;
    default:
      if (form.classList.contains("grant"))
        await api("grant", { ...fields, id: editId, branch: !!fields.branch });
  }
  await load();
  render();
  show("Saved.");
}
async function clicked(action, id) {
  switch (action) {
    case "demo":
      demo = Number(id);
      break;
    case "go":
      if (data.space) {
        await load();
        if (!data.space || (id === "organisation" && !admin())) {
          navigate(start());
          return;
        }
      }
      editId = "";
      navigate(id);
      return;
    case "home":
      navigate(start());
      return;
    case "retry":
      await load();
      navigate(start());
      return;
    case "menu":
      root.querySelector("aside").classList.toggle("open");
      return;
    case "kind":
      mode = id;
      break;
    case "prev":
      step--;
      break;
    case "provider":
      provider = id;
      break;
    case "os":
      os = id;
      break;
    case "pair":
      pairing = await api("pair", { provider });
      break;
    case "checkDevice": {
      await load();
      const d = data.devices.findLast((d) => d.provider === provider && d.online);
      if (d) {
        source = d.id;
        pairing = null;
        await api("settings", { source });
        show("Connected to " + d.name);
      } else show("No connection yet. Keep the companion open and check the code.");
      break;
    }
    case "next":
    case "skip": {
      const finish = action === "skip" || step === 3;
      const prefs = document.querySelector("#preferences");
      await api("settings", {
        ...(prefs ? Object.fromEntries(new FormData(prefs)) : {}),
        finish,
        source,
      });
      await load();
      if (finish) {
        navigate("chat");
        return;
      }
      step++;
      break;
    }
    case "google": {
      const code = extract(document.querySelector("#identity [name=invite]")?.value);
      if (page === "register" && !code) throw new Error("Paste your invitation first.");
      if (code && page === "login") sessionStorage.setItem("accept", code);
      location.assign((await auth("google", { invite: code })).url);
      return;
    }
    case "logout":
      await auth("logout");
      sessionStorage.removeItem("accept");
      location.replace("/");
      return;
    case "accept":
      await auth("accept", { invite });
      invite = "";
      await load();
      navigate(start());
      return;
    case "dismiss":
      invite = "";
      navigate(start());
      return;
    case "copy":
      await navigator.clipboard.writeText(link);
      show("Invitation copied.");
      return;
    case "cancel":
      await api("cancel", { id });
      link = "";
      await load();
      break;
    case "unpair":
      if (!confirm("Unlink this computer from your account?")) return;
      await api("unpair", { id });
      if (source === id) {
        source = "";
        await api("settings", { source });
      }
      await load();
      break;
    case "removeKey":
      if (!confirm("Stop workspace API access for everyone?")) return;
      await api("configure", { remove: true });
      if (source === "company") {
        source = "";
        await api("settings", { source });
      }
      await load();
      break;
    case "promote":
    case "demote":
    case "remove":
      if (
        !confirm(
          action === "remove"
            ? "Remove this person from the workspace?"
            : action === "promote"
              ? "Grant access to all bot profiles, connectors and billing?"
              : "Remove administrator access?",
        )
      )
        return;
      await api("member", {
        id,
        role: { promote: "admin", demote: "member", remove: "remove" }[action],
      });
      await load();
      break;
    case "export": {
      const { name, title, brief } = findBot(editId);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify({ name, title, brief }, null, 2)], { type: "application/json" }),
      );
      a.download = "bot-profile.json";
      a.click();
      URL.revokeObjectURL(a.href);
      return;
    }
    case "edit":
      editId = id;
      navigate("edit");
      return;
    case "deleteBot":
      if (!confirm("Delete this profile? Its chats will no longer be available.")) return;
      await api("deleteBot", { id });
      await load();
      navigate("bots");
      return;
    case "chat": {
      const history = await api("history", { id });
      chat = id;
      turns = history.turns;
      bot = data.chats.find((c) => c.id === id).profile;
      draft = "";
      navigate("chat");
      return;
    }
    case "deleteChat":
      if (!confirm("Delete this chat permanently?")) return;
      await api("deleteChat", { id });
      await load();
      chat = bot = draft = "";
      turns = [];
      navigate("chat");
      return;
    case "new":
    case "bot":
    case "attach": {
      bot = id;
      chat = "";
      turns = [];
      draft = action === "attach" ? result.items.join("\n") : "";
      navigate("chat");
      root.querySelector("#message textarea")?.focus();
      return;
    }
    case "connect":
    case "refresh":
    case "disconnect":
    case "read": {
      if (action === "disconnect" && !confirm("Disconnect this account and request revocation?"))
        return;
      const [scope, provider] = id.split("/");
      const value = await api(action, { scope, provider });
      if (action === "connect") {
        location.assign(value.url);
        return;
      }
      result = action === "read" ? { id, items: value.items } : null;
      await load();
      break;
    }
  }
  render();
}
root.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-action]");
  if (btn) guarded(() => clicked(btn.dataset.action, btn.dataset.id || ""));
});
root.addEventListener("submit", (event) => {
  event.preventDefault();
  guarded(() => submitted(event.target));
});
root.addEventListener("keydown", (event) => {
  if (
    event.target.matches("#message textarea") &&
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing
  ) {
    event.preventDefault();
    event.target.form.requestSubmit();
  }
  if (event.key === "Escape") root.querySelector("aside")?.classList.remove("open");
});
root.addEventListener("input", (event) => {
  if (event.target.matches("#message textarea")) draft = event.target.value;
});
root.addEventListener("change", (event) =>
  guarded(async () => {
    const el = event.target;
    if (el.name === "source") source = el.value;
    if (el.id === "workspace") {
      await api("switch", { workspaceId: el.value });
      await load();
      navigate(start());
    }
    if (el.id === "provider") {
      provider = el.value;
      pairing = null;
      render();
    }
    if (el.id === "import" && el.files[0]) {
      const file = el.files[0];
      if (file.size > 128000) throw new Error("Choose a file smaller than 128 KB.");
      const text = await file.text();
      const obj = file.name.endsWith(".json") ? JSON.parse(text) : { brief: text };
      const brief = obj.brief || obj.instructions || obj.systemPrompt;
      if (typeof brief !== "string" || !brief.trim())
        throw new Error("Choose a file with a brief or instructions.");
      const form = el.form.elements;
      form.namedItem("name").value = obj.name || file.name.replace(/\.[^.]+$/, "");
      form.namedItem("title").value = obj.title || "";
      form.namedItem("brief").value = brief;
      show("Review the imported instructions before saving.");
    }
  }),
);
try {
  await load();
  const saved = sessionStorage.getItem("accept");
  sessionStorage.removeItem("accept");
  if (saved && data.user) invite = saved;
  navigate(start());
  if (params.has("error")) show("Google sign-in failed. Check your invitation and sign-in method.");
  if (params.has("connections") && data.space) {
    navigate("connections");
    for (const c of data.connections.connectors.filter(
      (c) => c.status === "pending" && (c.scope === "personal" || admin()),
    )) {
      try {
        await api("refresh", { provider: c.provider, scope: c.scope });
      } catch (error) {
        show(error.message);
      }
    }
    await load();
    render();
  }
} catch (error) {
  if (!page)
    root.innerHTML = escape(
      html`<div class="centred">
        <section class="panel narrow">
          ${brand()}
          <h1>Connection interrupted</h1>
          <p>Check your connection and try opening the workspace again.</p>
          ${button("retry", "Try again", "", "primary")}
        </section>
      </div>`,
    );
  show(error.message);
}
