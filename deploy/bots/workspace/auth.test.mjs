import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";
import * as NodeTest from "node:test";

import { makeAuth } from "./auth.mjs";

const email = "invitee@example.test";
const password = "a long test-only passphrase";
const origin = "https://example.test";
const env = { GOOGLE_CLIENT_ID: "example-test", GOOGLE_CLIENT_SECRET: "example-secret" };

function fixture(t) {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  t.after(() => db.close());
  const joins = [];
  function onJoin(account, workspace) {
    if (workspace === "unavailable")
      throw Object.assign(new Error("Team unavailable."), { status: 409 });
    joins.push({ account, workspace });
  }
  const auth = makeAuth(db, { origin, env, onJoin });
  async function request(action, body, cookie = "", headers = {}) {
    const url = "/api/auth/" + action;
    const req = { method: body ? "POST" : "GET", url, headers: { origin, cookie, ...headers } };
    const response = {
      headers: {},
      statusCode: 200,
      setHeader(name, value) {
        this.headers[name] = value;
      },
      writeHead(status, values) {
        this.statusCode = status;
        Object.assign(this.headers, values);
      },
      end(value) {
        if (value) this.body = JSON.parse(value);
      },
    };
    NodeAssert.equal(await auth.handle(req, response, url.split("?")[0], body), true);
    const cookies = [response.headers["Set-Cookie"]].flat();
    return {
      status: response.statusCode,
      body: response.body,
      headers: response.headers,
      cookie: cookies.at(-1)?.split(";")[0],
    };
  }
  const user = (cookie) => auth.user({ headers: { cookie } });
  return { db, auth, request, joins, user, restart: () => makeAuth(db, { origin, env, onJoin }) };
}

NodeTest.test(
  "a single matching invite is required, even when registration races or membership fails",
  async (t) => {
    const { auth, db, request, joins, user } = fixture(t);
    const invalid = auth.invite(email, "unavailable");
    NodeAssert.equal((await request("register", { email, password, invite: invalid })).status, 409);
    NodeAssert.equal(auth.invites("unavailable").length, 1);
    NodeAssert.equal(db.prepare("SELECT * FROM users").all().length, 0);
    const invite = auth.invite(email.toUpperCase(), null);
    NodeAssert.ok(!JSON.stringify(db.prepare("SELECT * FROM auth_invites").all()).includes(invite));
    NodeAssert.equal((await request("register", { email, password })).status, 400);
    NodeAssert.equal(
      (await request("register", { email: "other@example.test", password, invite })).status,
      400,
    );
    NodeAssert.equal(
      (await request("register", { email, password, invite }, "", { origin: "https://other.test" }))
        .status,
      403,
    );
    const attempts = await Promise.all(
      [1, 2].map(() => request("register", { email, password, invite })),
    );
    NodeAssert.equal(attempts.filter((result) => result.status === 200).length, 1);
    const ok = attempts.find((result) => result.status === 200);
    NodeAssert.match(
      ok.headers["Set-Cookie"],
      /^__Host-.+; Path=\/; Max-Age=604800; HttpOnly; SameSite=Lax; Secure$/,
    );
    NodeAssert.deepEqual(joins, [{ workspace: null, account: user(ok.cookie) }]);
    NodeAssert.equal(auth.invites(null).length, 0);
    NodeAssert.equal((await request("register", { email, password, invite })).status, 400);
    NodeAssert.ok(
      !JSON.stringify(db.prepare("SELECT * FROM auth_sessions").all()).includes(
        ok.cookie.split("=")[1],
      ),
    );
    const row = db.prepare("SELECT * FROM users").get();
    NodeAssert.equal(auth.method(row.id), "password");
    NodeAssert.ok(!JSON.stringify(row).includes(password));
  },
);

NodeTest.test(
  "only the invited signed-in account can join a team and only that team can cancel an invitation",
  async (t) => {
    const { auth, db, request, joins, user } = fixture(t);
    const { cookie } = await request("register", {
      email,
      password,
      invite: auth.invite(email, null),
    });
    const accept = (invite) => request("accept", { invite }, cookie);
    NodeAssert.equal((await accept(auth.invite(email, null))).status, 400);
    NodeAssert.equal((await accept(auth.invite("another@example.test", "team"))).status, 400);
    const cancelled = auth.invite(email, "team");
    const { id } = auth.invites("team").find((row) => row.email === email);
    NodeAssert.throws(() => auth.cancel("elsewhere", id));
    auth.cancel("team", id);
    NodeAssert.equal((await accept(cancelled)).status, 400);
    const old = auth.invite(email, "team");
    db.prepare("UPDATE auth_invites SET expires=0").run();
    NodeAssert.equal((await accept(old)).status, 400);
    const superseded = auth.invite(email, "team");
    const active = auth.invite(email, "team");
    NodeAssert.equal((await accept(superseded)).status, 400);
    NodeAssert.equal((await request("accept", { invite: active })).status, 401);
    NodeAssert.equal((await accept(active)).status, 200);
    NodeAssert.equal((await accept(active)).status, 400);
    NodeAssert.equal(joins.length, 2);
    NodeAssert.deepEqual(joins[1], { workspace: "team", account: user(cookie) });
  },
);

