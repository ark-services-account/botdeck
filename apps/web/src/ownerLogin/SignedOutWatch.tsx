import { useEffect } from "react";

import { fetchSessionState } from "../environments/primary/auth";
import { usePrimaryEnvironment } from "../state/environments";

const CHECK_EVERY_MS = 5_000;

/**
 * Sends a page whose session was ended elsewhere to the sign-in screen. A refused socket looks the
 * same as a server that is down, so the page would otherwise say "reconnecting" for ever.
 */
export function SignedOutWatch() {
  const phase = usePrimaryEnvironment()?.connection.phase;
  const lost = phase === "reconnecting" || phase === "error";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Runs a timer that asks the server while the connection is down.
  useEffect(() => {
    if (!lost) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      const session = await fetchSessionState().catch(() => null);
      if (!current) return;
      // A full load, so nothing of the signed-in app stays in memory.
      if (session?.authenticated === false) return window.location.reload();
      timer = setTimeout(() => void check(), CHECK_EVERY_MS);
    };
    void check();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [lost]);
  return null;
}
