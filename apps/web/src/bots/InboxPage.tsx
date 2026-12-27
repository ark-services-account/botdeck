import { useAtomValue } from "@effect/atom-react";
import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from "@t3tools/client-runtime/state/pending-user-input";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, InboxIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { ChildApproval } from "../components/chat/ChildThreadApprovals";
import { ComposerPendingUserInputPanel } from "../components/chat/ComposerPendingUserInputPanel";
import { PageEmptyState } from "../components/PageEmptyState";
import { RelativeTime } from "../components/RelativeTime";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { cn } from "../lib/utils";
import { derivePendingUserInputProgress } from "../pendingUserInput";
import type { PendingUserInput } from "../session-logic";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { BotAvatar } from "./BotAvatar";
import { BotPageFrame, BotsUnavailable } from "./BotPageFrame";
import { useBotFailure, useCanManageBots } from "./botCommands";
import { type InboxEntry, useBotsLoadState, useInboxEntries } from "./state";

const entryKey = ({ environmentId, item }: InboxEntry) => `${environmentId}:${item.requestId}`;

export function InboxPage() {
  const loadState = useBotsLoadState();
  const entries = useInboxEntries();
  // Undefined until the person opens or closes one; the oldest is open to begin with.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const pickedStillHere = entries.some((entry) => entryKey(entry) === picked);
  const openKey =
    picked === null || pickedStillHere ? picked : entries[0] ? entryKey(entries[0]) : null;
  return (
    <BotPageFrame
      area="inbox"
      header={
        <h1 className="truncate text-sm font-medium">
          <T>Inbox</T>
        </h1>
      }
    >
      {loadState !== "ready" ? (
        <BotsUnavailable state={loadState} />
      ) : entries.length === 0 ? (
        <div className="px-5 py-24">
          <PageEmptyState
            icon={<InboxIcon />}
            title={<T>Nothing needs you</T>}
            description={<T>When a bot needs a yes, a no or an answer, it waits here for you.</T>}
          />
        </div>
      ) : (
        <WorkspacePageContainer width="readable">
          <ul className="flex flex-col gap-3">
            {entries.map((entry) => {
              const key = entryKey(entry);
              return (
                <InboxRow
                  key={key}
                  entry={entry}
                  open={key === openKey}
                  onToggle={() => setPicked(key === openKey ? null : key)}
                />
              );
            })}
          </ul>
        </WorkspacePageContainer>
      )}
    </BotPageFrame>
  );
}

function InboxRow({
  entry,
  open,
  onToggle,
}: {
  entry: InboxEntry;
  open: boolean;
  onToggle: () => void;
}) {
  const navigate = useNavigate();
  const { environmentId, item, bot } = entry;
  return (
    <li className="overflow-hidden rounded-2xl border border-border bg-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {bot ? <BotAvatar avatar={bot.avatar} size="md" /> : null}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="max-w-full truncate text-sm font-medium">
              {bot?.name ?? <T>A bot</T>}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {item.kind === "approval" ? <T>wants to do something</T> : <T>has a question</T>}
            </span>
          </span>
          {/* The open request below spells it out in full. */}
          {open ? null : (
            <span className="truncate text-xs text-muted-foreground">{item.summary}</span>
          )}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          <RelativeTime timestamp={item.createdAt} />
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open ? (
        <div className="flex flex-col gap-3 border-t border-border/60 p-3.5">
          <InboxRequest entry={entry} />
          <div>
            <Button
              size="sm"
              variant="ghost-muted"
              onClick={() =>
                void (bot && bot.threadId === item.threadId
                  ? navigate({ to: "/bots/$botId", params: { botId: bot.id } })
                  : navigate({
                      to: "/$environmentId/$threadId",
                      params: { environmentId, threadId: item.threadId },
                    }))
              }
            >
              <T>Open the chat</T>
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** Mounted only for the open row, so only one thread's detail is loaded at a time. */
function InboxRequest({ entry }: { entry: InboxEntry }) {
  const { environmentId, item, bot } = entry;
  const thread = { environmentId, threadId: item.threadId };
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(thread));
  if (pending === null) return <Skeleton shape="card" className="h-24 w-full" />;
  const approval = pending.approvals.find(({ requestId }) => requestId === item.requestId);
  if (approval)
    return <ChildApproval onceOnly entry={{ thread, title: bot?.name ?? "", approval }} />;
  const question = pending.userInputs.find(({ requestId }) => requestId === item.requestId);
  if (question) return <InboxQuestion thread={thread} request={question} />;
  return (
    <p className="text-sm text-muted-foreground">
      <T>This one can only be answered in the chat, or it has just been answered.</T>
    </p>
  );
}

function InboxQuestion({
  thread,
  request,
}: {
  thread: ScopedThreadRef;
  request: PendingUserInput;
}) {
  const gt = useGT();
  const canRespond = useCanManageBots(thread.environmentId);
  const respond = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const dismiss = useAtomCommand(threadEnvironment.dismissUserInput, { reportFailure: false });
  const failureOf = useBotFailure();
  const [answers, setAnswers] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const [index, setIndex] = useState(0);
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const progress = derivePendingUserInputProgress(request.questions, answers, index);
  const question = progress.activeQuestion;
  const disabled = !canRespond || responding || request.responseCapability === "not_resumable";

  const advance = async () => {
    if (disabled || !progress.canAdvance) return;
    if (!progress.isLastQuestion) return setIndex(progress.questionIndex + 1);
    const complete = buildPendingUserInputAnswers(request.questions, answers);
    if (complete === null) return;
    setResponding(true);
    const result = await respond({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, requestId: request.requestId, answers: complete },
    });
    setError(failureOf(result)?.message ?? null);
    setResponding(false);
  };

  return (
    <div className="flex flex-col gap-3">
      <ComposerPendingUserInputPanel
        pendingUserInputs={[request]}
        cwd={undefined}
        threadRef={thread}
        disabled={disabled}
        respondingRequestIds={responding ? [request.requestId] : []}
        answers={answers}
        questionIndex={progress.questionIndex}
        onToggleOption={(questionId, value) => {
          const target = request.questions.find(({ id }) => id === questionId);
          if (!target) return false;
          setAnswers((current) => ({
            ...current,
            [questionId]: togglePendingUserInputOptionSelection(target, current[questionId], value),
          }));
          return true;
        }}
        onAdvance={() => void advance()}
        onDismiss={(requestId) =>
          void dismiss({
            environmentId: thread.environmentId,
            input: { threadId: thread.threadId, requestId },
          }).then((result) => setError(failureOf(result)?.message ?? null))
        }
      />
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void advance();
        }}
      >
        {question && question.allowCustomAnswer !== false ? (
          <Input
            aria-label={gt`Your own answer`}
            placeholder={gt`Or write your own`}
            value={progress.customAnswer}
            disabled={disabled}
            onChange={(event) =>
              setAnswers((current) => ({
                ...current,
                [question.id]: setPendingUserInputCustomAnswer(
                  question,
                  current[question.id],
                  event.target.value,
                ),
              }))
            }
          />
        ) : (
          <span className="flex-1" />
        )}
        {progress.questionIndex > 0 ? (
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() => setIndex(progress.questionIndex - 1)}
          >
            <T>Back</T>
          </Button>
        ) : null}
        <Button type="submit" disabled={disabled || !progress.canAdvance}>
          {progress.isLastQuestion ? <T>Send answer</T> : <T>Next</T>}
        </Button>
      </form>
      {error ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}
