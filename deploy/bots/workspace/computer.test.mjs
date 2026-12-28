import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import * as NodeSqlite from "node:sqlite";
import * as NodeTest from "node:test";
import { acpSession, checkedOrigin, displayPrompt, runLocal } from "./companion.mjs";
import { makeComputers } from "./computer.mjs";

const origin = "https://example.test";

NodeTest.test(
  "ACP only forwards the selected session's reply and refuses permissions and tool calls",
  () => {
    const sent = [];
    const replies = [];
    const child = { stdin: { write: (line) => sent.push(JSON.parse(line)) } };
    function start() {
      const read = acpSession(child, "/tmp", "chat", (reply) => replies.push(reply));
      const receive = (message) => read(JSON.stringify({ jsonrpc: "2.0", ...message }));
      receive({ id: 1, result: { protocolVersion: 2 } });
      receive({
        id: 2,
        result: {
          sessionId: "private",
          configOptions: [{ category: "mode", id: "permission", currentValue: "auto" }],
        },
      });
      NodeAssert.equal(sent.at(-1).params.value, "default");
      receive({
        id: 3,
        result: { configOptions: [{ category: "mode", currentValue: "default" }] },
      });
      NodeAssert.equal(sent.at(-1).method, "session/prompt");
      return receive;
    }
    NodeAssert.throws(() => start()({ id: 8, method: "session/request_permission" }));
    NodeAssert.throws(() =>
      start()({
        method: "session/update",
        params: { sessionId: "private", update: { sessionUpdate: "tool_call" } },
      }),
    );
    const receive = start();
    for (const sessionId of ["another", "private"]) {
      receive({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: sessionId },
          },
        },
      });
    }
    receive({ id: 4, result: { stopReason: "end_turn" } });
    NodeAssert.deepEqual(replies, ["private"]);
  },
);

function fixture(t) {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  t.after(() => db.close());
  const computers = makeComputers(db, { origin });
  async function request(path, token, body = {}, res = new NodeEvents.EventEmitter()) {
    const req = { method: "POST", headers: { authorization: "Bearer " + token } };
    let response;
    res.writeHead = (status) => NodeAssert.equal(status, 200);
    res.end = (text) => {
      response = JSON.parse(text);
    };
    NodeAssert.equal(await computers.handle(req, res, "/api/device/" + path, body), true);
    return response;
  }
  const redeem = (code) => request("link", null, { code, name: "My computer" });
  const link = (owner) => redeem(computers.pair(owner, "claude").code);
  return { computers, db, request, redeem, link };
}

NodeTest.test(
  "a fresh pairing invalidates the previous code, expires and redeems just once",
  async (t) => {
    const { computers, db, redeem, request } = fixture(t);
    const old = computers.pair("alice", "claude");
    const fresh = computers.pair("alice", "codex");
    NodeAssert.ok(
      !JSON.stringify(db.prepare("SELECT * FROM device_codes").all()).includes(fresh.code),
    );
    await NodeAssert.rejects(redeem(old.code), { status: 401 });
    const { token, id } = await redeem(fresh.code);
    await NodeAssert.rejects(redeem(fresh.code), { status: 401 });
    NodeAssert.ok(!JSON.stringify(db.prepare("SELECT * FROM device_links").all()).includes(token));
    NodeAssert.deepEqual(computers.list("alice"), [
      { id, name: "My computer", online: false, provider: "codex" },
    ]);
    NodeAssert.deepEqual(computers.list("bob"), []);
    const other = computers.pair("bob", "antigravity");
    db.exec("UPDATE device_codes SET expires = 0; UPDATE device_links SET seen = 0");
    await NodeAssert.rejects(redeem(other.code), { status: 401 });
    await NodeAssert.rejects(request("poll", token), { status: 401 });
  },
);

NodeTest.test(
  "only a live device can accept and answer its owner's specific request once",
  async (t) => {
    const { computers, link, request } = fixture(t);
    const alice = await link("alice");
    const bob = await link("bob");
    const pending = request("poll", alice.token);
    NodeAssert.equal(computers.list("alice")[0].online, true);
    NodeAssert.throws(() => computers.remove("bob", alice.id), { status: 404 });
    await NodeAssert.rejects(computers.run("bob", alice.id, "hello"), { status: 404 });
    const reply = computers.run("alice", alice.id, "hello");
    await NodeAssert.rejects(computers.run("alice", alice.id, "another"), { status: 409 });
    const { job } = await pending;
    NodeAssert.equal(job.prompt, "hello");
    const { jobId } = job;
    const result = { jobId, reply: "welcome" };
    await NodeAssert.rejects(request("accept", bob.token, { jobId }), { status: 409 });
    await NodeAssert.rejects(request("result", alice.token, result), { status: 400 });
    await request("accept", alice.token, { jobId });
    await NodeAssert.rejects(request("accept", alice.token, { jobId }), { status: 409 });
    await NodeAssert.rejects(request("result", bob.token, result), { status: 409 });
    await request("result", alice.token, result);
    NodeAssert.equal(await reply, "welcome");
    await NodeAssert.rejects(request("result", alice.token, result), { status: 409 });
  },
);

NodeTest.test(
  "a closed connection, local refusal or revocation stops delivery even across restarts",
  async (t) => {
    const { computers, db, link, request } = fixture(t);
    const { id, token } = await link("alice");
    const socket = new NodeEvents.EventEmitter();
    const poll = request("poll", token, {}, socket);
    socket.emit("close");
    NodeAssert.deepEqual(await poll, { job: null });
    await NodeAssert.rejects(computers.run("alice", id, "hello"), { status: 409 });
    const refusal = request("poll", token);
    const first = computers.run("alice", id, "first");
    const refused = NodeAssert.rejects(first, { status: 403 });
    await request("result", token, { jobId: (await refusal).job.jobId, declined: true });
    await refused;
    const second = computers.run("alice", id, "second");
    const { job } = await request("poll", token);
    NodeAssert.equal(job.prompt, "second");
    const revoked = NodeAssert.rejects(second, { status: 404 });
    computers.remove("alice", id);
    await revoked;
    await NodeAssert.rejects(request("accept", token, { jobId: job.jobId }), { status: 401 });
    NodeAssert.deepEqual(makeComputers(db, { origin }).list("alice"), []);
  },
);

NodeTest.test(
  "the CLI refuses remote HTTP, strips terminal controls and only accepts fixed adapters",
  async () => {
    NodeAssert.throws(() => checkedOrigin("http://example.test"));
    NodeAssert.throws(() => checkedOrigin("https://localhost@example.test"));
    NodeAssert.equal(checkedOrigin("http://127.0.0.1:4321/"), "http://127.0.0.1:4321");
    NodeAssert.equal(displayPrompt("A\n\x1b[2J\r\u202e"), "| A\n| \\u{1b}[2J\\u{d}\\u{202e}");
    await NodeAssert.rejects(runLocal("unknown", "message"), /Unsupported provider/);
  },
);
