import type { Bot, EnvironmentId, ModelSelection } from "@t3tools/contracts";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { ArrowRightLeftIcon, CopyIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";
import { scheduleLabel } from "../components/settings/scheduledTasksSettings.logic";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogDescription,
} from "../components/ui/dialog";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../components/ui/sidebar";
import { Textarea } from "../components/ui/textarea";
import { useClientSettings } from "../hooks/useSettings";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { nextAvatar } from "./BotAvatar";
import { useBotFailure, useCanManageBots } from "./botCommands";
import { ModelPicker, useBotModels } from "./BotModels";
import { ComputerChoice } from "./GeneralComposer";
import { useBotEntries } from "./state";
import {
  parseTransfer,
  sameName,
  transferPrompt,
  transferSchedule,
  transferSteps,
} from "./transfer";

const simplePaths = new Set([
  "/settings/general",
  "/settings/appearance",
  "/settings/chat",
  "/settings/voice",
  "/settings/brain",
  "/settings/vault",
  "/settings/connectors",
  "/settings/providers",
  "/settings/scheduled-tasks",
  "/settings/access",
  "/settings/connections",
  "/settings/archived",
  "/settings/about",
]);
export function showSetting(to: string, active: string, advanced: boolean) {
  return advanced || simplePaths.has(to) || active === to || active.startsWith(to + "/");
}

