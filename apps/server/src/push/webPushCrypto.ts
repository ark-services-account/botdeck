// oxlint-disable-next-line effecttsgo/node-builtin-import -- ECDH, HKDF, AES-GCM and ES256 for web push have no Effect service
import * as NodeCrypto from "node:crypto";

const CURVE = "prime256v1";
const PUBLIC_KEY_BYTES = 65;
const AUTH_BYTES = 16;
const RECORD_SIZE = 4096;
/** One record holds 4,096 bytes with a 16-byte tag, a delimiter and the 86-byte header (RFC 8291). */
export const MAX_PUSH_PAYLOAD_BYTES = 3993;
const VAPID_LIFETIME_SECONDS = 12 * 60 * 60;

/** What a browser hands over when it subscribes, base64url as it sends them. */
export interface PushKeys {
  readonly p256dh: string;
  readonly auth: string;
}

export interface VapidKeys {
  readonly publicKey: string;
  readonly privateKey: string;
}

const decode = (value: string) => Buffer.from(value, "base64url");
const hkdf = (secret: Uint8Array, salt: Uint8Array, info: Uint8Array | string, length: number) =>
  Buffer.from(NodeCrypto.hkdfSync("sha256", secret, salt, info, length));

/** Whether the browser's keys can be encrypted to: a point on P-256 and a 16-byte secret. */
export function arePushKeysUsable(keys: PushKeys): boolean {
  const publicKey = decode(keys.p256dh);
  if (publicKey.length !== PUBLIC_KEY_BYTES || decode(keys.auth).length !== AUTH_BYTES) {
    return false;
  }
  try {
    const probe = NodeCrypto.createECDH(CURVE);
    probe.generateKeys();
    probe.computeSecret(publicKey);
    return true;
  } catch {
    return false;
  }
}

/**
 * Encrypts one push message for a browser (RFC 8291, `aes128gcm` from RFC 8188), so the push
 * service that carries it cannot read it. `fixed` is for the RFC's own example.
 */
export function encryptPushMessage(
  payload: Uint8Array,
  keys: PushKeys,
  fixed?: { readonly salt: string; readonly privateKey: string },
): Buffer {
  if (payload.length > MAX_PUSH_PAYLOAD_BYTES) {
    throw new RangeError(`A push message holds at most ${MAX_PUSH_PAYLOAD_BYTES} bytes`);
  }
  const theirs = decode(keys.p256dh);
  const sender = NodeCrypto.createECDH(CURVE);
  if (fixed === undefined) sender.generateKeys();
  else sender.setPrivateKey(decode(fixed.privateKey));
  const ours = sender.getPublicKey();
  const salt = fixed === undefined ? NodeCrypto.randomBytes(16) : decode(fixed.salt);

  const secret = hkdf(
    sender.computeSecret(theirs),
    decode(keys.auth),
    Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours]),
    32,
  );
  const cipher = NodeCrypto.createCipheriv(
    "aes-128-gcm",
    hkdf(secret, salt, "Content-Encoding: aes128gcm\0", 16),
    hkdf(secret, salt, "Content-Encoding: nonce\0", 12),
  );
  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([
    salt,
    recordSize,
    Buffer.from([ours.length]),
    ours,
    // 2 marks the last, and only, record.
    cipher.update(Buffer.concat([payload, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

/** The key pair that names this server to push services (RFC 8292). */
export function generateVapidKeys(): VapidKeys {
  const pair = NodeCrypto.createECDH(CURVE);
  pair.generateKeys();
  // A private key with leading zero bytes comes back short, and a JWK needs all 32.
  const privateKey = Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()]).subarray(-32);
  return {
    publicKey: pair.getPublicKey("base64url"),
    privateKey: privateKey.toString("base64url"),
  };
}

/** The `Authorization` value for one push service: a short-lived ES256 token for its origin. */
export function vapidAuthorization(input: {
  readonly keys: VapidKeys;
  readonly endpoint: URL;
  readonly contact: string;
  readonly nowMs: number;
}): string {
  const point = decode(input.keys.publicKey);
  const json = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signed = [
    json({ typ: "JWT", alg: "ES256" }),
    json({
      aud: input.endpoint.origin,
      exp: Math.floor(input.nowMs / 1000) + VAPID_LIFETIME_SECONDS,
      sub: input.contact,
    }),
  ].join(".");
  const signature = NodeCrypto.sign("sha256", Buffer.from(signed), {
    key: NodeCrypto.createPrivateKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        x: point.subarray(1, 33).toString("base64url"),
        y: point.subarray(33).toString("base64url"),
        d: input.keys.privateKey,
      },
    }),
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${signed}.${signature.toString("base64url")}, k=${input.keys.publicKey}`;
}

/** A name for one thread's messages, so a newer one replaces an undelivered older one. */
export const pushTopic = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("base64url").slice(0, 32);
