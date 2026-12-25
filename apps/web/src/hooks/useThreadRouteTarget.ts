import type { ScopedThreadRef } from "@t3tools/contracts";
import { useParams } from "@tanstack/react-router";

import { useBotThreadRef } from "../bots/state";
import {
  resolveThreadRouteRef,
  resolveThreadRouteTarget,
  type ThreadRouteTarget,
} from "../threadRoutes";

function useThreadRouteIds() {
  const environmentId = useParams({ strict: false, select: (params) => params.environmentId });
  const threadId = useParams({ strict: false, select: (params) => params.threadId });
  // bots: a bot's page is its home thread
  const botThread = useBotThreadRef(useParams({ strict: false, select: (params) => params.botId }));
  return botThread ?? { environmentId, threadId };
}

export function useThreadRouteTarget(): ThreadRouteTarget | null {
  const ids = useThreadRouteIds();
  const draftId = useParams({ strict: false, select: (params) => params.draftId });
  return resolveThreadRouteTarget({ ...ids, draftId });
}

export function useThreadRouteRef(): ScopedThreadRef | null {
  return resolveThreadRouteRef(useThreadRouteIds());
}
