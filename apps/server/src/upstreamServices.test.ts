import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient } from "effect/http";
import { afterEach, beforeEach } from "vite-plus/test";

import * as NpmRelease from "./cloud/npmRelease.ts";
import { resolveServerSelfUpdateCapability } from "./cloud/selfUpdate.ts";
import * as ServerConfig from "./config.ts";
import * as ModelManifest from "./provider/ModelManifest.ts";
import * as ServerSettings from "./serverSettings.ts";
import { UPSTREAM_SERVICES_ENV, upstreamServicesEnabled } from "./upstreamServices.ts";

beforeEach(() => {
  delete process.env[UPSTREAM_SERVICES_ENV];
});
afterEach(() => {
  process.env[UPSTREAM_SERVICES_ENV] = "1";
});

const layerNoNetwork = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) => Effect.die(`unexpected request to ${request.url}`)),
);

it("is off unless the owner asks for it", () => {
  expect(upstreamServicesEnabled()).toBe(false);
  expect(upstreamServicesEnabled({ [UPSTREAM_SERVICES_ENV]: "true" })).toBe(false);
  expect(upstreamServicesEnabled({ [UPSTREAM_SERVICES_ENV]: "1" })).toBe(true);
});

it("never offers to replace this server with an upstream release", () => {
  for (const desktopManaged of [true, false]) {
    expect(resolveServerSelfUpdateCapability({ desktopManaged, launcherManaged: true })).toBeNull();
  }
});

it.effect("does not look up releases", () =>
  Effect.gen(function* () {
    const releases = yield* NpmRelease.NpmRelease;
    const error = yield* Effect.flip(releases.get({ spec: "latest" }));
    expect(error.reason).toContain("fork");
  }).pipe(
    Effect.provide(NpmRelease.layer.pipe(Layer.provide([layerNoNetwork, NodeServices.layer]))),
  ),
);

it.effect("keeps the bundled model list", () =>
  Effect.gen(function* () {
    const manifest = yield* ModelManifest.ModelManifest;
    expect(yield* manifest.refresh).toEqual(ModelManifest.BUNDLED_MODEL_MANIFEST);
  }).pipe(
    Effect.provide(
      ModelManifest.layer.pipe(
        Layer.provide([
          layerNoNetwork,
          ServerSettings.layerTest(),
          ServerConfig.layerTest(process.cwd(), { prefix: "upstream-off-test-" }),
        ]),
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);
