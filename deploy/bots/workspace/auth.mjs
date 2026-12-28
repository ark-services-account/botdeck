import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";

const week = 7 * 24 * 3600;
const oauthLifetime = 600;
const derive = NodeUtil.promisify(NodeCrypto.scrypt);
const token = () => NodeCrypto.randomBytes(32).toString("base64url");
const digest = (value) => NodeCrypto.createHash("sha256").update(value).digest("base64url");
const invalidInvite = "This invitation is invalid, has expired or is for another email address.";
const refused = "Check your email address and password and try again.";
const busy = "Too many sign-in attempts. Wait a few minutes and try again.";

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function normalise(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/u.test(email)) {
    fail("Enter a valid email address.");
  }
  return email;
}

function inviteHash(value) {
  if (typeof value !== "string" || !/^[\w-]{43}$/.test(value)) fail(invalidInvite);
  return digest(value);
}

function readCookie(req, name) {
  const part = (req.headers.cookie ?? "")
    .split(/;\s*/)
    .find((entry) => entry.startsWith(name + "="));
  const value = part?.slice(name.length + 1);
  return value && /^[\w-]{43}$/.test(value) ? value : "";
}

function checkPassword(password) {
  if (
    typeof password !== "string" ||
    [...password].length < 15 ||
    [...password].length > 256 ||
    !password.trim()
  ) {
    fail("Use a password of 15 to 256 characters.");
  }
}

async function googleJson(url, options) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (!response.ok) fail("Google sign-in failed.", 401);
  return response.json();
}

async function identity(code, verifier, params) {
  const { id_token } = await googleJson("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      ...params,
      code,
      code_verifier: verifier,
      grant_type: "authorization_code",
    }),
  });
  const [header, payload, signature, ...extra] = id_token.split(".");
  const { alg, kid } = JSON.parse(Buffer.from(header, "base64url"));
  if (extra.length || alg !== "RS256" || !kid) fail("Invalid Google response.", 401);
  const { keys } = await googleJson("https://www.googleapis.com/oauth2/v3/certs");
  const key = keys.find(
    (candidate) => candidate.kid === kid && candidate.kty === "RSA" && candidate.alg === alg,
  );
  if (
    !key ||
    !NodeCrypto.verify(
      "RSA-SHA256",
      Buffer.from(header + "." + payload),
      NodeCrypto.createPublicKey({ key, format: "jwk" }),
      Buffer.from(signature, "base64url"),
    )
  ) {
    fail("Invalid Google signature.", 401);
  }
  const claims = JSON.parse(Buffer.from(payload, "base64url"));
  const now = Math.floor(Date.now() / 1000);
  if (
    !["accounts.google.com", "https://accounts.google.com"].includes(claims.iss) ||
    claims.aud !== params.client_id ||
    (claims.azp !== undefined && claims.azp !== params.client_id) ||
    claims.nonce !== digest("nonce:" + verifier) ||
    !Number.isInteger(claims.exp) ||
    claims.exp <= now ||
    !Number.isInteger(claims.iat) ||
    claims.iat > now + 60 ||
    claims.email_verified !== true ||
    typeof claims.sub !== "string" ||
    !claims.sub ||
    claims.sub.length > 255
  )
    fail("Invalid Google account.", 401);
  return { email: normalise(claims.email), sub: claims.sub };
}

