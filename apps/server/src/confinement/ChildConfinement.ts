// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- This runs before the CLI's Effect runtime loads, below every library that starts a process.
import type * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AGENT_LAUNCH_SCRIPT, CLAUDE_GROUP_WATCH_SCRIPT } from "@t3tools/shared/agentLaunchScript";

import { guardServerFiles, type ServerFileGuard } from "./serverFileGuard.ts";

/**
 * Starts every child process under a Landlock allow list (`deploy/bots/image/confine.c`), because
 * bots steer nearly all of them and they run as the server's own user. See self-hosting.md.
 */

const LAUNCHER_VARIABLE = "BOTDECK_CONFINE";
const AGENT_HOME_VARIABLE = "BOTDECK_AGENT_HOME";
const PROCESS_LAUNCHER = "__process-launcher";
const NOT_FOUND = -NodeOS.constants.errno.ENOENT;
const NOT_ALLOWED = -NodeOS.constants.errno.EACCES;
const NODE_MODULES = "/usr/local/lib/node_modules";
const BROWSER_DIRECTORY = "/opt/botdeck-browser";

export interface ConfinementSettings {
  /** The compiled `confine.c`. */
  readonly launcher: string;
  /** HOME of everything the server starts. The bots own it. */
  readonly agentHome: string;
  readonly t3Home: string;
  readonly claudeHome: string;
  readonly codexHome: string;
  /** This program. It hosts its own helpers as hidden subcommands. */
  readonly serverExecutable: string;
}

/** What a child was asked to be, before confinement. `args` leaves out the program's own name. */
export interface ChildCommand {
  readonly file: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string | undefined;
  readonly env: Readonly<Record<string, string>>;
}

export type ConfinedCommand =
  | {
      readonly file: string;
      readonly args: ReadonlyArray<string>;
      readonly env: Record<string, string>;
    }
  | { readonly error: number };

const layout = (settings: ConfinementSettings) => {
  const state = `${settings.t3Home}/userdata`;
  return {
    state,
    computer: `${state}/computer`,
    attachments: `${state}/attachments`,
    // The server's own temporary files and caches. Others would be able to swap or read them.
    temporary: `${settings.t3Home}/server-tmp`,
    cache: `${settings.t3Home}/server-cache`,
    tools: `${settings.t3Home}/tools`,
    // Where threads work: worktrees, chats without a project, and projects made in the app.
    work: ["worktrees", "scratch", "projects"].map((name) => `${settings.t3Home}/${name}`),
    checkouts: `${settings.t3Home}/caches/worktree-checkouts`,
    npmCache: `${settings.t3Home}/caches/npm`,
  };
};

const isWithin = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

const realPath = (path: string) => {
  try {
    return NodeFS.realpathSync.native(path);
  } catch {
    return undefined;
  }
};

/** The file execvp would run, or the errno it would fail with. */
const findProgram = (file: string, cwd: string | undefined, path: string | undefined) => {
  const absolute = (value: string) =>
    value.startsWith("/") ? value : `${cwd ?? process.cwd()}/${value}`;
  const candidates = file.includes("/")
    ? [absolute(file)]
    : (path ?? "/usr/bin:/bin").split(":").map((entry) => `${absolute(entry || ".")}/${file}`);
  let error = NOT_FOUND;
  for (const candidate of candidates) {
    try {
      if (NodeFS.statSync(candidate).isDirectory()) {
        error = NOT_ALLOWED;
        continue;
      }
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      return candidate;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "EACCES") error = NOT_ALLOWED;
    }
  }
  return error;
};

/**
 * PATH with the folders a bot can write last. A program a bot drops in `~/.local/bin` still runs
 * by its own name, but it cannot stand in for `git`, `node` or a provider's CLI.
 */
export const agentPath = (settings: ConfinementSettings, path: string | undefined): string => {
  const own = [`${settings.agentHome}/.local/bin`, `${settings.agentHome}/.npm-global/bin`];
  const entries = [...new Set([...(path ?? "/usr/local/bin:/usr/bin:/bin").split(":"), ...own])];
  const { state, work } = layout(settings);
  const writable = (entry: string) =>
    !entry.startsWith("/") ||
    [settings.agentHome, state, "/tmp", "/var/tmp", "/dev", "/proc", ...work].some((root) =>
      isWithin(NodePath.normalize(entry), root),
    );
  return [
    ...entries.filter((entry) => !writable(entry)),
    ...entries.filter((entry) => writable(entry) && entry !== ""),
  ].join(":");
};

