// The bot steering a page may be obeying a hostile one, so it must not read back what is typed here.
// A filled tab is sealed until it loads another document, and one a bot has run script on takes
// nothing until it has. Both hold for the whole site, as `window.open` lets its tabs reach each other.
import * as Schema from "effect/Schema";
import type { ElementHandle, Locator, Page } from "playwright-core";

import { secureHost, siteOf } from "./vaultSites.ts";

export type VaultField =
  | "username"
  | "password"
  | "code"
  | "cardholder"
  | "number"
  | "expiry"
  | "expiryMonth"
  | "expiryYear"
  | "securityCode"
  | "postcode";

export type VaultEntry =
  | { readonly field: Exclude<VaultField, ExpiryField>; readonly value: string }
  | { readonly field: ExpiryField; readonly month: number; readonly year: number };
type ExpiryField = "expiry" | "expiryMonth" | "expiryYear";

/** Safe to show: it never carries a value, unlike Playwright's own messages. */
class VaultPageRefusal extends Schema.TaggedError<VaultPageRefusal>()("VaultPageRefusal", {
  message: Schema.String,
}) {}
const isRefusal = Schema.is(VaultPageRefusal);
const refusal = (message: string) => new VaultPageRefusal({ message });

const MASK = "••••";
/** A shorter value would match ordinary text; the field itself is dotted either way. */
const REDACTED_LENGTH_MIN = 4;

/** Pages whose document a bot has run its own script in. */
const scripted = new Set<Page>();
/** Pages whose document holds a secret. */
const sealed = new Set<Page>();
/** What has been typed into a page since it opened, as a site may show it on a later screen. */
const typed = new WeakMap<Page, Set<string>>();
const watched = new WeakSet<Page>();

const watch = (page: Page) => {
  if (watched.has(page)) return;
  watched.add(page);
  const forget = () => {
    scripted.delete(page);
    sealed.delete(page);
  };
  // Only for a new main document, not for a frame's or a change of address within the page.
  page.on("domcontentloaded", forget);
  page.on("close", forget);
};

/** The sites a page's script could belong to or reach. Null stands for a blank page's opener. */
const sitesIn = (page: Page) => new Set(page.frames().map((frame) => siteOf(frame.url())));
const reaches = (page: Page, others: ReadonlySet<string | null>) => {
  const own = siteOf(page.url());
  return own === null || others.has(own);
};

const isSealedNear = (page: Page) =>
  [...sealed].some(
    (other) =>
      other === page || (other.context() === page.context() && reaches(page, sitesIn(other))),
  );
const isScriptedNear = (page: Page) =>
  [...scripted].some(
    (other) =>
      other === page || (other.context() === page.context() && reaches(other, sitesIn(page))),
  );

interface TabRequest {
  readonly operation: string;
  readonly input: unknown;
}

/** Ctrl+C and the like. `key` may name its modifiers itself. */
const isShortcut = (input: unknown) => {
  const { key = "", modifiers = [] } = (input ?? {}) as {
    readonly key?: string;
    readonly modifiers?: ReadonlyArray<string>;
  };
  return modifiers.some((modifier) => modifier !== "Shift") || /^(?!Shift\+[^+]*$).+\+/.test(key);
};

const targetOf = (input: unknown): ReadonlyArray<string> =>
  typeof input !== "object" || input === null
    ? []
    : Object.entries(input).flatMap(([name, value]) =>
        /locator|selector/i.test(name) && typeof value === "string"
          ? [value]
          : targetOf(typeof value === "object" ? value : null),
      );

