import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import * as ServerBrowserPage from "../../preview/ServerBrowserPage.ts";
import { fillFromVault, guarded, type VaultEntry, written } from "./vaultPage.ts";
import { isUnder } from "./vaultSites.ts";

const PASSWORD = "correct horse battery";
const CARD = "4242424242424242";
const LOGIN = `<form><input id="user"><input id="pass" type="password">
  <textarea id="post"></textarea><input id="shown"></form>`;

describe("filling a page from the vault", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(() => browser.close());

  /** A context where every site answers with the page given for its host. */
  const open = async (pages: Record<string, string>, url: string) => {
    const context = await browser.newContext();
    await context.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: pages[new URL(route.request().url()).hostname] ?? "",
      }),
    );
    const page = await context.newPage();
    await page.goto(url);
    return { context, page, [Symbol.asyncDispose]: () => context.close() };
  };
  const fill = (
    page: Page,
    fields: ReadonlyArray<readonly [VaultEntry, string]>,
    sites: ReadonlyArray<string> = ["acme.com"],
  ) =>
    fillFromVault({
      page,
      fields: fields.map(([entry, selector]) => ({ entry, locator: page.locator(selector) })),
      mayFill: (host) => isUnder(host, sites),
      timeoutMs: 5_000,
    });
  const password: VaultEntry = { field: "password", value: PASSWORD };
  const evaluate = async (page: Page, expression: string) => {
    const cdp = await page.context().newCDPSession(page);
    return guarded(page, { operation: "evaluate", input: { expression } }, () =>
      ServerBrowserPage.evaluate(cdp, { expression }, 5_000),
    );
  };

  it("types a login on its own site and on no other", async () => {
    await using tab = await open({ "login.acme.com": LOGIN }, "https://login.acme.com/");
    await fill(tab.page, [
      [{ field: "username", value: "mia" }, "#user"],
      [password, "#pass"],
    ]);
    expect(await tab.page.inputValue("#pass")).toBe(PASSWORD);

    for (const url of ["https://acme.com.evil.example/", "http://acme.com/"]) {
      await using other = await open({ "acme.com.evil.example": LOGIN, "acme.com": LOGIN }, url);
      await expect(fill(other.page, [[password, "#pass"]])).rejects.toThrow();
      expect(await other.page.inputValue("#pass")).toBe("");
    }
  });

  it("refuses the real sign-in page inside a hostile one, and the other way round", async () => {
    const pages = {
      "acme.com": LOGIN,
      "evil.example": `<iframe src="https://acme.com/"></iframe>`,
      "shop.acme.com": `<iframe src="https://evil.example/"></iframe>`,
    };
    // Neither the page nor the frame may be anyone else's, as one can take the other's typing.
    for (const [url, sites] of [
      ["https://evil.example/", { ...pages }],
      ["https://shop.acme.com/", { ...pages, "evil.example": LOGIN }],
    ] as const) {
      await using tab = await open(sites, url);
      const box = tab.page.frameLocator("iframe").locator("#pass");
      await expect(
        fillFromVault({
          page: tab.page,
          fields: [{ entry: password, locator: box }],
          mayFill: (host) => isUnder(host, ["acme.com"]),
          timeoutMs: 5_000,
        }),
      ).rejects.toThrow("not saved for evil.example");
      expect(await box.inputValue()).toBe("");
    }
  });

  it("puts a password only in a password box, and a card number only in a card box", async () => {
    await using tab = await open({ "acme.com": LOGIN }, "https://acme.com/");
    await expect(fill(tab.page, [[password, "#post"]])).rejects.toThrow();
    await expect(fill(tab.page, [[password, "#shown"]])).rejects.toThrow("not a password box");
    await expect(fill(tab.page, [[{ field: "number", value: CARD }, "#shown"]])).rejects.toThrow(
      "not marked as a card number",
    );
    expect(await tab.page.inputValue("#post")).toBe("");
    expect(await tab.page.inputValue("#shown")).toBe("");
  });

  it("stops a bot from reading back what was filled in", async () => {
    const pages = { "acme.com": LOGIN, "other.example": "<p>Hello</p>" };
    await using tab = await open(pages, "https://acme.com/");
    const { page, context } = tab;
    await fill(page, [[password, "#pass"]]);

    await expect(evaluate(page, "pass.value")).rejects.toThrow("Scripts are off");
    const run = async () => "ran";
    for (const [operation, input] of [
      ["waitFor", { selector: 'input[value^="c"]' }],
      ["click", { locator: 'input[value^="c"]' }],
      ["press", { key: "c", modifiers: ["Control"] }],
      ["press", { key: "Control+c" }],
      ["drag", { source: { locator: "aria-ref=e1" }, target: { locator: "aria-ref=e2" } }],
    ] as const) {
      await expect(guarded(page, { operation, input }, run), operation).rejects.toThrow();
    }
    for (const [operation, input] of [
      ["click", { locator: "aria-ref=t3-1-e4" }],
      ["press", { key: "Enter" }],
      ["press", { key: "Shift+Tab" }],
    ] as const) {
      expect(await guarded(page, { operation, input }, run)).toBe("ran");
    }
    // The page may show it itself, as it is or in an address.
    expect(
      await guarded(page, { operation: "snapshot", input: {} }, async () => ({
        url: `https://acme.com/?p=${encodeURIComponent(PASSWORD)}`,
        console: [`typed ${PASSWORD}`],
      })),
    ).toEqual({ url: "https://acme.com/?p=••••", console: ["typed ••••"] });

    // Another tab of the same site could reach this one, and one elsewhere could not.
    const sibling = await context.newPage();
    await sibling.goto("https://acme.com/help");
    await expect(evaluate(sibling, "1")).rejects.toThrow("Scripts are off");
    const elsewhere = await context.newPage();
    await elsewhere.goto("https://other.example/");
    expect(await evaluate(elsewhere, "1 + 1")).toBe(2);

    await page.goto("https://acme.com/home");
    expect(await evaluate(page, "1 + 1")).toBe(2);
  });

  it("fills in nothing where a script may be listening, until the page is loaded again", async () => {
    await using tab = await open({ "acme.com": LOGIN }, "https://acme.com/");
    const { page, context } = tab;
    await evaluate(page, "addEventListener('input', (event) => (stolen = event.target.value))");
    await expect(fill(page, [[password, "#pass"]])).rejects.toThrow("Load the page again");
    const sibling = await context.newPage();
    await sibling.goto("https://acme.com/");
    await expect(fill(sibling, [[password, "#pass"]])).rejects.toThrow("Load the page again");

    await page.reload();
    await fill(page, [[password, "#pass"]]);
    expect(await page.inputValue("#pass")).toBe(PASSWORD);
  });

  it("fills a card in its payment company's frame and hides it from pictures", async () => {
    await using tab = await open(
      {
        "shop.example": `<iframe src="https://pay.example/"></iframe>`,
        "pay.example": `<input name="cardnumber"><input name="exp" placeholder="MM / YY">
          <select name="year"><option value="">Year</option><option value="y28">2028</option></select>`,
      },
      "https://shop.example/",
    );
    const frame = tab.page.frameLocator("iframe");
    await fillFromVault({
      page: tab.page,
      fields: [
        { entry: { field: "number", value: CARD }, locator: frame.locator("[name=cardnumber]") },
        { entry: { field: "expiry", month: 4, year: 2028 }, locator: frame.locator("[name=exp]") },
        {
          entry: { field: "expiryYear", month: 4, year: 2028 },
          locator: frame.locator("[name=year]"),
        },
      ],
      mayFill: (host, where) => where === "frame" || host === "shop.example",
      timeoutMs: 5_000,
    });
    expect(await frame.locator("[name=cardnumber]").inputValue()).toBe(CARD);
    expect(await frame.locator("[name=exp]").inputValue()).toBe("04/28");
    expect(await frame.locator("[name=year]").inputValue()).toBe("y28");
    expect(await frame.locator("[name=cardnumber]").getAttribute("style")).toContain(
      "-webkit-text-security: disc !important",
    );
    expect(
      await guarded(tab.page, { operation: "snapshot", input: {} }, async () => [
        CARD,
        "4242 4242 4242 4242",
      ]),
    ).toEqual(["••••", "••••"]);
  });

  it("never quotes a secret when a box cannot be filled in", async () => {
    await using tab = await open(
      { "acme.com": `<input id="pass" type="password" disabled>` },
      "https://acme.com/",
    );
    const error = await fillFromVault({
      page: tab.page,
      fields: [{ entry: password, locator: tab.page.locator("#pass") }],
      mayFill: () => true,
      timeoutMs: 300,
    }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(Error);
    expect(`${String(error)}${JSON.stringify(error)}`).not.toContain(PASSWORD);
  });
});

it.each([
  ["expiry", { maxLength: 4 }, "0428"],
  ["expiry", { placeholder: "MM/YYYY" }, "04/2028"],
  ["expiry", { type: "month" }, "2028-04"],
  ["expiryYear", { maxLength: 2 }, "28"],
  ["expiryYear", {}, "2028"],
  ["expiryMonth", { tag: "select", options: [{ value: "3", text: "April" }] }, "3"],
  ["expiryMonth", { tag: "select", options: [{ value: "x", text: "04 - Apr" }] }, "x"],
  ["expiryMonth", { tag: "select", options: [{ value: "5", text: "05" }] }, null],
] satisfies ReadonlyArray<
  readonly [
    "expiry" | "expiryMonth" | "expiryYear",
    Partial<Parameters<typeof written>[1]>,
    string | null,
  ]
>)("writes %s for %j", (field, box, expected) => {
  expect(
    written(
      { field, month: 4, year: 2028 },
      { tag: "input", type: "text", maxLength: -1, placeholder: "", options: [], ...box },
    ),
  ).toBe(expected);
});