/** Absolute paths under `root` that the server itself named in the command. */
const mentions = (command: ChildCommand, root: string, depth: number) => {
  const found = new Set<string>();
  const pattern = new RegExp(
    `${root.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}${String.raw`(?:/[^/\s"'\\:;,=&|<>()]+)`.repeat(depth)}`,
    "g",
  );
  for (const text of [
    command.file,
    ...command.args,
    ...Object.values(command.env),
    command.cwd ?? "",
  ]) {
    if (!text.includes(root)) continue;
    for (const [match] of text.matchAll(pattern)) {
      // `..` would climb out of the folder the pattern promises.
      if (NodePath.normalize(match) === match) found.add(match);
    }
  }
  return [...found];
};

/** Our own scripts that end by running a program, and how far behind the script it is named. */
const AGENT_SCRIPTS = new Map([
  [AGENT_LAUNCH_SCRIPT, 2],
  [CLAUDE_GROUP_WATCH_SCRIPT, 3],
]);

/**
 * The program behind how the server starts it: `env -C <cwd> -- <command>` for most commands, and
 * the shells that watch over an agent. `at` is its place in the arguments.
 */
const unwrapLauncher = (command: ChildCommand) => {
  const { args } = command;
  let { file, cwd } = command;
  let at = -1;
  if (file === "/usr/bin/env") {
    const separator = args[0] === "-C" ? 2 : 0;
    const program = args[separator] === "--" ? args[separator + 1] : undefined;
    if (program === undefined) return undefined;
    if (separator === 2) cwd = args[1];
    file = program;
    at = separator + 1;
  }
  // Only the system's own shell: one a bot wrote could run anything with the agent's rights.
  while (file === "/bin/sh" && args[at + 1] === "-c") {
    const script = at + 2;
    const behind = AGENT_SCRIPTS.get(args[script] ?? "");
    const program = behind === undefined ? undefined : args[script + behind];
    if (behind === undefined || program === undefined) break;
    file = program;
    at = script + behind;
  }
  return at === -1 ? undefined : { at, file, cwd };
};

type Program = "claude" | "codex" | "tool" | "browser" | "server" | "other";

/** Decided by where the program really is. Bots can write in none of these places. */
const identify = (settings: ConfinementSettings, program: string): Program => {
  const real = realPath(program);
  if (real === undefined) return "other";
  const { tools } = layout(settings);
  const inTools = (name: string) =>
    [`${tools}/${name}`, realPath(`${tools}/${name}`)].some(
      (root) => root !== undefined && isWithin(real, root),
    );
  if (isWithin(real, `${NODE_MODULES}/@anthropic-ai`)) return "claude";
  if (isWithin(real, `${NODE_MODULES}/@openai`) || inTools("codex")) return "codex";
  if (
    isWithin(real, BROWSER_DIRECTORY) ||
    inTools("chrome-headless-shell") ||
    // The script the server writes to start Chrome in its own process group.
    isWithin(program, `${layout(settings).state}/server-browser/launchers`)
  ) {
    return "browser";
  }
  if (real === realPath(settings.serverExecutable)) return "server";
  return isWithin(real, realPath(tools) ?? tools) ? "tool" : "other";
};

const temporaryBrowserFolders = (temporary: string) => {
  try {
    return NodeFS.readdirSync(temporary)
      .filter((name) => name.startsWith("playwright"))
      .map((name) => `${temporary}/${name}`);
  } catch {
    return [];
  }
};

/** The allow list for one command, as launcher arguments. */
const grants = (
  settings: ConfinementSettings,
  command: ChildCommand,
  program: Program,
): ReadonlyArray<string> => {
  const paths = layout(settings);
  const read = ["/bin", "/etc", "/lib", "/lib64", "/opt", "/run", "/sbin", "/sys", "/usr", "/var"];
  const write = [
    // Chrome sets up its own sandbox through /proc. The kernel still guards other processes there.
    "/proc",
    "/dev",
    "/tmp",
    "/var/tmp",
    settings.agentHome,
    paths.computer,
    ...paths.work,
    paths.checkouts,
    paths.npmCache,
    // Handed over on purpose: a commit's index, a sign-in helper, a rendered page.
    ...mentions(command, paths.temporary, 1),
  ];
  read.push(
    paths.tools,
    ...mentions(command, `${paths.state}/push-hooks`, 1),
    ...mentions(command, `${paths.state}/server-browser/launchers`, 1),
    ...mentions(command, paths.attachments, 1),
  );
  if (program === "claude" || program === "codex" || program === "tool") {
    // People attach files for the agent to read.
    read.push(paths.attachments);
  }
  if (program === "claude") write.push(settings.claudeHome);
  if (program === "codex") write.push(settings.codexHome, `${paths.state}/providers/codex`);
  if (program === "tool") {
    write.push(
      ...mentions(command, `${paths.state}/providers`, 2),
      ...mentions(command, `${paths.state}/antigravity-tmp`, 1),
    );
  }
  if (program === "browser") {
    write.push(
      `${paths.state}/server-browser/profiles`,
      `${paths.state}/server-browser/downloads`,
      ...temporaryBrowserFolders(paths.temporary),
    );
  }
  if (program === "server" && command.args.includes("__speech-worker")) {
    write.push(`${paths.state}/speech`);
  }
  return [...read.flatMap((path) => ["--ro", path]), ...write.flatMap((path) => ["--rw", path])];
};

/** What to start instead of `command`, so that it cannot reach the server's state. */
export const confineCommand = (
  settings: ConfinementSettings,
  command: ChildCommand,
  argv0?: string,
): ConfinedCommand => {
  const paths = layout(settings);
  const env: Record<string, string> = { ...command.env };
  // The one child that stays outside: it starts the others, and confines each of them itself.
  if (
    command.args.length === 1 &&
    command.args[0] === PROCESS_LAUNCHER &&
    command.file === settings.serverExecutable
  ) {
    return {
      file: command.file,
      args: command.args,
      env: {
        ...env,
        [LAUNCHER_VARIABLE]: settings.launcher,
        [AGENT_HOME_VARIABLE]: settings.agentHome,
      },
    };
  }

  delete env[LAUNCHER_VARIABLE];
  delete env[AGENT_HOME_VARIABLE];
  // The server's own folders, which a child could not use.
  if (env.XDG_CACHE_HOME === paths.cache) delete env.XDG_CACHE_HOME;
  if (env.SQLITE_TMPDIR === paths.temporary) delete env.SQLITE_TMPDIR;
  // `docker exec` runs with a home that bots cannot write; its children get the bots' own.
  if (env.HOME === undefined || env.HOME === NodePath.dirname(settings.agentHome)) {
    env.HOME = settings.agentHome;
  }
  env.PATH = agentPath(settings, env.PATH);

  const args = [...command.args];
  let { file } = command;
  const inner = unwrapLauncher(command);
  const program = findProgram(inner?.file ?? file, inner?.cwd ?? command.cwd, env.PATH);
  // Behind a launcher a missing program is reported by it, as it is without confinement.
  if (typeof program === "number" && inner === undefined) return { error: program };
  let kind: Program = "other";
  if (typeof program === "string") {
    kind = identify(settings, program);
    if (kind === "other" && NodePath.basename(realPath(program) ?? "") === "node") {
      const script = args[inner === undefined ? 0 : inner.at + 1];
      if (script?.startsWith("/")) kind = identify(settings, script);
    }
    // What was checked is what runs, even if a file with the same name appears earlier on PATH.
    if (inner === undefined) file = program;
    else args[inner.at] = program;
  }
  return {
    file: settings.launcher,
    args: [
      ...grants(settings, { ...command, env }, kind),
      ...(argv0 === undefined || argv0 === command.file ? [] : ["--argv0", argv0]),
      "--",
      file,
      ...args,
    ],
    env,
  };
};

interface Installed {
  readonly settings: ConfinementSettings;
  readonly abi: string;
}

// The bootstrap and the CLI are separate bundles, so a module variable would exist twice.
const INSTALLED = Symbol.for("botdeck.childConfinement");
const installed = () => (globalThis as { [INSTALLED]?: Installed })[INSTALLED];

/** Confines a command for a caller that does not start it through Node, such as node-pty. */
export const confinedCommand = (command: ChildCommand): ConfinedCommand => {
  const active = installed();
  return active === undefined
    ? { file: command.file, args: command.args, env: { ...command.env } }
    : confineCommand(active.settings, command);
};

/** Undefined when children start as T3 Code starts them. */
export const confinementStatus = () => {
  const active = installed();
  return active === undefined
    ? undefined
    : { landlockVersion: active.abi, agentHome: active.settings.agentHome };
};

const CREDENTIAL_FILES = new Set([".credentials.json", ".claude.json", "auth.json"]);

/**
 * Whether `path`, with links resolved, is the server's own rather than a bot's or the person's
 * work. The server is not confined itself, so what it reads for a bot has to be checked.
 */
export const isConfinedServerPath = (path: string): boolean => {
  const active = installed();
  if (active === undefined) return false;
  const { settings } = active;
  const { computer, attachments, state, work } = layout(settings);
  const resolve = (value: string) => realPath(value) ?? NodePath.resolve(value);
  const real = resolve(path);
  if ([settings.claudeHome, settings.codexHome].some((root) => isWithin(real, resolve(root)))) {
    // The rest is shown to the person, such as images Codex made.
    return CREDENTIAL_FILES.has(NodePath.basename(real));
  }
  // A link to /proc/self would show this process, with its environment.
  if (isWithin(real, "/proc")) return true;
  return (
    isWithin(real, resolve(settings.t3Home)) &&
    ![computer, attachments, `${state}/browser-artifacts`, `${state}/themes`, ...work].some(
      (root) => isWithin(real, resolve(root)),
    )
  );
};

/** Where bots can plant a link, and what it must not lead to. */
const serverFileGuard = (settings: ConfinementSettings): ServerFileGuard => {
  const paths = layout(settings);
  const places = [
    settings.agentHome,
    settings.claudeHome,
    settings.codexHome,
    paths.computer,
    ...paths.work,
    paths.checkouts,
    paths.npmCache,
    `${paths.state}/providers`,
    `${paths.state}/antigravity-tmp`,
    `${paths.state}/server-browser`,
    "/tmp",
    "/var/tmp",
  ];
  const real = (path: string) => realPath(path) ?? path;
  const kept = [real(settings.t3Home), "/proc"];
  const open = [...places, paths.attachments].map(real);
  return {
    isBots: (path) => places.some((root) => isWithin(path, root)),
    isKept: (path) =>
      kept.some((root) => isWithin(path, root)) && !open.some((root) => isWithin(path, root)),
  };
};

/**
 * Whether a bot could swap the program at `path` for its own. Such a program never gets a
 * provider's sign-in, so the server must not pick it as that provider's.
 */
export const isBotsProgram = (path: string): boolean => {
  const active = installed();
  return active !== undefined && serverFileGuard(active.settings).isBots(realPath(path) ?? path);
};

interface SpawnOptions {
  file: string;
  args?: ReadonlyArray<string>;
  cwd?: string;
  envPairs?: ReadonlyArray<string>;
}

const confineOptions = <Options extends SpawnOptions>(
  settings: ConfinementSettings,
  options: Options,
): Options | number => {
  const [argv0 = options.file, ...args] = options.args ?? [];
  const pairs =
    options.envPairs ?? Object.entries(process.env).map(([key, value]) => `${key}=${value}`);
  const env = Object.fromEntries(
    pairs.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]),
  );
  const confined = confineCommand(
    settings,
    { file: options.file, args, cwd: options.cwd, env },
    argv0,
  );
  if ("error" in confined) return confined.error;
  return {
    ...options,
    file: confined.file,
    args: [confined.file, ...confined.args],
    envPairs: Object.entries(confined.env).map(([key, value]) => `${key}=${value}`),
  };
};

