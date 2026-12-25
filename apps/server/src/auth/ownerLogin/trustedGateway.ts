import * as NodeNet from "node:net";

import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import { deriveAuthClientMetadata, readPeerAddress } from "../utils.ts";

/**
 * Whose `X-Forwarded-For` to believe: addresses and ranges, or `default-route` for the gateway a
 * container sees as the sender of everything that reaches its published port.
 */
export const TRUSTED_GATEWAY_ENV = "T3CODE_TRUSTED_GATEWAY";
const DEFAULT_ROUTE = "default-route";

/** The IPv4 default gateway in Linux's `/proc/net/route`, where addresses are little-endian hex. */
export function defaultRouteGateway(routes: string): string | null {
  for (const line of routes.split("\n").slice(1)) {
    const [, destination, gateway, , , , , mask] = line.trim().split(/\s+/);
    if (destination !== "00000000" || mask !== "00000000") continue;
    if (gateway === undefined || !/^[0-9A-F]{8}$/i.test(gateway) || gateway === "00000000")
      continue;
    return (gateway.match(/../g) ?? [])
      .toReversed()
      .map((part) => Number.parseInt(part, 16))
      .join(".");
  }
  return null;
}

export type TrustedGateway = (address: string) => boolean;

/** Null for an entry that is not an address or a range. */
export function parseGateways(entries: ReadonlyArray<string>): TrustedGateway | null {
  const list = new NodeNet.BlockList();
  for (const entry of entries) {
    const [address = "", bits, extra] = entry.split("/");
    const version = NodeNet.isIP(address);
    const prefix = bits === undefined ? (version === 6 ? 128 : 32) : Number(bits);
    if (version === 0 || extra !== undefined || !/^\d*$/.test(bits ?? "") || bits === "")
      return null;
    // A range that holds everybody would believe everybody.
    if (prefix < 1 || prefix > (version === 6 ? 128 : 32)) return null;
    list.addSubnet(address, prefix, version === 6 ? "ipv6" : "ipv4");
  }
  return (address) => {
    const version = NodeNet.isIP(address);
    return version !== 0 && list.check(address, version === 6 ? "ipv6" : "ipv4");
  };
}

/** Null when nothing is configured. A mistake is reported and trusts nobody. */
export const trustedGateway = Effect.gen(function* () {
  const configured = yield* Config.String(TRUSTED_GATEWAY_ENV).pipe(
    Config.withDefault(""),
    Effect.orElseSucceed(() => ""),
  );
  const entries = configured.split(/[\s,]+/).filter((entry) => entry !== "");
  if (entries.length === 0) return null;
  const resolved: Array<string> = [];
  for (const entry of entries) {
    if (entry !== DEFAULT_ROUTE) {
      resolved.push(entry);
      continue;
    }
    const fileSystem = yield* FileSystem.FileSystem;
    const gateway = defaultRouteGateway(
      yield* fileSystem.readFileString("/proc/net/route").pipe(Effect.orElseSucceed(() => "")),
    );
    if (gateway === null) {
      yield* Effect.logError(`${TRUSTED_GATEWAY_ENV}: this machine has no default route.`);
    } else resolved.push(gateway);
  }
  const trusted = parseGateways(resolved);
  if (trusted !== null) return trusted;
  yield* Effect.logError(
    `${TRUSTED_GATEWAY_ENV} must list addresses or ranges such as 172.18.0.1 or 10.0.0.0/8, or ${DEFAULT_ROUTE}. Until then the owner login believes no forwarded address.`,
  );
  return () => false;
}).pipe(Effect.withSpan("ownerLogin.trustedGateway"));

export interface LoginAddress {
  readonly address: string | undefined;
  /** Others may well have the same address, as it is a proxy's and not the visitor's. */
  readonly shared: boolean;
}

/**
 * Where a sign-in comes from. Only the last `X-Forwarded-For` entry counts, which is the one the
 * gateway added itself: a visitor can send any others. With a gateway configured nobody else's
 * header counts, not even this machine's, as bots can send from here. Without one, a proxy on this
 * machine is believed, as everywhere else.
 */
export function loginAddress(
  request: HttpServerRequest.HttpServerRequest,
  trusted: TrustedGateway | null,
): LoginAddress {
  const peer = readPeerAddress(request);
  const forwarded = request.headers["x-forwarded-for"];
  if (trusted === null) {
    const address = deriveAuthClientMetadata({ request }).ipAddress;
    return { address, shared: forwarded !== undefined && address === peer };
  }
  if (peer === undefined || !trusted(peer)) return { address: peer, shared: false };
  const last =
    forwarded
      ?.split(",")
      .at(-1)
      ?.trim()
      .replace(/^::ffff:/i, "") ?? "";
  return NodeNet.isIP(last) === 0
    ? { address: peer, shared: true }
    : { address: last, shared: false };
}
