import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { msg } from "gt-react";

import { useQuietThreadShell } from "../state/entities";
import { type BotStatus, resolveBotStatus } from "./bots.logic";
import { type BotEntry, useBotEnvironments, useBotRequest } from "./state";

export const BOT_STATUS_LABELS: Record<BotStatus, string> = {
  "needs-you": msg("Needs you"),
  working: msg("Working"),
  stuck: msg("Something went wrong"),
  paused: msg("Paused"),
  offline: msg("Offline"),
  available: msg("Available"),
};

export interface BotPresence {
  readonly status: BotStatus;
  readonly unread: boolean;
  /** What it is waiting for, when it needs the person. */
  readonly request: string | null;
  /** When it last did something, or null when nobody has written to it yet. */
  readonly lastActiveAt: string | null;
  readonly error: string | null;
}

/** Reads the quiet shell, which holds still while a reply streams in, so a row does not repaint per token. */
export function useBotPresence({ environmentId, bot }: BotEntry): BotPresence {
  const shell = useQuietThreadShell({ environmentId, threadId: bot.threadId });
  const request = useBotRequest(bot.id);
  const connected =
    useBotEnvironments().find((environment) => environment.environmentId === environmentId)
      ?.connected ?? false;
  return {
    status: resolveBotStatus({
      connected,
      needsYou:
        request !== null ||
        shell?.hasPendingApprovals === true ||
        shell?.hasPendingUserInput === true,
      working:
        shell !== null && shell.runtime !== null && shell.runtime.status !== "idle"
          ? isThreadWorking(shell)
          : false,
      failed: shell?.latestRun?.status === "failed",
      paused: bot.paused,
    }),
    unread: shell !== null && hasUnseenCompletion(shell),
    request,
    lastActiveAt: shell?.latestRun?.completedAt ?? shell?.latestRun?.requestedAt ?? null,
    error: shell?.runtime?.lastError ?? null,
  };
}