interface SyncBinding {
  spawn: (options: SpawnOptions) => object;
}

const wrapNodeSpawns = (settings: ConfinementSettings, childProcess: typeof NodeChildProcess) => {
  // spawn, exec, execFile and fork all start here.
  const { prototype } = childProcess.ChildProcess as unknown as {
    readonly prototype: {
      spawnfile: string;
      spawnargs: ReadonlyArray<string>;
      spawn: (options: SpawnOptions) => unknown;
    };
  };
  const { spawn } = prototype;
  prototype.spawn = function (options) {
    const confined = confineOptions(settings, options);
    // Started all the same, so that the caller sees the error it would see without confinement.
    const result = spawn.call(
      this,
      typeof confined === "number"
        ? { ...options, file: confined === NOT_ALLOWED ? "/etc/passwd" : "/proc/self/missing" }
        : confined,
    );
    this.spawnfile = options.file;
    this.spawnargs = options.args ?? [];
    return result;
  };
  // spawnSync, execSync and execFileSync all start here.
  const sync = (process as unknown as { readonly binding: (name: string) => SyncBinding }).binding(
    "spawn_sync",
  );
  const spawnSync = sync.spawn;
  sync.spawn = (options) => {
    const confined = confineOptions(settings, options);
    return typeof confined === "number"
      ? { error: confined, status: null, signal: null, output: null, pid: 0 }
      : spawnSync.call(sync, confined);
  };
};

