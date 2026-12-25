import { UPSTREAM_SERVICES_ENV } from "../upstreamServices.ts";

// Upstream's own tests cover the services this fork turns off. upstreamServices.test.ts covers off.
process.env[UPSTREAM_SERVICES_ENV] = "1";
