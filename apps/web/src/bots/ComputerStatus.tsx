import { useAtomValue, useAtomSet } from "@effect/atom-react";
import { type ScopedThreadRef, type EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { MonitorIcon } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import {
  nextPoolReset,
  resolveThreadDetailsLimits,
} from "../components/chat/ThreadDetailsUsage.logic";
import type { ThreadDetailsUsageInput } from "../components/chat/ThreadDetailsUsage";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useNowMinute } from "../hooks/useNowMinute";
import type { ProviderInstanceEntry } from "../providerInstances";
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the mounted chat's live controls to the details panel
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

function Meter({
  label,
  value,
  detail,
}: {
  label: string;
  value: number | null;
  detail?: string | null;
}) {
  const gt = useGT();
  const percent = value === null ? null : Math.min(100, Math.max(0, Math.round(value)));
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate">{label}</span>
        <span className="shrink-0 font-medium tabular-nums">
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
      {detail ? <span className="text-muted-foreground">{detail}</span> : null}
    </div>
  );
}

function ChatContext({ status }: { status: Status }) {
  const gt = useGT();
  const [automatic, toggle] = useAutomatic(status.thread);
  const usage = status.contextWindow;
  if (!usage) {
    return (
      <div className="flex justify-between gap-3">
        <T>Context</T>
        <span className="text-muted-foreground">
          <T>Not reported yet</T>
        </span>
      </div>
    );
  }
  const tokens = usage.usedTokens.toLocaleString();
  const most = usage.maxTokens?.toLocaleString();
  return (
    <div className="flex flex-col gap-2">
      <Meter
        label={gt`Context`}
        value={usage.usedPercentage ?? null}
        detail={most ? gt`${{ tokens }} of ${{ most }} tokens` : gt`${{ tokens }} tokens used`}
      />
      {status.available ? (
        <div className="flex items-center justify-between gap-2">
          <label className="flex cursor-pointer items-center gap-2">
            <Switch size="sm" checked={automatic} onCheckedChange={toggle} />
            <T>Compact at 85%</T>
          </label>
          <Button variant="outline" size="xs" disabled={!status.idle} onClick={status.compact}>
            <T>Compact now</T>
          </Button>
        </div>
      ) : usage.autoCompactThreshold ? (
        <span className="text-muted-foreground">
          {gt`Auto at ${{ tokens: usage.autoCompactThreshold.toLocaleString() }} tokens`}
        </span>
      ) : null}
    </div>
  );
}

/** The chat's own subscription in full, then how much of each other one is gone. */
function Subscriptions({ id, status }: { id: EnvironmentId; status: Status }) {
  const gt = useGT();
  const m = useMessages();
  const { providers, entries } = useBotModels(id);
  const now = Date.parse(useNowMinute() + ":00Z");
  const rows = entries.flatMap((entry) => {
    const current = entry.instanceId === status.providerInstanceId;
    const limits = resolveThreadDetailsLimits(
      entry.instanceId,
      current ? status.model : null,
      providers,
      status.sources,
      now,
    );
    const windows =
      limits?.kind === "pool"
        ? limits.windows.map((window) => ({
            window,
            resetsAt: nextPoolReset(window, now)?.at ?? null,
          }))
        : (limits?.limits.windows ?? []).map((window) => ({
            window,
            resetsAt: window.resetsAt ? Date.parse(window.resetsAt) : null,
          }));
    const notice = limits?.kind === "instance" ? limitsNotice(limits.limits, m) : null;
    return current || windows.length > 0 ? [{ entry, current, windows, notice }] : [];
  });
  const mine = rows.find(({ current }) => current);
  const others = rows.filter(({ current }) => !current);
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium">
          <T>Subscription use</T>
        </h2>
        <Link to="/usage" className="text-muted-foreground hover:text-foreground">
          <T>See all usage</T>
        </Link>
      </div>
      {mine ? (
        <>
          <ProviderName entry={mine.entry} />
          {mine.windows.length === 0 ? (
            <span className="text-muted-foreground">
              {mine.notice ?? gt`This subscription does not report its limits.`}
            </span>
          ) : (
            mine.windows.map(({ window, resetsAt }) => (
              <Meter
                key={window.id}
                label={window.label}
                value={window.usedPercent}
                detail={
                  resetsAt !== null && resetsAt > now
                    ? gt`Resets in ${{ duration: formatDuration(resetsAt - now, m) }}`
                    : null
                }
              />
            ))
          )}
        </>
      ) : null}
      {others.map(({ entry, windows }) => {
        const { window } = windows.find(({ window }) => window.kind === "weekly") ?? windows[0]!;
        return (
          <div key={entry.instanceId} className="flex items-center justify-between gap-3">
            <ProviderName entry={entry} />
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {window.label} · {gt`${{ percent: Math.round(window.usedPercent) }}% used`}
            </span>
          </div>
        );
      })}
    </section>
  );
}

function ProviderName({ entry }: { entry: ProviderInstanceEntry }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ProviderInstanceIcon
        driverKind={entry.driverKind}
        displayName={entry.displayName}
        iconClassName="size-4"
      />
      <span className="truncate">{entry.displayName}</span>
    </span>
  );
}

/** What a chat runs on and how much is left: the top of every details panel. */
export function ThreadStatus({
  threadRef,
  hideComputer = false,
  children,
}: {
  threadRef: ScopedThreadRef;
  /** The panel already has a row for it. */
  hideComputer?: boolean;
  /** Shown under the computer's name. */
  children?: ReactNode;
}) {
  const live = useAtomValue(statusAtom);
  const status =
    live?.thread.environmentId === threadRef.environmentId &&
    live.thread.threadId === threadRef.threadId
      ? live
      : null;
  const computer = useBotEnvironments().find(
    ({ environmentId }) => environmentId === threadRef.environmentId,
  );
  if (!status && !children) return null;
  return (
    <div
      data-thread-status
      className="flex flex-col gap-4 border-b border-border/60 p-4 text-xs text-foreground"
    >
      {computer && !hideComputer ? (
        <Link
          className="flex min-w-0 items-center gap-2 hover:underline"
          to="/settings/connections"
        >
          <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{computer.label}</span>
          <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
            <span
              aria-hidden
              className={
                computer.connected
                  ? "size-1.5 rounded-full bg-primary"
                  : "size-1.5 rounded-full bg-warning"
              }
            />
            {computer.connected ? <T>Connected</T> : <T>Offline</T>}
          </span>
        </Link>
      ) : null}
      {children}
      {status ? <ChatContext status={status} /> : null}
      {status ? <Subscriptions id={threadRef.environmentId} status={status} /> : null}
    </div>
  );
}
