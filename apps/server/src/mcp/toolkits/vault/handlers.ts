import { OrchestratorMcpFailure, type VaultItem, type VaultLogin } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotVault from "../../../bots/vault/BotVault.ts";
import * as VaultUse from "../../../bots/vault/VaultUse.ts";
import { isUnder, vaultSite } from "../../../bots/vault/vaultSites.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { callingBot, toFailure } from "../bots/callingBot.ts";
import { VaultToolkit } from "./tools.ts";

/** An imported vault can hold hundreds, which would fill a bot's context. */
const LOGINS_SHOWN = 20;

/** By what the person sees, or by the address of the page a bot is on. */
const matches = (item: VaultLogin, search: string) => {
  const text = search.trim().toLowerCase();
  const site = vaultSite(text);
  return (
    [item.name, item.username, ...item.sites].some((value) => value.toLowerCase().includes(text)) ||
    (site !== null && isUnder(site, item.sites))
  );
};

const codesOf = ({ useEmailCode, scanInbox }: VaultItem) =>
  [
    useEmailCode
      ? "If the site offers a choice, have the code sent by email."
      : "Leave the way the site sends codes as it is.",
    scanInbox
      ? "Fill in `code` with bot_vault_fill: the server finds an emailed code by itself. For any other kind, ask with request_secret and pass its secretRef."
      : "Ask the person for the code with request_secret, then pass its secretRef to bot_vault_fill.",
  ].join(" ");

export const layer = McpToolAccess.toLayer(VaultToolkit, {
  bot_vault: McpToolAccess.readsAsCaller(({ search = "" }) =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const vault = yield* BotVault.BotVault;
      const { items } = yield* vault.list().pipe(Effect.mapError(toFailure));
      const mine = items.filter((item) => BotVault.mayUse(item, bot.id));
      const logins = mine.flatMap((item) =>
        item.kind === "login" && matches(item, search) ? [item] : [],
      );
      return {
        ...(logins.length > LOGINS_SHOWN
          ? {
              more: `${logins.length - LOGINS_SHOWN} more logins are not shown. Pass \`search\` with the website you need.`,
            }
          : {}),
        logins: logins.slice(0, LOGINS_SHOWN).map((item) => ({
          id: item.id,
          name: item.name,
          sites: item.sites,
          username: item.username,
          codes: codesOf(item),
        })),
        cards: mine.flatMap((item) =>
          item.kind === "card"
            ? [
                {
                  id: item.id,
                  name: item.name,
                  card: `${item.brand} ending ${item.last4}`,
                  expires: `${String(item.expiryMonth).padStart(2, "0")}/${item.expiryYear}`,
                  securityCodeSaved: item.hasSecurityCode,
                  codes: codesOf(item),
                },
              ]
            : [],
        ),
      };
    }),
  ),
  bot_vault_fill: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const bot = yield* callingBot;
      const scope = yield* McpInvocationContext.requireThreadScope(
        yield* McpInvocationContext.McpInvocationContext,
        "This tool",
      );
      if (!scope.capabilities.has("preview")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "The browser is switched off here, so nothing can be filled in.",
        });
      }
      const use = yield* VaultUse.VaultUse;
      const caller = { bot, scope };
      const review = yield* use.review(caller, input).pipe(Effect.mapError(toFailure));
      if (review !== null) {
        const answer = yield* McpClientInput.askApproval({
          key: "bot-vault",
          inAppOnly: true,
          ...review,
        });
        if (answer !== "accepted") {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              answer === "asked"
                ? "Waiting for approval."
                : answer === "unavailable"
                  ? "The person has to approve this, and they cannot be asked from here. Tell them in your reply what you need, and stop there."
                  : "The person did not approve this. Do not try it another way.",
          });
        }
      }
      yield* use.fillIn(caller, input, review?.state).pipe(Effect.mapError(toFailure));
      return {
        filled: input.fields.map(({ field }) => field),
        next: "Filled in. Take a fresh preview_snapshot and press the button with preview_act. The boxes show dots, which is right.",
      };
    }),
  ),
});
