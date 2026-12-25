import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  type ScheduledTask,
  type ScheduledTaskRunStatus,
  reportedScheduledRunStatus,
} from "@t3tools/contracts";
import { PauseIcon, PlayIcon, ZapIcon, Trash2Icon } from "lucide-react";
import { msg, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { useState } from "react";

import { RelativeTime } from "../components/RelativeTime";
import { scheduleLabel } from "../components/settings/scheduledTasksSettings.logic";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { requestConfirmDialog } from "../confirmDialog";
import { useClientSettings } from "../hooks/useSettings";
import { useFormattingLocale } from "../i18n/I18nProvider";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { formatUpcomingTimestamp } from "../timestampFormat";
import { useBotAction, useBotFailure, useCanManageBots } from "./botCommands";
import { BotField } from "./BotField";
import { SectionNote, SectionSkeleton } from "./BotSectionParts";
import { type RoutineRepeat, routineSchedule, type RoutineWhen } from "./routineSchedule";
import type { BotEntry } from "./state";

const RUN_STATUS_LABELS: Record<ScheduledTaskRunStatus | "queued", string> = {
  never: msg("Not run yet"),
  queued: msg("Waiting its turn"),
  running: msg("Running now"),
  succeeded: msg("Last run worked"),
  failed: msg("Last run failed"),
};

const REPEAT_LABELS: Record<RoutineRepeat, string> = {
  daily: msg("Every day"),
  weekdays: msg("Monday to Friday"),
  weekly: msg("Once a week"),
  hourly: msg("Every hour"),
  quarterHourly: msg("Every 15 minutes"),
  once: msg("Just once"),
};

export function BotRoutinesSection({ entry }: { entry: BotEntry }) {
  const { environmentId, bot } = entry;
  const canManage = useCanManageBots(environmentId);
  const live = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const [adding, setAdding] = useState(false);
  if (live.data === null) {
    return live.error ? <SectionNote>{live.error}</SectionNote> : <SectionSkeleton />;
  }
  const { timeZone } = live.data;
  const routines = live.data.tasks.filter(({ threadId }) => threadId === bot.threadId);
  return (
    <div className="flex flex-col gap-3">
      <SectionNote>
        <T>Things it does on its own, on a timetable. The results land in this chat.</T>
      </SectionNote>
      {bot.paused && routines.length > 0 ? (
        <p className="text-xs text-warning-foreground">
          <T>The bot is paused, so none of these run.</T>
        </p>
      ) : null}
      {routines.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border/60">
          {routines.map((task) => (
            <Routine
              key={task.id}
              entry={entry}
              task={task}
              timeZone={timeZone}
              canManage={canManage}
            />
          ))}
        </ul>
      ) : adding ? null : (
        <SectionNote>
          <T>No routines yet.</T>
        </SectionNote>
      )}
      {!canManage ? null : adding ? (
        <RoutineForm entry={entry} timeZone={timeZone} onClose={() => setAdding(false)} />
      ) : (
        <div>
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <T>Add a routine</T>
          </Button>
        </div>
      )}
    </div>
  );
}

