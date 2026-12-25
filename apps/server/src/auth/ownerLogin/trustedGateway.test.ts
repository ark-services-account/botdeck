import { describe, expect, it } from "@effect/vitest";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import { defaultRouteGateway, loginAddress, parseGateways } from "./trustedGateway.ts";

const from = (peer: string | undefined, forwarded?: string) => {
  const source = new Request("http://bots.example/", {
    headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded },
  });
  // Where the Node server keeps the socket.
  return HttpServerRequest.fromWeb(Object.assign(source, { socket: { remoteAddress: peer } }));
};
const docker = parseGateways(["172.18.0.1"]);

describe("loginAddress behind a configured gateway", () => {
  it("takes the entry the gateway added, whatever the visitor sent before it", () => {
    expect(loginAddress(from("172.18.0.1", "203.0.113.7"), docker)).toEqual({
      address: "203.0.113.7",
      shared: false,
    });
    expect(loginAddress(from("::ffff:172.18.0.1", "1.1.1.1, 2.2.2.2,203.0.113.7"), docker)).toEqual(
      {
        address: "203.0.113.7",
        shared: false,
      },
    );
  });

  it("ignores the header from anybody else, this machine's own bots included", () => {
    for (const peer of ["203.0.113.50", "127.0.0.1", "::1", "172.18.0.2"]) {
      expect(loginAddress(from(peer, "9.9.9.9"), docker)).toEqual({ address: peer, shared: false });
    }
  });

  it("knows it cannot tell visitors apart when the gateway names nobody", () => {
    for (const forwarded of [undefined, "", "unknown", "203.0.113.7, ", "203.0.113.7:4312"]) {
      expect(loginAddress(from("172.18.0.1", forwarded), docker)).toEqual({
        address: "172.18.0.1",
        shared: true,
      });
    }
  });
});

describe("loginAddress with nothing configured", () => {
  it("does not believe a header from another machine, and says the address is shared", () => {
    expect(loginAddress(from("172.18.0.1", "9.9.9.9"), null)).toEqual({
      address: "172.18.0.1",
      shared: true,
    });
  });

  it("believes a proxy on this machine", () => {
    expect(loginAddress(from("127.0.0.1", "9.9.9.9, 203.0.113.7"), null)).toEqual({
      address: "203.0.113.7",
      shared: false,
    });
  });
});

describe("parseGateways", () => {
  it("takes addresses and ranges", () => {
    const trusted = parseGateways(["10.0.0.0/8", "fd00::1"])!;
    expect(["10.1.2.3", "11.1.2.3", "fd00::1", "fd00::2", "nonsense"].map(trusted)).toEqual([
      true,
      false,
      true,
      false,
      false,
    ]);
  });

  it("refuses anything else, and a range that holds everybody", () => {
    for (const entry of ["proxy", "0.0.0.0/0", "::/0", "10.0.0.0/33", "10.0.0.0/", "10.0.0.0/8/8"])
      expect(parseGateways([entry]), entry).toBeNull();
  });
});

it("reads the gateway of a container's default route", () => {
  const table = [
    "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT",
    "eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\t0\t0\t0",
    "eth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\t0\t0\t0",
  ].join("\n");
  expect(defaultRouteGateway(table)).toBe("172.18.0.1");
  expect(defaultRouteGateway(table.split("\n").slice(0, 2).join("\n"))).toBeNull();
  expect(defaultRouteGateway("")).toBeNull();
});
