import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId, type ModelSelection } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArchiveIcon, MessageCircleIcon, MonitorIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "../components/ui/button";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../components/ui/sidebar";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";
import { newThreadId, newMessageId } from "../lib/utils";
import { environmentThreadShells, threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { useBotAction, useBotFailure, useCanManageBots } from "./botCommands";
import { ModelPicker, useBotModels } from "./BotModels";
import { HomeMessageBox } from "./HomeComposer";
import { snapshotAtom, useBotEnvironments } from "./state";

export function ComputerChoice({
  children,
  locked = false,
}: {
  children: (id: EnvironmentId) => ReactNode;
  locked?: boolean;
}) {
  const computers = useBotEnvironments();
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const id = picked ?? computers.find((c) => c.connected)?.environmentId;
  return (
    <div className="flex min-h-0 flex-col gap-3">
      {computers.length > 1 && (
        <div className="flex flex-wrap justify-center gap-1">
          {computers.map((c) => (
            <Button
              key={c.environmentId}
              size="sm"
              variant={id === c.environmentId ? "secondary" : "ghost"}
              disabled={locked || !c.connected}
              onClick={() => setPicked(c.environmentId)}
            >
              <MonitorIcon />
              {c.label}
            </Button>
          ))}
        </div>
      )}
      {id && computers.some((c) => c.environmentId === id && c.connected) ? (
        children(id)
      ) : (
        <T>No computer is connected</T>
      )}
    </div>
  );
}

export function GeneralComposer() {
  return <ComputerChoice>{(id) => <Composer key={id} environmentId={id} />}</ComputerChoice>;
}

function Composer({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const projectId = useAtomValue(snapshotAtom(environmentId))?.computerProjectId;
  const models = useBotModels(environmentId);
  const [selection, setSelection] = useState<ModelSelection | null>(null);
  const modelSelection = selection ?? models.defaultSelection;
  const allowed = useCanManageBots(environmentId);
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const failureOf = useBotFailure();
  const reason = !allowed
    ? gt`You can read these chats but not write in them`
    : !projectId
      ? gt`Computer unavailable`
      : !modelSelection
        ? gt`Add a subscription`
        : null;
  const send = async (text: string) => {
    if (!projectId || !modelSelection || !allowed) return gt`Not sent.`;
    const threadId = ThreadId.make("chat-" + newThreadId());
    const title = text.replace(/\s+/g, " ").slice(0, 80);
    const createdAt = new Date().toISOString();
    const options = {
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdAt,
    } as const;
    const result = await start({
      environmentId,
      input: {
        threadId,
        ...options,
        titleSeed: title,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        bootstrap: {
          createThread: { ...options, projectId, title, branch: null, worktreePath: null },
        },
      },
    });
    if (result._tag !== "Success") return failureOf(result)?.message ?? gt`Not sent.`;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
    return null;
  };
  return (
    <HomeMessageBox
      disabledReason={reason}
      onSend={send}
      controls={
        <div className="min-w-0 max-w-[80%]">
          {modelSelection ? (
            <ModelPicker
              environmentId={environmentId}
              models={models}
              selection={modelSelection}
              disabled={!allowed}
              onChange={setSelection}
            />
          ) : (
            <Button variant="outline" render={<Link to="/settings/providers" />}>
              <T>Add a subscription</T>
            </Button>
          )}
        </div>
      }
    />
  );
}

export function GeneralHistory({
  query,
  excluded,
}: {
  query: string;
  excluded: ReadonlySet<EnvironmentId>;
}) {
  const active = useThreadRouteRef();
  const mobile = useSidebarMobile();

  const [all, setAll] = useState(false);
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom)
    .filter(
      (t) =>
        t.id.startsWith("chat-") &&
        !t.archivedAt &&
        !excluded.has(t.environmentId) &&
        t.title.toLowerCase().includes(query),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!threads.length) return null;
  return (
    <section className="py-1">
      <div className="flex items-center justify-between">
        <h2 className="px-2 py-1 text-xs font-medium text-sidebar-muted-foreground">
          <T>Recent chats</T>
        </h2>
      </div>
      <SidebarMenu>
        {threads.slice(0, all || query ? threads.length : 5).map((t) => (
          <SidebarMenuItem key={t.environmentId + t.id} className="flex items-center">
            <SidebarMenuButton
              isActive={active?.threadId === t.id && active.environmentId === t.environmentId}
              render={
                <Link
                  to="/$environmentId/$threadId"
                  params={buildThreadRouteParams(scopeThreadRef(t.environmentId, t.id))}
                  onClick={() => mobile.setOpenMobile(false)}
                />
              }
            >
              <MessageCircleIcon />
              <span className="truncate">{t.title}</span>
            </SidebarMenuButton>
            <HistoryAction id={t.environmentId} threadId={t.id} />
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
      {threads.length > 5 && !query && (
        <Button size="sm" variant="ghost-muted" onClick={() => setAll(!all)}>
          {all ? <T>Show less</T> : <T>Show all</T>}
        </Button>
      )}
    </section>
  );
}

function HistoryAction({ id, threadId }: { id: EnvironmentId; threadId: ThreadId }) {
  const gt = useGT();
  const archive = useOrchestrationCommand(threadEnvironment.archive, { reportFailure: false });
  const act = useBotAction();
  const active = useThreadRouteRef();
  const navigate = useNavigate();
  const allowed = useCanManageBots(id);
  if (!allowed) return null;
  const change = async () => {
    const target = { environmentId: id, input: { threadId } };
    const ok = await act(gt`Failed to archive thread`, archive(target));
    if (ok && active?.threadId === threadId && active.environmentId === id)
      void navigate({ to: "/bots" });
  };
  return (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      aria-label={gt`Archive`}
      onClick={() => void change()}
    >
      <ArchiveIcon />
    </Button>
  );
}
