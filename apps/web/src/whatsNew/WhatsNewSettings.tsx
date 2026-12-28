import { T, useGT } from "gt-react";

import { BRAND } from "@t3tools/shared/branding";
import { SettingsRow } from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { CURRENT_VERSION, setWhatsNewOpen, useWhatsNewPreference } from "./state";

export function WhatsNewSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const [preference, setPreference] = useWhatsNewPreference();
  return (
    <SettingsRow
      {...searchableSetting("whats-new")}
      description={gt`You are on ${{ app: BRAND.name }} ${{ version: CURRENT_VERSION }}. Turn this on to see what changed after each update, on this device.`}
      control={
        <div className="flex items-center gap-3">
          <Button size="sm" variant="outline" onClick={() => setWhatsNewOpen(true)}>
            <T>What's new</T>
          </Button>
          <Switch
            checked={preference.show === true}
            onCheckedChange={(show) => setPreference({ show, seen: CURRENT_VERSION })}
            aria-label={gt`Show what's new after each update`}
          />
        </div>
      }
    />
  );
}
