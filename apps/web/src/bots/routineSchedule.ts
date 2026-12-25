import type { ScheduledTaskUpsertSchedule } from "@t3tools/contracts";

export type RoutineRepeat = "daily" | "weekdays" | "weekly" | "hourly" | "quarterHourly" | "once";

export interface RoutineWhen {
  readonly repeat: RoutineRepeat;
  /** `HH:MM` on the bot's computer. */
  readonly time: string;
  /** 0 is Sunday. */
  readonly weekday: number;
  /** `YYYY-MM-DDTHH:MM` in the person's own time zone, as a `datetime-local` field gives it. */
  readonly onceAt: string;
}

/** The task schedule for the form's choices, or null while a needed field is empty or in the past. */
export function routineSchedule(
  when: RoutineWhen,
  nowMs: number,
): ScheduledTaskUpsertSchedule | null {
  if (when.repeat === "hourly") return { type: "interval", everyMs: 3_600_000 };
  if (when.repeat === "quarterHourly") return { type: "interval", everyMs: 900_000 };
  if (when.repeat === "once") {
    const runAt = Date.parse(when.onceAt);
    return runAt > nowMs ? { type: "once", runAt: new Date(runAt).toISOString() } : null;
  }
  if (!/^\d{2}:\d{2}$/.test(when.time)) return null;
  const weekdays =
    when.repeat === "weekdays" ? [1, 2, 3, 4, 5] : when.repeat === "weekly" ? [when.weekday] : null;
  return {
    type: "fixed_time",
    timeOfDay: when.time,
    ...(weekdays === null ? {} : { weekdays }),
  };
}
