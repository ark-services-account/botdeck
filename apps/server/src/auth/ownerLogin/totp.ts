// oxlint-disable-next-line effecttsgo/node-builtin-import -- RFC 6238 needs HMAC-SHA1, which is synchronous here.
import * as NodeCrypto from "node:crypto";

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Steps either side of now that still count, for a phone clock that is a little off. */
const TOTP_WINDOW = 1;

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let output = "";
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32_ALPHABET[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  return bits === 0 ? output : output + BASE32_ALPHABET[(value << (5 - bits)) & 31];
}

/** RFC 6238 over RFC 4226, with the authenticator-app defaults of SHA-1 and 30 seconds. */
export function totpAt(
  secret: Uint8Array,
  step: number,
  digits = TOTP_DIGITS,
  algorithm: "sha1" | "sha256" | "sha512" = "sha1",
): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = NodeCrypto.createHmac(algorithm, secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return String(code).padStart(digits, "0");
}

export const totpStep = (nowMs: number) => Math.floor(nowMs / 1_000 / TOTP_STEP_SECONDS);

/**
 * The step `code` is for, or null. A step at or below `lastUsedStep` never matches, so a code seen
 * once cannot be used again (RFC 6238 section 5.2).
 */
export function matchTotpStep(input: {
  readonly secret: Uint8Array;
  readonly code: string;
  readonly nowMs: number;
  readonly lastUsedStep: number | null;
}): number | null {
  const current = totpStep(input.nowMs);
  const given = Buffer.from(input.code.padEnd(TOTP_DIGITS, " ").slice(0, 32));
  let matched: number | null = null;
  for (let step = current - TOTP_WINDOW; step <= current + TOTP_WINDOW; step += 1) {
    const expected = Buffer.from(totpAt(input.secret, step));
    const equal = given.length === expected.length && NodeCrypto.timingSafeEqual(given, expected);
    if (equal && (input.lastUsedStep === null || step > input.lastUsedStep)) matched = step;
  }
  return matched;
}

export function otpauthUri(input: {
  readonly issuer: string;
  readonly account: string;
  readonly secret: Uint8Array;
}): string {
  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.account)}`;
  const query = new URLSearchParams({
    secret: base32Encode(input.secret),
    issuer: input.issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${query}`;
}
