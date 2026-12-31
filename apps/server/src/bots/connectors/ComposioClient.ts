import { BotsError, type ConnectorApp } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";

const API = "https://backend.composio.dev/api/v3.1";
const LOGOS = "https://logos.composio.dev/";
const KEY_NAME = "composio-api-key";
const TIMEOUT = "30 seconds";
/** Sending a large file or reading a long report takes some apps a while. */
const RUN_TIMEOUT = "120 seconds";
const PAGE = 100;
/** Sign-ins this server sets up carry this name. One the person makes with it is used instead. */
const AUTH_CONFIG_NAME = "BotDeck";
const KEY_SCHEMES = ["API_KEY", "BEARER_TOKEN", "BASIC"] as const;

const Toolkit = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  no_auth: Schema.optional(Schema.NullOr(Schema.Boolean)),
  auth_schemes: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  composio_managed_auth_schemes: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  meta: Schema.Struct({
    description: Schema.optional(Schema.NullOr(Schema.String)),
    logo: Schema.optional(Schema.NullOr(Schema.String)),
  }),
});
const ToolkitDetail = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  composio_managed_auth_schemes: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  auth_config_details: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.Struct({ mode: Schema.String }))),
  ),
  meta: Schema.Struct({ logo: Schema.optional(Schema.NullOr(Schema.String)) }),
});
const RemoteAccount = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  is_disabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
export type RemoteAccount = typeof RemoteAccount.Type;
const Tool = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  tags: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  toolkit: Schema.Struct({ slug: Schema.String }),
  input_parameters: Schema.optional(Schema.Unknown),
});
const Link = Schema.Struct({
  redirect_url: Schema.String,
  connected_account_id: Schema.String,
  expires_at: Schema.String,
});
const ToolResult = Schema.Struct({
  data: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown),
  successful: Schema.Boolean,
});
const Refusal = Schema.Struct({
  error: Schema.Struct({ message: Schema.String }),
});
const pageOf = <S extends Schema.Top>(item: S) =>
  Schema.Struct({
    items: Schema.Array(item),
    next_cursor: Schema.optional(Schema.NullOr(Schema.String)),
  });

export interface ComposioTool {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  /** Only when Composio says it reads and nothing else. */
  readonly readOnly: boolean;
  readonly app: string;
  readonly parameters: unknown;
}

const toTool = (tool: typeof Tool.Type): ComposioTool => {
  const tags = tool.tags ?? [];
  return {
    slug: tool.slug,
    name: tool.name,
    description: tool.description ?? "",
    readOnly:
      tags.includes("readOnlyHint") &&
      !["createHint", "updateHint", "destructiveHint"].some((tag) => tags.includes(tag)),
    app: tool.toolkit.slug.toLowerCase(),
    parameters: tool.input_parameters ?? {},
  };
};

const logoOf = (logo: string | null | undefined) => (logo?.startsWith(LOGOS) ? logo : null);

type Query = Readonly<Record<string, string>>;

export class ComposioClient extends Context.Service<
  ComposioClient,
  {
    readonly hasKey: Effect.Effect<boolean, BotsError>;
    /** Saves the key once Composio has accepted it. Null forgets it. */
    readonly saveKey: (key: Redacted.Redacted<string> | null) => Effect.Effect<void, BotsError>;

    readonly apps: (search: string) => Effect.Effect<ReadonlyArray<ConnectorApp>, BotsError>;
    readonly app: (
      slug: string,
    ) => Effect.Effect<Pick<ConnectorApp, "slug" | "name" | "logo">, BotsError>;

    /** A page of Composio's where `user` signs in to one more account of this app. */
    readonly startSignIn: (input: {
      readonly user: string;
      readonly app: string;
    }) => Effect.Effect<
      { readonly url: string; readonly accountId: string; readonly expiresAt: string },
      BotsError
    >;
    readonly accounts: (user: string) => Effect.Effect<ReadonlyArray<RemoteAccount>, BotsError>;
    /** Does nothing when it is already gone. */
    readonly deleteAccount: (id: string) => Effect.Effect<void, BotsError>;
    /** What `path` of the app's own API answers for this account. */
    readonly read: (input: {
      readonly user: string;
      readonly accountId: string;
      readonly url: string;
    }) => Effect.Effect<unknown, BotsError>;

    readonly tools: (input: {
      readonly app: string;
      readonly search: string;
      readonly limit: number;
    }) => Effect.Effect<ReadonlyArray<ComposioTool>, BotsError>;
    readonly tool: (slug: string) => Effect.Effect<ComposioTool, BotsError>;
    readonly run: (input: {
      readonly user: string;
      readonly accountId: string;
      readonly tool: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    }) => Effect.Effect<typeof ToolResult.Type, BotsError>;
  }
>()("t3/bots/connectors/ComposioClient") {}

