import { describe, expect, it } from "vite-plus/test";

import { base32Encode, matchTotpStep, otpauthUri, totpAt, totpStep } from "./totp.ts";

const ascii = (text: string) => new TextEncoder().encode(text);
const SHA1_KEY = ascii("12345678901234567890");
const SHA256_KEY = ascii("12345678901234567890123456789012");
const SHA512_KEY = ascii("1234567890123456789012345678901234567890123456789012345678901234");

describe("RFC 6238 appendix B", () => {
  it.each([
    [59, "94287082", "46119246", "90693936"],
    [1111111109, "07081804", "68084774", "25091201"],
    [1111111111, "14050471", "67062674", "99943326"],
    [1234567890, "89005924", "91819424", "93441116"],
    [2000000000, "69279037", "90698825", "38618901"],
    [20000000000, "65353130", "77737706", "47863826"],
  ])("at %i seconds", (seconds, sha1, sha256, sha512) => {
    const step = totpStep(seconds * 1_000);
    expect(totpAt(SHA1_KEY, step, 8)).toBe(sha1);
    expect(totpAt(SHA256_KEY, step, 8, "sha256")).toBe(sha256);
    expect(totpAt(SHA512_KEY, step, 8, "sha512")).toBe(sha512);
  });
});

describe("matchTotpStep", () => {
  const nowMs = 1_234_567_890_000;
  const step = totpStep(nowMs);
  const match = (code: string, lastUsedStep: number | null = null) =>
    matchTotpStep({ secret: SHA1_KEY, code, nowMs, lastUsedStep });

  it("accepts one step either side and nothing further", () => {
    expect([-2, -1, 0, 1, 2].map((offset) => match(totpAt(SHA1_KEY, step + offset)))).toEqual([
      null,
      step - 1,
      step,
      step + 1,
      null,
    ]);
  });

  it("refuses a step that was used, and every step before it", () => {
    expect(match(totpAt(SHA1_KEY, step), step)).toBeNull();
    expect(match(totpAt(SHA1_KEY, step - 1), step)).toBeNull();
    expect(match(totpAt(SHA1_KEY, step + 1), step)).toBe(step + 1);
  });

  it("refuses codes of the wrong shape", () => {
    const code = totpAt(SHA1_KEY, step);
    for (const wrong of ["", code.slice(0, 5), `${code}0`, "é".repeat(6)]) {
      expect(match(wrong)).toBeNull();
    }
  });
});

it("writes an otpauth address an authenticator app can read", () => {
  expect(base32Encode(SHA1_KEY)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  expect(base32Encode(ascii("foob"))).toBe("MZXW6YQ");
  expect(otpauthUri({ issuer: "Bot Deck", account: "owner", secret: SHA1_KEY })).toMatch(
    /^otpauth:\/\/totp\/Bot%20Deck:owner\?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&/,
  );
});