/** A Node version that starts processes some other way must stop the server, not open it up. */
const provesItself = async (
  settings: ConfinementSettings,
  childProcess: typeof NodeChildProcess,
) => {
  const { computer } = layout(settings);
  const probe = ["/bin/sh", ["-c", `ls "$1" >/dev/null && ! ls "$2" 2>/dev/null`, "sh"]] as const;
  const args = [...probe[1], computer, settings.t3Home];
  const asynchronous = await new Promise<boolean>((resolve) => {
    childProcess
      .spawn(probe[0], args, { stdio: "ignore" })
      .on("error", () => resolve(false))
      .on("exit", (code) => resolve(code === 0));
  });
  return asynchronous && childProcess.spawnSync(probe[0], args, { stdio: "ignore" }).status === 0;
};

/**
 * Off unless BOTDECK_CONFINE names the launcher. Call once, before anything can start a process.
 * Throws when confinement is asked for but fails.
 */
export const installChildConfinement = async (): Promise<void> => {
  const launcher = process.env[LAUNCHER_VARIABLE];
  if (launcher === undefined || launcher === "" || installed() !== undefined) return;
  const required = (name: string) => {
    const value = process.env[name];
    if (value === undefined || !NodePath.isAbsolute(value)) {
      throw new Error(`${LAUNCHER_VARIABLE} is set, so ${name} must be an absolute path.`);
    }
    return NodePath.resolve(value);
  };
  if (process.platform !== "linux") throw new Error(`${LAUNCHER_VARIABLE} works on Linux only.`);
  const settings: ConfinementSettings = {
    launcher: required(LAUNCHER_VARIABLE),
    agentHome: required(AGENT_HOME_VARIABLE),
    t3Home: required("T3CODE_HOME"),
    claudeHome: required("CLAUDE_CONFIG_DIR"),
    codexHome: required("CODEX_HOME"),
    serverExecutable: process.execPath,
  };
  if (NodeFS.statSync(settings.launcher).uid !== 0 && process.getuid?.() !== 0) {
    // Bots run as the server's user, so they could replace a launcher that user owns.
    throw new Error(`${settings.launcher} must belong to root.`);
  }

  const require = NodeModule.createRequire(import.meta.url);
  const childProcess = require("node:child_process") as typeof NodeChildProcess;
  let abi: string;
  try {
    abi = childProcess
      .execFileSync(settings.launcher, ["--check"], { encoding: "utf8", env: {} })
      .trim();
  } catch (cause) {
    throw new Error(
      "The bots cannot be kept away from this server's own files, so it does not start. " +
        "BotDeck needs Linux 6.12 or newer with Landlock turned on.",
      { cause },
    );
  }

  const paths = layout(settings);
  // A folder needs to exist before a child can be given it.
  for (const directory of [
    settings.agentHome,
    settings.claudeHome,
    settings.codexHome,
    paths.computer,
    paths.temporary,
    ...paths.work,
    paths.checkouts,
    paths.npmCache,
  ]) {
    NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  wrapNodeSpawns(settings, childProcess);
  if (!(await provesItself(settings, childProcess))) {
    throw new Error(
      "Child processes are not kept away from this server's own files. Not starting.",
    );
  }

  const shared = require("node:fs") as typeof NodeFS;
  guardServerFiles(shared, serverFileGuard(settings), NodePath.resolve);
  // Bots own /tmp, so the server keeps its files elsewhere. Children still find TMPDIR unset.
  (require("node:os") as { tmpdir: typeof NodeOS.tmpdir }).tmpdir = () => paths.temporary;
  NodeModule.syncBuiltinESMExports();
  process.env.SQLITE_TMPDIR = paths.temporary;
  delete process.env[LAUNCHER_VARIABLE];
  delete process.env[AGENT_HOME_VARIABLE];
  (globalThis as { [INSTALLED]?: Installed })[INSTALLED] = { settings, abi };
};

/** One line for the server's log at start. */
export const describeConfinement = () => {
  const status = confinementStatus();
  if (status !== undefined) {
    return {
      confined: true,
      message: `Bots are kept out of this server's own files (Landlock version ${status.landlockVersion}). Their home is ${status.agentHome}.`,
    } as const;
  }
  return process.env.BOTDECK_EXTERNAL_SANDBOX === "1"
    ? ({
        confined: false,
        message: `Bots are NOT kept out of this server's own files: ${LAUNCHER_VARIABLE} is not set.`,
      } as const)
    : undefined;
};
