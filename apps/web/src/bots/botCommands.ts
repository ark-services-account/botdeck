import * as Schema from "effect/Schema";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, BotsError, type EnvironmentId } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { stackedThreadToast } from "../components/ui/toastHelpers";
import { useEnvironmentScope } from "../state/session";

const isBotsError = Schema.is(BotsError);

export type BotFailure = {
  readonly code: BotsError["code"] | null;
  readonly message: string;
};

/** Turns a failed command into its code and a sentence, or null when it worked or was cancelled. */
export function useBotFailure() {
  const m = useMessages();
  return (result: AtomCommandResult<unknown, unknown>): BotFailure | null => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
    const error = squashAtomCommandFailure(result);
    return {
      code: isBotsError(error) ? error.code : null,
      message: thrownErrorMessage(error, m) || m(msg("That did not work. Try again.")),
    };
  };
}

/** For actions with no form to show an error in. Resolves to whether the action worked. */
export function useBotAction() {
  const failureOf = useBotFailure();
  return async (title: string, action: Promise<AtomCommandResult<unknown, unknown>>) => {
    const result = await action;
    const failure = failureOf(result);
    if (failure) {
      toastManager.add(stackedThreadToast({ type: "error", title, description: failure.message }));
    }
    return result._tag === "Success";
  };
}

/** Whether this session may change bots there; a read-only session sees the same pages without buttons. */
export const useCanManageBots = (environmentId: EnvironmentId | null) =>
  useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
