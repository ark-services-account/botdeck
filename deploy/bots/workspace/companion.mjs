#!/usr/bin/env node
// This file is the complete download. No installer, inbound port or third-party dependencies.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadlinePromises from "node:readline/promises";

const adapters = new Map([
  [
    "claude",
    {
      binary: "claude",
      windows: ["@anthropic-ai/claude-code/bin/claude.exe", "@anthropic-ai/claude-code/cli.js"],
      args: [
        "--print",
        "--output-format",
        "json",
        "--no-session-persistence",
        "--tools",
        "",
        "--disable-slash-commands",
        "--permission-mode",
        "dontAsk",
        "--strict-mcp-config",
        "--setting-sources",
        "",
        "--settings",
        '{"disableAllHooks":true}',
      ],
      decode(output) {
        const value = JSON.parse(output);
        if (value.is_error || value.subtype !== "success")
          throw new Error("Claude could not reply.");
        return value.result;
      },
    },
  ],
  [
    "codex",
    {
      binary: "codex",
      windows: ["@openai/codex/bin/codex.js"],
      args: [
        "exec",
        "--ephemeral",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--ignore-user-config",
        "--no-subagents",
        "--no-read-memories",
        "--web-search",
        "disabled",
        "-c",
        "mcp_servers={}",
        ...[
          "apps",
          "plugins",
          "hooks",
          "shell_tool",
          "unified_exec",
          "computer_use",
          "image_generation",
          "multi_agent_v2",
          "view_image_tool",
        ].flatMap((feature) => ["-c", "features." + feature + "=false"]),
        "--json",
        "-",
      ],
      decode(output) {
        let answer;
        for (const line of output.trim().split("\n")) {
          const event = JSON.parse(line);
          if (event.item && !["reasoning", "agent_message"].includes(event.item.type)) {
            throw new Error("Codex attempted to use tools.");
          }
          if (event.type === "item.completed" && event.item.type === "agent_message") {
            answer = event.item.text;
          }
        }
        return answer;
      },
    },
  ],
  [
    "antigravity",
    {
      binary: "agy",
      args: ["acp"],
      check() {
        // An ACP client cannot prevent global hooks or MCP servers starting during initialisation.
        for (const [name, key] of [
          ["hooks.json", "hooks"],
          ["mcp_config.json", "mcpServers"],
        ]) {
          const file = NodePath.join(NodeOS.homedir(), ".gemini", "config", name);
          if (!NodeFS.existsSync(file)) continue;
          const config = JSON.parse(NodeFS.readFileSync(file, "utf8").trim() || "{}");
          if (Object.keys(config[key] ?? config).length) {
            throw new Error("Antigravity needs a profile without hooks or MCP servers.");
          }
        }
      },
      acp: true,
    },
  ],
]);

// On Windows the npm wrappers are shell scripts. Run the underlying binary or JS entry directly.
function command(adapter) {
  const windows = NodePath.sep === "\\";
  for (const directory of (process.env.PATH ?? "").split(NodePath.delimiter)) {
    if (!NodePath.isAbsolute(directory)) continue;
    const paths = [NodePath.join(directory, adapter.binary + (windows ? ".exe" : ""))];
    if (windows) {
      for (const relative of adapter.windows ?? []) {
        paths.push(NodePath.join(directory, "node_modules", relative));
      }
    }
    for (const path of paths) {
      if (NodeFS.statSync(path, { throwIfNoEntry: false })?.isFile()) {
        return path.endsWith(".js") ? [process.execPath, path] : [path];
      }
    }
  }
  throw new Error("Install the latest " + adapter.binary + " CLI, sign in and check your PATH.");
}

