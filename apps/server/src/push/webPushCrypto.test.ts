// oxlint-disable-next-line effecttsgo/node-builtin-import -- the test plays the browser, which decrypts and verifies
import * as NodeCrypto from "node:crypto";

import { expect, it } from "vite-plus/test";

import {
  arePushKeysUsable,
  encryptPushMessage,
  generateVapidKeys,
  MAX_PUSH_PAYLOAD_BYTES,
  pushTopic,
  vapidAuthorization,
} from "./webPushCrypto.ts";

/** RFC 8291, section 5 and appendix A. */
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  senderPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  receiver: {
    p256dh:
      "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
  },
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

it("encrypts the RFC 8291 example to the bytes the RFC gives", () => {
  const body = encryptPushMessage(new TextEncoder().encode(RFC.plaintext), RFC.receiver, {
    salt: RFC.salt,
    privateKey: RFC.senderPrivate,
  });
  expect(body.toString("base64url")).toBe(RFC.body);
});

it("never reuses a key or a salt", () => {
  const payload = new TextEncoder().encode(RFC.plaintext);
  const first = encryptPushMessage(payload, RFC.receiver);
  const second = encryptPushMessage(payload, RFC.receiver);
  expect(first.subarray(0, 16)).not.toEqual(second.subarray(0, 16));
  expect(first.subarray(21, 86)).not.toEqual(second.subarray(21, 86));
});

it("refuses a payload that does not fit one record", () => {
  encryptPushMessage(new Uint8Array(MAX_PUSH_PAYLOAD_BYTES), RFC.receiver);
  expect(() =>
    encryptPushMessage(new Uint8Array(MAX_PUSH_PAYLOAD_BYTES + 1), RFC.receiver),
  ).toThrow(RangeError);
});

it("rejects keys nobody can encrypt to", () => {
  expect(arePushKeysUsable(RFC.receiver)).toBe(true);
  expect(arePushKeysUsable({ ...RFC.receiver, auth: "c2hvcnQ" })).toBe(false);
  expect(arePushKeysUsable({ ...RFC.receiver, p256dh: "" })).toBe(false);
  const offCurve = Buffer.alloc(65, 1);
  offCurve[0] = 4;
  expect(arePushKeysUsable({ ...RFC.receiver, p256dh: offCurve.toString("base64url") })).toBe(
    false,
  );
});

it("signs a VAPID token the push service can verify for its own origin only", () => {
  const keys = generateVapidKeys();
  const header = vapidAuthorization({
    keys,
    endpoint: new URL("https://push.example.net/send/device-1"),
    contact: "mailto:push@example.com",
    nowMs: 1_700_000_000_000,
  });
  const [, token = "", key] = /^vapid t=([^,]+), k=(.+)$/.exec(header) ?? [];
  expect(key).toBe(keys.publicKey);
  const [head = "", claims = "", signature = ""] = token.split(".");
  expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({
    typ: "JWT",
    alg: "ES256",
  });
  expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
    aud: "https://push.example.net",
    exp: 1_700_000_000 + 12 * 60 * 60,
    sub: "mailto:push@example.com",
  });
  const point = Buffer.from(keys.publicKey, "base64url");
  const publicKey = NodeCrypto.createPublicKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33).toString("base64url"),
    },
  });
  expect(
    NodeCrypto.verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
  ).toBe(true);
});

it("names a topic without giving the thread id away", () => {
  expect(pushTopic("thread-1")).toMatch(/^[\w-]{32}$/);
  expect(pushTopic("thread-1")).not.toBe(pushTopic("thread-2"));
});