NodeTest.test(
  "logout, password rotation, expiry and revocation invalidate sessions server-side",
  async (t) => {
    const { auth, request, db, user } = fixture(t);
    const first = await request("register", { email, password, invite: auth.invite(email, null) });
    const other = await request("login", { email, password });
    const next = password + " changed";
    const change = (currentPassword) =>
      request("password", { currentPassword, password: next }, first.cookie);
    NodeAssert.equal((await change("wrong")).status, 401);
    const fresh = await change(password);
    NodeAssert.equal(user(first.cookie), null);
    NodeAssert.equal(user(other.cookie), null);
    NodeAssert.equal(user(fresh.cookie).email, email);
    NodeAssert.equal((await request("login", { email, password })).status, 401);
    const renewed = await request("login", { email, password: next });
    await request("logout", {}, fresh.cookie);
    NodeAssert.equal(user(fresh.cookie), null);
    auth.revoke(user(renewed.cookie).id);
    NodeAssert.equal(user(renewed.cookie), null);
    const stale = await request("login", { email, password: next });
    db.exec("UPDATE auth_sessions SET expires=0");
    NodeAssert.equal(user(stale.cookie), null);
  },
);

NodeTest.test(
  "the email throttle survives restarts and ignores spoofed proxy headers",
  async (t) => {
    const { request, restart } = fixture(t);
    for (let i = 0; i < 8; i++) {
      NodeAssert.equal((await request("login", { email })).status, 401);
    }
    const res = { setHeader() {}, end() {} };
    const req = { method: "POST", headers: { origin, "x-forwarded-for": "192.0.2.1" } };
    await restart().handle(req, res, "/api/auth/login", { email: email.toUpperCase(), password });
    NodeAssert.equal(res.statusCode, 429);
  },
);

function googleFixture(t) {
  const now = 1800000000;
  t.mock.timers.enable({ apis: ["Date"], now: now * 1000 });
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256" };
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const state = fixture(t);
  const tokens = new Map();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [key] });
    NodeAssert.equal(url, "https://oauth2.googleapis.com/token");
    const { params, claims, valid } = tokens.get(options.body.get("code"));
    const verifier = options.body.get("code_verifier");
    NodeAssert.equal(
      NodeCrypto.createHash("sha256").update(verifier).digest("base64url"),
      params.get("code_challenge"),
    );
    const payload = encode({ nonce: params.get("nonce"), ...claims });
    const input = encode({ alg: "RS256", kid: key.kid }) + "." + payload;
    const signature = NodeCrypto.sign("RSA-SHA256", Buffer.from(input), privateKey);
    if (!valid) signature[0] ^= 1;
    return Response.json({ id_token: input + "." + signature.toString("base64url") });
  });
  async function start(invite, overrides = {}, valid = true) {
    const response = await state.request("google", { invite });
    const params = new URL(response.body.url).searchParams;

    const code = String(tokens.size);
    const claims = {
      iss: "https://accounts.google.com",
      aud: env.GOOGLE_CLIENT_ID,
      email,
      email_verified: true,
      sub: "subject",
      iat: now,
      exp: now + 3600,
      ...overrides,
    };
    tokens.set(code, { params, claims, valid });
    return (cookie = response.cookie) =>
      state.request("callback?state=" + params.get("state") + "&code=" + code, undefined, cookie);
  }
  return { ...state, start };
}

NodeTest.test(
  "Google requires a valid browser-bound, one-use flow and a verified invited identity",
  async (t) => {
    const { auth, start, user, joins } = googleFixture(t);
    const invite = auth.invite(email, "team");
    for (const overrides of [
      { email_verified: false },
      { email: "other@example.test" },
      { aud: "wrong" },
      { nonce: "wrong" },
      { exp: 1 },
    ]) {
      NodeAssert.equal(
        (await (await start(invite, overrides))()).headers.Location,
        "/?error=google",
      );
    }
    NodeAssert.equal((await (await start(invite, {}, false))()).headers.Location, "/?error=google");
    NodeAssert.equal((await (await start())()).headers.Location, "/?error=google");
    const finish = await start(invite);
    NodeAssert.equal((await finish("")).headers.Location, "/?error=google");
    const success = await finish();
    NodeAssert.equal(success.headers.Location, "/");
    NodeAssert.equal(auth.method(user(success.cookie).id), "google");
    NodeAssert.equal((await finish()).headers.Location, "/?error=google");
    NodeAssert.equal(
      (await (await start(undefined, { sub: "different" }))()).headers.Location,
      "/?error=google",
    );
    const next = await (await start())();
    NodeAssert.deepEqual(user(next.cookie), user(success.cookie));
    NodeAssert.equal(joins.length, 1);
  },
);

NodeTest.test(
  "Google cannot replace or sign in as a password account with the same email",
  async (t) => {
    const { auth, request, start } = googleFixture(t);
    await request("register", { email, password, invite: auth.invite(email, null) });
    const finish = await start(auth.invite(email, "team"));
    NodeAssert.equal((await finish()).headers.Location, "/?error=google");
    NodeAssert.equal(auth.invites("team").length, 1);
    NodeAssert.equal((await request("login", { email, password })).status, 200);
  },
);