function environment() {
  const env = { AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  for (const key of [
    "PATH",
    "HOME",
    "USER",
    "USERPROFILE",
    "USERNAME",
    "APPDATA",
    "LOCALAPPDATA",
    "SystemRoot",
    "LANG",
    "TEMP",
    "TMP",
    "TMPDIR",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export function acpSession(child, cwd, prompt, finish) {
  let sessionId;
  let answer = "";
  let pending;
  function request(id, method, params) {
    pending = id;
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  }
  request(1, "initialize", {
    protocolVersion: 2,
    clientCapabilities: {},
    clientInfo: { name: "botdeck", version: "1.0.0" },
  });
  return (line) => {
    const message = JSON.parse(line);
    if (message.method === "session/update" && message.id === undefined) {
      const { update } = message.params;
      if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
        throw new Error("Unexpected tool request.");
      }
      if (
        sessionId &&
        message.params.sessionId === sessionId &&
        update.sessionUpdate === "agent_message_chunk" &&
        update.content.type === "text"
      ) {
        answer += update.content.text;
      }
      return;
    }
    // No file, terminal, permission, elicitation or extension request may run.
    if (message.method || message.error || message.id !== pending)
      throw new Error("Unexpected ACP response.");
    const { id, result } = message;
    if (id === 1 && [1, 2].includes(result.protocolVersion)) {
      request(2, "session/new", { cwd, mcpServers: [] });
    } else if (id === 2 && typeof result.sessionId === "string") {
      sessionId = result.sessionId;
      const mode = result.configOptions?.find((option) => option.category === "mode");
      if ((mode?.currentValue ?? result.modes?.currentModeId) === "default") {
        request(4, "session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] });
      } else if (mode || !result.modes) {
        request(3, "session/set_config_option", {
          sessionId,
          configId: mode?.id ?? "mode",
          value: "default",
        });
      } else {
        request(3, "session/set_mode", { sessionId, modeId: "default" });
      }
    } else if (id === 3) {
      const mode = result.configOptions?.find((option) => option.category === "mode");
      if (mode && mode.currentValue !== "default") throw new Error("Unsafe ACP mode.");
      request(4, "session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] });
    } else if (id === 4 && result.stopReason === "end_turn") {
      finish(answer);
    } else {
      throw new Error("Incomplete ACP response.");
    }
  };
}

export async function runLocal(provider, prompt) {
  const adapter = adapters.get(provider);
  if (!adapter) throw new Error("Unsupported provider.");
  adapter.check?.();
  const [binary, ...extra] = command(adapter);
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botdeck-"));
  try {
    return await new Promise((resolve, reject) => {
      const child = NodeChildProcess.spawn(binary, [...extra, ...adapter.args], {
        cwd,
        shell: false,
        windowsHide: true,
        env: environment(),
        stdio: ["pipe", "pipe", "ignore"],
      });
      let output = "";
      let bytes = 0;
      let done = false;
      const timeout = setTimeout(fail, 45_000);
      function stop() {
        if (child.exitCode === null && child.pid) child.kill("SIGKILL");
      }
      process.once("exit", stop);
      function finish(answer) {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        process.off("exit", stop);
        stop();
        if (
          typeof answer !== "string" ||
          !answer.trim() ||
          Buffer.byteLength(JSON.stringify(answer)) > 48_000
        ) {
          reject(
            new Error(
              "Provider unavailable or reply too large. Check your local sign-in and CLI version.",
            ),
          );
        } else {
          resolve(answer.trim());
        }
      }
      function fail() {
        finish(null);
      }
      child.on("error", fail);
      child.stdin.on("error", fail);
      child.stdout.on("error", fail);
      const readLine = adapter.acp ? acpSession(child, cwd, prompt, finish) : null;
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        if (done) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > 2_000_000) return fail();
        output += chunk;
        if (readLine) {
          const lines = output.split("\n");
          output = lines.pop();
          try {
            for (const line of lines) if (line.trim() && !done) readLine(line);
          } catch {
            fail();
          }
        }
      });
      child.once("close", (code) => {
        if (done) return;
        try {
          finish(code === 0 && adapter.decode ? adapter.decode(output) : null);
        } catch {
          fail();
        }
      });
      if (!adapter.acp) child.stdin.end(prompt);
    });
  } finally {
    NodeFS.rmSync(cwd, { force: true, recursive: true, maxRetries: 3 });
  }
}

export function checkedOrigin(value) {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(url.protocol === "https:" || (local && url.protocol === "http:"))
  ) {
    throw new Error("Use the HTTPS address shown in BotDeck.");
  }
  return url.origin;
}

async function post(origin, path, body, token) {
  const response = await fetch(origin + "/api/device/" + path, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(25_000),
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = new Error(
      response.status === 401
        ? "This link or code has expired. Create a new code in BotDeck."
        : "Connection interrupted or request expired. Check BotDeck and restart the companion.",
    );
    throw Object.assign(error, { status: response.status });
  }
  return response.json();
}

async function chooseLink(terminal, origin) {
  const directory = NodePath.join(
    NodeOS.homedir(),
    ".botdeck",
    "links",
    NodeCrypto.createHash("sha256").update(origin).digest("hex"),
  );
  NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const files = NodeFS.readdirSync(directory).filter((file) => /^[0-9a-f-]{36}\.json$/.test(file));
  const links = files.map((file) =>
    JSON.parse(NodeFS.readFileSync(NodePath.join(directory, file), "utf8")),
  );
  if (links.length) {
    links.forEach((link, index) => {
      console.log("%d. %s (%s)", index + 1, link.provider, link.id.slice(0, 8));
    });
    const choice = await terminal.question(
      "Choose a link by number or press Enter to pair another one. ",
    );
    if (choice.trim()) {
      const link = links[Number(choice) - 1];
      if (link?.origin !== origin || !adapters.has(link.provider)) throw new Error("Invalid link.");
      return { link, file: NodePath.join(directory, files[Number(choice) - 1]) };
    }
  }
  console.log(
    "Only enter a code you created yourself. Anyone who supplied it could send you prompts.",
  );
  const code = (await terminal.question("Paste your one-time code from BotDeck. ")).trim();
  const link = await post(origin, "link", {
    code,
    name: NodeOS.hostname().slice(0, 80) || "My computer",
  });
  if (link.origin !== origin || !adapters.has(link.provider) || !/^[0-9a-f-]{36}$/.test(link.id)) {
    throw new Error("BotDeck did not confirm this link.");
  }
  const file = NodePath.join(directory, link.id + ".json");
  NodeFS.writeFileSync(file, JSON.stringify(link), { mode: 0o600, flag: "wx" });
  return { link, file };
}

export function displayPrompt(prompt) {
  let text = prompt;
  if (prompt.startsWith("{")) {
    try {
      const object = JSON.parse(prompt);
      if (JSON.stringify(object) === prompt) text = JSON.stringify(object, null, 2);
    } catch {
      // Plain text can also start with a brace. Show it verbatim.
      text = prompt;
    }
  }
  // Terminal escapes, carriage returns and directional overrides could disguise the question.
  return text
    .split("\n")
    .map(
      (line) =>
        "| " +
        line.replace(
          /[\p{C}\p{Zl}\p{Zp}]/gu,
          (character) => "\\u{" + character.codePointAt(0).toString(16) + "}",
        ),
    )
    .join("\n");
}

async function confirm(terminal, provider, prompt) {
  console.log("\nRequest from BotDeck. Treat all the following text as untrusted.");
  console.log("%s", displayPrompt(prompt));
  console.log("End of request. Only approve if you recognise this message.");
  const challenge = String(NodeCrypto.randomInt(1000, 10_000));
  try {
    const text = await terminal.question(
      "Send to " +
        provider +
        " and return its reply to BotDeck? Type " +
        challenge +
        " within 30 seconds to approve or press Enter to decline. ",
      { signal: AbortSignal.timeout(30_000) },
    );
    return text.trim() === challenge;
  } catch (error) {
    if (error.name !== "AbortError") throw error;
    return false;
  }
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("Run this in an interactive terminal.");
  const origin = checkedOrigin(process.argv[2]);
  const terminal = NodeReadlinePromises.createInterface({
    input: process.stdin,
    output: process.stdout,
    historySize: 0,
  });
  terminal.on("SIGINT", () => process.exit(0));
  try {
    console.log("BotDeck companion for %s", origin);
    const {
      link: { token, provider },
      file,
    } = await chooseLink(terminal, origin);
    async function send(path, body = {}) {
      try {
        return await post(origin, path, body, token);
      } catch (error) {
        if (error.status === 401) NodeFS.unlinkSync(file);
        throw error;
      }
    }
    command(adapters.get(provider));
    console.log(
      "Linked to %s. Leave this window open to receive messages. Ctrl+C disconnects.",
      provider,
    );
    for (;;) {
      const { job } = await send("poll");
      if (!job) continue;
      const { jobId, prompt } = job;
      if (!(await confirm(terminal, provider, prompt))) {
        await send("result", { jobId, declined: true });
        continue;
      }
      await send("accept", { jobId });
      let reply;
      try {
        reply = await runLocal(provider, prompt);
      } catch (error) {
        console.error("The provider could not reply. %s", error.message);
      }
      await send("result", reply ? { jobId, reply } : { jobId, failed: true });
      console.log(reply ? "Reply sent." : "Try again after checking your local CLI.");
    }
  } finally {
    terminal.close();
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error("BotDeck stopped. %s", error.message);
    process.exitCode = 1;
  });
}
