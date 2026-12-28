import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import * as NodeSqlite from "node:sqlite";
import * as NodeTest from "node:test";

import { createWorkspaceServer } from "./server.mjs";

const origin = "https://workspace.example.test";
const password = "only for the in-memory workspace";

async function fixture(t) {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  const env = { BOTDECK_ORIGIN: origin };
  const { server, services, auth } = createWorkspaceServer(db, env);
  server.listen(0, "127.0.0.1");
  await NodeEvents.once(server, "listening");
  const address = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  services.computers.run = async (user, _source, prompt) => {
    const { message } = JSON.parse(prompt);
    return user + " received " + message;
  };

  function client() {
    let cookie = "";
    async function request(path, body, expected = 200, from = origin) {
      const response = await fetch(address + "/api/" + path, {
        method: body ? "POST" : "GET",
        headers: { origin: from, cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      NodeAssert.equal(response.status, expected, path + " " + (data.error ?? ""));
      if (response.headers.has("set-cookie"))
        cookie = response.headers.get("set-cookie").split(";")[0];
      return data;
    }
    const state = () => request("state");
    const action = (workspaceId, operation, fields, expected) =>
      request("workspace/" + operation, { ...fields, workspaceId }, expected);
    const check = (path, method = "GET") =>
      fetch(address + "/_computer-access", {
        redirect: "manual",
        headers: {
          cookie,
          accept: "text/html",
          "x-botdeck-path": path,
          "x-forwarded-method": method,
        },
      });
    return { request, action, state, check };
  }

  async function register(email, invite) {
    const visitor = client();
    await visitor.request("auth/register", { email, password, invite });
    const { user } = await visitor.state();
    return { ...visitor, ...user };
  }
  const email = "owner@example.test";
  const owner = await register(email, auth.invite(email, null));
  await owner.action(null, "create", { name: "Studio", kind: "team" });
  const team = (await owner.state()).space.id;
  async function join(name) {
    const email = name + "@example.test";
    const { invite } = await owner.action(team, "invite", { email });
    return register(email, invite);
  }
  async function bot(name, parent = null, space = team) {
    return (await owner.action(space, "saveBot", { name, brief: name + " brief", parent })).id;
  }
  const grant = (person, id, level, branch = false) =>
    owner.action(team, "grant", { user: person.id, id, level, branch });
  return { team, owner, join, bot, grant, client, services, env };
}

NodeTest.test(
  "the computer gateway requires the pinned account even for workspace owners and administrators",
  async (t) => {
    const { team, owner, join, client, services, env } = await fixture(t);
    const guest = client();
    const admin = await join("admin");
    await owner.action(team, "member", { id: admin.id, role: "admin" });
    NodeAssert.equal((await owner.check("/ws")).status, 403);
    env.BOTDECK_OWNER_ACCOUNT_ID = owner.email;
    NodeAssert.equal((await owner.check("/ws")).status, 403);
    env.BOTDECK_OWNER_ACCOUNT_ID = owner.id;
    for (const visitor of [guest, admin]) {
      for (const path of ["/", "/bots/example"]) {
        const redirect = await visitor.check(path);
        NodeAssert.equal(redirect.status, 303);
        NodeAssert.equal(redirect.headers.get("location"), "/account");
      }
      NodeAssert.equal((await visitor.check("/api/auth/session")).status, 403);
      NodeAssert.equal((await visitor.check("/ws")).status, 403);
      NodeAssert.equal((await visitor.check("/", "POST")).status, 403);
    }
    NodeAssert.equal((await admin.state()).computerOwner, false);
    NodeAssert.equal((await owner.state()).computerOwner, true);
    for (const path of ["/", "/pair", "/api/auth/session", "/ws"]) {
      const response = await owner.check(path);
      NodeAssert.equal(response.status, 204);
      NodeAssert.equal(response.headers.has("set-cookie"), false);
      NodeAssert.match(response.headers.get("cache-control"), /no-store/);
    }
    services.auth.revoke(owner.id);
    NodeAssert.equal((await owner.check("/ws")).status, 403);
  },
);

NodeTest.test(
  "public state hides accounts, invitations and workspaces, and joining needs a matching single-use invitation",
  async (t) => {
    const { client, team, owner } = await fixture(t);
    const guest = client();
    const email = "guest@example.test";
    const { invite } = await owner.action(team, "invite", { email });
    NodeAssert.deepEqual(await guest.state(), { google: false });
    await guest.action(team, "invite", { email }, 401);
    await guest.action(team, "create", { name: "Elsewhere", kind: "team" }, 401);
    await guest.request("auth/register", { email, password }, 400);
    await guest.request("auth/register", { email: "someone@example.test", password, invite }, 400);
    await owner.request(
      "workspace/invite",
      { workspaceId: team, email },
      403,
      "https://foreign.example.test",
    );
    const pending = (await owner.state()).invites;
    NodeAssert.equal(pending.length, 1);
    NodeAssert.equal(JSON.stringify(pending).includes(invite), false);
    await guest.request("auth/register", { email, password, invite });
    await client().request("auth/register", { email, password, invite }, 400);
    const state = await guest.state();
    NodeAssert.equal(state.space.id, team);
    NodeAssert.equal(state.me.role, "member");
    for (const field of ["activity", "members", "grants", "invites"]) {
      NodeAssert.equal(Object.hasOwn(state, field), false);
    }
    NodeAssert.deepEqual((await owner.state()).invites, []);
  },
);

NodeTest.test(
  "branch sharing hides ancestors and siblings, managers edit only their profiles and only the owner assigns roles",
  async (t) => {
    const { team, owner, join, bot, grant } = await fixture(t);
    const manager = await join("manager");
    const reader = await join("reader");
    const top = await bot("Director");
    const lead = await bot("Lead", top);
    const report = await bot("Research", lead);
    const sibling = await bot("Editorial", top);
    await grant(manager, lead, "manage", true);
    await grant(reader, report, "chat");
    const view = await manager.state();
    NodeAssert.deepEqual(
      view.bots.map(({ id, parent, level }) => [id, parent, level]),
      [
        [lead, null, "manage"],
        [report, lead, "manage"],
      ],
    );
    NodeAssert.deepEqual(
      (await reader.state()).bots.map(({ id, parent }) => [id, parent]),
      [[report, null]],
    );
    const update = { name: "Updated", brief: "Updated brief" };
    await reader.action(team, "saveBot", { id: report, ...update }, 403);
    await manager.action(team, "saveBot", { id: sibling, ...update }, 403);
    await manager.action(team, "saveBot", update, 403);
    await manager.action(team, "deleteBot", { id: lead }, 403);
    await manager.action(team, "grant", { id: lead, user: reader.id, level: "manage" }, 403);
    await manager.action(team, "invite", { email: "x@example.test" }, 403);
    await manager.action(team, "member", { id: manager.id, role: "admin" }, 403);
    await manager.action(team, "saveBot", { id: lead, ...update, parent: report });
    const updated = (await owner.state()).bots.find((item) => item.id === lead);
    NodeAssert.equal(updated.parent, top);
    NodeAssert.equal(updated.brief, update.brief);
    await owner.action(team, "saveBot", { id: lead, ...update, parent: report }, 400);
    await owner.action(team, "member", { id: manager.id, role: "admin" });
    NodeAssert.equal((await manager.state()).bots.length, 4);
    await manager.action(team, "member", { id: owner.id, role: "remove" }, 403);
    await manager.action(team, "member", { id: reader.id, role: "admin" }, 403);
    await owner.action(team, "member", { id: manager.id, role: "member" });
    await manager.action(team, "deleteBot", { id: sibling }, 403);
    await grant(manager, lead, "none", true);
    NodeAssert.deepEqual((await manager.state()).bots, []);
    NodeAssert.equal((await reader.state()).bots.length, 1);
  },
);

NodeTest.test(
  "chat history is private even from admins and revoked bot access stops an in-flight reply",
  async (t) => {
    const { team, owner, join, bot, grant, services } = await fixture(t);
    const first = await join("first");
    const second = await join("second");
    const profile = await bot("Planning");
    const message = { profile, source: "local", text: "Private project notes" };
    await first.action(team, "send", message, 403);
    await grant(first, profile, "chat");
    await grant(second, profile, "manage");
    const { id } = await first.action(team, "send", message);
    const history = await first.action(team, "history", { id });
    NodeAssert.deepEqual(history.turns, [
      { question: message.text, reply: first.id + " received " + message.text },
    ]);
    for (const other of [owner, second]) {
      NodeAssert.equal(JSON.stringify(await other.state()).includes(message.text), false);
      await other.action(team, "history", { id }, 403);
      await other.action(team, "send", { ...message, chat: id }, 403);
    }
    services.computers.run = async () => {
      await grant(first, profile, "none");
      return "Revoked reply";
    };
    await first.action(team, "send", { ...message, chat: id }, 403);
    NodeAssert.deepEqual((await first.state()).chats, []);
    await first.action(team, "history", { id }, 403);
    await grant(first, profile, "chat");
    NodeAssert.deepEqual(await first.action(team, "history", { id }), history);
  },
);

NodeTest.test(
  "personal workspaces cannot invite people and team removal leaves private data isolated",
  async (t) => {
    const { team, owner, join, bot, grant } = await fixture(t);
    const member = await join("colleague");
    const shared = await bot("Accountant");
    await grant(member, shared, "chat");
    await owner.action(null, "create", { name: "Personal", kind: "personal" });
    const personal = (await owner.state()).space.id;
    const privateBot = await bot("Private", null, personal);
    const question = { profile: privateBot, text: "Personal question", source: "local" };
    const { id } = await owner.action(personal, "send", question);
    await owner.action(personal, "invite", { email: member.email }, 403);
    await member.action(personal, "switch", {}, 403);
    await member.action(personal, "history", { id }, 403);
    await owner.action(team, "history", { id }, 403);
    await owner.action(team, "send", question, 403);
    await owner.action(team, "grant", { id: privateBot, user: member.id, level: "manage" }, 403);
    await owner.action(team, "saveBot", { name: "Child", brief: "Test", parent: privateBot }, 403);
    await owner.action(team, "switch");
    NodeAssert.deepEqual((await owner.state()).chats, []);
    await member.action(null, "create", { name: "Home", kind: "personal" });
    const home = (await member.state()).space.id;
    await owner.action(team, "member", { id: member.id, role: "remove" });
    await member.action(team, "switch", {}, 403);
    await member.action(team, "send", { ...question, profile: shared }, 403);
    NodeAssert.deepEqual(
      (await member.state()).spaces.map((space) => space.id),
      [home],
    );
    const { invite } = await owner.action(team, "invite", { email: member.email });
    await member.request("auth/accept", { invite });
    NodeAssert.equal((await member.state()).space.id, team);
    NodeAssert.deepEqual((await member.state()).bots, []);
  },
);
