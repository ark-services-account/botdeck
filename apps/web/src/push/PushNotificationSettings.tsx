import { T, useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { SettingsRow } from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import {
  disablePush,
  enablePush,
  getPushState,
  subscribePushState,
  testPush,
  type PushState,
} from "./pushDevice";

function usePushDescription({ status, busy, problem, testSent }: PushState): string {
  const gt = useGT();
  if (busy) return gt`Working on it. The first time can take up to a minute.`;
  switch (problem) {
    case "permission-dismissed":
      return gt`Your browser asked and got no answer. Turn this on again and choose Allow.`;
    case "browser-refused":
      return gt`Your browser could not sign up for notifications. Check that it is online and not in a private window, then try again.`;
    case "server-refused":
      return gt`The server refused this device. Its log says why.`;
    case "signed-out":
      return gt`This browser is signed out. Reload the page and sign in again.`;
    case "test-failed":
      return gt`The test did not go out. The server could not reach your browser's push service.`;
    case "test-gone":
      return gt`Your browser no longer accepts these notifications. Turn this off and on again.`;
    case null:
      break;
  }
  if (testSent) {
    return gt`Test sent. If nothing shows up, check that your device allows notifications from this browser.`;
  }
  switch (status) {
    case "desktop-app":
      return gt`The desktop app shows its own notifications, so it does not need this.`;
    case "insecure":
      return gt`Push needs a secure address. Open this app over HTTPS to turn it on.`;
    case "home-screen":
      return gt`On an iPhone or iPad, add this app to the Home Screen first: tap Share, then Add to Home Screen. Open it from there and come back to this setting.`;
    case "unsupported":
      return gt`This browser does not support push notifications.`;
    case "blocked":
      return gt`Notifications from this site are blocked. Allow them in your browser or system settings, then reload.`;
    case "checking":
    case "off":
    case "on":
      return gt`Alerts on this device when a bot or thread needs approval, asks a question or finishes work you started, even with the app closed. They show the thread's title and a short reason, nothing else.`;
  }
}

export function PushNotificationSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const push = useSyncExternalStore(subscribePushState, getPushState);
  const on = push.status === "on";
  return (
    <SettingsRow
      {...searchableSetting("push-notifications")}
      description={<span aria-live="polite">{usePushDescription(push)}</span>}
      control={
        <div className="flex items-center gap-3">
          {on ? (
            <Button size="sm" variant="outline" disabled={push.busy} onClick={() => testPush()}>
              <T>Send test</T>
            </Button>
          ) : null}
          <Switch
            checked={on}
            disabled={push.busy || (!on && push.status !== "off")}
            onCheckedChange={(checked) => void (checked ? enablePush() : disablePush())}
            aria-label={gt`Push notifications on this device`}
          />
        </div>
      }
    />
  );
}
