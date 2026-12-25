import type { BotRule, OrchestrationV2ApprovalSubject } from "@t3tools/contracts";

/**
 * Which rule decides an approval. An `allow` rule must be certain: it reads a command the way a
 * shell does and gives up on anything that could mean more than it shows. An `ask` rule only has
 * to be plausible, as asking is always safe.
 */
export interface RuleRequest {
  /** Absent when nothing vouches for what would run; then only the person can answer. */
  readonly subject?: OrchestrationV2ApprovalSubject | undefined;
  /** What the person is shown. Only `ask` rules read it. */
  readonly prompt?: string | undefined;
}

/** Programs that run what their arguments say. Only a rule that spells out every word fits them. */
const RUNS_ITS_ARGUMENTS = new Set(
  `bash sh zsh dash ksh fish csh tcsh busybox eval exec source . command builtin env sudo doas su
  nohup xargs time timeout nice ionice setsid stdbuf watch parallel ssh script flock unshare chroot
  trap alias`.split(/\s+/),
);
const SHELL_KEYWORD =
  /^(?:!|\[\[|if|then|elif|else|fi|for|while|until|do|done|case|esac|select|function|coproc|in)$/;
/** Longer than anything a rule is meant for. */
const COMMAND_MAX = 4_000;
/** Turns a search into something else. */
const FIND_ACTION = /^-(?:exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/;
const UP_A_FOLDER = /(?:^|[/=:])\.\.(?:\/|$)/;

interface Word {
  readonly text: string;
  /** False when any of it was quoted, so a pattern can name a literal `*`. */
  readonly bare: boolean;
}

/** The simple commands a shell would run, or null when the text could mean anything else. */
function readCommands(source: string): ReadonlyArray<ReadonlyArray<Word>> | null {
  // Printable ASCII only: no newlines, control characters or letters that only look familiar.
  if (source.length > COMMAND_MAX || !/^[\x20-\x7e]+$/.test(source)) return null;
  const commands: Array<Array<Word>> = [];
  let words: Array<Word> = [];
  let word = null as Word | null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  let index = 0;
  while (index < source.length) {
    const character = source[index]!;
    if (character === " ") {
      endWord();
      index++;
    } else if (character === "'" || character === '"') {
      const end = source.indexOf(character, index + 1);
      if (end === -1) return null;
      const inside = source.slice(index + 1, end);
      if (character === '"' && /[$`\\!]/.test(inside)) return null;
      word = { text: (word?.text ?? "") + inside, bare: false };
      index = end + 1;
    } else if (character === ";" || character === "|" || character === "&") {
      endWord();
      if (words.length === 0) return null;
      commands.push(words);
      words = [];
      const double = character !== ";" && source[index + 1] === character;
      index += double ? 2 : 1;
      // `a; ` and `a &` end there. After any other operator something must follow.
      const last = source.slice(index).trim() === "";
      if (last) return double || character === "|" ? null : commands;
    } else if (/[\w@%+=:,./*?[\]~^-]/.test(character)) {
      word = { text: (word?.text ?? "") + character, bare: word?.bare ?? true };
      index++;
    } else {
      // Substitution, redirection, groups, escapes, comments and history.
      return null;
    }
  }
  endWord();
  if (words.length === 0) return null;
  commands.push(words);
  return commands;
}

/** Whether the items follow the pattern, where a star stands for any run of them, also none. */
function follows<P, T>(
  pattern: ReadonlyArray<P>,
  items: ReadonlyArray<T>,
  isStar: (part: P) => boolean,
  fits: (part: P, item: T) => boolean,
): boolean {
  let at = 0;
  let star = -1;
  let resumeAt = 0;
  for (let index = 0; index < items.length;) {
    const part = pattern[at];
    if (part !== undefined && isStar(part)) {
      star = at++;
      resumeAt = index;
    } else if (part !== undefined && fits(part, items[index]!)) {
      at++;
      index++;
    } else if (star === -1) return false;
    else {
      at = star + 1;
      index = ++resumeAt;
    }
  }
  return pattern.slice(at).every(isStar);
}
const isStar = (part: string) => part === "*";
const globMatches = (pattern: string, text: string) =>
  follows([...pattern], [...text], isStar, (left, right) => left === right);
/** `*` on its own stands for any further words, and inside a word for any part of that word. */
const wordsMatch = (pattern: ReadonlyArray<Word>, words: ReadonlyArray<string>) =>
  follows(
    pattern,
    words,
    (word) => word.bare && word.text === "*",
    ({ text, bare }, word) => (bare ? globMatches(text, word) : text === word),
  );

function commandAllowed(pattern: ReadonlyArray<Word>, command: ReadonlyArray<Word>): boolean {
  const program = command[0]!.text;
  // Also refuses `NAME=value program`, which can change what the program does.
  if (!/^[\w./+-]+$/.test(program) || SHELL_KEYWORD.test(program)) return false;
  if (pattern[0]!.text.includes("*")) return false;
  const spelledOut = !pattern.some(({ text }) => text.includes("*"));
  if (RUNS_ITS_ARGUMENTS.has(program.split("/").at(-1)!) && !spelledOut) return false;
  const words = command.map(({ text }) => text);
  if (!spelledOut && words.some((word) => UP_A_FOLDER.test(word) || FIND_ACTION.test(word))) {
    return false;
  }
  return wordsMatch(pattern, words);
}

/** An MCP server chooses its tools' names, so a rule for them has to name the server. */
function toolAllowed(pattern: string, tool: string): boolean {
  if (!/^[\w.-]+$/.test(tool) || !globMatches(pattern, tool)) return false;
  const [, server, name] = /^mcp__(.+?)__(.*)$/.exec(tool) ?? [];
  if (server === undefined || name === undefined) return !tool.startsWith("mcp__");
  return (
    pattern.split("*")[0]!.startsWith(`mcp__${server}__`) &&
    (!name.includes("__") || pattern === tool)
  );
}

/** The one command a rule names, also as it is without the capital a phone keyboard starts with. */
const rulePatterns = (rule: string) =>
  [rule, rule.slice(0, 1).toLowerCase() + rule.slice(1)].flatMap((text) => {
    const [pattern, ...others] = readCommands(text) ?? [];
    return pattern !== undefined && others.length === 0 ? [pattern] : [];
  });

/** Compared without case, accents, look-alike forms, quotes and extra spaces. */
const plain = (text: string) =>
  text
    .normalize("NFKD")
    .replaceAll(/[\p{M}\p{Cf}]/gu, "")
    .toLowerCase()
    .replaceAll(/\s+/g, " ")
    .trim();
const unquoted = (text: string) => plain(text.replaceAll(/\\\r?\n|['"\\]/g, ""));

const LETTER = /[\p{L}\p{N}]/u;
/** Finds the rule's words in the text, in order, with anything between them. */
function mentions(text: string, rule: string): boolean {
  let from = 0;
  const find = (part: string, wordStart: boolean, wordEnd: boolean) => {
    for (let at = text.indexOf(part, from); at !== -1; at = text.indexOf(part, at + 1)) {
      const end = at + part.length;
      if (wordStart && LETTER.test(part[0]!) && LETTER.test(text[at - 1] ?? "")) continue;
      if (wordEnd && LETTER.test(part.at(-1)!) && LETTER.test(text[end] ?? "")) continue;
      from = end;
      return true;
    }
    return false;
  };
  return rule.split(" ").every((word) => {
    const parts = word.split("*");
    return parts.every(
      (part, index) => part === "" || find(part, index === 0, index === parts.length - 1),
    );
  });
}
const asks = (rule: string, texts: ReadonlyArray<string>) =>
  texts.some(
    (text) => mentions(plain(text), plain(rule)) || mentions(unquoted(text), unquoted(rule)),
  );

/**
 * The `allow` rule that surely covers the request, or null to leave it to the person: also when an
 * `ask` rule may cover it. Each part of a compound command needs a rule of its own.
 */
export function allowingRule(
  rules: ReadonlyArray<BotRule>,
  { subject, prompt }: RuleRequest,
): BotRule | null {
  if (subject === undefined) return null;
  const allow = rules.filter(({ effect }) => effect === "allow");
  let found: BotRule | undefined;
  if (subject.type === "tool") {
    found = allow.find(({ pattern }) => toolAllowed(pattern, subject.value));
  } else {
    const patterns = allow.map((rule) => ({ rule, patterns: rulePatterns(rule.pattern) }));
    const covering = readCommands(subject.value)?.map(
      (command) =>
        patterns.find((entry) => entry.patterns.some((words) => commandAllowed(words, command)))
          ?.rule,
    );
    if (covering?.every((rule) => rule !== undefined)) found = covering[0];
  }
  if (found === undefined) return null;
  const texts = [subject.value, (prompt ?? "").slice(0, COMMAND_MAX)];
  return rules.some((rule) => rule.effect === "ask" && asks(rule.pattern, texts)) ? null : found;
}

/** Why an `allow` pattern would never work or would allow nearly everything, or null. */
export function allowPatternProblem(pattern: string): string | null {
  const commands = readCommands(pattern);
  if (commands === null) {
    return "Write one plain command or tool name, without quotes left open, line breaks or symbols such as $, < and >.";
  }
  if (commands.length > 1) return "Write one command for each rule.";
  const words = commands[0]!;
  const first = words[0]!.text;
  if (!/[A-Za-z0-9]/.test(first) || (words.length > 1 && first.includes("*"))) {
    return "Start with the name of the command or tool. A rule cannot allow everything.";
  }
  if (first.startsWith("mcp__") && !/^mcp__[^*]+__/.test(first)) {
    return "Name the connector too, for example mcp__github__*.";
  }
  if (
    RUNS_ITS_ARGUMENTS.has(first.toLowerCase().split("/").at(-1)!) &&
    words.some(({ text }) => text.includes("*"))
  ) {
    return `${first} can run any other command, so write the whole command without *.`;
  }
  return null;
}