const isBotsError = Schema.is(BotsError);
const invalid = (message: string) => new BotsError({ code: "invalid", message });

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;

  const savedKey = secrets.get(KEY_NAME).pipe(
    Effect.map(Option.map((bytes) => Redacted.make(new TextDecoder().decode(bytes)))),
    Effect.mapError(
      (cause) =>
        new BotsError({ code: "internal", message: "Could not read the Composio key.", cause }),
    ),
  );
  const requireKey = savedKey.pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(invalid("No Composio key is saved. The person can add one in Connectors.")),
        onSome: Effect.succeed,
      }),
    ),
  );

  const send = Effect.fnUntraced(
    function* (
      request: HttpClientRequest.HttpClientRequest,
      key: Redacted.Redacted<string>,
      timeout: typeof TIMEOUT | typeof RUN_TIMEOUT,
    ) {
      const response = yield* http
        .execute(HttpClientRequest.setHeader(request, "x-api-key", Redacted.value(key)))
        .pipe(Effect.timeout(timeout));
      if (response.status >= 200 && response.status < 300) return response;
      if (response.status === 401) {
        return yield* invalid("Composio does not accept this key.");
      }
      if (response.status === 404) {
        return yield* new BotsError({ code: "not_found", message: "Composio does not have that." });
      }
      if (response.status === 429) {
        return yield* new BotsError({
          code: "limit",
          message: "Composio is getting too many requests. Try again in a minute.",
        });
      }
      const why = yield* HttpClientResponse.schemaBodyJson(Refusal)(response).pipe(
        Effect.map(({ error }) => error.message.slice(0, 500)),
        Effect.orElseSucceed(() => `error ${response.status}`),
      );
      return yield* invalid(`Composio refused: ${why}`);
    },
    // The request carries the key, so the cause of a failure is not passed on.
    Effect.mapError((error) =>
      isBotsError(error)
        ? error
        : new BotsError({ code: "internal", message: "Composio did not answer. Try again." }),
    ),
  );
  const reading = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.mapError(
      effect,
      (cause) =>
        new BotsError({
          code: "internal",
          message: "Composio answered with something BotDeck does not understand.",
          cause,
        }),
    );

  const get = Effect.fnUntraced(function* <S extends Schema.Codec<unknown, unknown>>(
    path: string,
    query: Query,
    schema: S,
  ) {
    const response = yield* send(
      HttpClientRequest.get(`${API}${path}`).pipe(HttpClientRequest.setUrlParams(query)),
      yield* requireKey,
      TIMEOUT,
    );
    return (yield* reading(HttpClientResponse.schemaBodyJson(schema)(response))) as S["Type"];
  });
  const post = Effect.fnUntraced(function* <S extends Schema.Codec<unknown, unknown>>(
    path: string,
    body: unknown,
    schema: S,
    timeout: typeof TIMEOUT | typeof RUN_TIMEOUT = TIMEOUT,
  ) {
    const response = yield* send(
      HttpClientRequest.post(`${API}${path}`).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
      yield* requireKey,
      timeout,
    );
    return (yield* reading(HttpClientResponse.schemaBodyJson(schema)(response))) as S["Type"];
  });

  const saveKey: ComposioClient["Service"]["saveKey"] = Effect.fn("ComposioClient.saveKey")(
    function* (key) {
      const failed = Effect.mapError(
        (cause: unknown) =>
          new BotsError({ code: "internal", message: "Could not save the Composio key.", cause }),
      );
      if (key === null) return yield* secrets.remove(KEY_NAME).pipe(failed);
      yield* send(
        HttpClientRequest.get(`${API}/auth_configs`).pipe(
          HttpClientRequest.setUrlParams({ limit: "1" }),
        ),
        key,
        TIMEOUT,
      );
      yield* secrets.set(KEY_NAME, new TextEncoder().encode(Redacted.value(key))).pipe(failed);
    },
  );

  const apps: ComposioClient["Service"]["apps"] = Effect.fn("ComposioClient.apps")(
    function* (search) {
      const { items } = yield* get(
        "/toolkits",
        { limit: String(PAGE), sort_by: "usage", ...(search === "" ? {} : { search }) },
        pageOf(Toolkit),
      );
      return items.flatMap((item): ReadonlyArray<ConnectorApp> => {
        // Nothing to sign in to.
        if (item.no_auth === true) return [];
        const schemes = item.auth_schemes ?? [];
        return [
          {
            slug: item.slug,
            name: item.name,
            logo: logoOf(item.meta.logo),
            description: (item.meta.description ?? "").slice(0, 200),
            signIn:
              (item.composio_managed_auth_schemes ?? []).length > 0
                ? "account"
                : KEY_SCHEMES.some((scheme) => schemes.includes(scheme))
                  ? "key"
                  : "own-app",
          },
        ];
      });
    },
  );
  const appDetail = (slug: string) =>
    get(`/toolkits/${encodeURIComponent(slug)}`, {}, ToolkitDetail);
  const app: ComposioClient["Service"]["app"] = Effect.fn("ComposioClient.app")(function* (slug) {
    const { name, meta } = yield* appDetail(slug);
    return { slug, name, logo: logoOf(meta.logo) };
  });

  /** How people sign in to this app, set up on first use. */
  const authConfigFor = Effect.fnUntraced(function* (slug: string) {
    const { items } = yield* get(
      "/auth_configs",
      { toolkit_slug: slug, limit: String(PAGE) },
      pageOf(Schema.Struct({ id: Schema.String, name: Schema.String, status: Schema.String })),
    );
    const ours = items.find(
      ({ name, status }) => status === "ENABLED" && name.startsWith(AUTH_CONFIG_NAME),
    );
    if (ours !== undefined) return ours.id;
    const detail = yield* appDetail(slug);
    const modes = (detail.auth_config_details ?? []).map(({ mode }) => mode);
    const keyScheme = KEY_SCHEMES.find((scheme) => modes.includes(scheme));
    const managed = (detail.composio_managed_auth_schemes ?? []).length > 0;
    if (!managed && keyScheme === undefined) {
      return yield* invalid(
        `${detail.name} needs an app of your own. Create a sign-in for it in Composio, name it ${AUTH_CONFIG_NAME}, then connect it here.`,
      );
    }
    const name = `${AUTH_CONFIG_NAME} ${slug}`;
    const { auth_config } = yield* post(
      "/auth_configs",
      {
        toolkit: { slug },
        auth_config: managed
          ? { type: "use_composio_managed_auth", name }
          : { type: "use_custom_auth", name, authScheme: keyScheme, credentials: {} },
      },
      Schema.Struct({ auth_config: Schema.Struct({ id: Schema.String }) }),
    );
    return auth_config.id;
  });

  const startSignIn: ComposioClient["Service"]["startSignIn"] = Effect.fn(
    "ComposioClient.startSignIn",
  )(function* (input) {
    const link = yield* post(
      "/connected_accounts/link",
      { auth_config_id: yield* authConfigFor(input.app), user_id: input.user },
      Link,
    );
    // It becomes a link in the app, so it may not be a script.
    if (!link.redirect_url.startsWith("https://")) {
      return yield* invalid("Composio gave no sign-in page. Try again.");
    }
    return {
      url: link.redirect_url,
      accountId: link.connected_account_id,
      expiresAt: link.expires_at,
    };
  });

  const accounts: ComposioClient["Service"]["accounts"] = Effect.fn("ComposioClient.accounts")(
    function* (user) {
      const found: Array<RemoteAccount> = [];
      let cursor: string | null | undefined;
      do {
        const page = yield* get(
          "/connected_accounts",
          { user_ids: user, limit: String(PAGE), ...(cursor ? { cursor } : {}) },
          pageOf(RemoteAccount),
        );
        found.push(...page.items);
        cursor = page.items.length === 0 ? null : page.next_cursor;
      } while (cursor);
      return found;
    },
  );
  const deleteAccount: ComposioClient["Service"]["deleteAccount"] = Effect.fn(
    "ComposioClient.deleteAccount",
  )(function* (id) {
    // Not revoked at the app: that can end every other sign-in the person has through Composio.
    yield* send(
      HttpClientRequest.delete(`${API}/connected_accounts/${encodeURIComponent(id)}`),
      yield* requireKey,
      TIMEOUT,
    ).pipe(
      Effect.catchIf(
        (error) => error.code === "not_found",
        () => Effect.void,
      ),
    );
  });
  const read: ComposioClient["Service"]["read"] = Effect.fn("ComposioClient.read")(
    function* (input) {
      const { status, data } = yield* post(
        "/tools/execute/proxy",
        {
          connected_account_id: input.accountId,
          user_id: input.user,
          endpoint: input.url,
          method: "GET",
        },
        Schema.Struct({ status: Schema.Number, data: Schema.optional(Schema.Unknown) }),
      );
      return status === 200 ? data : null;
    },
  );

  const tools: ComposioClient["Service"]["tools"] = Effect.fn("ComposioClient.tools")(
    function* (input) {
      const { items } = yield* get(
        "/tools",
        {
          toolkit_slug: input.app,
          limit: String(input.limit),
          ...(input.search === "" ? { important: "true" } : { query: input.search }),
        },
        pageOf(Tool),
      );
      return items.map(toTool);
    },
  );
  const tool: ComposioClient["Service"]["tool"] = Effect.fn("ComposioClient.tool")(
    function* (slug) {
      return toTool(yield* get(`/tools/${encodeURIComponent(slug)}`, {}, Tool));
    },
  );
  const run: ComposioClient["Service"]["run"] = Effect.fn("ComposioClient.run")(function* (input) {
    return yield* post(
      `/tools/execute/${encodeURIComponent(input.tool)}`,
      {
        connected_account_id: input.accountId,
        user_id: input.user,
        arguments: input.arguments,
      },
      ToolResult,
      RUN_TIMEOUT,
    );
  });

  return ComposioClient.of({
    hasKey: Effect.map(savedKey, Option.isSome),
    saveKey,
    apps,
    app,
    startSignIn,
    accounts,
    deleteAccount,
    read,
    tools,
    tool,
    run,
  });
});

export const layer = Layer.effect(ComposioClient, make);
