import * as NodeCrypto from "node:crypto";

export const providers = [
  { id: "claude", name: "Claude Code", login: "claude auth login" },
  { id: "codex", name: "Codex", login: "codex login" },
  { id: "antigravity", name: "Antigravity", login: "agy acp --login" },
];

const digest = (value) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const problem = (status, message) => Object.assign(new Error(message), { status });
const unavailable = () => problem(404, "Computer unavailable. Check your link and try again.");
const expired = () => problem(401, "This link has ended. Link your computer again.");
const pendingMs = 85_000;
const pollMs = 15_000;
const idleMs = 30 * 24 * 60 * 60 * 1000;

// One workspace process owns the waiting HTTP requests. Never persist prompts or
// replay an accepted turn after a network failure or server restart.
export function makeComputers(db, { origin }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS device_codes (
      owner TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, provider TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS device_links (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, digest TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL, provider TEXT NOT NULL, seen INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS device_owner ON device_links (owner);
  `);
  const waiting = new Map();
  const active = new Map();
  const reconnecting = new Map();

  // A normal response and the next poll are one network round trip apart. Hold
  // the next message briefly so this gap doesn't report an offline computer.
  function expectPoll(id) {
    const timer = setTimeout(() => {
      reconnecting.delete(id);
      active.get(id)?.finish(unavailable());
    }, 3000);
    reconnecting.set(id, timer.unref());
  }

  function clearExpectation(id) {
    clearTimeout(reconnecting.get(id));
    reconnecting.delete(id);
  }

  function pair(userId, provider) {
    if (!providers.some((entry) => entry.id === provider)) {
      throw problem(400, "Choose an available subscription.");
    }
    const code = NodeCrypto.randomBytes(12).toString("base64url");
    const expires = Date.now() + 600_000;
    db.prepare("INSERT OR REPLACE INTO device_codes VALUES (?, ?, ?, ?)").run(
      userId,
      digest(code),
      provider,
      expires,
    );
    return { code, expires };
  }

  function redeem({ code, name }) {
    if (typeof code !== "string" || !/^[\w-]{16}$/.test(code)) throw expired();
    if (typeof name !== "string" || !name.trim() || name.length > 80 || /\p{C}/u.test(name)) {
      throw problem(400, "Choose a short name for the computer.");
    }
    const record = db
      .prepare(
        "DELETE FROM device_codes WHERE digest = ? AND expires > ? RETURNING owner, provider",
      )
      .get(digest(code), Date.now());
    if (!record) throw expired();
    const token = NodeCrypto.randomBytes(32).toString("base64url");
    const id = NodeCrypto.randomUUID();
    db.prepare("INSERT INTO device_links VALUES (?, ?, ?, ?, ?, ?)").run(
      id,
      record.owner,
      digest(token),
      name.trim(),
      record.provider,
      Date.now(),
    );
    return { id, token, provider: record.provider, origin };
  }

  function list(userId) {
    return db
      .prepare("SELECT id, name, provider FROM device_links WHERE owner = ? ORDER BY rowid")
      .all(userId)
      .map((row) => ({
        ...row,
        online: waiting.has(row.id) || active.has(row.id) || reconnecting.has(row.id),
      }));
  }

  function remove(userId, id) {
    if (typeof id !== "string") throw unavailable();
    const result = db
      .prepare("DELETE FROM device_links WHERE owner = ? AND id = ?")
      .run(userId, id);
    if (!result.changes) throw unavailable();
    clearExpectation(id);
    waiting.get(id)?.(null);
    active.get(id)?.finish(unavailable());
  }

  async function run(userId, deviceId, prompt) {
    if (typeof deviceId !== "string") throw unavailable();
    const device = db
      .prepare("SELECT id FROM device_links WHERE owner = ? AND id = ?")
      .get(userId, deviceId);
    if (!device) throw unavailable();
    if (active.has(deviceId)) throw problem(409, "This computer is already answering a message.");
    const deliver = waiting.get(deviceId);
    if (!deliver && !reconnecting.has(deviceId))
      throw problem(409, "Open the BotDeck companion on this computer and try again.");
    return new Promise((resolve, reject) => {
      const jobId = NodeCrypto.randomUUID();
      const timeout = setTimeout(() => {
        finish(problem(504, "The computer took too long. Check the prompt in its terminal."));
      }, pendingMs);
      function finish(error, reply) {
        clearTimeout(timeout);
        active.delete(deviceId);
        if (error) reject(error);
        else resolve(reply);
      }
      const job = { jobId, prompt };
      active.set(deviceId, { jobId, finish, accepted: false, queued: deliver ? null : job });
      deliver?.(job);
    });
  }

  function poll(id, res) {
    clearExpectation(id);
    const current = active.get(id);
    if (current?.queued) {
      const job = current.queued;
      current.queued = null;
      return { job };
    }
    if (active.has(id) || waiting.has(id))
      throw problem(409, "This computer is already connected.");
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        expectPoll(id);
        close();
      }, pollMs);
      function close() {
        deliver(null);
      }
      function deliver(job) {
        clearTimeout(timeout);
        res.off("close", close);
        waiting.delete(id);
        resolve({ job });
      }
      waiting.set(id, deliver);
      res.once("close", close);
      if (res.destroyed) close();
    });
  }

  function dispatch(req, res, path, body) {
    if (path === "/api/device/link") return redeem(body);
    const token = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
    if (!token) throw expired();
    const now = Date.now();
    const link = db
      .prepare("SELECT id, seen FROM device_links WHERE digest = ? AND seen > ?")
      .get(digest(token), now - idleMs);
    if (!link) throw expired();
    const { id } = link;
    if (now - link.seen > 300_000) {
      db.prepare("UPDATE device_links SET seen = ? WHERE id = ?").run(now, id);
    }
    if (path === "/api/device/poll") return poll(id, res);
    const current = active.get(id);
    if (!current || current.queued || current.jobId !== body.jobId)
      throw problem(409, "This request has ended.");
    if (path === "/api/device/accept" && !current.accepted) {
      current.accepted = true;
    } else if (path === "/api/device/result") {
      if (body.declined === true && !current.accepted) {
        current.finish(problem(403, "The request was declined on the computer."));
      } else if (current.accepted && body.failed === true) {
        current.finish(problem(502, "Check the provider sign-in and terminal on your computer."));
      } else if (
        current.accepted &&
        typeof body.reply === "string" &&
        body.reply.trim() &&
        Buffer.byteLength(body.reply) <= 48_000
      ) {
        current.finish(null, body.reply);
      } else {
        throw problem(400, "Invalid reply from computer.");
      }
      expectPoll(id);
    } else {
      throw problem(409, "This request is unavailable.");
    }
    return { ok: true };
  }

  async function handle(req, res, path, body) {
    if (!path.startsWith("/api/device/")) return false;
    if (req.method !== "POST" || !body || typeof body !== "object") {
      throw problem(400, "Invalid computer request.");
    }
    const answer = await dispatch(req, res, path, body);
    if (!res.destroyed) {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(answer));
    }
    return true;
  }
  return { list, pair, remove, run, handle };
}
