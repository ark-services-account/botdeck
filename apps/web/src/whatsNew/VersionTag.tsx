import { T, useGT } from "gt-react";

import { BRAND } from "@t3tools/shared/branding";
import { Button } from "../components/ui/button";
import { CURRENT_VERSION, setWhatsNewOpen, useAvailableUpdate } from "./state";

/** Sits beside the name in the sidebar. The Update button stays here after the banner is closed. */
export function VersionTag() {
  const gt = useGT();
  const update = useAvailableUpdate();
  const app = BRAND.name;
  const version = CURRENT_VERSION;
  return (
    <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
      <Button
        size="micro"
        variant="ghost-muted"
        aria-label={gt`${{ app }} version ${{ version }}. See what's new`}
        onClick={() => setWhatsNewOpen(true)}
      >
        <span className="tabular-nums">{version}</span>
      </Button>
      {update === null ? null : (
        <Button size="micro" onClick={() => window.location.reload()}>
          <T context="button, loads the new version">Update</T>
        </Button>
      )}
    </div>
  );
}
