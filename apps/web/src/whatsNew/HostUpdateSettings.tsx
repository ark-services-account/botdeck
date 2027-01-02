import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type HostUpdateState,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useBotAction } from "../bots/botCommands";
import { RelativeTime } from "../components/RelativeTime";
import { SettingsRow } from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { requestConfirmDialog } from "../confirmDialog";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

/** Shown only where the machine around BotDeck installs updates: deploy/bots/scripts/auto-update.sh. */
export function HostUpdateSettings() {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : <HostUpdate environmentId={environmentId} />;
}

function HostUpdate({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const state = useEnvironmentQuery(
    serverEnvironment.hostUpdateLive({ environmentId, input: {} }),
  ).data;
  const canChange = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const set = useAtomCommand(serverEnvironment.setHostUpdate, { reportFailure: false });
  const act = useBotAction();
  const [busy, setBusy] = useState(false);
  if (state === null || state.status === "unmanaged") return null;
  const change = async (input: { automatic: boolean } | { installNow: true }) => {
    setBusy(true);
    await act(gt`Could not change the update`, set({ environmentId, input }));
    setBusy(false);
  };
  const install = async () => {
    const message = gt`Install it now? BotDeck restarts for about half a minute. Bots that are working carry on afterwards, but one that waits for your answer has to be told to. An open terminal closes.`;
    if ((await requestConfirmDialog(message)) ?? window.confirm(message)) {
      await change({ installNow: true });
    }
  };
  const canInstall =
    state.status === "failed" || (state.status === "ready" && state.waitingFor !== null);
  return (
    <SettingsRow
      {...searchableSetting("automatic-updates")}
      description={<UpdateStatus state={state} />}
      control={
        <div className="flex items-center gap-3">
          {canInstall ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !canChange}
              onClick={() => void install()}
            >
              {state.status === "failed" ? <T>Try again</T> : <T>Install now</T>}
            </Button>
          ) : null}
          <Switch
            checked={state.automatic}
            disabled={busy || !canChange}
            onCheckedChange={(automatic) => void change({ automatic })}
            aria-label={gt`Install updates automatically`}
          />
        </div>
      }
    />
  );
}

function UpdateStatus({ state }: { state: HostUpdateState }) {
  const gt = useGT();
  const { version } = state;
  switch (state.status) {
    case "preparing":
      return gt`Getting version ${{ version }} ready. Your bots keep working.`;
    case "installing":
      return gt`Installing version ${{ version }}. BotDeck restarts for about half a minute.`;
    case "failed":
      return (
        <>
          {gt`Version ${{ version }} was not installed. The version before it still runs, with your data as it was.`}
          {state.problem ? ` ${state.problem}` : null}
        </>
      );
    case "by-hand":
      return gt`Version ${{ version }} changes files on the computer itself, so it has to be installed there with update.sh.`;
    case "ready":
      switch (state.waitingFor) {
        case "off":
          return gt`Version ${{ version }} is ready to install.`;
        case "work":
          return gt`Version ${{ version }} is ready. It waits until no bot is working or waiting for your answer.`;
        case "quiet":
          return gt`Version ${{ version }} is ready. It goes in after five quiet minutes.`;
        case "routine":
          return gt`Version ${{ version }} is ready. It goes in after the routine that is about to run.`;
        case null:
          return gt`Version ${{ version }} is about to be installed.`;
      }
    case "current":
    case "unmanaged":
      return (
        <>
          <T>Up to date. New versions go in when no bot is working.</T>
          {state.checkedAt ? (
            <>
              {" "}
              <T>Last checked</T> <RelativeTime timestamp={state.checkedAt} />
            </>
          ) : null}
        </>
      );
  }
}
