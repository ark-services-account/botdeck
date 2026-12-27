import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import {
  BOT_FALLBACKS_MAX,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";
import { T, useGT } from "gt-react";

import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";
import { getTriggerDisplayModelName } from "../components/chat/providerIconUtils";
import { scheduledTaskDefaultModel } from "../components/settings/scheduledTasksSettings.logic";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../components/settings/settingsLayout";
import { closeBotDialog } from "./botDialogs";
import { Button } from "../components/ui/button";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../modelSelection";
import { providerInstanceEntriesFor } from "../providerInstances";
import { providersIgnoringCheckedAtAtom } from "../state/server";

/** Every signed-in subscription on the environment, for the pickers below. */
export function useBotModels(environmentId: EnvironmentId) {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const entries = providerInstanceEntriesFor(providers, settings, null);
  return {
    settings,
    providers,
    entries,
    defaultSelection: scheduledTaskDefaultModel(settings, null, entries),
  };
}

type BotModels = ReturnType<typeof useBotModels>;

/** "GPT-5.4 on Work account", for places that only name the model. */
export function useBotModelLabel(environmentId: EnvironmentId, selection: ModelSelection): string {
  const { entries } = useBotModels(environmentId);
  const entry = entries.find(({ instanceId }) => instanceId === selection.instanceId);
  const model = entry?.models.find(({ slug }) => slug === selection.model);
  return model ? getTriggerDisplayModelName(model, entry?.driverKind) : selection.model;
}

export function ModelPicker({
  environmentId,
  models,
  selection,
  disabled,
  onChange,
}: {
  environmentId: EnvironmentId;
  models: BotModels;
  selection: ModelSelection;
  disabled: boolean;
  onChange: (selection: ModelSelection) => void;
}) {
  return (
    <ProviderModelPicker
      environmentId={environmentId}
      disabled={disabled}
      activeInstanceId={selection.instanceId}
      model={selection.model}
      lockedProvider={null}
      instanceEntries={models.entries}
      modelOptionsByInstance={getCustomModelOptionsByInstance(
        models.settings,
        models.providers,
        selection.instanceId,
        selection.model,
      )}
      isComposerOwned={false}
      triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
      onInstanceModelChange={(instanceId: ProviderInstanceId, model: string) => {
        if (instanceId !== selection.instanceId || model !== selection.model)
          onChange(createModelSelection(instanceId, model));
      }}
    />
  );
}

export function BotModelFields({
  environmentId,
  selection,
  fallbacks,
  disabled,
  onChange,
}: {
  environmentId: EnvironmentId;
  selection: ModelSelection | null;
  fallbacks: ReadonlyArray<ModelSelection>;
  disabled: boolean;
  onChange: (next: {
    readonly selection: ModelSelection | null;
    readonly fallbacks: ReadonlyArray<ModelSelection>;
  }) => void;
}) {
  const gt = useGT();
  const models = useBotModels(environmentId);
  const setFallbacks = (next: ReadonlyArray<ModelSelection>) =>
    onChange({ selection, fallbacks: next });
  if (selection === null) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
        <p>
          <T>
            No AI subscription is signed in on this computer yet, so a bot has nothing to run on.
          </T>
        </p>
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/settings/providers" onClick={closeBotDialog} />}
        >
          <T>Add a subscription</T>
        </Button>
      </div>
    );
  }
  // A backup on another subscription is the useful one, so the next row starts there.
  const used = new Set([selection, ...fallbacks].map(({ instanceId }) => instanceId));
  const nextEntry =
    models.entries.find(
      (entry) => !used.has(entry.instanceId) && entry.enabled && entry.isAvailable,
    ) ?? models.entries.find((entry) => entry.instanceId === selection.instanceId);
  const nextModel =
    nextEntry?.models.find((model) => model.isDefault) ??
    nextEntry?.models.find((model) => !model.isLegacy);
  const canAdd = fallbacks.length < BOT_FALLBACKS_MAX && nextEntry && nextModel;
  const move = (from: number, to: number) => {
    const next = [...fallbacks];
    next.splice(to, 0, ...next.splice(from, 1));
    setFallbacks(next);
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-start gap-1.5">
        <span className="text-sm font-medium">
          <T>Model</T>
        </span>
        <ModelPicker
          environmentId={environmentId}
          models={models}
          selection={selection}
          disabled={disabled}
          onChange={(next) => onChange({ selection: next, fallbacks })}
        />
      </div>
      {canAdd || fallbacks.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">
            <T>Backup models</T>
          </span>
          <p className="text-xs text-muted-foreground">
            <T>
              Used in this order when the model above hits its limit or is signed out. The bot goes
              back to its own model afterwards.
            </T>
          </p>
          {fallbacks.length > 0 ? (
            <ol className="flex flex-col gap-1.5">
              {fallbacks.map((fallback, index) => (
                <li
                  // Rows have no identity of their own and hold no state.
                  // oxlint-disable-next-line react/no-array-index-key
                  key={index}
                  className="flex min-w-0 items-center gap-1"
                >
                  <span className="w-4 shrink-0 text-xs text-muted-foreground tabular-nums">
                    {index + 1}
                  </span>
                  <span className="flex min-w-0 flex-1">
                    <ModelPicker
                      environmentId={environmentId}
                      models={models}
                      selection={fallback}
                      disabled={disabled}
                      onChange={(next) =>
                        setFallbacks(fallbacks.map((item, at) => (at === index ? next : item)))
                      }
                    />
                  </span>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Move backup ${{ number: index + 1 }} up`}
                    disabled={disabled || index === 0}
                    onClick={() => move(index, index - 1)}
                  >
                    <ArrowUpIcon />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Move backup ${{ number: index + 1 }} down`}
                    disabled={disabled || index === fallbacks.length - 1}
                    onClick={() => move(index, index + 1)}
                  >
                    <ArrowDownIcon />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={gt`Remove backup ${{ number: index + 1 }}`}
                    disabled={disabled}
                    onClick={() => setFallbacks(fallbacks.filter((_, at) => at !== index))}
                  >
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ol>
          ) : null}
          {canAdd ? (
            <div>
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={disabled}
                onClick={() =>
                  setFallbacks([
                    ...fallbacks,
                    createModelSelection(nextEntry.instanceId, nextModel.slug),
                  ])
                }
              >
                <PlusIcon />
                <T>Add a backup</T>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