/** Runs a bot's browser tool, unless it could read a secret that was just filled in. */
export async function guarded<A>(
  page: Page,
  { operation, input }: TabRequest,
  run: () => Promise<A>,
): Promise<A> {
  if (operation === "evaluate") {
    if (isSealedNear(page)) {
      throw refusal(
        "This page, or another tab on the same site, holds details from the vault. Scripts are off until it loads another page. Use preview_snapshot and preview_act.",
      );
    }
    watch(page);
    scripted.add(page);
  }
  if (sealed.has(page)) {
    if (operation === "drag" || (operation === "press" && isShortcut(input))) {
      throw refusal(
        "This page holds details from the vault, so nothing can be copied or dragged on it.",
      );
    }
    // `input[value^="4"]` would tell a value one character at a time.
    if (targetOf(input).some((target) => !/^\s*aria-ref\s*=\s*\S+\s*$/.test(target))) {
      throw refusal(
        "This page holds details from the vault. Target elements only with `aria-ref=` from a fresh preview_snapshot.",
      );
    }
  }
  try {
    return withoutTyped(page, await run());
  } finally {
    // Marked again, as the document may have changed while the script waited to run.
    if (operation === "evaluate" && !page.isClosed()) scripted.add(page);
  }
}

function withoutTyped<A>(page: Page, result: A): A {
  const values = typed.get(page);
  if (values === undefined) return result;
  const forms = [...values].flatMap((value) => [
    value,
    JSON.stringify(value).slice(1, -1),
    encodeURIComponent(value),
    ...(/^\d{12,19}$/.test(value)
      ? [" ", "-"].map((gap) => value.replaceAll(/\d{4}(?=\d)/g, `$&${gap}`))
      : []),
  ]);
  const clean = (value: unknown): unknown => {
    if (typeof value === "string") {
      return forms.reduce((text, form) => text.replaceAll(form, MASK), value);
    }
    if (Array.isArray(value)) return value.map(clean);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, inner]) => [
        name,
        // A picture's data, which is long and holds no text.
        name === "data" ? inner : clean(inner),
      ]),
    );
  };
  return clean(result) as A;
}

const HINTS: Partial<Record<VaultField, { readonly pattern: RegExp; readonly what: string }>> = {
  number: { pattern: /card|cc-?num|\bpan\b|credit|debit/i, what: "a card number" },
  securityCode: {
    pattern: /cv[vcn]|\bcsc\b|\bcid\b|security|verification|card.?code/i,
    what: "a security code",
  },
};

/** What the page says a field is for. */
const describe = (handle: ElementHandle) =>
  handle.evaluate((node) => {
    const element = node as unknown as {
      readonly tagName: string;
      readonly type?: string;
      readonly maxLength?: number;
      readonly placeholder?: string;
      readonly labels?: Iterable<{ readonly textContent: string | null }> | null;
      readonly options?: Iterable<{ readonly value: string; readonly text: string }>;
      getAttribute(name: string): string | null;
    };
    return {
      tag: element.tagName.toLowerCase(),
      type: element.type ?? "",
      maxLength: element.maxLength ?? -1,
      placeholder: element.placeholder ?? "",
      hint: [
        ...["autocomplete", "name", "id", "aria-label", "placeholder", "title"].map((name) =>
          element.getAttribute(name),
        ),
        ...[...(element.labels ?? [])].map((label) => label.textContent),
      ].join(" "),
      options: [...(element.options ?? [])].map(({ value, text }) => ({ value, text })),
    };
  });
type Described = Awaited<ReturnType<typeof describe>>;

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

/** The way this field writes a value, or null when a list does not offer it. */
export function written(
  entry: VaultEntry,
  field: Pick<Described, "tag" | "type" | "maxLength" | "placeholder" | "options">,
): string | null {
  const pick = (matches: (text: string) => boolean) =>
    field.options.find(({ value, text }) => matches(value.trim()) || matches(text.trim()))?.value ??
    null;
  if (!("month" in entry)) {
    return field.tag === "select"
      ? pick((text) => text.toLowerCase() === entry.value.toLowerCase())
      : entry.value;
  }
  const month = String(entry.month).padStart(2, "0");
  const year = String(entry.year);
  if (field.tag === "select") {
    if (entry.field === "expiry") return null;
    return entry.field === "expiryYear"
      ? pick((text) => text === year || text === year.slice(-2))
      : pick(
          (text) =>
            /^\d+/.exec(text)?.[0].padStart(2, "0") === month ||
            text.toLowerCase().startsWith(MONTHS[entry.month - 1]!),
        );
  }
  if (field.type === "month") return `${year}-${month}`;
  if (entry.field === "expiryMonth") return month;
  const long = /yyyy|20\d\d/i.test(field.placeholder);
  if (entry.field === "expiryYear") {
    return field.maxLength === 2 || (!long && /yy/i.test(field.placeholder))
      ? year.slice(-2)
      : year;
  }
  return `${month}${field.maxLength === 4 ? "" : "/"}${long ? year : year.slice(-2)}`;
}

