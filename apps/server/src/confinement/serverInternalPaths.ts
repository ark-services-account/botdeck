import * as Effect from "effect/Effect";

import * as Upstream from "../auth/serverInternalPaths.ts";
import { isConfinedServerPath } from "./ChildConfinement.ts";

/**
 * T3 Code's check guards the signing keys and the database. Where children are confined, nothing
 * the server keeps for itself may be read for one, so there the whole state folder is guarded.
 */
export const makeIsServerInternalPath = Effect.map(
  Upstream.makeIsServerInternalPath,
  (isServerInternalPath) =>
    Effect.fn("confinement.isServerInternalPath")(function* (filePath: string) {
      return isConfinedServerPath(filePath) || (yield* isServerInternalPath(filePath));
    }),
);
