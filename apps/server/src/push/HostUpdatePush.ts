import { BRAND } from "@t3tools/shared/branding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as HostUpdates from "../hostUpdates/HostUpdates.ts";
import { forkParked } from "../serverActivation.ts";
import * as WebPush from "./WebPush.ts";

/** Says when an update needs the person, as nobody is looking at a page then. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const updates = yield* HostUpdates.HostUpdates;
    const push = yield* WebPush.WebPush;
    yield* updates.takeNotice.pipe(
      Effect.flatMap((reason) =>
        reason === null ? Effect.void : push.notify({ title: BRAND.name, reason, thread: null }),
      ),
      Effect.andThen(Effect.sleep("1 minute")),
      Effect.forever,
      forkParked,
    );
  }),
);
