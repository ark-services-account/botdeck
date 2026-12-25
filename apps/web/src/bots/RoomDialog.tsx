import type { BotId, EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { DialogDescription, DialogHeader, DialogPanel, DialogTitle } from "../components/ui/dialog";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { waitForAtomValue } from "../state/waitForAtomValue";
import { BotAvatar } from "./BotAvatar";
import { FormFooter, NoComputer } from "./BotDialog";
import { BotField } from "./BotField";
import { useBotFailure } from "./botCommands";
import { closeBotDialog } from "./botDialogs";
import { toggleRoomMember } from "./bots.logic";
import { type RoomEntry, roomEntriesAtom, useBotEntries, useBotEnvironments } from "./state";

const ROOM_MEMBERS_MAX = 12;

export function RoomDialogForm({
  entry,
  initialEnvironmentId,
}: {
  entry: RoomEntry | null;
  initialEnvironmentId: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const allBots = useBotEntries();
  const environments = useBotEnvironments().filter(
    (environment) =>
      environment.connected &&
      allBots.some(({ environmentId }) => environmentId === environment.environmentId),
  );
  const [picked, setPicked] = useState<EnvironmentId | null>(
    entry?.environmentId ?? initialEnvironmentId ?? null,
  );
  const environmentId = picked ?? environments[0]?.environmentId ?? null;
  const [name, setName] = useState(entry?.room.name ?? "");
  const [members, setMembers] = useState<{
    readonly memberIds: ReadonlyArray<BotId>;
    readonly leadBotId: BotId | null;
  }>({ memberIds: entry?.room.memberIds ?? [], leadBotId: entry?.room.leadBotId ?? null });
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saveRoom = useAtomCommand(serverEnvironment.saveBotRoom, { reportFailure: false });
  const failureOf = useBotFailure();

  if (environmentId === null) return <NoComputer />;
  const bots = allBots.flatMap((item) => (item.environmentId === environmentId ? [item.bot] : []));

  const save = async () => {
    if (saving) return;
    if (name.trim() === "") return setNameError(gt`Give the room a name.`);
    if (members.leadBotId === null) return setError(gt`Add at least one bot.`);
    setSaving(true);
    setError(null);
    const result = await saveRoom({
      environmentId,
      input: {
        ...(entry ? { id: entry.room.id } : {}),
        name: name.trim(),
        leadBotId: members.leadBotId,
        memberIds: members.memberIds,
      },
    });
    setError(failureOf(result)?.message ?? null);
    if (result._tag !== "Success") return setSaving(false);
    const roomId = result.value.id;
    if (!entry) {
      await waitForAtomValue({
        registry: appAtomRegistry,
        atom: roomEntriesAtom,
        predicate: (entries) => entries.some(({ room }) => room.id === roomId),
        timeoutMs: 5_000,
      });
      void navigate({ to: "/rooms/$roomId", params: { roomId } });
    }
    closeBotDialog();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{entry ? gt`Edit room` : gt`New room`}</DialogTitle>
        <DialogDescription>
          <T>
            A group chat with several bots. Write @name to pick who answers. The lead answers
            everything else.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-5">
          <BotField id="room-name" label={gt`Name`} error={nameError}>
            <Input
              id="room-name"
              autoFocus
              autoComplete="off"
              value={name}
              maxLength={80}
              disabled={saving}
              placeholder={gt`Product launch`}
              aria-invalid={nameError !== null}
              aria-describedby="room-name-error"
              onChange={(event) => {
                setName(event.target.value);
                setNameError(null);
              }}
            />
          </BotField>
          {!entry && environments.length > 1 ? (
            <BotField
              id="room-environment"
              label={gt`Computer`}
              hint={gt`Bots in a room live on the same computer.`}
            >
              <Select
                value={environmentId}
                items={environments.map((item) => ({
                  value: item.environmentId,
                  label: item.label,
                }))}
                onValueChange={(value) => {
                  setPicked(value as EnvironmentId);
                  setMembers({ memberIds: [], leadBotId: null });
                }}
              >
                <SelectTrigger id="room-environment" disabled={saving}>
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
          <fieldset className="flex flex-col" disabled={saving}>
            <legend className="mb-2 text-sm font-medium">
              <T>Bots</T>
            </legend>
            <ul className="flex flex-col divide-y divide-border/60">
              {bots.map((bot) => {
                const checked = members.memberIds.includes(bot.id);
                return (
                  <li key={bot.id} className="flex min-h-12 items-center gap-2 py-1.5">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                      <Checkbox
                        checked={checked}
                        disabled={
                          saving || (!checked && members.memberIds.length >= ROOM_MEMBERS_MAX)
                        }
                        onCheckedChange={() => {
                          setMembers((current) =>
                            toggleRoomMember(current.memberIds, current.leadBotId, bot.id),
                          );
                          setError(null);
                        }}
                      />
                      <BotAvatar avatar={bot.avatar} size="sm" />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-sm">{bot.name}</span>
                        <span className="truncate text-xs text-muted-foreground">{bot.title}</span>
                      </span>
                    </label>
                    {members.leadBotId === bot.id ? (
                      <Badge variant="secondary">
                        <T>Lead</T>
                      </Badge>
                    ) : checked ? (
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        aria-label={gt`Make ${{ name: bot.name }} the lead`}
                        onClick={() => setMembers((current) => ({ ...current, leadBotId: bot.id }))}
                      >
                        <T>Make lead</T>
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </fieldset>
        </div>
      </DialogPanel>
      <FormFooter
        error={error}
        saving={saving}
        label={entry ? gt`Save` : gt`Create room`}
        onSave={() => void save()}
      />
    </>
  );
}
