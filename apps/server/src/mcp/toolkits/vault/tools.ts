import {
  OrchestratorMcpFailure,
  PreviewTabId,
  SecretRef,
  TrimmedNonEmptyString,
  VaultItemId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as BotService from "../../../bots/BotService.ts";
import * as BotVault from "../../../bots/vault/BotVault.ts";
import * as VaultUse from "../../../bots/vault/VaultUse.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotService.BotService,
    BotVault.BotVault,
    VaultUse.VaultUse,
  ],
};

const itemFields = {
  id: VaultItemId,
  name: Schema.String,
  /** What to do when the site wants a one-time code. */
  codes: Schema.String,
};

const VaultTool = Tool.make("bot_vault", {
  ...shared,
  description:
    "List the logins and bank cards the person saved for you. Call it before you say you cannot sign in or pay. You never see a password or card number: `bot_vault_fill` types them in for you.",
  parameters: Schema.Struct({
    search: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(300)).annotate({
        description: "A website, name or username. Leave it out to list what is saved.",
      }),
    ),
  }),
  success: Schema.Struct({
    logins: Schema.Array(
      Schema.Struct({
        ...itemFields,
        sites: Schema.Array(Schema.String),
        username: Schema.String,
      }),
    ),
    cards: Schema.Array(
      Schema.Struct({
        ...itemFields,
        card: Schema.String,
        expires: Schema.String,
        securityCodeSaved: Schema.Boolean,
      }),
    ),
    /** Said only when some logins were left out. */
    more: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botThreadsOnly)
  .annotate(Tool.Title, "List saved logins and cards")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false);

const VaultFillTool = Tool.make("bot_vault_fill", {
  ...shared,
  description:
    "Type a saved login, bank card or one-time code into the page in your `preview_*` tab. Take a `preview_snapshot` first and target each box by its `aria-ref=` locator, then press the button yourself with `preview_act`. Do not run `preview_evaluate` on a page before or after filling it in. A card always waits for the person to approve the site and amount, and the app asks them, so do not ask in chat as well.",
  parameters: Schema.Struct({
    item: VaultItemId.annotate({ description: "The `id` from `bot_vault`." }),
    tabId: Schema.optionalKey(PreviewTabId),
    fields: Schema.Array(
      Schema.Struct({
        field: Schema.Literals([
          "username",
          "password",
          "code",
          "cardholder",
          "number",
          "expiry",
          "expiryMonth",
          "expiryYear",
          "securityCode",
          "postcode",
        ]).annotate({
          description:
            "`code` is a one-time code. `expiry` is one box for month and year; use the other two for separate ones.",
        }),
        locator: TrimmedNonEmptyString.check(Schema.isMaxLength(500)).annotate({
          description: "`aria-ref=<ref>`. For a code split over boxes, the first one.",
        }),
        secretRef: Schema.optionalKey(
          SecretRef.annotate({
            description:
              "From `request_secret`, for a code or securityCode the person has to give you.",
          }),
        ),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
    payment: Schema.optionalKey(
      Schema.Struct({
        amount: TrimmedNonEmptyString.check(Schema.isMaxLength(40)).annotate({
          description: "The full total with its currency, exactly as the page shows it.",
        }),
        for: TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
          description: "What it buys, and whether it repeats.",
        }),
      }).annotate({ description: "Needed for a card." }),
    ),
  }),
  success: Schema.Struct({ filled: Schema.Array(Schema.String), next: Schema.String }),
})
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botThreadsOnly)
  .annotate(Tool.Title, "Fill in saved details")
  // Asks for itself: always for a card, and for a login the person marked.
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false);

export const VaultToolkit = Toolkit.make(VaultTool, VaultFillTool);