export function makeAuth(db, { origin, env, onJoin }) {
  const site = new URL(origin);
  const secure = site.protocol === "https:";
  if (
    !secure &&
    !(site.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(site.hostname))
  ) {
    throw new Error("Workspace sign-in requires an HTTPS origin or local development on loopback.");
  }
  const session = secure ? "__Host-botdeck-workspace" : "botdeck-workspace-local";
  const flow = session + "-oauth";
  const cookie = (name, value, age) =>
    `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
  const client_id = env.GOOGLE_CLIENT_ID?.trim();
  const client_secret = env.GOOGLE_CLIENT_SECRET?.trim();
  const google = Boolean(client_id && client_secret);
  const redirect_uri = site.origin + "/api/auth/callback";
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, google_sub TEXT UNIQUE,
      salt TEXT, password_hash BLOB,
      CHECK ((google_sub IS NULL AND salt IS NOT NULL AND password_hash IS NOT NULL) OR
             (google_sub IS NOT NULL AND salt IS NULL AND password_hash IS NULL))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS auth_sessions (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS auth_sessions_by_user ON auth_sessions (user_id);
    CREATE TABLE IF NOT EXISTS auth_invites (
      id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, email TEXT NOT NULL,
      workspace TEXT, expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS auth_flows (
      binding TEXT PRIMARY KEY, invitation TEXT, expires INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS auth_attempts (
      lane TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL
    ) STRICT;
  `);

  function atomic(fn) {
    db.exec("SAVEPOINT sign_in");
    try {
      const result = fn();
      db.exec("RELEASE sign_in");
      return result;
    } catch (error) {
      db.exec("ROLLBACK TO sign_in; RELEASE sign_in");
      throw error;
    }
  }

  function invite(value, workspaceId) {
    const email = normalise(value);
    const raw = token();
    atomic(() => {
      db.prepare("DELETE FROM auth_invites WHERE (email=? AND workspace IS ?) OR expires<=?").run(
        email,
        workspaceId,
        Date.now(),
      );
      db.prepare("INSERT INTO auth_invites VALUES (?,?,?,?,?)").run(
        NodeCrypto.randomUUID(),
        digest(raw),
        email,
        workspaceId,
        Date.now() + week * 1000,
      );
    });
    return raw;
  }

  function invites(workspaceId) {
    return db
      .prepare(
        "SELECT id,email,expires FROM auth_invites WHERE workspace IS ? AND expires>? ORDER BY expires DESC",
      )
      .all(workspaceId, Date.now());
  }

  function cancel(workspaceId, id) {
    if (typeof id !== "string") fail(invalidInvite);
    if (
      !db.prepare("DELETE FROM auth_invites WHERE workspace IS ? AND id=?").run(workspaceId, id)
        .changes
    )
      fail(invalidInvite);
  }

  function consume(account, hash, existing) {
    const row = db
      .prepare(
        "DELETE FROM auth_invites WHERE hash=? AND email=? AND expires>? RETURNING workspace",
      )
      .get(hash, account.email, Date.now());
    if (!row || (existing && row.workspace === null)) fail(invalidInvite);
    onJoin(account, row.workspace);
  }

  function user(req) {
    const raw = readCookie(req, session);
    if (!raw) return null;
    const row = db
      .prepare(`SELECT id,email FROM users JOIN auth_sessions ON users.id=auth_sessions.user_id
      WHERE auth_sessions.hash=? AND auth_sessions.expires>?`)
      .get(digest(raw), Date.now());
    return row ? { id: row.id, email: row.email } : null;
  }

  function method(id) {
    const account = db.prepare("SELECT google_sub FROM users WHERE id=?").get(id);
    return account ? (account.google_sub ? "google" : "password") : null;
  }

  function revoke(id) {
    db.prepare("DELETE FROM auth_sessions WHERE user_id=?").run(id);
  }

  function clear(req) {
    db.prepare("DELETE FROM auth_sessions WHERE hash=? OR expires<=?").run(
      digest(readCookie(req, session)),
      Date.now(),
    );
  }

  function issue(req, id) {
    clear(req);
    const raw = token();
    db.prepare("INSERT INTO auth_sessions VALUES (?,?,?)").run(
      digest(raw),
      id,
      Date.now() + week * 1000,
    );
    return cookie(session, raw, week);
  }

  function register(req, email, hash, { sub = null, salt = null, passwordHash = null }) {
    return atomic(() => {
      const id = NodeCrypto.randomUUID();
      const result = db
        .prepare(
          "INSERT INTO users (id,email,google_sub,salt,password_hash) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING",
        )
        .run(id, email, sub, salt, passwordHash);
      if (!result.changes)
        fail("Sign in with your existing account to accept this invitation.", 409);
      consume({ id, email }, hash, false);
      return issue(req, id);
    });
  }

  // The tunnel is a shared source address. Never trust a browser-supplied forwarding header.
  function limit(lane, max, seconds) {
    const now = Date.now();
    db.prepare("DELETE FROM auth_attempts WHERE expires<=?").run(now);
    const result = db
      .prepare(`INSERT INTO auth_attempts VALUES (?,1,?)
      ON CONFLICT(lane) DO UPDATE SET count=count+1 WHERE count<? RETURNING count`)
      .get(lane, now + seconds * 1000, max);
    if (!result) fail(busy, 429);
  }

  let workers = 0;
  async function hashPassword(password, salt) {
    if (workers >= 2) fail(busy, 429);
    workers++;
    try {
      return await derive(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 });
    } finally {
      workers--;
    }
  }

  async function passwordAction(req, path, body) {
    const changing = path === "/api/auth/password";
    const current = changing ? user(req) : null;
    if (changing && !current) fail("Please sign in again.", 401);
    const email = current?.email ?? normalise(body.email);
    limit("password", 90, 60);
    if (path === "/api/auth/register") {
      const hash = inviteHash(body.invite);
      if (
        !db
          .prepare("SELECT 1 FROM auth_invites WHERE hash=? AND email=? AND expires>?")
          .get(hash, email, Date.now())
      )
        fail(invalidInvite);
      checkPassword(body.password);
      const salt = token();
      return register(req, email, hash, {
        salt,
        passwordHash: await hashPassword(body.password, salt),
      });
    }
    const lane = digest(email);
    limit(lane, 8, 900);
    const password = changing ? body.currentPassword : body.password;
    if (typeof password !== "string" || password.length > 512) fail(refused, 401);
    const account = db.prepare("SELECT id,salt,password_hash FROM users WHERE email=?").get(email);
    const candidate = await hashPassword(password, account?.salt ?? token());
    if (!account?.password_hash || !NodeCrypto.timingSafeEqual(candidate, account.password_hash))
      fail(refused, 401);
    if (changing) checkPassword(body.password);
    const salt = changing ? token() : account.salt;
    const next = changing ? await hashPassword(body.password, salt) : null;
    return atomic(() => {
      // A parallel password change must also invalidate a password check already in flight.
      if (!db.prepare("SELECT 1 FROM users WHERE id=? AND salt=?").get(account.id, account.salt))
        fail(refused, 401);
      if (changing) {
        if (user(req)?.id !== account.id) fail("Please sign in again.", 401);
        db.prepare("UPDATE users SET salt=?,password_hash=? WHERE id=?").run(
          salt,
          next,
          account.id,
        );
        revoke(account.id);
      }
      db.prepare("DELETE FROM auth_attempts WHERE lane=?").run(lane);
      return issue(req, account.id);
    });
  }

  function beginGoogle(res, invitation) {
    if (!google) fail("Google sign-in is unavailable.", 503);
    limit("google", 90, 60);
    const hash = invitation ? inviteHash(invitation) : null;
    if (
      hash &&
      !db.prepare("SELECT 1 FROM auth_invites WHERE hash=? AND expires>?").get(hash, Date.now())
    )
      fail(invalidInvite);
    const state = token();
    const verifier = token();
    db.prepare("DELETE FROM auth_flows WHERE expires<=?").run(Date.now());
    db.prepare("INSERT INTO auth_flows VALUES (?,?,?)").run(
      digest(state + "." + verifier),
      hash,
      Date.now() + oauthLifetime * 1000,
    );
    res.setHeader("Set-Cookie", cookie(flow, verifier, oauthLifetime));
    const params = new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: "code",
      scope: "openid email",
      prompt: "select_account",
      state,
      nonce: digest("nonce:" + verifier),
      code_challenge: digest(verifier),
      code_challenge_method: "S256",
    });
    return { url: "https://accounts.google.com/o/oauth2/v2/auth?" + params };
  }

  async function finishGoogle(req) {
    const verifier = readCookie(req, flow);
    const query = new URL(req.url, site).searchParams;
    const state = query.get("state");
    const code = query.get("code");
    if (!google || !verifier || !state || !code || query.has("error")) fail(refused, 401);
    const pending = db
      .prepare("DELETE FROM auth_flows WHERE binding=? AND expires>? RETURNING invitation")
      .get(digest(state + "." + verifier), Date.now());
    if (!pending) fail(refused, 401);
    const { sub, email } = await identity(code, verifier, {
      client_id,
      client_secret,
      redirect_uri,
    });
    const account = db.prepare("SELECT id,email FROM users WHERE google_sub=?").get(sub);
    if (account) {
      if (account.email !== email) fail(refused, 401);
      return atomic(() => issue(req, account.id));
    }
    if (!pending.invitation) fail(invalidInvite);
    return register(req, email, pending.invitation, { sub });
  }

  async function handle(req, res, path, body = {}) {
    if (!path.startsWith("/api/auth/")) return false;
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "GET" && path === "/api/auth/callback") {
      const cookies = [cookie(flow, "", 0)];
      let location = "/";
      try {
        cookies.push(await finishGoogle(req));
      } catch {
        location = "/?error=google";
      }
      res.writeHead(303, {
        Location: location,
        "Set-Cookie": cookies,
        "Referrer-Policy": "no-referrer",
      });
      res.end();
      return true;
    }
    if (req.method !== "POST") return false;
    let result = { ok: true };
    try {
      if (req.headers.origin !== site.origin) fail("Invalid request origin.", 403);
      if (!body || typeof body !== "object" || Array.isArray(body)) fail("Invalid request.");
      switch (path) {
        case "/api/auth/login":
        case "/api/auth/register":
        case "/api/auth/password":
          res.setHeader("Set-Cookie", await passwordAction(req, path, body));
          break;
        case "/api/auth/accept": {
          const account = user(req);
          if (!account) fail("Please sign in again.", 401);
          atomic(() => consume(account, inviteHash(body.invite), true));
          break;
        }
        case "/api/auth/logout":
          clear(req);
          res.setHeader("Set-Cookie", [cookie(session, "", 0), cookie(flow, "", 0)]);
          break;
        case "/api/auth/google":
          result = beginGoogle(res, body.invite);
          break;
        default:
          return false;
      }
    } catch (error) {
      if (!error.status) throw error;
      res.statusCode = error.status;
      result = { error: error.message };
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(result));
    return true;
  }

  return { handle, user, invite, invites, cancel, revoke, google, method };
}
