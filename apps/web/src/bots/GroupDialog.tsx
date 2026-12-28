import { BOT_GROUP_MAX, type BotId, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Checkbox } from "../components/ui/checkbox";
import { DialogDescription, DialogHeader, DialogPanel, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { BotAvatar } from "./BotAvatar";
import { FormFooter } from "./BotDialog";
import { BotField, describedBy } from "./BotField";
import { useBotFailure } from "./botCommands";
import { closeBotDialog } from "./botDialogs";
import { groupNames } from "./orgChart";
import { useBotEntries } from "./state";

/** Makes a group, or renames one and changes who is in it. A group left empty is gone. */
export function GroupDialogForm({
  environmentId,
  name: current,
  first,
}: {
  environmentId: EnvironmentId;
  name: string | null;
  first: BotId | undefined;
}) {
  const gt = useGT();
  const entries = useBotEntries().filter((entry) => entry.environmentId === environmentId);
  const bots = entries.map(({ bot }) => bot).filter(({ reportsTo }) => reportsTo === null);
  const [name, setName] = useState(current ?? "");
  const [members, setMembers] = useState<ReadonlyArray<BotId>>(() =>
    current === null
      ? first === undefined
        ? []
        : [first]
      : bots.filter(({ group }) => group === current).map(({ id }) => id),
  );
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const update = useAtomCommand(serverEnvironment.updateBot, { reportFailure: false });
  const failureOf = useBotFailure();

  const save = async () => {
    if (saving) return;
    const group = name.trim();
    if (group === "") return setNameError(gt`Give the group a name.`);
    if (group !== current && groupNames(entries).includes(group))
      return setNameError(gt`There is already a group called ${{ name: group }}.`);
    if (current === null && members.length === 0) return setError(gt`Add at least one bot.`);
    setSaving(true);
    setError(null);
    for (const bot of bots) {
      const next = members.includes(bot.id) ? group : bot.group === current ? null : bot.group;
      if (next === bot.group) continue;
      const result = await update({ environmentId, input: { id: bot.id, group: next } });
      if (result._tag === "Success") continue;
      setError(failureOf(result)?.message ?? null);
      return setSaving(false);
    }
    closeBotDialog();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{current === null ? gt`New group` : gt`Edit group`}</DialogTitle>
        <DialogDescription>
          <T>A heading to list bots under. Sub-bots come along with the bot they report to.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          <BotField id="group-name" label={gt`Name`} error={nameError}>
            <Input
              id="group-name"
              autoFocus
              autoComplete="off"
              value={name}
              maxLength={BOT_GROUP_MAX}
              disabled={saving}
              placeholder={gt`Marketing`}
              aria-invalid={nameError !== null}
              aria-describedby={describedBy("group-name", nameError)}
              onChange={(event) => {
                setName(event.target.value);
                setNameError(null);
              }}
            />
          </BotField>
          <fieldset className="flex flex-col" disabled={saving}>
            <legend className="mb-2 text-sm font-medium">
              <T>Bots</T>
            </legend>
            <ul className="flex flex-col divide-y divide-border/60">
              {bots.map((bot) => (
                <li key={bot.id} className="py-1.5">
                  <label className="flex min-h-9 min-w-0 cursor-pointer items-center gap-3">
                    <Checkbox
                      checked={members.includes(bot.id)}
                      disabled={saving}
                      onCheckedChange={(checked) => {
                        setMembers((ids) =>
                          checked ? [...ids, bot.id] : ids.filter((id) => id !== bot.id),
                        );
                        setError(null);
                      }}
                    />
                    <BotAvatar avatar={bot.avatar} size="sm" />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm">{bot.name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {bot.group !== null && bot.group !== current ? bot.group : bot.title}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        </div>
      </DialogPanel>
      <FormFooter
        error={error}
        saving={saving}
        label={current === null ? gt`Create group` : gt`Save`}
        onSave={() => void save()}
      />
    </>
  );
}
