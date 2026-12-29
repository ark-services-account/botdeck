import { expect, it } from "vite-plus/test";

import { parseExpiry } from "./vaultForm.logic";

it.each([
  ["04/28", { month: 4, year: 2028 }],
  ["4 / 2028", { month: 4, year: 2028 }],
  ["1130", { month: 11, year: 2030 }],
  ["13/28", null],
  ["04", null],
  ["", null],
])("reads the expiry %j", (text, expected) => {
  expect(parseExpiry(text)).toEqual(expected);
});
