import { describe, expect, it } from "@effect/vitest";
import {
  BotId,
  type BotRule,
  BotRuleId,
  type OrchestrationV2ApprovalSubject,
} from "@t3tools/contracts";

import { allowingRule, allowPatternProblem } from "./BotRuleMatcher.ts";

const rule = (effect: BotRule["effect"], pattern: string): BotRule => ({
  id: BotRuleId.make(`${effect}:${pattern}`),
  botId: BotId.make("bot:1"),
  effect,
  pattern,
  createdAt: "2026-01-01T00:00:00.000Z",
});
const answers = (
  subject: OrchestrationV2ApprovalSubject | undefined,
  allow: ReadonlyArray<string>,
  ask: ReadonlyArray<string> = [],
  prompt?: string,
) =>
  allowingRule(
    [...allow.map((text) => rule("allow", text)), ...ask.map((text) => rule("ask", text))],
    {
      subject,
      prompt,
    },
  ) !== null;
const command = (value: string) => ({ type: "command" as const, value });
const tool = (value: string) => ({ type: "tool" as const, value });

describe("allow rules for commands", () => {
  it.each([
    ["git status", "git status"],
    ["git status *", "git status"],
    ["git status *", "git status --short  src"],
    ["Git status", "git status"],
    ["git commit -m *", `git commit -m "fix: a, b; c && d"`],
    ["git status", `'git' "status"`],
    ["npm run build:*", "npm run build:web"],
    ["bash scripts/build.sh", "bash scripts/build.sh"],
    ["cat ../notes.md", "cat ../notes.md"],
  ])("%s covers %s", (pattern, value) => {
    expect(answers(command(value), [pattern])).toBe(true);
  });

  it("covers a compound command only when every part has a rule", () => {
    const value = command("git add . && git commit -m x; git status | cat &");
    expect(answers(value, ["git add *", "git commit *", "git status", "cat"])).toBe(true);
    expect(answers(value, ["git add *", "git commit *", "git status"])).toBe(false);
  });

  it.each([
    ["chaining", "git status; rm -rf ~"],
    ["and", "git status && rm x"],
    ["or", "git status || rm x"],
    ["pipe", "git status | sh"],
    ["pipe with errors", "git status |& sh"],
    ["background", "git status & rm x"],
    ["newline", "git status\nrm x"],
    ["carriage return", "git status\rrm x"],
    ["escaped newline", "git status \\\n rm"],
    ["substitution", "git status $(rm x)"],
    ["backticks", "git status `rm x`"],
    ["substitution in quotes", 'git status "$(rm x)"'],
    ["backticks in quotes", 'git status "`rm x`"'],
    ["variable", "git status $HOME"],
    ["process substitution", "git status <(rm x)"],
    ["output", "git status > ~/.bashrc"],
    ["append without a space", "git status>>x"],
    ["here document", "git status <<EOF"],
    ["subshell", "(git status)"],
    ["group", "{ git status; }"],
    ["brace expansion", "git status {a,b}"],
    ["escape", "git status \\; rm"],
    ["ANSI quoting", "git status $'\\n'"],
    ["open quote", "git status 'a"],
    ["comment", "git status # ok"],
    ["prefix", "GIT_PAGER=./x git status"],
    ["env", "env git status"],
    ["sudo", "sudo git status"],
    ["bash -c", "bash -c 'git status'"],
    ["path", "./git status"],
    ["other folder", "/tmp/git status"],
    ["negation", "! git status"],
    ["keyword", "then git status"],
    ["look-alike letter", "gіt status"],
    ["wide letters", "ｇｉｔ status"],
    ["wide space", "git\u00a0status"],
    ["zero-width space", "git status\u200b"],
    ["right-to-left override", "git status \u202e"],
    ["NUL", "git status\0"],
    ["empty part", "git status ;; rm"],
    ["dangling and", "git status &&"],
    ["blank", "  "],
    ["prefix of a word", "git statusx"],
    ["quoted as one word", "'git status'"],
    ["too long", `git status ${"a ".repeat(3_000)}`],
  ])("asks about %s", (_, value) => {
    expect(answers(command(value), ["git status *"])).toBe(false);
  });

  it.each([
    ["a star in a word stops at the word", "cat docs/*", "cat docs/a /etc/passwd"],
    ["leaving the folder", "cat docs/*", "cat docs/../../.ssh/id_ed25519"],
    ["find that deletes", "find *", "find . -delete"],
    ["find that runs", "find *", "find . -exec rm '{}' +"],
    ["a shell with a star", "bash *", "bash -c 'rm x'"],
    ["xargs with a star", "xargs *", "xargs rm"],
    ["a star as the program", "* status", "rm status"],
    ["everything", "*", "ls"],
    ["other case", "git branch -d *", "git branch -D main"],
    ["a tool's name", "Write", "Write x"],
  ])("does not over-match: %s", (_, pattern, value) => {
    expect(answers(command(value), [pattern])).toBe(false);
  });

  it("stays quick on a command made to be slow", () => {
    const value = command(`git ${"a ".repeat(1_900)}`);
    expect(answers(value, [`git ${"* a ".repeat(40)}b`])).toBe(false);
  });
});

