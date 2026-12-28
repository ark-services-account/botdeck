import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";
import * as NodeTest from "node:test";
import { makeConnections } from "./connections.mjs";

const admin = { workspaceId: "office", userId: "owner", admin: true };
const member = { workspaceId: "office", userId: "member", admin: false };
const other = { ...admin, workspaceId: "other" };
const personal = { provider: "microsoft_teams", scope: "personal" };
const company = { ...personal, scope: "company" };
const fakeKey = () => "sk-" + NodeCrypto.randomBytes(24).toString("base64url");
const origin = "https://workspace.example";

function fixture(t, canAccess) {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  t.after(() => db.close());
  const env = {
    BOTDECK_KEY_ENCRYPTION: NodeCrypto.randomBytes(32).toString("base64"),
    COMPOSIO_API_KEY: fakeKey(),
    COMPOSIO_MICROSOFT_TEAMS_AUTH_CONFIG_ID: "ac_teams",
  };
  const open = () => makeConnections(db, { origin, env, canAccess });
  return { db, env, open, adapter: open() };
}

NodeTest.test(
  "a turn reserves budget before sending, settles cached inputs, and survives key rotation",
  async (t) => {
    const { adapter, open } = fixture(t);
    const key = fakeKey();
    NodeAssert.throws(() => adapter.configure(member, { key, budgetUsd: 10 }), { status: 403 });
    NodeAssert.throws(() => adapter.configure(admin, { key, budgetUsd: 1.001 }), { status: 400 });
    adapter.configure(admin, { key, budgetUsd: 0.02 });
    const pending = Promise.withResolvers();
    const send = t.mock.method(globalThis, "fetch", () => pending.promise);
    const first = adapter.run(member, "hello".repeat(600));
    const state = open().status(admin);
    NodeAssert.equal(state.spentUsd, state.heldUsd);
    NodeAssert.ok(state.heldUsd > 0.01);
    NodeAssert.ok(!JSON.stringify(state).includes(key));
    NodeAssert.equal(open().status(other).spentUsd, 0);
    adapter.configure(admin, { remove: true });
    adapter.configure(admin, { key: fakeKey(), budgetUsd: 0.02 });
    await NodeAssert.rejects(open().run(admin, "hello"), /budget/);
    NodeAssert.equal(send.mock.callCount(), 1);
    const [url, request] = send.mock.calls[0].arguments;
    NodeAssert.equal(url, "https://api.openai.com/v1/chat/completions");
    NodeAssert.equal(request.headers.authorization, "Bearer " + key);
    NodeAssert.equal(JSON.parse(request.body).max_completion_tokens, 2048);
    pending.resolve(
      Response.json({
        usage: {
          prompt_tokens: 2000,
          completion_tokens: 100,
          prompt_tokens_details: { cached_tokens: 1000 },
        },
        choices: [{ message: { content: "Done" } }],
      }),
    );
    NodeAssert.equal(await first, "Done");
    NodeAssert.equal(adapter.status(member).spentUsd, 0.001275);
    NodeAssert.equal(adapter.status(admin).heldUsd, 0);
    adapter.configure(admin, { budgetUsd: 0 });
    await NodeAssert.rejects(adapter.run(member, "hello".repeat(600)), /budget/);
  },
);

NodeTest.test(
  "keys are bound to the workspace, rejected requests release funds and unknown charges retain holds",
  async (t) => {
    const { adapter, db } = fixture(t);
    const key = fakeKey();
    adapter.configure(admin, { key, budgetUsd: 1 });
    db.prepare("INSERT INTO conn_budgets SELECT ?, sealed, cap FROM conn_budgets").run(
      other.workspaceId,
    );
    const stored = db.prepare("SELECT sealed FROM conn_budgets").get();
    NodeAssert.equal(Buffer.from(stored.sealed).includes(key), false);
    const send = t.mock.method(globalThis, "fetch", async () => new Response(key, { status: 401 }));
    await NodeAssert.rejects(adapter.run(other, "hello"), { status: 503 });
    await NodeAssert.rejects(adapter.run(member, "😄".repeat(17000)), { status: 400 });
    NodeAssert.equal(send.mock.callCount(), 0);
    await NodeAssert.rejects(
      adapter.run(member, "hello".repeat(600)),
      (error) => error.status === 502 && !error.message.includes(key),
    );
    NodeAssert.equal(adapter.status(admin).spentUsd, 0);
    send.mock.mockImplementation(async () => {
      throw new Error(key);
    });
    await NodeAssert.rejects(adapter.run(member, "hello".repeat(600)), /maximum cost/);
    NodeAssert.ok(adapter.status(admin).heldUsd > 0);
  },
);

