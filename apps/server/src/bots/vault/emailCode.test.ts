import { assert, it } from "@effect/vitest";

import { emailCode } from "./emailCode.ts";

it.each([
  ["481920 is your verification code", "", "481920"],
  ["Your login", "Enter this code to sign in:\n\n 293 841 \n\nIt expires in 10 minutes.", "293841"],
  ["Google", "G-582031 is your Google verification code.", "582031"],
  ["Sign in to Acme", "Your one-time passcode is: 0042", "0042"],
  ["GitHub", "Verification code: 7KD2QX", "7KD2QX"],
  // Not codes: a year, a price, an order number with no label and a phone number.
  ["Your 2026 statement", "You spent £4821 in 2026. Call 0800 123 4567.", null],
  ["Order 583920 is on its way", "Thanks for shopping with us.", null],
  ["Your code", "Your security code is 771204. © 2026 Acme, 90210 Beverly Hills", "771204"],
])("reads the code in %j", (subject, text, expected) => {
  assert.strictEqual(emailCode({ subject, text }), expected);
});
