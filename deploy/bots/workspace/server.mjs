import * as NodeHttp from "node:http";
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import { makeAuth } from "./auth.mjs";
import { makeConnections } from "./connections.mjs";
import { makeComputers, providers } from "./computer.mjs";
import { makeWorkspace, requireThat } from "./workspace.mjs";

const assets = new Map([
  ["/", ["public/index.html", "text/html"]],
  ["/app.mjs", ["public/app.mjs", "text/javascript"]],
  ["/style.css", ["public/style.css", "text/css"]],
  ["/icon.svg", ["public/icon.svg", "image/svg+xml"]],
  ["/companion.mjs", ["companion.mjs", "text/javascript"]],
]);
async function jsonBody(req) {
  requireThat(
    req.headers["content-type"]?.split(";")[0].trim() === "application/json",
    "Expected JSON.",
    415,
  );
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    requireThat(length <= 256 * 1024, "Request too large.", 413);
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    requireThat(false, "Invalid JSON.", 400);
  }
  requireThat(body && typeof body === "object" && !Array.isArray(body), "Expected an object.", 400);
  return body;
}

export function createWorkspaceServer(db, env) {
  const origin = new URL(env.BOTDECK_ORIGIN).origin;
  db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;");
  const spaces = makeWorkspace(db);
  const auth = makeAuth(db, { origin, env, onJoin: spaces.onJoin });
  const computers = makeComputers(db, { origin });
  const connections = makeConnections(db, { origin, env, canAccess: spaces.canAccess });
  const services = { auth, computers, connections };
  const server = NodeHttp.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    const reply = (data) => res.end(JSON.stringify(data));
    try {
      const path = new URL(req.url, origin).pathname;
      const asset = assets.get(path);
      if (asset && ["GET", "HEAD"].includes(req.method)) {
        if (path === "/companion.mjs")
          res.setHeader("Content-Disposition", 'attachment; filename="companion.mjs"');
        res.setHeader("Content-Type", asset[1] + "; charset=utf-8");
        return res.end(NodeFS.readFileSync(new URL(asset[0], import.meta.url)));
      }
      if (req.method === "GET" && path === "/api/state") {
        const account = auth.user(req);
        return reply(
          account ? { ...spaces.state(account, services), providers } : { google: auth.google },
        );
      }
      const device = path.startsWith("/api/device/");
      if (req.method === "POST" && !device)
        requireThat(req.headers.origin === origin, "Open BotDeck at its usual address.", 403);
      const body = req.method === "POST" ? await jsonBody(req) : {};
      if (await auth.handle(req, res, path, body)) return;
      if (device && req.method === "POST" && (await computers.handle(req, res, path, body))) return;
      requireThat(
        req.method === "POST" && path.startsWith("/api/workspace/"),
        "Page not found.",
        404,
      );
      const account = auth.user(req);
      requireThat(account, "Please sign in again.", 401);
      const op = path.slice("/api/workspace/".length);
      return reply(
        await spaces.action(account, op, body, services, () => auth.user(req)?.id === account.id),
      );
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.statusCode =
        Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
          ? error.status
          : 500;
      if (res.statusCode === 500)
        console.error("Workspace request failed", error.name, error.code ?? "");
      reply({
        error:
          res.statusCode === 500 ? "Could not complete that action. Try again." : error.message,
      });
    }
  });
  return { server, auth, services };
}

if (import.meta.main) {
  process.umask(0o077);
  const env = process.env;
  const db = new NodeSqlite.DatabaseSync(env.BOTDECK_DATABASE || "/data/workspace.sqlite");
  const { server, auth } = createWorkspaceServer(db, env);
  if (env.BOTDECK_INVITE) {
    console.log(
      new URL("/#invite=" + auth.invite(env.BOTDECK_INVITE, null), env.BOTDECK_ORIGIN).href,
    );
    db.close();
  } else
    server.listen(Number(env.PORT || 3220), env.BOTDECK_BIND || "127.0.0.1", () =>
      console.log("Workspace ready", env.BOTDECK_ORIGIN),
    );
}