function composio(t) {
  const accounts = new Map();
  const reads = [];
  const service = {
    reads,
    accounts,
    blocked: false,
    async read() {
      return Response.json({
        status: 200,
        data: { value: [{ displayName: "Payments", id: "private" }] },
      });
    },
  };
  t.mock.method(globalThis, "fetch", async (url, request) => {
    const { origin: host, pathname, searchParams } = new URL(url);
    NodeAssert.equal(host, "https://backend.composio.dev");
    const body = request.body && JSON.parse(request.body);
    if (pathname.endsWith("/link")) {
      NodeAssert.equal(body.callback_url, origin + "/?connections=1");
      const id = "ca_" + accounts.size;
      accounts.set(id, {
        id,
        user_id: body.user_id,
        status: "ACTIVE",
        is_disabled: false,
        toolkit: { slug: "microsoft_teams" },
        auth_config: { id: body.auth_config_id, is_disabled: false },
        state: { val: { token: "never exposed" } },
      });
      return Response.json({
        connected_account_id: id,
        redirect_url: "https://connect.composio.dev/link/" + id,
      });
    }
    if (pathname.endsWith("/proxy")) {
      reads.push(body);
      return service.read();
    }
    if (request.method === "DELETE") {
      NodeAssert.equal(searchParams.get("revoke_on_delete"), "true");
      if (service.blocked) return new Response(null, { status: 503 });
      accounts.delete(pathname.split("/").at(-1));
      return new Response(null, { status: 204 });
    }
    const account = accounts.get(searchParams.get("connected_account_ids"));
    NodeAssert.equal(searchParams.get("user_ids"), account.user_id);
    NodeAssert.equal(searchParams.get("auth_config_ids"), "ac_teams");
    NodeAssert.equal(searchParams.get("toolkit_slugs"), "microsoft_teams");
    NodeAssert.equal(searchParams.get("statuses"), "ACTIVE");
    return Response.json({ items: [account] });
  });
  return service;
}

NodeTest.test(
  "OAuth account selection is server-owned and personal connections stay private across roles and workspaces",
  async (t) => {
    const { adapter, env } = fixture(t);
    const service = composio(t);
    await NodeAssert.rejects(adapter.connect(member, company), { status: 403 });
    await NodeAssert.rejects(adapter.connect(admin, { ...company, provider: "toString" }), {
      status: 400,
    });
    await adapter.connect(member, personal);
    await adapter.connect(admin, company);
    const link = service.accounts.get("ca_0");
    NodeAssert.notEqual(link.user_id, service.accounts.get("ca_1").user_id);
    await NodeAssert.rejects(adapter.refresh(admin, personal), { status: 409 });
    await NodeAssert.rejects(adapter.refresh(other, company), { status: 409 });
    await NodeAssert.rejects(adapter.disconnect(member, company), { status: 403 });
    await NodeAssert.rejects(adapter.read(member, { ...personal, status: "active" }), {
      status: 409,
    });
    link.auth_config.is_disabled = true;
    await adapter.refresh(member, personal);
    await NodeAssert.rejects(adapter.read(member, personal), { status: 409 });
    link.auth_config.is_disabled = false;
    const result = await adapter.refresh(member, personal);
    NodeAssert.equal(JSON.stringify(result).includes("never exposed"), false);
    await adapter.refresh(admin, company);
    const data = await adapter.read(member, {
      ...personal,
      connected_account_id: "ca_1",
      endpoint: "https://fake.invalid",
    });
    NodeAssert.deepEqual(data, { items: ["Payments"] });
    NodeAssert.equal(service.reads[0].connected_account_id, "ca_0");
    NodeAssert.equal(service.reads[0].endpoint, "https://graph.microsoft.com/v1.0/me/joinedTeams");
    await adapter.read(member, company);
    NodeAssert.equal(service.reads[1].connected_account_id, "ca_1");
    link.toolkit.slug = "gmail";
    await NodeAssert.rejects(adapter.read(member, personal), { status: 409 });
    delete env.COMPOSIO_MICROSOFT_TEAMS_AUTH_CONFIG_ID;
    await NodeAssert.rejects(adapter.read(member, company), { status: 409 });
    await adapter.disconnect(admin, company);
    NodeAssert.equal(service.reads.length, 2);
  },
);

NodeTest.test(
  "removal denies reads during a provider outage and cannot resurrect a revoked account",
  async (t) => {
    let allowed = true;
    const { adapter, open } = fixture(t, () => allowed);
    const service = composio(t);
    await adapter.connect(member, personal);
    await adapter.refresh(member, personal);
    const sent = Promise.withResolvers();
    const pending = Promise.withResolvers();
    service.read = () => {
      sent.resolve();
      return pending.promise;
    };
    const reading = adapter.read(member, personal);
    await sent.promise;
    allowed = false;
    service.blocked = true;
    NodeAssert.deepEqual(await adapter.removeMember(member), { pending: 1 });
    pending.resolve(
      Response.json({ status: 200, data: { value: [{ displayName: "sensitive" }] } }),
    );
    await NodeAssert.rejects(reading, { status: 403 });
    allowed = true;
    await NodeAssert.rejects(open().read(member, personal), { status: 409 });
    await NodeAssert.rejects(open().refresh(member, personal), { status: 409 });
    service.blocked = false;
    await open().disconnect(member, personal);
    NodeAssert.equal(service.accounts.size, 0);
  },
);
