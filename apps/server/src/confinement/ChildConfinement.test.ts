// oxlint-disable effecttsgo/node-builtin-import -- The test writes a real program for the launcher to find.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { agentScopeCommand } from "@t3tools/shared/AgentScope";
import { CLAUDE_GROUP_WATCH_SCRIPT } from "@t3tools/shared/agentLaunchScript";

import {
  agentPath,
  confineCommand,
  confinedCommand,
  type ConfinementSettings,
} from "./ChildConfinement.ts";

const settings: ConfinementSettings = {
  launcher: "/usr/local/libexec/botdeck-confine",
  agentHome: "/vol/home",
  t3Home: "/vol/.t3",
  claudeHome: "/vol/.claude",
  codexHome: "/vol/.codex",
  serverExecutable: process.execPath,
};

const confine = (
  file: string,
  args: ReadonlyArray<string> = [],
  env: Record<string, string> = {},
) => {
  const confined = confineCommand(settings, {
    file,
    args,
    cwd: "/",
    env: { PATH: "/usr/bin:/bin", ...env },
  });
  if ("error" in confined) throw new Error(String(confined.error));
  const end = confined.args.indexOf("--");
  const given = (flag: string) =>
    confined.args.flatMap((arg, index) =>
      index < end && arg === flag ? [confined.args[index + 1]!] : [],
    );
  return {
    ...confined,
    read: given("--ro"),
    write: given("--rw"),
    command: confined.args.slice(end + 1),
  };
};

