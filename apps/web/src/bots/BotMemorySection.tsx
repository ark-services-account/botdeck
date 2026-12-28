import {
  BOT_MEMORY_MAX,
  type BotId,
  type EnvironmentId,
  type BotMemory,
  type BotMemorySaveInput,
} from "@t3tools/contracts";
import { DownloadIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Textarea } from "../components/ui/textarea";
import { requestConfirmDialog } from "../confirmDialog";
import { downloadPlanAsTextFile } from "../proposedPlan";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useBotAction, useBotFailure, useCanManageBots } from "./botCommands";
import { SectionNote, SectionSkeleton } from "./BotSectionParts";
import type { BotEntry } from "./state";

export function BotMemorySection({ entry }: { entry: BotEntry }) {
  return <Memories environmentId={entry.environmentId} botId={entry.bot.id} />;
}

function version({ botId, updatedAt, text }: BotMemory) {
  return { botId, updatedAt, text };
}

type Target = { environmentId: EnvironmentId; botId: BotId | null };

export function Memories({
  environmentId,
  botId,
  onAdd,
}: Target & { onAdd?: (text: string) => void }) {
  const gt = useGT();
  const canManage = useCanManageBots(environmentId);
  const live = useEnvironmentQuery(
    serverEnvironment.botMemoriesLive({ environmentId, input: { botId } }),
  );
  const [editing, setEditing] = useState<BotMemory | "new" | null>(null);
  const remove = useAtomCommand(serverEnvironment.deleteBotMemory, { reportFailure: false });
  const act = useBotAction();
  const forget = async (memory: BotMemory) => {
    const message = `${gt`Forget this?`}\n${memory.text}`;
    if (!(
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message)
    ))
      return;
    await act(
      gt`Could not forget that`,
      remove({ environmentId, input: { id: memory.id, expected: version(memory) } }),
    );
  };
  if (live.data === null) {
    return live.error ? <SectionNote>{live.error}</SectionNote> : <SectionSkeleton />;
  }
  const { memories } = live.data;
  return (
    <div className="flex flex-col gap-3">
      <SectionNote>
        {botId === null ? (
          <T>Shared with general chat and all bots</T>
        ) : (
          <T>What it knows in every chat. It adds to this as you talk.</T>
        )}
      </SectionNote>
      {memories.length === 0 && editing !== "new" ? (
        <SectionNote>
          <T>Nothing yet.</T>
        </SectionNote>
      ) : (
        <ul className="flex flex-col divide-y divide-border/60">
          {memories.map((memory) =>
            editing && editing !== "new" && editing.id === memory.id ? (
              <li key={memory.id} className="py-2">
                <MemoryForm
                  environmentId={environmentId}
                  botId={botId}
                  memory={editing}
                  onClose={() => setEditing(null)}
                />
              </li>
            ) : (
              <li key={memory.id} className="group/memory flex items-start gap-1 py-2">
                <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                  <p className="text-sm whitespace-pre-wrap wrap-anywhere">{memory.text}</p>
                  {onAdd ? (
                    <Button size="xs" variant="ghost-muted" onClick={() => onAdd(memory.text)}>
                      <T>Add to chat</T>
                    </Button>
                  ) : (
                    <Button
                      variant="ghost-muted"
                      size="xs"
                      onClick={() =>
                        downloadPlanAsTextFile(
                          "botdeck-" + memory.id.replace(/[^a-z0-9-]/gi, "-") + ".md",
                          memory.text + "\n",
                        )
                      }
                    >
                      <DownloadIcon />
                      <T>Download as markdown</T>
                    </Button>
                  )}
                  {botId !== null && memory.botId === null ? (
                    <Badge size="sm" variant="secondary">
                      <T>Shared brain</T>
                    </Badge>
                  ) : null}
                  {memory.author && memory.author.botId !== botId ? (
                    <span className="text-xs text-muted-foreground">
                      <T>
                        Saved by <Var>{memory.author.name}</Var>
                      </T>
                    </span>
                  ) : null}
                </div>
                {canManage ? (
                  <>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Edit memory`}
                      onClick={() => setEditing(memory)}
                    >
                      <PencilIcon />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost-destructive"
                      aria-label={gt`Forget memory`}
                      onClick={() => void forget(memory)}
                    >
                      <Trash2Icon />
                    </Button>
                  </>
                ) : null}
              </li>
            ),
          )}
        </ul>
      )}
      {!canManage || (editing && editing !== "new") ? null : editing === "new" ? (
        <MemoryForm
          environmentId={environmentId}
          botId={botId}
          memory={null}
          onClose={() => setEditing(null)}
        />
      ) : (
        <div>
          <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
            <T>Add something</T>
          </Button>
        </div>
      )}
    </div>
  );
}

function MemoryForm({
  environmentId,
  botId,
  memory,
  onClose,
}: Target & {
  memory: BotMemory | null;
  onClose: () => void;
}) {
  const gt = useGT();
  const [text, setText] = useState(memory?.text ?? "");
  const [shared, setShared] = useState(memory?.botId === null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useAtomCommand(serverEnvironment.saveBotMemory, { reportFailure: false });
  const failureOf = useBotFailure();
  const submit = async () => {
    if (saving || text.trim() === "") return;
    setSaving(true);
    const input: BotMemorySaveInput = {
      ...(memory ? { id: memory.id, expected: version(memory) } : {}),
      botId: shared ? null : botId,
      text: text.trim(),
    };
    const result = await save({ environmentId, input });
    setError(failureOf(result)?.message ?? null);
    setSaving(false);
    if (result._tag === "Success") onClose();
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Textarea
        autoFocus
        rows={3}
        size="sm"
        aria-label={gt`What to remember`}
        placeholder={gt`I am off on Fridays.`}
        value={text}
        maxLength={BOT_MEMORY_MAX}
        disabled={saving}
        onChange={(event) => setText(event.target.value)}
      />
      {botId !== null && (
        <label className="flex cursor-pointer items-center gap-2 text-xs">
          <Checkbox checked={shared} disabled={saving} onCheckedChange={setShared} />
          <T>Share with general chat and all bots</T>
        </label>
      )}
      {error ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving || text.trim() === ""}>
          <T>Save</T>
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          <T>Cancel</T>
        </Button>
      </div>
    </form>
  );
}
