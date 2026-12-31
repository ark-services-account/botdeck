import {
  type Bot,
  BotsError,
  type PreviewTabId,
  type SecretRef,
  type VaultCard,
  type VaultItem,
  type VaultItemId,
  type VaultLogin,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { McpThreadInvocationScope } from "../../mcp/McpInvocationContext.ts";
import { hostAssignmentKey } from "../../mcp/PreviewAutomationBroker.ts";
import * as ServerBrowser from "../../preview/ServerBrowser.ts";
import { targetLocator } from "../../preview/ServerBrowserPage.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as BotStore from "../BotStore.ts";
import * as BotVault from "./BotVault.ts";
import { fillFromVault, type VaultEntry, type VaultField } from "./vaultPage.ts";
import { isUnder, secureHost } from "./vaultSites.ts";
import * as VaultMailboxes from "./VaultMailboxes.ts";

/** Long enough for a form in steps, short enough that a yes does not pay twice an hour later. */
const APPROVAL_LASTS_MS = 10 * 60_000;
/** Codes older than this belong to an earlier sign-in. */
const CODE_LOOKBACK_MS = 5 * 60_000;
/** Mail servers note the time in whole seconds, by their own clock. */
const CLOCK_SLACK_MS = 15_000;
const FILL_TIMEOUT_MS = 30_000;

export interface VaultFillInput {
  readonly item: VaultItemId;
  readonly tabId?: PreviewTabId | undefined;
  readonly fields: ReadonlyArray<{
    readonly field: VaultField;
    readonly locator: string;
    readonly secretRef?: SecretRef | undefined;
  }>;
  readonly payment?: { readonly amount: string; readonly for: string } | undefined;
}
export interface VaultCaller {
  readonly bot: Bot;
  readonly scope: McpThreadInvocationScope;
}
export interface VaultReview {
  /** Everything the person agrees to, so a yes counts for nothing else. */
  readonly state: string;
  readonly message: string;
}

export class VaultUse extends Context.Service<
  VaultUse,
  {
    /** What the person has to approve before this may be filled in, or null when nothing. */
    readonly review: (
      caller: VaultCaller,
      input: VaultFillInput,
    ) => Effect.Effect<VaultReview | null, BotsError>;
    /** `approved` is the `state` of the review the person said yes to. */
    readonly fillIn: (
      caller: VaultCaller,
      input: VaultFillInput,
      approved: string | undefined,
    ) => Effect.Effect<{ readonly host: string }, BotsError>;
  }
>()("t3/bots/vault/VaultUse") {}

const LOGIN_FIELDS: ReadonlySet<VaultField> = new Set(["username", "password", "code"]);
const CARD_FIELDS: ReadonlySet<VaultField> = new Set([
  "cardholder",
  "number",
  "expiry",
  "expiryMonth",
  "expiryYear",
  "securityCode",
  "postcode",
  "code",
]);

const refuse = (message: string) => new BotsError({ code: "invalid", message });
/** One line, whatever a bot puts in it, so it cannot add lines of its own to the question. */
const line = (text: string) => text.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();

/** In quotes, so a name or a purpose cannot pass for the app's own words. */
const quoted = (text: string) => JSON.stringify(line(text));
const keyOf = (parts: ReadonlyArray<string>) => JSON.stringify(parts);

const make = Effect.gen(function* () {
  const vault = yield* BotVault.BotVault;
  const mailboxes = yield* VaultMailboxes.VaultMailboxes;
  const browser = yield* ServerBrowser.ServerBrowser;
  const secretRequests = yield* SecretRequests.SecretRequests;
  const store = yield* BotStore.BotStore;
  // In memory: a restart ends every approval, which only means asking again.
  const approvals = new Map<string, { readonly state: string; readonly at: number }>();
  /** When the item was last filled in, and its codes so far, so an old code is never typed again. */
  const signIns = new Map<string, { readonly at: number; readonly codes: ReadonlySet<string> }>();

  const onPage = <A>(
    { scope }: VaultCaller,
    { tabId }: VaultFillInput,
    run: Parameters<typeof browser.withAgentPage<A>>[0]["run"],
  ) =>
    browser
      .withAgentPage({
        threadId: scope.thread.threadId,
        agentSessionId: hostAssignmentKey(scope),
        tabId,
        timeoutMs: FILL_TIMEOUT_MS,
        run,
      })
      .pipe(Effect.mapError(({ message }) => refuse(message)));

  const examine = Effect.fn("VaultUse.examine")(function* (
    caller: VaultCaller,
    input: VaultFillInput,
  ) {
    const { bot, scope } = caller;
    const item = yield* vault.findFor(bot.id, input.item);
    if (item === null) {
      return yield* refuse("There is no such item for you in the vault. `bot_vault` lists yours.");
    }
    const allowed = item.kind === "login" ? LOGIN_FIELDS : CARD_FIELDS;
    const wrong = input.fields.find(({ field }) => !allowed.has(field));
    if (wrong !== undefined) {
      return yield* refuse(`A saved ${item.kind} has no ${wrong.field}.`);
    }
    if (
      input.fields.some(
        ({ field, secretRef }) =>
          secretRef !== undefined && field !== "code" && field !== "securityCode",
      )
    ) {
      return yield* refuse("`secretRef` is only for code and securityCode.");
    }
    const host = yield* onPage(caller, input, async (page) => secureHost(page.url()));
    if (host === null) {
      return yield* refuse("This page has no secure (https) address, so nothing is filled in.");
    }
    if (item.kind === "login" && !isUnder(host, item.sites)) {
      return yield* refuse(
        `${item.name} is saved for ${item.sites.join(", ")}, and this page is on ${host}. If this is the real sign-in page, ask the person to add ${host} to it in the Vault.`,
      );
    }
    const key = keyOf([scope.thread.threadId, item.id]);
    if (item.kind === "login" && !item.askFirst) return { item, host, key, review: null };

    const now = yield* Clock.currentTimeMillis;
    const held = approvals.get(key);
    const live = held !== undefined && now - held.at < APPROVAL_LASTS_MS ? held.state : undefined;
    if (item.kind === "login") {
      const state = keyOf([item.id, item.updatedAt, host]);
      return {
        item,
        host,
        key,
        review:
          live === state
            ? null
            : {
                state,
                message: `${bot.name} wants to sign in to ${host} with your saved login ${quoted(item.name)}${item.username === "" ? "" : ` (${item.username})`}.`,
              },
      };
    }
    const prefix = keyOf([item.id, item.updatedAt, host]);
    if (input.payment === undefined) {
      if (live?.startsWith(prefix) === true) return { item, host, key, review: null };
      return yield* refuse(
        "Say what is being paid: pass `payment` with the total on the page and what it is for.",
      );
    }
    const amount = line(input.payment.amount);
    const purpose = line(input.payment.for);
    const state = `${prefix}${keyOf([amount, purpose])}`;
    return {
      item,
      host,
      key,
      review:
        live === state
          ? null
          : {
              state,
              message: [
                `${bot.name} wants to pay with your ${item.brand} card ending ${item.last4} (${item.name}).`,
                `Site: ${host}\nAmount: ${quoted(amount)}\nFor: ${quoted(purpose)}`,
                "The amount is what the bot says. BotDeck cannot check it on the page, so look at the browser first if you are not sure.",
              ].join("\n\n"),
            },
    };
  });

  const codeFor = Effect.fn("VaultUse.codeFor")(function* (bot: Bot, item: VaultItem, key: string) {
    if (!item.scanInbox) {
      return yield* refuse(
        "The person has not allowed looking in their inbox for this one. Ask them for the code with `request_secret` and pass its `secretRef`.",
      );
    }
    const senders = [...(item.kind === "login" ? item.sites : []), ...item.codeSenders];
    if (senders.length === 0) {
      return yield* refuse(
        "The vault does not say who sends the codes for this card. Ask the person for the code with `request_secret` and pass its `secretRef`.",
      );
    }
    const now = yield* Clock.currentTimeMillis;
    const { at, codes: used } = signIns.get(key) ?? { at: 0, codes: new Set<string>() };
    const since = Math.max(at - CLOCK_SLACK_MS, now - CODE_LOOKBACK_MS);
    const search = yield* mailboxes.findCode({ botId: bot.id, senders, since, used });
    if (search.found) {
      signIns.set(key, { at, codes: new Set([...used, search.code]) });
      return search.code;
    }
    const missed =
      search.unread.length === 0 ? "" : ` BotDeck could not read ${search.unread.join(", ")}.`;
    return yield* refuse(
      (search.otherSenders.length === 0
        ? "No code has arrived by email. Check that the site sent one, then try again, or ask the person with `request_secret` and pass its `secretRef`."
        : `No code came from ${senders.join(", ")}, but something like one came from ${search.otherSenders.join(", ")}. If that is this site, ask the person to add it under "Codes also come from" in the Vault. Or ask them for the code with \`request_secret\` and pass its \`secretRef\`.`) +
        missed,
    );
  });

  const valuesFor = Effect.fn("VaultUse.valuesFor")(function* (
    { bot }: VaultCaller,
    item: VaultItem,
    key: string,
    fields: VaultFillInput["fields"],
  ) {
    const secrets = yield* vault.open(item.id);
    const given = (ref: SecretRef) =>
      secretRequests
        .consume({ ref, projectId: bot.projectId })
        .pipe(Effect.mapError((error) => refuse(error.message)));
    return yield* Effect.forEach(
      fields,
      Effect.fnUntraced(function* ({ field, secretRef }): Effect.fn.Return<VaultEntry, BotsError> {
        const card = item as VaultCard;
        switch (field) {
          case "username":
            return { field, value: (item as VaultLogin).username };
          case "password":
            return { field, value: secrets.kind === "login" ? secrets.password : "" };
          case "number":
            return { field, value: secrets.kind === "card" ? secrets.number : "" };
          case "cardholder":
            return { field, value: card.cardholder };
          case "postcode":
            if (card.postcode === "") {
              return yield* refuse("No postcode is saved for this card. Ask the person for it.");
            }
            return { field, value: card.postcode };
          case "expiry":
          case "expiryMonth":
          case "expiryYear":
            return { field, month: card.expiryMonth, year: card.expiryYear };
          case "securityCode": {
            const saved = secrets.kind === "card" ? secrets.securityCode : null;
            if (secretRef !== undefined) return { field, value: yield* given(secretRef) };
            if (saved !== null) return { field, value: saved };
            return yield* refuse(
              "The security code is not saved. Ask the person for it with `request_secret` and pass its `secretRef`.",
            );
          }
          case "code":
            return {
              field,
              value:
                secretRef === undefined ? yield* codeFor(bot, item, key) : yield* given(secretRef),
            };
        }
      }),
    );
  });

  const review: VaultUse["Service"]["review"] = (caller, input) =>
    Effect.map(examine(caller, input), (examined) => examined.review);

  const fillIn: VaultUse["Service"]["fillIn"] = Effect.fn("VaultUse.fillIn")(
    function* (caller, input, approved) {
      // Looked at again, as the page or the item may have changed while the person was asked.
      const { item, host, key, review: needed } = yield* examine(caller, input);
      if (needed !== null) {
        if (needed.state !== approved) {
          return yield* refuse("The person has to approve this first.");
        }
        approvals.set(key, { state: needed.state, at: yield* Clock.currentTimeMillis });
      }
      const entries = yield* valuesFor(caller, item, key, input.fields);
      yield* onPage(caller, input, (page) =>
        fillFromVault({
          page,
          fields: entries.map((entry, index) => ({
            entry,
            locator: targetLocator(page, { locator: input.fields[index]!.locator })!,
          })),
          mayFill: (on, where) =>
            item.kind === "login"
              ? isUnder(on, item.sites)
              : // Shops take card details in a frame of their payment company's.
                where === "frame" || on === host,
          timeoutMs: FILL_TIMEOUT_MS,
        }),
      );
      if (input.fields.some(({ field }) => field !== "code")) {
        signIns.set(key, {
          at: yield* Clock.currentTimeMillis,
          codes: signIns.get(key)?.codes ?? new Set(),
        });
      }
      yield* Effect.all([
        vault.markUsed(item.id),
        store.recordActivity({
          botId: caller.bot.id,
          type: "vault-used",
          text:
            item.kind === "login"
              ? `Used the saved login ${quoted(item.name)} on ${host}`
              : `Used the card ending ${item.last4} on ${host}`,
        }),
      ]).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not record a use of the vault.", cause),
        ),
      );
      return { host };
    },
  );

  return VaultUse.of({ review, fillIn });
});

export const layer = Layer.effect(VaultUse, make);