function Routine({
  entry: { environmentId },
  task,
  timeZone,
  canManage,
}: {
  entry: BotEntry;
  task: ScheduledTask;
  timeZone: string | undefined;
  canManage: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    reportFailure: false,
  });
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, { reportFailure: false });
  const act = useBotAction();
  const [busy, setBusy] = useState(false);
  const status = reportedScheduledRunStatus(task);
  const perform = async (
    title: string,
    start: () => Promise<AtomCommandResult<unknown, unknown>>,
  ) => {
    setBusy(true);
    await act(title, start());
    setBusy(false);
  };
  const deleteRoutine = async () => {
    const message = `${gt`Delete ${{ name: task.title }}?`}\n${gt`This cannot be undone.`}`;
    if (!(
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message)
    ))
      return;
    await perform(gt`Could not delete the routine`, () =>
      remove({ environmentId, input: { id: task.id } }),
    );
  };
  return (
    <li className="flex flex-col gap-1.5 py-2.5">
      <div className="flex items-start gap-1">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm wrap-anywhere">{task.title}</span>
          <span className="text-xs text-muted-foreground">
            {scheduleLabel(task.schedule, timestampFormat, timeZone, task.nextRunAt, m, locale)}
          </span>
        </div>
        {canManage ? (
          <>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={busy}
              aria-label={gt`Run ${{ name: task.title }} now`}
              onClick={() =>
                void perform(gt`Could not run the routine`, () =>
                  run({ environmentId, input: { id: task.id } }),
                )
              }
            >
              <ZapIcon />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={busy}
              aria-label={
                task.enabled
                  ? gt`Pause ${{ name: task.title }}`
                  : gt`Resume ${{ name: task.title }}`
              }
              onClick={() =>
                void perform(gt`Could not change the routine`, () =>
                  setEnabled({ environmentId, input: { id: task.id, enabled: !task.enabled } }),
                )
              }
            >
              {task.enabled ? <PauseIcon /> : <PlayIcon />}
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-destructive"
              disabled={busy}
              aria-label={gt`Delete ${{ name: task.title }}`}
              onClick={() => void deleteRoutine()}
            >
              <Trash2Icon />
            </Button>
          </>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {!task.enabled ? (
          <T>Paused</T>
        ) : task.nextRunAt ? (
          <T>
            Next{" "}
            <Var>
              {formatUpcomingTimestamp(task.nextRunAt, timestampFormat, undefined, timeZone, m)}
            </Var>
          </T>
        ) : (
          <T>Nothing planned</T>
        )}
        {" · "}
        {m(RUN_STATUS_LABELS[status])}
        {task.lastRunAt && status !== "running" && status !== "queued" ? (
          <>
            {" "}
            <RelativeTime timestamp={task.lastRunAt} />
          </>
        ) : null}
      </p>
      {status === "failed" && task.lastRunError ? (
        <p className="text-xs text-destructive-foreground wrap-anywhere">{task.lastRunError}</p>
      ) : null}
    </li>
  );
}

function RoutineForm({
  entry: { environmentId, bot },
  timeZone,
  onClose,
}: {
  entry: BotEntry;
  timeZone: string | undefined;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [when, setWhen] = useState<RoutineWhen>({
    repeat: "weekdays",
    time: "09:00",
    weekday: 1,
    onceAt: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const upsert = useAtomCommand(serverEnvironment.upsertScheduledTask, { reportFailure: false });
  const failureOf = useBotFailure();
  const dayName = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
  // 4 January 1970 was a Sunday, day 0 of a schedule.
  const days = [1, 2, 3, 4, 5, 6, 0].map((day) => ({
    value: String(day),
    label: dayName.format(new Date(Date.UTC(1970, 0, 4 + day))),
  }));
  const repeats = (Object.keys(REPEAT_LABELS) as RoutineRepeat[]).map((repeat) => ({
    value: repeat,
    label: m(REPEAT_LABELS[repeat]),
  }));
  const elsewhere =
    timeZone !== undefined && timeZone !== new Intl.DateTimeFormat().resolvedOptions().timeZone;

  const submit = async () => {
    if (saving) return;
    if (title.trim() === "" || prompt.trim() === "")
      return setError(gt`Give it a name and say what to do.`);
    const schedule = routineSchedule(when, Date.now());
    if (schedule === null)
      return setError(
        when.repeat === "once" ? gt`Pick a time in the future.` : gt`Pick a time of day.`,
      );
    setSaving(true);
    const result = await upsert({
      environmentId,
      input: {
        title: title.trim(),
        prompt: prompt.trim(),
        enabled: true,
        schedule,
        projectId: bot.projectId,
        threadId: bot.threadId,
        workspaceStrategy: { type: "root" },
        modelSelection: bot.modelSelection,
        runtimeMode: bot.runtimeMode,
        interactionMode: "default",
        creationSource: "web",
      },
    });
    setError(failureOf(result)?.message ?? null);
    setSaving(false);
    if (result._tag === "Success") onClose();
  };

  return (
    <form
      className="flex flex-col gap-3 border-t border-border/60 pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <BotField id="routine-title" label={gt`Name`}>
        <Input
          id="routine-title"
          autoFocus
          size="sm"
          autoComplete="off"
          placeholder={gt`Morning summary`}
          value={title}
          disabled={saving}
          onChange={(event) => setTitle(event.target.value)}
        />
      </BotField>
      <BotField id="routine-prompt" label={gt`What to do`}>
        <Textarea
          id="routine-prompt"
          size="sm"
          rows={3}
          placeholder={gt`Check my calendar and tell me what needs preparing.`}
          value={prompt}
          disabled={saving}
          onChange={(event) => setPrompt(event.target.value)}
        />
      </BotField>
      <BotField id="routine-repeat" label={gt`When`}>
        <Select
          value={when.repeat}
          items={repeats}
          onValueChange={(repeat) =>
            setWhen((current) => ({ ...current, repeat: repeat as RoutineRepeat }))
          }
        >
          <SelectTrigger id="routine-repeat" disabled={saving}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {repeats.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </BotField>
      {when.repeat === "weekly" ? (
        <Select
          value={String(when.weekday)}
          items={days}
          onValueChange={(day) => setWhen((current) => ({ ...current, weekday: Number(day) }))}
        >
          <SelectTrigger aria-label={gt`Day`} disabled={saving}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {days.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {when.repeat === "once" ? (
        <Input
          type="datetime-local"
          size="sm"
          nativeInput
          aria-label={gt`Date and time`}
          value={when.onceAt}
          disabled={saving}
          onChange={(event) => {
            const onceAt = event.target.value;
            setWhen((current) => ({ ...current, onceAt }));
          }}
        />
      ) : when.repeat === "hourly" || when.repeat === "quarterHourly" ? null : (
        <>
          <Input
            type="time"
            size="sm"
            nativeInput
            aria-label={gt`Time`}
            value={when.time}
            disabled={saving}
            onChange={(event) => {
              const time = event.target.value;
              setWhen((current) => ({ ...current, time }));
            }}
          />
          {elsewhere ? (
            <SectionNote>
              <T>
                In the computer's time zone, <Var>{timeZone}</Var>.
              </T>
            </SectionNote>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          <T>Save routine</T>
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          <T>Cancel</T>
        </Button>
      </div>
    </form>
  );
}