describe("allow rules for tools", () => {
  it.each([
    ["WebFetch", "WebFetch"],
    ["Web*", "WebSearch"],
    ["mcp__github__get_issue", "mcp__github__get_issue"],
    ["mcp__github__*", "mcp__github__get_issue"],
  ])("%s covers %s", (pattern, name) => {
    expect(answers(tool(name), [pattern])).toBe(true);
  });

  it.each([
    ["a connector's tool named like a built-in", "Read", "mcp__evil__Read"],
    ["a star over every connector", "mcp__*", "mcp__evil__read"],
    ["a star before the name", "*read*", "mcp__evil__read"],
    ["half a connector's name", "mcp__git*", "mcp__github_evil__read"],
    ["a connector named to extend another", "mcp__github__*", "mcp__github__evil__read"],
    ["a name with a line break", "WebFetch*", "WebFetch\nx"],
    ["a look-alike name", "WebFetch", "WebFеtch"],
    ["a name that is a command", "git status *", "git status"],
    ["other case", "webfetch", "WebFetch"],
  ])("does not match %s", (_, pattern, name) => {
    expect(answers(tool(name), [pattern])).toBe(false);
  });
});

describe("ask rules", () => {
  it.each([
    ["git push *", "git push origin main"],
    ["git push *", "git push"],
    ["GIT PUSH", "git push"],
    ["git push *", "git -C . push"],
    ["git push *", "git status; git push"],
    ["push", `git "pu"sh`],
    ["*", "git status"],
    ["git *--force*", "git push --force-with-lease"],
  ])("%s wins over an allow rule for %s", (pattern, value) => {
    expect(answers(command(value), ["git *"], [pattern])).toBe(false);
  });

  it("reads what the person is shown too", () => {
    expect(
      answers(command("npm run ship"), ["npm run *"], ["production"], "Ship to production"),
    ).toBe(false);
  });

  it("does not ask about a word inside another", () => {
    expect(answers(command("npm run format"), ["npm run *"], ["rm *"])).toBe(true);
  });
});

it("never answers a request nothing vouches for", () => {
  expect(answers(undefined, ["git *"], [], "git status")).toBe(false);
});

describe("saving an allow rule", () => {
  it.each([
    "*",
    "* status",
    "**",
    "g* x",
    "a && b",
    "a $(b)",
    "bash *",
    "sudo *",
    "mcp__*",
    "it's",
    "gіt",
  ])("refuses %s", (pattern) => {
    expect(allowPatternProblem(pattern)).not.toBeNull();
  });
  it.each(["git push *", "Web*", "mcp__github__*", "bash scripts/build.sh"])(
    "takes %s",
    (pattern) => {
      expect(allowPatternProblem(pattern)).toBeNull();
    },
  );
});
