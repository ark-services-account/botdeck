import type { ConnectorApp } from "@t3tools/contracts";
import { PlugIcon } from "lucide-react";
import { useState } from "react";

/** The app's logo from Composio, on white because many are drawn for it. */
export function ConnectorLogo({ app }: { app: Pick<ConnectorApp, "logo"> }) {
  const [broken, setBroken] = useState(false);
  return (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-white text-muted-foreground [&_svg]:size-4"
    >
      {app.logo === null || broken ? (
        <PlugIcon />
      ) : (
        <img
          src={app.logo}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          className="size-5 object-contain"
          onError={() => setBroken(true)}
        />
      )}
    </span>
  );
}
