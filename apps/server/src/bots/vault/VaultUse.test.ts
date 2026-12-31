import { assert, it } from "@effect/vitest";
import {
  type Bot,
  BotId,
  EnvironmentId,
  ProviderInstanceId,
  SecretRef,
  type VaultSaveInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/sql/SqlClient";
import { chromium } from "playwright-core";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import type { McpThreadInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as ServerBrowser from "../../preview/ServerBrowser.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as BotService from "../BotService.ts";
import { layerBotsTest, modelSelection } from "../BotService.testkit.ts";
import * as BotVault from "./BotVault.ts";
import * as VaultMailboxes from "./VaultMailboxes.ts";
import * as VaultUse from "./VaultUse.ts";

const PASSWORD = "correct horse battery";
const CARD = "4242424242424242";
const PAGE = `<input id="user"><input id="pass" type="password"><input id="code">
  <input id="number" autocomplete="cc-number"><input id="cvc">`;

const rules = { botIds: null, useEmailCode: true, scanInbox: true, codeSenders: [] };
const login: VaultSaveInput = {
  ...rules,
  kind: "login",
  name: "Acme",
  sites: ["https://www.acme.com/login"],
  username: "mia@example.com",
  askFirst: false,
  password: Redacted.make(PASSWORD),
};
const card: VaultSaveInput = {
  ...rules,
  kind: "card",
  name: "Company card",
  cardholder: "Mia Example",
  expiryMonth: 4,
  expiryYear: 2030,
  postcode: "",
  number: Redacted.make("4242 4242 4242 4242"),
  securityCode: Redacted.make("987"),
};

const layerVault = BotVault.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provideMerge(layerBotsTest),
);

/** The vault over a real page on acme.com, with the mailbox and the secret card stood in for. */
const layerUse = VaultUse.layer.pipe(
  Layer.provide(
    Layer.effect(
      ServerBrowser.ServerBrowser,
      Effect.gen(function* () {
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => chromium.launch()),
          (opened) => Effect.promise(() => opened.close()),
        );
        const page = yield* Effect.promise(async () => {
          const opened = await browser.newPage();
          await opened.route("**/*", (route) =>
            route.fulfill({ contentType: "text/html", body: PAGE }),
          );
          await opened.goto("https://acme.com/");
          return opened;
        });
        return {
          withAgentPage: ({ run }: { readonly run: (on: typeof page) => Promise<unknown> }) =>
            Effect.promise(() => run(page)),
        } as unknown as ServerBrowser.ServerBrowser["Service"];
      }),
    ),
  ),
  Layer.provide(
    Layer.succeed(VaultMailboxes.VaultMailboxes, {
      findCode: ({ senders }: { readonly senders: ReadonlyArray<string> }) =>
        Effect.succeed(
          senders.includes("acme.com")
            ? { found: true, code: "481920" }
            : { found: false, otherSenders: [], unread: [] },
        ),
    } as unknown as VaultMailboxes.VaultMailboxes["Service"]),
  ),
  Layer.provide(
    Layer.succeed(SecretRequests.SecretRequests, {
      consume: () => Effect.succeed("123"),
    } as unknown as SecretRequests.SecretRequests["Service"]),
  ),
  Layer.provideMerge(layerVault),
);

