import type { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";

/**
 * How a message a routine sent is shown in its bot's chat, or null (no `environmentId`) for the
 * automations of ordinary threads. The chat outlives the routine, so a deleted one says so instead
 * of falling back to the prompt written for the bot.
 */
export function useRoutineRun(
  environmentId: EnvironmentId | null,
  routineId: ScheduledTaskId | undefined,
): { readonly label: string; readonly name: string } | null {
  const gt = useGT();
  const live = useEnvironmentQuery(
    environmentId === null
      ? null
      : serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  if (environmentId === null) return null;
  const tasks = live.data?.tasks;
  return {
    label: gt`Routine`,
    // Empty while the list loads, so a live routine is never called deleted.
    name:
      tasks === undefined
        ? ""
        : (tasks.find(({ id }) => id === routineId)?.title ?? gt`Since deleted`),
  };
}
