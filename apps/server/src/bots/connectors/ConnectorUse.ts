import { type Bot, BotsError, type ConnectorAccountId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotStore from "../BotStore.ts";
import { clip } from "../botText.ts";
import * as BotConnectors from "./BotConnectors.ts";
import * as ComposioClient from "./ComposioClient.ts";

const TOOLS_SHOWN = 15;
/** What one answer may take of a bot's context. */
const RESULT_MAX = 40_000;
/** The most the person is shown of one value, and of everything that would be sent. */
const VALUE_SHOWN = 1_500;
const REVIEW_MAX = 6_000;

export interface ConnectorCall {
  readonly account: ConnectorAccountId;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}
interface ConnectorReview {
  /** Everything the person agrees to, so a yes counts for nothing else. */
  readonly state: string;
  readonly message: string;
}

export class ConnectorUse extends Context.Service<
  ConnectorUse,
  {
    readonly tools: (
      bot: Bot,
      input: { readonly account: ConnectorAccountId; readonly search: string },
    ) => Effect.Effect<ReadonlyArray<ComposioClient.ComposioTool>, BotsError>;
    readonly tool: (
      bot: Bot,
      input: { readonly account: ConnectorAccountId; readonly tool: string },
    ) => Effect.Effect<ComposioClient.ComposioTool, BotsError>;
    /** What the person has to approve before this may run, or null when nothing. */
    readonly review: (
      bot: Bot,
      call: ConnectorCall,
    ) => Effect.Effect<ConnectorReview | null, BotsError>;
    /** `approved` is the `state` of the review the person said yes to. */
    readonly run: (
      bot: Bot,
      call: ConnectorCall,
      approved: string | undefined,
    ) => Effect.Effect<{ readonly from: string; readonly result: string }, BotsError>;
  }
>()("t3/bots/connectors/ConnectorUse") {}

const refuse = (message: string) => new BotsError({ code: "invalid", message });

/** Escapes what does not show, so what the person reads is what is sent. */
const visible = (text: string) =>
  text.replaceAll(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) => `\\u${character.codePointAt(0)!.toString(16).padStart(4, "0")}`,
  );
const quoted = (text: string) => visible(JSON.stringify(text));

const json = (value: unknown) => JSON.stringify(value ?? null);

/** One line for each argument. Long values say how much is left out. */
const shownArguments = (values: ConnectorCall["arguments"]) =>
  Object.entries(values)
    .map(([name, value]) => {
      const text = visible(json(value));
      const rest = text.length - VALUE_SHOWN;
      return `${visible(name)}: ${rest > 0 ? `${text.slice(0, VALUE_SHOWN)} (and ${rest} more characters)` : text}`;
    })
    .join("\n");

const make = Effect.gen(function* () {
  const connectors = yield* BotConnectors.BotConnectors;
  const composio = yield* ComposioClient.ComposioClient;
  const store = yield* BotStore.BotStore;

  const accountFor = Effect.fnUntraced(function* (bot: Bot, id: ConnectorAccountId) {
    const found = yield* connectors.findFor(bot.id, id);
    if (found === null) {
      return yield* refuse(
        "There is no such account for you. `bot_connectors` lists the ones you may use.",
      );
    }
    return found;
  });
  const toolFor = Effect.fnUntraced(function* (bot: Bot, id: ConnectorAccountId, slug: string) {
    const found = yield* accountFor(bot, id);
    const tool = yield* composio
      .tool(slug)
      .pipe(
        Effect.mapError((error) =>
          error.code === "not_found"
            ? refuse(`There is no tool ${slug}. \`bot_connector_tools\` finds the right name.`)
            : error,
        ),
      );
    // Composio also has tools that run code or reach other apps. An account is only for its own.
    if (tool.app !== found.account.app.slug.toLowerCase()) {
      return yield* refuse(`${slug} is not a tool of ${found.account.app.name}.`);
    }
    return { ...found, tool };
  });

  const examine = Effect.fn("ConnectorUse.examine")(function* (bot: Bot, call: ConnectorCall) {
    const found = yield* toolFor(bot, call.account, call.tool);
    const { account, accountId, tool } = found;
    if (tool.readOnly || !account.askFirst) return { ...found, review: null };
    const shown = shownArguments(call.arguments);
    if (shown.length > REVIEW_MAX) {
      return yield* refuse(
        "This is too much for the person to check in one go. Send less at a time.",
      );
    }
    const who = account.identity === null ? "" : ` (${visible(account.identity)})`;
    return {
      ...found,
      review: {
        state: json([account.id, accountId, tool.slug, call.arguments]),
        message: [
          `${bot.name} wants to use your ${account.app.name} account ${quoted(account.name)}${who}.`,
          `Action: ${visible(tool.name)}`,
          ...(shown === "" ? [] : [shown]),
        ].join("\n\n"),
      } satisfies ConnectorReview,
    };
  });

  const tools: ConnectorUse["Service"]["tools"] = Effect.fn("ConnectorUse.tools")(function* (
    bot,
    { account: id, search },
  ) {
    const { account } = yield* accountFor(bot, id);
    return yield* composio.tools({
      app: account.app.slug,
      search: search.trim(),
      limit: TOOLS_SHOWN,
    });
  });
  const tool: ConnectorUse["Service"]["tool"] = Effect.fn("ConnectorUse.tool")(
    function* (bot, input) {
      return (yield* toolFor(bot, input.account, input.tool)).tool;
    },
  );
  const review: ConnectorUse["Service"]["review"] = (bot, call) =>
    Effect.map(examine(bot, call), (examined) => examined.review);

  const run: ConnectorUse["Service"]["run"] = Effect.fn("ConnectorUse.run")(
    function* (bot, call, approved) {
      // Looked at again, as the account may have changed while the person was asked.
      const found = yield* examine(bot, call);
      const { account, accountId, user, tool: used } = found;
      if (found.review !== null && found.review.state !== approved) {
        return yield* refuse("The person has to approve this first.");
      }
      const answer = yield* composio.run({
        user,
        accountId,
        tool: used.slug,
        arguments: call.arguments,
      });
      yield* Effect.all([
        connectors.markUsed(account.id),
        store.recordActivity({
          botId: bot.id,
          type: "connector-used",
          text: `Used ${quoted(account.name)} (${account.app.name}): ${visible(used.name)}${answer.successful ? "" : ", which failed"}`,
        }),
      ]).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not record a use of a connected account.", cause),
        ),
      );
      if (!answer.successful) {
        const why = typeof answer.error === "string" ? answer.error : json(answer.error);
        return yield* refuse(`${account.app.name} answered with an error: ${clip(why, 2_000)}`);
      }
      const result = json(answer.data);
      return {
        from: `${account.app.name}, ${account.name}`,
        result:
          result.length <= RESULT_MAX
            ? result
            : `${clip(result, RESULT_MAX)}\n(${result.length - RESULT_MAX} more characters were left out. Ask for less, such as fewer items or fields.)`,
      };
    },
  );

  return ConnectorUse.of({ tools, tool, review, run });
});

export const layer = Layer.effect(ConnectorUse, make);