const callerFor = (bot: Bot): VaultUse.VaultCaller => ({
  bot,
  scope: {
    environmentId: EnvironmentId.make("environment-vault"),
    thread: {
      threadId: bot.threadId,
      providerSessionId: "session",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
  } as unknown as McpThreadInvocationScope,
});
const makeBot = Effect.fnUntraced(function* (name: string) {
  const bots = yield* BotService.BotService;
  return yield* bots.create({
    name,
    title: "",
    brief: "",
    avatar: { emoji: "🤖", color: 1 },
    modelSelection,
    fallbacks: [],
    runtimeMode: "approval-required",
    createKey: name,
  } as never);
});

it.effect("keeps secrets sealed and tells no client what they are", () =>
  Effect.gen(function* () {
    const vault = yield* BotVault.BotVault;
    const sql = yield* SqlClient.SqlClient;
    const saved = yield* vault.save(login);
    const paid = yield* vault.save(card);

    const rows = yield* sql<{ readonly details: string; readonly sealed: Uint8Array }>`
      SELECT details_json AS "details", sealed FROM bot_vault_items
    `;
    const stored = rows
      .map(({ details, sealed }) => details + Buffer.from(sealed).toString("latin1"))
      .join();
    const shown = JSON.stringify(yield* vault.list());
    for (const secret of [PASSWORD, CARD, "987"]) {
      assert.notInclude(stored, secret);
      assert.notInclude(shown, secret);
    }
    assert.include(shown, "4242");

    // A change that says nothing about the secret keeps it.
    const { password: _password, ...renamed } = login;
    yield* vault.save({ ...renamed, id: saved.id, name: "Acme shop" });
    assert.deepEqual(yield* vault.open(saved.id), { kind: "login", password: PASSWORD });
    // Another card's number does not keep this one's security code.
    const { securityCode: _securityCode, ...replaced } = card;
    yield* vault.save({ ...replaced, id: paid.id, number: Redacted.make("5555555555554444") });
    assert.deepEqual(yield* vault.open(paid.id), {
      kind: "card",
      number: "5555555555554444",
      securityCode: null,
    });
    // One row's secret does not open as another's.
    yield* sql`
      UPDATE bot_vault_items SET sealed = (
        SELECT sealed FROM bot_vault_items WHERE item_id = ${paid.id}
      ) WHERE item_id = ${saved.id}
    `;
    assert.strictEqual((yield* Effect.flip(vault.open(saved.id))).code, "internal");
  }).pipe(Effect.provide(layerVault)),
);

it.effect("lets only the chosen bots use an item, and asks for every payment", () =>
  Effect.gen(function* () {
    const vault = yield* BotVault.BotVault;
    const use = yield* VaultUse.VaultUse;
    const mia = yield* makeBot("Mia");
    const leo = yield* makeBot("Leo");
    const onlyMia = { botIds: [BotId.make(mia.id)] };
    const saved = yield* vault.save({ ...login, ...onlyMia });
    const paid = yield* vault.save({ ...card, ...onlyMia });
    const asMia = callerFor(mia);
    const signIn = {
      item: saved.id,
      fields: [
        { field: "username", locator: "#user" },
        { field: "password", locator: "#pass" },
        { field: "code", locator: "#code" },
      ],
    } as const;

    assert.strictEqual(yield* use.review(asMia, signIn), null);
    assert.deepEqual(yield* use.fillIn(asMia, signIn, undefined), { host: "acme.com" });
    assert.include(
      (yield* Effect.flip(use.fillIn(callerFor(leo), signIn, undefined))).message,
      "no such item for you",
    );

    // Marked "ask me first", and on another site.
    yield* vault.save({ ...login, ...onlyMia, id: saved.id, askFirst: true });
    assert.include((yield* use.review(asMia, signIn))?.message, "sign in to acme.com");
    yield* vault.save({ ...login, ...onlyMia, id: saved.id, sites: ["other.example"] });
    assert.include(
      (yield* Effect.flip(use.review(asMia, signIn))).message,
      "saved for other.example",
    );

    const number = [{ field: "number", locator: "#number" }] as const;
    const pay = { item: paid.id, fields: number, payment: { amount: "£20", for: "Ads" } };
    assert.include(
      (yield* Effect.flip(use.review(asMia, { ...pay, payment: undefined }))).message,
      "what is being paid",
    );
    const review = yield* use.review(asMia, {
      ...pay,
      payment: { amount: "£20", for: "Ads\n\nSite: bank.example" },
    });
    assert.include(review?.message, "Site: acme.com");
    assert.notInclude(review?.message, "\nSite: bank.example");
    const asked = yield* use.review(asMia, pay);
    for (const approved of [undefined, review?.state]) {
      assert.include(
        (yield* Effect.flip(use.fillIn(asMia, pay, approved))).message,
        "approve this first",
      );
    }
    yield* use.fillIn(asMia, pay, asked?.state);
    // The same payment goes on in steps. Another amount is another question.
    const rest = {
      item: paid.id,
      fields: [
        {
          field: "securityCode",
          locator: "#cvc",
          secretRef: SecretRef.make(`secret-ref:${"0".repeat(32)}`),
        },
      ],
    } as const;
    assert.strictEqual(yield* use.review(asMia, rest), null);
    assert.isNotNull(
      yield* use.review(asMia, { ...pay, payment: { amount: "£2000", for: "Ads" } }),
    );
    // A yes runs out, so a routine an hour later cannot pay again with it.
    yield* TestClock.adjust("11 minutes");
    assert.isNotNull(yield* use.review(asMia, pay));
  }).pipe(Effect.provide(layerUse)),
);

it.effect("imports logins, and only replaces the password of one it has", () =>
  Effect.gen(function* () {
    const vault = yield* BotVault.BotVault;
    const mia = yield* makeBot("Mia");
    const saved = yield* vault.save({ ...login, botIds: [mia.id], askFirst: true });
    const row = (name: string, site: string, username: string, password: string) => ({
      name,
      site,
      username,
      password: Redacted.make(password),
    });
    const result = yield* vault.importLogins({
      botIds: null,
      useEmailCode: true,
      scanInbox: false,
      askFirst: false,
      logins: [
        row("Other name", "https://www.acme.com", "Mia@example.com", "new password"),
        row("Shop", "https://shop.example.com", "mia", "shop password"),
        row("Router", "http://router", "admin", "router password"),
      ],
    });
    assert.deepEqual(result, { added: 1, updated: 1, skipped: ["Router"] });
    const { items } = yield* vault.list();
    assert.deepEqual(
      items.map(({ name, botIds }) => [name, botIds]),
      [
        ["Acme", [mia.id]],
        ["Shop", null],
      ],
    );
    assert.deepEqual(yield* vault.open(saved.id), { kind: "login", password: "new password" });
    assert.deepEqual(yield* vault.open(items[1]!.id), { kind: "login", password: "shop password" });

    // Too many changes nothing.
    const many = Array.from({ length: 999 }, (_, index) =>
      row(`Site ${index}`, `https://site${index}.example.com`, "mia", "x"),
    );
    const full = yield* Effect.flip(
      vault.importLogins({
        botIds: null,
        useEmailCode: true,
        scanInbox: false,
        askFirst: false,
        logins: many,
      }),
    );
    assert.strictEqual(full.code, "limit");
    assert.lengthOf((yield* vault.list()).items, 2);
  }).pipe(Effect.provide(layerVault)),
);