describe("ChildConfinement", () => {
  it("leaves commands alone when it is off", () => {
    const command = { file: "sh", args: ["-c", "true"], cwd: undefined, env: { A: "1" } };
    assert.deepEqual(confinedCommand(command), {
      file: "sh",
      args: ["-c", "true"],
      env: { A: "1" },
    });
  });

  it("gives a child the bots' files and nothing of the server's", () => {
    const { file, read, write, command } = confine("sh", ["-c", "true"]);
    assert.equal(file, settings.launcher);
    assert.deepEqual(command, ["/usr/bin/sh", "-c", "true"]);
    assert.include(write, "/vol/.t3/userdata/computer");
    assert.include(write, "/vol/home");
    const all = [...read, ...write];
    for (const kept of [
      "/",
      "/vol",
      "/vol/.t3",
      "/vol/.t3/userdata",
      "/vol/.t3/server-tmp",
      "/vol/.claude",
      "/vol/.codex",
    ]) {
      assert.notInclude(all, kept);
    }
    assert.isFalse(all.some((path) => /secrets|sqlite|attachments|providers/.test(path)));
  });

  it("hands over a temporary folder only when the server names it", () => {
    const own = "/vol/.t3/server-tmp/t3-index-1";
    const { write, read } = confine("git", ["status"], {
      GIT_INDEX_FILE: `${own}/index`,
      NOTE: "/vol/.t3/server-tmp/.. /vol/.t3/server-tmp/../userdata/secrets",
    });
    assert.include(write, own);
    assert.isFalse([...read, ...write].some((path) => path.includes("..")));
    assert.include(
      confine("cat", ["/vol/.t3/userdata/attachments/a.pdf"]).read,
      "/vol/.t3/userdata/attachments/a.pdf",
    );
  });

  it("does not hand provider sign-ins to a command that only claims them", () => {
    const { read, write } = confine("sh", [], {
      CODEX_HOME: "/vol/.codex",
      GEMINI_HOME: "/vol/.t3/userdata/providers/antigravity/key",
    });
    assert.isFalse([...read, ...write].some((path) => /codex|providers/.test(path)));
  });

  it("gives Antigravity its Google sign-in only when bots cannot swap the program", () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botdeck-confine-"));
    try {
      const profile = `${home}/.t3/userdata/providers/antigravity/key`;
      const granted = (program: string) => {
        NodeFS.mkdirSync(NodePath.dirname(program), { recursive: true });
        NodeFS.writeFileSync(program, "", { mode: 0o755 });
        const confined = confineCommand(
          { ...settings, t3Home: `${home}/.t3`, agentHome: `${home}/home` },
          { file: program, args: ["acp"], cwd: "/", env: { GEMINI_HOME: profile } },
        );
        if ("error" in confined) throw new Error(String(confined.error));
        return confined.args.includes(profile);
      };
      assert.isTrue(granted(`${home}/.t3/tools/antigravity-acp/linux-x64/versions/1/antigravity`));
      assert.isFalse(granted(`${home}/home/.local/bin/agy`));
    } finally {
      NodeFS.rmSync(home, { recursive: true });
    }
  });

  it("lets the browser's start script run", () => {
    const launcher = "/vol/.t3/userdata/server-browser/launchers/1";
    assert.include(confine("/usr/bin/env", ["-C", "/tmp", "--", launcher]).read, launcher);
  });

  it("looks through the trampoline and runs the file it checked", () => {
    const { command } = confine("/usr/bin/env", ["-C", "/tmp", "--", "sh", "-c", "true"]);
    assert.deepEqual(command, ["/usr/bin/env", "-C", "/tmp", "--", "/usr/bin/sh", "-c", "true"]);
  });

  it("gives an agent its own rights behind the shell that starts it, and no other shell", () => {
    // A program under the volume's tools folder stands in for a provider's.
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "botdeck-confine-"));
    try {
      const codex = `${home}/.t3/tools/codex/1/codex`;
      NodeFS.mkdirSync(NodePath.dirname(codex), { recursive: true });
      NodeFS.writeFileSync(codex, "", { mode: 0o755 });
      const start = (shell: string, file: string, before: ReadonlyArray<string>) => {
        const { command, args } = agentScopeCommand({ command: codex, args: ["serve"], shell });
        const confined = confineCommand(
          { ...settings, t3Home: `${home}/.t3` },
          { file, args: [...before, command, ...args], cwd: "/", env: {} },
        );
        if ("error" in confined) throw new Error(String(confined.error));
        assert.deepEqual(confined.args.slice(-2), [codex, "serve"]);
        return confined.args;
      };
      const watched = ["-c", CLAUDE_GROUP_WATCH_SCRIPT, "t3-claude", "/"];
      assert.include(start("/bin/sh", "/usr/bin/env", ["--"]), settings.codexHome);
      assert.include(start("/bin/sh", "/bin/sh", watched), settings.codexHome);
      assert.notInclude(start("/tmp/sh", "/usr/bin/env", ["--"]), settings.codexHome);
      assert.notInclude(start("/tmp/sh", "/bin/sh", watched), settings.codexHome);
    } finally {
      NodeFS.rmSync(home, { recursive: true });
    }
  });

  it("keeps the errors of a missing and a non-executable program", () => {
    const start = (file: string) =>
      confineCommand(settings, { file, args: [], cwd: "/", env: { PATH: "/usr/bin" } });
    assert.deepEqual(start("no-such-program"), { error: -2 });
    assert.deepEqual(start("/etc/passwd"), { error: -13 });
  });

  it("starts only the server's own process launcher outside", () => {
    const helper = confineCommand(settings, {
      file: process.execPath,
      args: ["__process-launcher"],
      cwd: undefined,
      env: {},
    });
    assert.isTrue("file" in helper && helper.file === process.execPath);
    assert.isTrue("env" in helper && helper.env.BOTDECK_CONFINE === settings.launcher);
    assert.equal(confine("/usr/bin/env", ["__process-launcher"]).file, settings.launcher);
    assert.equal(
      confine(process.execPath, ["__process-launcher", "-e", "1"]).file,
      settings.launcher,
    );
  });

  it("puts folders a bot can write last on PATH", () => {
    assert.equal(
      agentPath(settings, "/vol/home/.local/bin:/tmp/x:.:/usr/bin:/opt/../tmp/y:/bin"),
      "/usr/bin:/bin:/vol/home/.local/bin:/tmp/x:.:/opt/../tmp/y:/vol/home/.npm-global/bin",
    );
  });

  it("gives children the bots' home and no launcher setting", () => {
    const { env } = confine("sh", [], {
      HOME: "/vol",
      BOTDECK_CONFINE: "x",
      XDG_CACHE_HOME: "/vol/.t3/server-cache",
      SQLITE_TMPDIR: "/vol/.t3/server-tmp",
    });
    assert.equal(env.HOME, "/vol/home");
    assert.notProperty(env, "BOTDECK_CONFINE");
    assert.notProperty(env, "XDG_CACHE_HOME");
    assert.notProperty(env, "SQLITE_TMPDIR");
    assert.equal(
      confine("sh", [], { HOME: "/vol/.t3/server-tmp/h" }).env.HOME,
      "/vol/.t3/server-tmp/h",
    );
  });
});
