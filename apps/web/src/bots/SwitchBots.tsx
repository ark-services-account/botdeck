import { type EnvironmentId, type ModelSelection } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowRightLeftIcon, CopyIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";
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
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { nextAvatar } from "./BotAvatar";
import { useBotFailure, useCanManageBots } from "./botCommands";
import { ModelPicker, useBotModels } from "./BotModels";
import { ComputerChoice } from "./GeneralComposer";
import { useBotEntries } from "./state";
import { parseTransfer, transferPrompt } from "./transfer";

const simplePaths = new Set([
  "/settings/general",
  "/settings/appearance",
  "/settings/chat",
  "/settings/voice",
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
  const models = useBotModels(environmentId);
  const [selection, choose] = useState<ModelSelection | null>(null);
  const modelSelection = selection ?? models.defaultSelection;
  const canManage = useCanManageBots(environmentId);
  const [source, setSource] = useState("");
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState(false);
  const [done, setDone] = useState<string[]>([]);
  const entries = useBotEntries().filter((e) => e.environmentId === environmentId);
  const bots = parseTransfer(source);
  const exists = (name: string) =>
    done.includes(name) || entries.some((e) => e.bot.name.toLowerCase() === name.toLowerCase());
  const pending = bots?.filter((bot) => !exists(bot.name)) ?? [];
  const create = useAtomCommand(serverEnvironment.createBot, { reportFailure: false });
  const save = useAtomCommand(serverEnvironment.saveBotMemory, { reportFailure: false });
  const failureOf = useBotFailure();
  async function run() {
    if (!canManage || busy || !modelSelection || !pending.length) return;
    setMessage("");
    setBusy(true);
    const avatars = entries.map((e) => e.bot.avatar);
    for (const { name, title, brief, memory } of pending) {
      const avatar = nextAvatar(avatars.map((value) => ({ avatar: value })));
      const result = await create({
        environmentId,
        input: {
          name,
          title,
          brief,
          avatar,
          modelSelection,
          fallbacks: [],
          runtimeMode: "approval-required",
        },
      });
      if (result._tag !== "Success") {
        setMessage(failureOf(result)?.message ?? gt`Import stopped`);
        break;
      }
      avatars.push(avatar);
      setDone((previous) => [...previous, name]);
      if (memory?.trim()) {
        const saved = await save({
          environmentId,
          input: { botId: result.value.id, text: memory.trim() },
        });
        if (saved._tag !== "Success") {
          setMessage(gt`${{ name }} was created. Add its missing memory in the bot details.`);
          break;
        }
      }
    }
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
              Review every instruction and memory. New bots start supervised. Existing names are
              skipped.
            </T>
          </p>
          {bots.map((bot) => (
            <section
              key={bot.name}
              className="rounded-xl border p-3 text-sm whitespace-pre-wrap wrap-anywhere"
            >
              <strong>{bot.name}</strong> {bot.title}{" "}
              {done.includes(bot.name) ? <T>Created</T> : exists(bot.name) ? <T>Skipped</T> : null}
              <p>{bot.brief}</p>
              {bot.memory && <p className="mt-2 text-muted-foreground">{bot.memory}</p>}
            </section>
          ))}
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
            disabled={!canManage || busy || !pending.length || !modelSelection}
            onClick={() => void run()}
          >
            {busy ? <T>Importing…</T> : <T>Create new bots</T>}
          </Button>
        </>
      )}
      {message && <p role="alert">{message}</p>}
    </>
  );
}