export function BotSettings({ advanced, onToggle }: { advanced: boolean; onToggle: () => void }) {
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Dialog
          open={open}
          onOpenChange={(value) => {
            if (!busy) setOpen(value);
          }}
        >
          <DialogTrigger render={<SidebarMenuButton />}>
            <ArrowRightLeftIcon />
            <span className="max-md:sr-only">
              <T>Switch from Grokbot</T>
            </span>
          </DialogTrigger>
          <DialogPopup className="max-w-2xl" showCloseButton={!busy}>
            <DialogHeader>
              <DialogTitle>
                <T>Switch from Grokbot</T>
              </DialogTitle>
              <DialogDescription>
                <T>
                  Give this prompt to your existing agent. Review its reply here. Your original bots
                  stay untouched.
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <ComputerChoice locked={busy}>
                {(id) => <TransferForm key={id} environmentId={id} busy={busy} setBusy={setBusy} />}
              </ComputerChoice>
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      </SidebarMenuItem>
      <SidebarMenuItem>
        <SidebarMenuButton aria-expanded={advanced} onClick={onToggle}>
          <Settings2Icon />
          <span className="max-md:sr-only">
            {advanced ? <T>Fewer settings</T> : <T>Advanced settings</T>}
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function TransferForm({
  environmentId,
  busy,
  setBusy,
}: {
  environmentId: EnvironmentId;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const live = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const models = useBotModels(environmentId);
  const [selection, choose] = useState<ModelSelection | null>(null);
  const modelSelection = selection ?? models.defaultSelection;
  const canManage = useCanManageBots(environmentId);
  const [source, setSource] = useState("");
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState(false);
  // Kept until the live list has them, so a second press never makes a bot twice.
  const [created, setCreated] = useState<ReadonlyArray<Bot>>([]);
  const entries = useBotEntries().filter((e) => e.environmentId === environmentId);
  const bots = parseTransfer(source);
  const here = [
    ...entries.map((entry) => entry.bot),
    ...created.filter(({ id }) => !entries.some((entry) => entry.bot.id === id)),
  ];
  const tasks = live.data?.tasks ?? null;
  const steps = (bots ?? []).map((source) => ({
    source,
    ...transferSteps(source, here, tasks ?? []),
  }));
  const work = steps.some(
    ({ create, routines, manager, group }) =>
      create || routines.length > 0 || manager !== undefined || group !== undefined,
  );
  // Without the list of routines already here, a second run would add them all again.
  const waiting = tasks === null && steps.some(({ routines }) => routines.length > 0);
  const create = useAtomCommand(serverEnvironment.createBot, { reportFailure: false });
  const update = useAtomCommand(serverEnvironment.updateBot, { reportFailure: false });
  const save = useAtomCommand(serverEnvironment.saveBotMemory, { reportFailure: false });
  const upsert = useAtomCommand(serverEnvironment.upsertScheduledTask, { reportFailure: false });
  const failureOf = useBotFailure();

  /** Resolves to what went wrong, or null once everything is across. */
  async function transfer(selection: ModelSelection): Promise<string | null> {
    const known = [...here];
    const problems: string[] = [];
    const stopped = (result: Parameters<typeof failureOf>[0]) =>
      [...problems, failureOf(result)?.message ?? gt`Import stopped`].join("\n");
    for (const step of steps) {
      if (!step.create) continue;
      const { name, title, brief, memory } = step.source;
      const result = await create({
        environmentId,
        input: {
          name,
          title,
          brief,
          avatar: nextAvatar(known),
          modelSelection: selection,
          fallbacks: [],
          runtimeMode: "approval-required",
        },
      });
      if (result._tag !== "Success") return stopped(result);
      const bot = result.value;
      known.push(bot);
      setCreated((previous) => [...previous, bot]);
      if (!memory?.trim()) continue;
      const saved = await save({ environmentId, input: { botId: bot.id, text: memory.trim() } });
      if (saved._tag !== "Success")
        problems.push(gt`${{ name }} was created. Add its missing memory in the bot details.`);
    }
    const find = (name: string) => known.find((bot) => sameName(bot.name, name));
    for (const { source, routines, manager, group } of steps) {
      const bot = find(source.name);
      if (!bot) continue;
      for (const routine of routines) {
        const result = await upsert({
          environmentId,
          input: {
            title: routine.title,
            prompt: routine.prompt,
            // Paused, because the original still runs until the person stops it.
            enabled: false,
            schedule: transferSchedule(routine),
            projectId: bot.projectId,
            threadId: bot.threadId,
            workspaceStrategy: { type: "root" },
            modelSelection: bot.modelSelection,
            runtimeMode: bot.runtimeMode,
            interactionMode: "default",
            creationSource: "web",
          },
        });
        if (result._tag !== "Success") return stopped(result);
      }
      const lead = manager === undefined ? undefined : find(manager);
      if (manager !== undefined && !lead) {
        problems.push(
          gt`${{ name: bot.name }} reports to ${{ manager }}, but there is no bot with that name.`,
        );
        continue;
      }
      if (!lead && group === undefined) continue;
      const placed = await update({
        environmentId,
        input: { id: bot.id, ...(lead ? { reportsTo: lead.id } : { group: group! }) },
      });
      const failure = failureOf(placed);
      if (failure) problems.push(`${bot.name}: ${failure.message}`);
    }
    return problems.length === 0 ? null : problems.join("\n");
  }

  async function run() {
    if (!canManage || busy || waiting || !work || !modelSelection) return;
    setMessage("");
    setBusy(true);
    setMessage((await transfer(modelSelection)) ?? gt`Everything is across.`);
    setBusy(false);
  }
  return (
    <>
      <details>
        <summary className="cursor-pointer text-sm">
          <T>Review prompt</T>
        </summary>
        <p className="my-3 text-sm whitespace-pre-wrap wrap-anywhere">{transferPrompt}</p>
      </details>
      <Button
        variant="outline"
        disabled={busy}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(transferPrompt);
            setCopied(true);
          } catch {
            setMessage(gt`Open the prompt and copy it manually.`);
          }
        }}
      >
        <CopyIcon />
        {copied ? <T>Copied</T> : <T>Copy prompt</T>}
      </Button>
      <Textarea
        rows={5}
        aria-label={gt`Bot definitions`}
        placeholder={gt`Paste the JSON reply here`}
        disabled={busy}
        value={source}
        onChange={(e) => {
          setSource(e.target.value);
          setMessage("");
        }}
      />
      {source.trim() && !bots && (
        <p role="alert" className="text-sm text-destructive-foreground">
          <T>Check the example, field lengths and unique names. Extra fields are refused.</T>
        </p>
      )}
      {bots && (
        <>
          <p className="text-sm text-muted-foreground">
            <T>
              Review every instruction, memory and routine. New bots start supervised. Bots you
              already have keep their brief and gain only what they are missing. Routines arrive
              paused, so they do not run twice. Turn off the original, then resume it in the bot
              details.
            </T>
          </p>
          {steps.map(({ source: bot, create: isNew, routines }) => (
            <section
              key={bot.name}
              className="flex flex-col gap-2 rounded-xl border p-3 text-sm whitespace-pre-wrap wrap-anywhere"
            >
              <p>
                <strong>{bot.name}</strong> {bot.title}{" "}
                {isNew ? null : (
                  <span className="text-muted-foreground">
                    <T>Already here</T>
                  </span>
                )}
              </p>
              {bot.reportsTo ? (
                <p className="text-muted-foreground">
                  {gt`Reports to ${{ manager: bot.reportsTo }}`}
                </p>
              ) : bot.group ? (
                <p className="text-muted-foreground">{gt`Group: ${{ group: bot.group }}`}</p>
              ) : null}
              <p>{bot.brief}</p>
              {bot.memory && <p className="text-muted-foreground">{bot.memory}</p>}
              {bot.routines?.map((routine) => (
                <div key={routine.title}>
                  <p>
                    <strong>{routine.title}</strong>{" "}
                    <span className="text-muted-foreground">
                      {scheduleLabel(
                        transferSchedule(routine),
                        timestampFormat,
                        live.data?.timeZone,
                        null,
                        m,
                        locale,
                      )}{" "}
                      {routines.includes(routine) ? null : <T>Already here</T>}
                    </span>
                  </p>
                  <p className="text-muted-foreground">{routine.prompt}</p>
                </div>
              ))}
              {bot.notMoved?.length ? (
                <div className="text-warning-foreground">
                  <p>
                    <T>These routines do not fit a timetable here. Set them up by hand:</T>
                  </p>
                  <ul className="list-disc ps-5">
                    {bot.notMoved.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ))}
          {waiting ? (
            <p className="text-sm text-muted-foreground">
              {live.error ?? <T>Checking the routines already here…</T>}
            </p>
          ) : null}
          {modelSelection ? (
            <ModelPicker
              environmentId={environmentId}
              models={models}
              selection={modelSelection}
              onChange={choose}
              disabled={busy}
            />
          ) : (
            <T>Add a subscription</T>
          )}
          <Button
            disabled={!canManage || busy || waiting || !work || !modelSelection}
            onClick={() => void run()}
          >
            {busy ? <T>Importing…</T> : <T>Bring them across</T>}
          </Button>
        </>
      )}
      {message && (
        <p role="alert" className="text-sm whitespace-pre-wrap">
          {message}
        </p>
      )}
    </>
  );
}
