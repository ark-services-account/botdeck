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

const SHELL_KEYWORD =
  /^(?:!|\[\[|if|then|elif|else|fi|for|while|until|do|done|case|esac|select|function|coproc|in)$/;
/** Longer than anything a rule is meant for. */
const COMMAND_MAX = 4_000;
const UP_A_FOLDER = /(?:^|[/=:])\.\.(?:\/|$)/;

const letters = (text: string) => new Set(text);
const names = (text: string) => new Set(text.split(/\s+/));
/**
 * The only programs a `*` may follow, with the options it may stand for: they read and print. Not
 * `git`, as `status`, `diff` and `log` run what the settings in their folder name. Safe options are
 * listed, not unsafe ones, as Claude Code puts ugrep and bfs behind `grep` and `find`.
 */
const READERS: ReadonlyMap<
  string,
  { readonly short: ReadonlySet<string>; readonly long: ReadonlySet<string> }
> = new Map(
  Object.entries({
    basename: ["az", "multiple suffix zero"],
    cat: ["AbeEnstTuv", "number number-nonblank show-all show-ends show-tabs squeeze-blank"],
    cmp: ["bilns", "bytes ignore-initial print-bytes quiet silent verbose"],
    cut: ["bcdfsz", "bytes characters complement delimiter fields only-delimited"],
    df: ["ahHikPT", "all human-readable inodes portability print-type si total"],
    diff: [
      "abBiNqrsuUwy",
      "brief ignore-all-space ignore-blank-lines ignore-case ignore-space-change new-file recursive side-by-side text unified",
    ],
    dirname: ["z", "zero"],
    du: ["abcdhHkLmsx", "all apparent-size bytes human-readable max-depth summarize total"],
    echo: ["eEn", ""],
    grep: [
      "ABCEFGHLPRabcehilmnoqrsvwx",
      "after-context basic-regexp before-context color context count exclude exclude-dir extended-regexp files-with-matches files-without-match fixed-strings ignore-case include invert-match line-number line-regexp max-count no-filename no-messages only-matching perl-regexp quiet recursive regexp silent text with-filename word-regexp",
    ],
    head: ["cnqvz", "bytes lines quiet silent verbose zero-terminated"],
    ls: [
      "1ABCFGHLNQRSTUXabcdfghiklmnopqrstuvwxZ",
      "all almost-alias color directory full-time group-directories-first human-readable inode reverse recursive size sort time time-style",
    ],
    nl: ["bfhinpsvwl", "body-numbering"],
    pwd: ["LP", ""],
    readlink: ["efmnqsvz", "canonicalize canonicalize-existing canonicalize-missing no-newline"],
    realpath: ["eLmPqsz", "canonicalize-existing canonicalize-missing no-symlinks relative-to"],
    rg: [
      "ABCFHILNPSUacegilmnoqstvwxT0",
      "after-context before-context case-sensitive color column context count count-matches crlf files files-with-matches files-without-match fixed-strings follow glob heading hidden iglob ignore-case invert-match json line-number line-regexp max-columns max-count max-depth multiline multiline-dotall no-config no-filename no-heading no-ignore no-ignore-vcs no-line-number no-messages null only-matching passthru pcre2 quiet regexp smart-case sort sortr stats text trim type type-not unrestricted vimgrep with-filename word-regexp",
    ],
    stat: ["Lcft", "dereference file-system format terse"],
    tail: ["cnqvz", "bytes lines quiet silent verbose zero-terminated"],
    tr: ["cCdst", "complement delete squeeze-repeats truncate-set1"],
    wc: ["Lclmw", "bytes chars lines max-line-length words"],
  }).map(([program, [short, long]]) => [program, { short: letters(short!), long: names(long!) }]),
);
/** `find` takes words, not letters, and reads them after its folders. */
const FIND_WORDS = names(
  `-H -L -P -a -and -atime -ctime -daystart -depth -empty -false -follow -group -iname -ipath -iregex
  -links -maxdepth -mindepth -mmin -mount -mtime -name -newer -nogroup -not -nouser -o -or -path -perm
  -print -print0 -prune -readable -regex -regextype -samefile -size -true -type -user -writable
  -xdev`,
);

/** Whether every option is one that keeps the program to reading. */
function onlyReads(words: ReadonlyArray<string>): boolean {
  const [program, ...rest] = words;
  if (program === "find") {
    return rest.every((word) => !/^-[^\d]/.test(word) || FIND_WORDS.has(word));
  }
  const options = READERS.get(program!);
  if (options === undefined) return false;
  const end = rest.indexOf("--");
  return (end === -1 ? rest : rest.slice(0, end)).every((word) => {
    if (!word.startsWith("-") || word === "-") return true;
    if (word.startsWith("--")) return options.long.has(word.slice(2).split("=", 1)[0]!);
    // A value may follow its letter at once, and only passes when its own letters would.
    return Array.from(word.slice(1)).every(
      (sign) => !/[a-z]/i.test(sign) || options.short.has(sign),
    );
  });
}

interface Word {
  readonly text: string;
  /** False when any of it was quoted, so a pattern can name a literal `*`. */
  readonly bare: boolean;
}
/** An unquoted `~`, which the shell turns into somebody's home folder. A quoted one is only a name. */
const HOME = "\u0001";
const shown = (text: string) => text.replaceAll(HOME, "~");

/**
 * The simple commands a shell would run, or null when the text could mean anything else. In a rule
 * an unquoted `*` is the rule's own. In a command the shell would put file names there first, and a
 * file can be called anything, so nobody can tell what would run.
 */
function readCommands(
  source: string,
  kind: "rule" | "command",
): ReadonlyArray<ReadonlyArray<Word>> | null {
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
      // Some shells let a backslash keep this quote open.
      if (inside.endsWith("\\")) return null;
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
    } else if (character === "=" && word === null) {
      // `=name` is a program's path in zsh.
      return null;
    } else if (character === "~" || (character === "*" && kind === "rule")) {
      const text = character === "~" ? HOME : character;
      word = { text: (word?.text ?? "") + text, bare: word?.bare ?? true };
      index++;
    } else if (/[\w@%+=:,./-]/.test(character)) {
      word = { text: (word?.text ?? "") + character, bare: word?.bare ?? true };
      index++;
    } else {
      // Substitution, redirection, groups, file name patterns, escapes, comments and history.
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
const isWild = ({ text, bare }: Word) => bare && text.includes("*");
/**
 * `*` on its own stands for any further words, and inside a word for any part of that word. At the
 * start of a word it is a name in the same folder, so `*.md` is not `/root/notes.md`.
 */
const wordsMatch = (pattern: ReadonlyArray<Word>, words: ReadonlyArray<string>) =>
  follows(
    pattern,
    words,
    (word) => word.bare && word.text === "*",
    (part, word) =>
      isWild(part)
        ? globMatches(part.text, word) && !(part.text.startsWith("*") && word.startsWith("/"))
        : part.text === word,
  );

function commandAllowed(pattern: ReadonlyArray<Word>, command: ReadonlyArray<Word>): boolean {
  const [program] = command;
  if (SHELL_KEYWORD.test(program!.text)) return false;
  // `"A=1" b` runs a program called A=1, and `A=1 b` does not.
  if (program!.text.includes("=") && program!.bare !== pattern[0]!.bare) return false;
  const words = command.map(({ text }) => text);
  if (pattern.some(isWild)) {
    if (pattern[0]!.text !== program!.text || !onlyReads(words)) return false;
    // Neither shows which folder it ends in.
    if (words.some((word) => UP_A_FOLDER.test(word) || word.includes(HOME))) return false;
  }
  return wordsMatch(pattern, words);
}

/** Tools whose input is a script. Their name says nothing about what would run. */
const RUNS_COMMANDS = new Set(["Bash", "Monitor", "PowerShell"]);

/** An MCP server chooses its tools' names, so a rule for them has to name the server. */
function toolAllowed(pattern: string, tool: string): boolean {
  if (!/^[\w.-]+$/.test(tool) || RUNS_COMMANDS.has(tool) || !globMatches(pattern, tool))
    return false;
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
    const [pattern, ...others] = readCommands(text, "rule") ?? [];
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
/** One spelling for a path: `a//b`, `a/./b` and `a/c/../b` all name `a/b`. */
function onePath(text: string): string {
  let path = text.replaceAll(/\/(?:\.?\/)+/g, "/");
  for (let before = ""; before !== path;) {
    before = path;
    path = path.replaceAll(/(^|[\s/=:])(?!\.\.\/)[^\s/=:]+\/\.\.(?:\/|(?=\s|$))/g, "$1");
  }
  return path;
}
/** The home folder has many names. What follows it is enough to ask about. */
const withoutHome = (rule: string) =>
  rule.replaceAll(/(^|[\s=:])(?:~|\$home|\$\{home\})(?=\/)/g, "$1");
const asks = (rule: string, texts: ReadonlyArray<string>) =>
  texts.some(
    (text) =>
      mentions(plain(text), plain(rule)) ||
      mentions(unquoted(text), unquoted(rule)) ||
      mentions(onePath(unquoted(text)), onePath(withoutHome(unquoted(rule)))),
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
  const texts = [subject.value, (prompt ?? "").slice(0, COMMAND_MAX)];
  let found: BotRule | undefined;
  if (subject.type === "tool") {
    found = allow.find(({ pattern }) => toolAllowed(pattern, subject.value));
  } else {
    const commands = readCommands(subject.value, "command");
    if (commands === null) return null;
    const patterns = allow.map((rule) => ({ rule, patterns: rulePatterns(rule.pattern) }));
    const covering = commands.map(
      (command) =>
        patterns.find((entry) => entry.patterns.some((words) => commandAllowed(words, command)))
          ?.rule,
    );
    if (covering.every((rule) => rule !== undefined)) found = covering[0];
    // As the shell reads it, so no spelling hides a word from an `ask` rule.
    texts.push(...commands.map((command) => command.map(({ text }) => shown(text)).join(" ")));
  }
  return found === undefined || anyAsks(rules, texts) ? null : found;
}

function anyAsks(rules: ReadonlyArray<BotRule>, texts: ReadonlyArray<string>): boolean {
  const inHome = texts.some((text) => text.includes("~"));
  return rules.some(
    ({ effect, pattern }) =>
      effect === "ask" &&
      // `~/x` and `/home/me/x` may be one file.
      (asks(pattern, texts) || (inHome && /(?:^|\s)\/\w/.test(pattern))),
  );
}

/** Whether an `ask` rule may cover the request, for a bot that otherwise never asks. */
export function mayNeedAsking(
  rules: ReadonlyArray<BotRule>,
  { subject, prompt }: RuleRequest,
): boolean {
  const commands = subject?.type === "command" ? readCommands(subject.value, "command") : null;
  return anyAsks(rules, [
    ...(subject === undefined ? [] : [subject.value]),
    (prompt ?? "").slice(0, COMMAND_MAX),
    ...(commands ?? []).map((command) => command.map(({ text }) => shown(text)).join(" ")),
  ]);
}

/** Why an `allow` pattern would never work or would allow nearly everything, or null. */
export function allowPatternProblem(pattern: string): string | null {
  const commands = readCommands(pattern, "rule");
  if (commands === null) {
    return "Write one plain command or tool name, without quotes left open, line breaks or symbols such as $, <, >, ? and [.";
  }
  if (commands.length > 1) return "Write one command for each rule.";
  const words = commands[0]!;
  const first = shown(words[0]!.text);
  if (!/[A-Za-z0-9]/.test(first) || (words.length > 1 && isWild(words[0]!))) {
    return "Start with the name of the command or tool. A rule cannot allow everything.";
  }
  if (SHELL_KEYWORD.test(first))
    return "Write one plain command, without shell words such as if and for.";
  if (RUNS_COMMANDS.has(first) && words.length === 1) {
    return `${first} can run any command. Write the command itself instead.`;
  }
  if (first.startsWith("mcp__")) {
    return /^mcp__[^*]+__/.test(first)
      ? null
      : "Name the connector too, for example mcp__github__*.";
  }
  // One word on its own can be a tool, such as Web*.
  if (words.length === 1 || !words.some(isWild)) return null;
  const program = first.slice(0, 1).toLowerCase() + first.slice(1);
  if (program !== "find" && !READERS.has(program)) {
    return `Only commands that just read, such as ls, cat, grep and rg, can use *. ${first} can do more than the rule shows, so write the whole command without *.`;
  }
  if (!onlyReads([program, ...words.slice(1).map(({ text }) => text)])) {
    return `With *, ${first} can only have options that keep it to reading. Leave the other options out, or write the whole command without *.`;
  }
  return words.some(({ text }) => UP_A_FOLDER.test(text) || text.includes(HOME))
    ? "With *, write the folder in full, without .. or ~."
    : null;
}
