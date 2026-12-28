const root = document.querySelector("#app");
const notice = document.querySelector("#notice");
const params = new URLSearchParams(location.search);
let invite = new URLSearchParams(location.hash.slice(1)).get("invite") || "";
if (invite || params.size) history.replaceState(null, "", location.pathname);
let page = invite ? "register" : "landing",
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
const button = (action, label, id = "", style = "") =>
  html`<button type="button" data-action="${action}" data-id="${id}" class="${style}">
    ${label}
  </button>`;
const go = (dest, label, style = "") => button("go", label, dest, style);
const brand = () =>
  html`<button type="button" data-action="home" class="brand">
    <img src="/icon.svg" alt="" width="36" height="36" />BotDeck
  </button>`;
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
    if (res.status === 401 && data?.user) location.replace("/account");
    throw new Error(json.error || "Please try again.");
  }
  return json;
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

function render() {
  root.innerHTML = escape(page === "landing" ? landing() : signIn());
}
async function run(fn) {
  if (working) return;
  working = true;
  notice.hidden = true;
  try {
    await fn();
  } catch (error) {
    show(error.message);
  } finally {
    working = false;
  }
}
function submittedCode() {
  return (
    invite ||
    document.querySelector("#identity [name=invite]")?.value.trim().split("#invite=").at(-1) ||
    undefined
  );
}
root.addEventListener("submit", (event) => {
  if (event.target.id !== "identity") return;
  event.preventDefault();
  run(async () => {
    const fields = Object.fromEntries(new FormData(event.target));
    await request("/api/auth/" + (page === "login" ? "login" : "register"), {
      ...fields,
      invite: submittedCode(),
    });
    if (page === "register") invite = "";
    await open(true);
  });
});
root.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-action]");
  if (!btn) return;
  run(async () => {
    const { action, id } = btn.dataset;
    if (action === "google") {
      const code = submittedCode();
      if (page === "register" && !code) throw new Error("Paste your invitation first.");
      if (code && page === "login") sessionStorage.setItem("accept", code);
      location.assign((await request("/api/auth/google", { invite: code })).url);
      return;
    }
    if (action === "retry") return open(false);
    if (action === "demo") demo = Number(id);
    else {
      page = action === "home" ? "landing" : id;
      window.scrollTo(0, 0);
    }
    render();
  });
});
let data;
async function open(fromLogin) {
  data = await request("/api/state");
  if (!data.user) {
    render();
    return;
  }
  if (
    (fromLogin || location.pathname === "/") &&
    data.computerOwner &&
    !invite &&
    !params.has("connections")
  ) {
    location.replace("/bots");
    return;
  }
  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = "/team-assets/team.css";
  const styled = new Promise((resolve, reject) => {
    style.onload = resolve;
    style.onerror = () => reject(new Error("Unable to load BotDeck styles."));
  });
  const previous = document.querySelector('link[href="/style.css"]');
  document.head.append(style);
  const [team] = await Promise.all([import("/team-assets/team.js"), styled]);
  previous?.remove();
  notice.hidden = true;
  await team.mount(root, {
    initial: data,
    invite,
    request,
    connections: params.has("connections"),
  });
}
try {
  invite ||= sessionStorage.getItem("accept") || "";
  sessionStorage.removeItem("accept");
  await open(false);
  if (params.has("error")) show("Google sign-in failed. Check your invitation and sign-in method.");
} catch (error) {
  root.innerHTML = escape(
    html`<div class="centred">
      <section class="panel narrow">
        ${brand()}
        <h1>Connection interrupted</h1>
        ${button("retry", "Try again", "", "primary")}
      </section>
    </div>`,
  );
  show(error.message);
}
