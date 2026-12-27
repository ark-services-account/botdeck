import { useAtomValue, useAtomSet } from "@effect/atom-react";
import { type ScopedThreadRef, type EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { CalendarClockIcon, MonitorIcon } from "lucide-react";
import { useEffect } from "react";
import { resolveThreadDetailsLimits } from "../components/chat/ThreadDetailsUsage.logic";
import type { ThreadDetailsUsageInput } from "../components/chat/ThreadDetailsUsage";
import { Button } from "../components/ui/button";
import { useSidebarMobile } from "../components/ui/sidebar";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";
import { serverEnvironment } from "../state/server";
import { useBotModels } from "./BotModels";
import { useBotEnvironments } from "./state";

type Status = ThreadDetailsUsageInput & {
  thread: ScopedThreadRef;
  compact: () => void;
  available: boolean;
  idle: boolean;
};
const statusAtom = Atom.make<Status | null>(null).pipe(Atom.withLabel("botdeck:active-context"));

function useAutomatic(thread: ScopedThreadRef) {
  return useLocalStorage(
    "botdeck:auto:" + thread.environmentId + ":" + thread.threadId,
    false,
    Schema.Boolean,
  );
}

export function ChatStatus(props: Status) {
  const set = useAtomSet(statusAtom);
  const [automatic] = useAutomatic(props.thread);
  const [armed, setArmed] = useLocalStorage(
    "botdeck:armed:" + props.thread.environmentId + ":" + props.thread.threadId,
    true,
    Schema.Boolean,
  );
  const percent = props.contextWindow?.usedPercentage;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the mounted chat's live controls to the separate sidebar
  useEffect(() => {
    set(props);
    return () => set((current) => (current === props ? null : current));
  }, [props, set]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests one provider compaction per threshold crossing
  useEffect(() => {
    if (!automatic || percent == null) return;
    if (percent < 75 && !armed) setArmed(true);
    if (percent >= 85 && armed && props.available && props.idle && document.hasFocus()) {
      setArmed(false);
      props.compact();
    }
  }, [automatic, percent, armed, props, setArmed]);
  return null;
}

function Meter({ label, value }: { label: string; value: number | null }) {
  const gt = useGT();
  const percent = value === null ? null : Math.min(100, Math.max(0, Math.round(value)));
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between gap-2">
        <span className="truncate">{label}</span>
        <span className="tabular-nums">
          {percent === null ? gt`Unavailable` : gt`${{ percent }}% used`}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
        {percent !== null && (
          <div
            className={percent >= 85 ? "h-full bg-warning" : "h-full bg-primary"}
            style={{ width: percent + "%" }}
          />
        )}
      </div>
    </div>
  );
}

function ChatContext({ status }: { status: Status }) {
  const gt = useGT();
  const [automatic, toggle] = useAutomatic(status.thread);
  const usage = status.contextWindow;
  return (
    <div className="flex flex-col gap-1">
      <Meter label={gt`Context`} value={usage?.usedPercentage ?? null} />
      {usage && (
        <div className="flex flex-wrap items-center justify-between gap-1">
          {status.available ? (
            <>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={automatic}
                  onChange={(e) => toggle(e.target.checked)}
                />
                <T>Auto at 85%</T>
              </label>
              <Button
                variant="ghost-muted"
                size="xs"
                disabled={!status.idle}
                onClick={status.compact}
              >
                <T>Compact</T>
              </Button>
            </>
          ) : usage.autoCompactThreshold ? (
            gt`Auto at ${{ tokens: usage.autoCompactThreshold.toLocaleString() }} tokens`
          ) : (
            gt`${{ tokens: usage.usedTokens.toLocaleString() }} tokens used`
          )}
        </div>
      )}
    </div>
  );
}

function PlanUsage({ id, status }: { id: EnvironmentId; status: Status | null }) {
  const gt = useGT();
  const { providers, defaultSelection } = useBotModels(id);
  const sources = useAtomValue(serverEnvironment.configValueAtom(id))?.usageLimitSources;
  const now = Date.parse(useNowMinute() + ":00Z");
  const limits = resolveThreadDetailsLimits(
    status ? status.providerInstanceId : (defaultSelection?.instanceId ?? null),
    status ? status.model : (defaultSelection?.model ?? null),
    providers,
    status?.sources ?? sources ?? [],
    now,
  );
  const window = limits?.kind === "instance" ? limits.limits.windows[0] : limits?.windows[0];
  const { setOpenMobile } = useSidebarMobile();
  return (
    <Link to="/usage" onClick={() => setOpenMobile(false)} className="block hover:text-foreground">
      <Meter label={window?.label || gt`Usage limits`} value={window?.usedPercent ?? null} />
    </Link>
  );
}

export function ComputerStatus() {
  const ref = useThreadRouteRef();
  const live = useAtomValue(statusAtom);
  const status =
    live &&
    live.thread.environmentId === ref?.environmentId &&
    live.thread.threadId === ref.threadId
      ? live
      : null;
  const computers = useBotEnvironments();
  const computer = ref
    ? computers.find((c) => c.environmentId === ref.environmentId)
    : (computers.find((c) => c.connected) ?? computers[0]);
  const { setOpenMobile } = useSidebarMobile();
  if (!computer) return null;
  return (
    <div className="flex flex-col gap-3 border-t border-sidebar-border px-2 pt-3 text-xs text-sidebar-muted-foreground">
      <div className="flex items-center justify-between gap-2">
        <Link
          className="flex min-w-0 items-center gap-1.5 hover:text-foreground"
          to="/settings/connections"
          onClick={() => setOpenMobile(false)}
        >
          <MonitorIcon className="size-4 shrink-0" />
          <span className="truncate">{computer.label}</span>
          {computer.connected ? (
            <span className="size-1.5 shrink-0 rounded-full bg-primary">
              <span className="sr-only">
                <T>Connected</T>
              </span>
            </span>
          ) : (
            <T>Offline</T>
          )}
        </Link>
        <Link
          to="/settings/scheduled-tasks"
          className="flex items-center gap-1 hover:text-foreground"
          onClick={() => setOpenMobile(false)}
        >
          <CalendarClockIcon className="size-4" />
          <T>Routines</T>
        </Link>
      </div>
      {status && <ChatContext status={status} />}
      {computer.connected && <PlanUsage id={computer.environmentId} status={status} />}
    </div>
  );
}