const SECRET: ReadonlySet<VaultField> = new Set(["password", "code", "number", "securityCode"]);
const NOT_TEXT = /^(?:button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/;

function checkField(entry: VaultEntry, field: Described) {
  if (
    (field.tag !== "input" && field.tag !== "select") ||
    (field.tag === "input" && NOT_TEXT.test(field.type))
  ) {
    throw refusal(`The target for ${entry.field} is not a box to fill in.`);
  }
  // Or a password could be typed into a public post on its own site.
  if (entry.field === "password" && field.type !== "password") {
    throw refusal("The target for password is not a password box.");
  }
  const expected = HINTS[entry.field];
  if (expected !== undefined && !expected.pattern.test(field.hint)) {
    throw refusal(`The target for ${entry.field} is not marked as ${expected.what}.`);
  }
}

/**
 * Fills each field, checking the page it is on by the address the browser gives for it. A handle
 * dies with its document, so a page that moves on in between gets nothing.
 */
export async function fillFromVault(input: {
  readonly page: Page;
  readonly fields: ReadonlyArray<{ readonly entry: VaultEntry; readonly locator: Locator }>;
  /** Whether secrets may go to a frame on this host. The page itself is checked the same way. */
  readonly mayFill: (host: string, where: "page" | "frame") => boolean;
  readonly timeoutMs: number;
}): Promise<void> {
  const { page, fields, mayFill } = input;
  const deadline = performance.now() + input.timeoutMs;
  watch(page);
  if (isScriptedNear(page)) {
    throw refusal(
      "A script was run on this site with preview_evaluate, so nothing from the vault goes there. Load the page again with preview_navigate in every tab open on this site, then fill it in without running a script.",
    );
  }
  const timeout = () => Math.max(1, deadline - performance.now());
  const checkHost = (url: string, where: "page" | "frame") => {
    const host = secureHost(url);
    if (host === null || !mayFill(host, where)) {
      throw refusal(
        host === null
          ? "This page has no secure (https) address, so nothing from the vault goes there."
          : `This was not saved for ${host}, so it was not filled in.`,
      );
    }
  };
  for (const { entry, locator } of fields) {
    try {
      const handle = (await locator.elementHandle({ timeout: timeout() }))!;
      const frame = await handle.ownerFrame();
      checkHost(page.url(), "page");
      checkHost(frame?.url() ?? "", "frame");
      const field = await describe(handle);
      checkField(entry, field);
      const value = written(entry, field);
      if (value === null) {
        throw refusal(`The list for ${entry.field} does not have the saved value.`);
      }
      if (SECRET.has(entry.field)) {
        sealed.add(page);
        if (value.length >= REDACTED_LENGTH_MIN) {
          typed.set(page, (typed.get(page) ?? new Set<string>()).add(value));
        }
        // Dots in pictures and snapshots too, also when the site offers to show it.
        await handle.evaluate((node) => {
          const { style } = node as unknown as {
            readonly style: { setProperty(name: string, value: string, priority: string): void };
          };
          style.setProperty("-webkit-text-security", "disc", "important");
        });
      }
      if (field.tag === "select") {
        await handle.selectOption({ value }, { timeout: timeout() });
      } else if (entry.field === "code" && field.maxLength === 1) {
        // One box per digit: each moves on to the next as it is typed.
        await handle.click({ timeout: timeout() });
        await page.keyboard.type(value, { delay: 30 });
      } else {
        await handle.fill(value, { timeout: timeout() });
      }
      await handle.dispose();
    } catch (cause) {
      if (isRefusal(cause)) throw cause;
      // Playwright quotes the text it was typing, so its message goes nowhere.
      throw refusal(
        `The box for ${entry.field} could not be filled in. Take a fresh preview_snapshot and try again.`,
      );
    }
  }
}
