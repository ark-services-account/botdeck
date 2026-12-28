import {
  BOT_BRIEF_MAX,
  BOT_NAME_MAX,
  type BotAvatar as BotAvatarValue,
  type BotId,
  type EnvironmentId,
  type ModelSelection,
  type RuntimeMode,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../components/ui/dialog";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { Radio, RadioGroup } from "../components/ui/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { waitForAtomValue } from "../state/waitForAtomValue";
import { BotAvatar, BotAvatarPicker, nextAvatar } from "./BotAvatar";
import { BotField, describedBy } from "./BotField";
import { BotModelFields, useBotModels } from "./BotModels";
import { useBotFailure } from "./botCommands";
import { closeBotDialog } from "./botDialogs";
import { possibleManagers } from "./orgChart";
import { BOT_TEMPLATES } from "./botTemplates";
import { resolveCompatibleRuntimeMode } from "../components/chat/runtimeModeConfig";
import { PERMISSION_MODES } from "./permissionModes";
import {
  type BotEntry,
  type BotEnvironment,
  botEntriesAtom,
  useBotEntries,
  useBotEnvironments,
} from "./state";

interface Draft {
  readonly name: string;
  readonly title: string;
  readonly brief: string;
  readonly avatar: BotAvatarValue;
  /** Undefined until picked, so a new bot follows the environment's default model. */
  readonly selection: ModelSelection | null | undefined;
  readonly fallbacks: ReadonlyArray<ModelSelection>;
  readonly runtimeMode: RuntimeMode;
  readonly reportsTo: BotId | null;
}

/** Stands for "nobody" in the list of managers. No bot id is empty. */
const NOBODY = "";

export function BotDialogForm({
  entry,
  templateId,
  manager,
}: {
  entry: BotEntry | null;
  templateId: string | undefined;
  /** The bot a new one starts out under. */
  manager?: BotEntry | undefined;
}) {
  const connected = useBotEnvironments().filter((environment) => environment.connected);
  const [picked, setPicked] = useState<EnvironmentId | null>(
    (entry ?? manager)?.environmentId ?? null,
  );
  const environmentId = picked ?? connected[0]?.environmentId ?? null;
  if (environmentId === null) return <NoComputer />;
  return (
    <BotForm
      entry={entry}
      templateId={templateId}
      manager={manager}
      environmentId={environmentId}
      environments={connected}
      onEnvironmentChange={setPicked}
    />
  );
}

export function NoComputer() {
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>No computer is connected</T>
        </DialogTitle>
        <DialogDescription>
          <T>Bots live on a computer. Connect one, then try again.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <DialogClose render={<Button />}>
          <T>Close</T>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

function BotForm({
  entry,
  templateId,
  manager,
  environmentId,
  environments,
  onEnvironmentChange,
}: {
  entry: BotEntry | null;
  templateId: string | undefined;
  manager: BotEntry | undefined;
  environmentId: EnvironmentId;
  environments: ReadonlyArray<BotEnvironment>;
  onEnvironmentChange: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { defaultSelection, entries } = useBotModels(environmentId);
  const bots = useBotEntries();
  const [draft, setDraft] = useState<Draft>(() => {
    if (entry) {
      const { name, title, brief, avatar, modelSelection, fallbacks, runtimeMode, reportsTo } =
        entry.bot;
      return {
        name,
        title,
        brief,
        avatar,
        selection: modelSelection,
        fallbacks,
        runtimeMode,
        reportsTo,
      };
    }
    const template = BOT_TEMPLATES.find(({ id }) => id === templateId);
    return {
      name: template?.name ?? "",
      title: template ? (m(template.title) ?? "") : "",
      brief: template?.brief ?? "",
      avatar: template?.avatar ?? nextAvatar(bots.map(({ bot }) => bot)),
      selection: undefined,
      fallbacks: [],
      runtimeMode: template?.runtimeMode ?? "approval-required",
      reportsTo: manager?.bot.id ?? null,
    };
  });
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const create = useAtomCommand(serverEnvironment.createBot, { reportFailure: false });
  const update = useAtomCommand(serverEnvironment.updateBot, { reportFailure: false });
  const failureOf = useBotFailure();
  const selection = draft.selection ?? defaultSelection;
  const managers = entry
    ? possibleManagers(bots, entry)
    : bots.filter((other) => other.environmentId === environmentId);
  const managerChoices = [
    { value: NOBODY, label: gt`Nobody` },
    ...managers.map(({ bot }) => ({ value: String(bot.id), label: bot.name })),
  ];
  // A mode the chosen subscription cannot run would act as another one, so it is not offered.
  const permission = resolveCompatibleRuntimeMode(
    draft.runtimeMode,
    entries.find(({ instanceId }) => instanceId === selection?.instanceId)?.snapshot
      .supportedRuntimeModes,
  );
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));

  const save = async () => {
    if (saving) return;
    const name = draft.name.trim();
    if (name === "") return setNameError(gt`Give the bot a name.`);
    if (name.includes("@")) return setNameError(gt`A name cannot contain @.`);
    if (selection === null) return setError(gt`Add a subscription before you create a bot.`);
    const title = draft.title.trim();
    const brief = draft.brief.trim();
    setSaving(true);
    setNameError(null);
    setError(null);
    const input = {
      name,
      ...(title === entry?.bot.title ? {} : { title }),
      ...(brief === entry?.bot.brief ? {} : { brief }),
      avatar: draft.avatar,
      modelSelection: selection,
      fallbacks: draft.fallbacks,
      runtimeMode: permission.mode,
      ...(draft.reportsTo === (entry?.bot.reportsTo ?? null) ? {} : { reportsTo: draft.reportsTo }),
    };
    const result = entry
      ? await update({ environmentId, input: { id: entry.bot.id, ...input } })
      : await create({ environmentId, input });
    const failure = failureOf(result);
    if (failure?.code === "name_taken") {
      setNameError(gt`Another bot is already called ${{ name }}.`);
    } else if (failure) {
      setError(failure.message);
    }
    if (result._tag !== "Success") return setSaving(false);
    const botId = result.value.id;
    if (!entry) {
      // The page resolves the bot from the live list, which can land just after the reply.
      await waitForAtomValue({
        registry: appAtomRegistry,
        atom: botEntriesAtom,
        predicate: (entries) => entries.some(({ bot }) => bot.id === botId),
        timeoutMs: 5_000,
      });
      void navigate({ to: "/bots/$botId", params: { botId } });
    }
    closeBotDialog();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{entry ? gt`Edit ${{ name: entry.bot.name }}` : gt`New bot`}</DialogTitle>
        <DialogDescription>
          {entry ? (
            <T>Changes apply from the next message.</T>
          ) : (
            <T>Say who it is and what it does. You can change all of this later.</T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          <div className="flex items-start gap-4">
            <Popover>
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Change picture`}
                    className="mt-1 cursor-pointer rounded-full outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  />
                }
              >
                <BotAvatar avatar={draft.avatar} size="xl" />
              </PopoverTrigger>
              <PopoverPopup align="start">
                <div className="w-72 sm:w-96">
                  <BotAvatarPicker value={draft.avatar} onChange={(avatar) => patch({ avatar })} />
                </div>
              </PopoverPopup>
            </Popover>
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <BotField
                id="bot-name"
                label={gt`Name`}
                error={nameError}
                hint={gt`Other bots and rooms call it by @name.`}
              >
                <Input
                  id="bot-name"
                  autoFocus
                  autoComplete="off"
                  value={draft.name}
                  maxLength={BOT_NAME_MAX}
                  disabled={saving}
                  aria-invalid={nameError !== null}
                  aria-describedby={describedBy("bot-name", nameError)}
                  onChange={(event) => {
                    patch({ name: event.target.value });
                    setNameError(null);
                  }}
                />
              </BotField>
              <BotField id="bot-title" label={gt`Job title`}>
                <Input
                  id="bot-title"
                  autoComplete="off"
                  value={draft.title}
                  maxLength={120}
                  disabled={saving}
                  placeholder={gt`Researcher`}
                  onChange={(event) => patch({ title: event.target.value })}
                />
              </BotField>
            </div>
          </div>
          <BotField
            id="bot-brief"
            label={gt`Brief`}
            hint={gt`What it is for, how you like things done, and what it must check with you.`}
          >
            <Textarea
              id="bot-brief"
              rows={7}
              value={draft.brief}
              maxLength={BOT_BRIEF_MAX}
              disabled={saving}
              aria-describedby="bot-brief-hint"
              onChange={(event) => patch({ brief: event.target.value })}
            />
          </BotField>
          {!entry && environments.length > 1 ? (
            <BotField
              id="bot-environment"
              label={gt`Computer`}
              hint={gt`Where the bot lives. It cannot move later.`}
            >
              <Select
                value={environmentId}
                items={environments.map((item) => ({
                  value: item.environmentId,
                  label: item.label,
                }))}
                onValueChange={(value) => {
                  onEnvironmentChange(value as EnvironmentId);
                  patch({ selection: undefined, fallbacks: [], reportsTo: null });
                }}
              >
                <SelectTrigger id="bot-environment" disabled={saving}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {environments.map((item) => (
                    <SelectItem key={item.environmentId} value={item.environmentId}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </BotField>
          ) : null}
          {managers.length === 0 ? null : (
            <BotField
              id="bot-manager"
              label={gt`Reports to`}
              hint={gt`Bots above it can change its title and brief without asking you.`}
            >
              <Select
                value={draft.reportsTo ?? NOBODY}
                items={managerChoices}
                onValueChange={(value) =>
                  patch({ reportsTo: value === NOBODY ? null : (value as BotId) })
                }
              >
                <SelectTrigger
                  id="bot-manager"
                  aria-describedby="bot-manager-hint"
                  disabled={saving}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {managerChoices.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </BotField>
          )}
          <BotModelFields
            environmentId={environmentId}
            selection={selection}
            fallbacks={draft.fallbacks}
            disabled={saving}
            onChange={patch}
          />
          <fieldset className="flex flex-col gap-2" disabled={saving}>
            <legend className="mb-2 text-sm font-medium">
              <T>Permission</T>
            </legend>
            <RadioGroup
              aria-label={gt`Permission`}
              value={permission.mode}
              disabled={saving}
              onValueChange={(value) => patch({ runtimeMode: value as RuntimeMode })}
            >
              {PERMISSION_MODES.filter(({ mode }) => permission.modes.includes(mode)).map(
                ({ mode, label, description }) => (
                  <label key={mode} className="flex cursor-pointer items-start gap-2.5">
                    <Radio value={mode} />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-sm leading-4.5 sm:leading-4">{m(label)}</span>
                      <span className="text-xs text-muted-foreground">{m(description)}</span>
                    </span>
                  </label>
                ),
              )}
            </RadioGroup>
          </fieldset>
        </div>
      </DialogPanel>
      <FormFooter
        error={error}
        saving={saving}
        label={entry ? gt`Save` : gt`Create bot`}
        onSave={() => void save()}
      />
    </>
  );
}

export function FormFooter({
  error,
  saving,
  label,
  onSave,
}: {
  error: string | null;
  saving: boolean;
  label: string;
  onSave: () => void;
}) {
  return (
    <DialogFooter>
      {error ? (
        <p
          role="alert"
          className="min-w-0 self-center text-sm text-destructive-foreground sm:me-auto"
        >
          {error}
        </p>
      ) : null}
      <DialogClose render={<Button variant="ghost" disabled={saving} />}>
        <T>Cancel</T>
      </DialogClose>
      <Button disabled={saving} onClick={onSave}>
        {saving ? <T>Saving…</T> : label}
      </Button>
    </DialogFooter>
  );
}
