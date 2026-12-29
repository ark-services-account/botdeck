import { assert, it } from "@effect/vitest";

import { isUnder, secureHost, vaultSite } from "./vaultSites.ts";

it.each([
  ["https://www.LinkedIn.com/login?x=1", "linkedin.com"],
  ["accounts.google.com", "accounts.google.com"],
  ["co.uk", null],
  ["github.io", null],
  ["com", null],
  ["file:///etc/passwd", null],
  ["https://linkedin.com@evil.example", null],
])("saves %j as %j", (typed, site) => {
  assert.strictEqual(vaultSite(typed), site);
});

it.each([
  ["https://www.linkedin.com/login", true],
  ["https://linkedin.com", true],
  ["http://linkedin.com", false],
  ["https://linkedin.com.evil.example", false],
  ["https://notlinkedin.com", false],
  ["https://linkedin.com@evil.example", false],
  ["about:blank", false],
  ["data:text/html,linkedin.com", false],
])("%s may take a linkedin.com password: %s", (url, allowed) => {
  const host = secureHost(url);
  assert.strictEqual(host !== null && isUnder(host, ["linkedin.com"]), allowed);
});
