import { useAtom } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { ArrowUpIcon, ChevronDownIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { Button } from "../components/ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../components/ui/menu";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { newMessageId } from "../lib/utils";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { threadEnvironment } from "../state/threads";
import { BotAvatar } from "./BotAvatar";
import { useBotFailure, useCanManageBots } from "./botCommands";
import { addressedBot } from "./bots.logic";
import { type BotEntry, useBotEnvironments } from "./state";
import { BOT_STATUS_LABELS, useBotPresence } from "./useBotPresence";

/** Kept while the person looks elsewhere in the app, so a half-written message is still here. */
const draftAtom = Atom.make("").pipe(Atom.keepAlive, Atom.withLabel("web-bots:home-draft"));

export const generalDraftAtom = Atom.make("").pipe(
  Atom.keepAlive,
  Atom.withLabel("web-bots:general-draft"),
);
const HOME_COMPOSER_ID = "home-composer";

/** Puts the caret in the message box when the home screen is already open. */
export const focusHomeComposer = () => document.getElementById(HOME_COMPOSER_ID)?.focus();

/** Focuses on arrival, but not where that would throw an on-screen keyboard over the page. */
const focusWithKeyboard = (element: HTMLTextAreaElement | null) => {
  if (element && window.matchMedia("(pointer: fine)").matches) {
    element.focus({ preventScroll: true });
  }
};

/** Writes to one bot from the home screen, then opens its chat. */
export function HomeComposer({ bots }: { bots: ReadonlyArray<BotEntry> }) {
  const gt = useGT();
  const navigate = useNavigate();
  const environments = useBotEnvironments();
  const [lastBotId, setLastBotId] = useLocalStorage("botdeck:home-bot:v1", "", Schema.String);
  const isConnected = (entry: BotEntry) =>
    environments.some(
      ({ environmentId, connected }) => connected && environmentId === entry.environmentId,
    );
  const chosen = addressedBot(bots, lastBotId, isConnected);
  const canManage = useCanManageBots(chosen?.environmentId ?? null);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const failureOf = useBotFailure();
  if (chosen === null) return null;

  const { bot, environmentId } = chosen;
  const send = async (text: string) => {
    const result = await startTurn({
      environmentId,
      input: {
        threadId: bot.threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: bot.runtimeMode,
        interactionMode: "default",
      },
    });
    if (result._tag !== "Success") return failureOf(result)?.message ?? gt`Not sent.`;
    setLastBotId(bot.id);
    void navigate({ to: "/bots/$botId", params: { botId: bot.id } });
    return null;
  };

  return (
    <HomeMessageBox
      bots={bots}
      chosen={chosen}
      onChoose={setLastBotId}
      disabledReason={
        !isConnected(chosen)
          ? gt`${{ name: bot.name }}'s computer is offline`
          : !canManage
            ? gt`You can read these chats but not write in them`
            : null
      }
      onSend={send}
    />
  );
}

/** The message box itself. `onSend` resolves to why the message did not go, or null when it did. */
export function HomeMessageBox({
  bots = [],
  chosen,
  onChoose,
  controls,
  disabledReason,
  onSend,
}: {
  bots?: ReadonlyArray<BotEntry>;
  chosen?: BotEntry;
  onChoose?: (botId: string) => void;
  controls?: ReactNode;
  disabledReason: string | null;
  onSend: (text: string) => Promise<string | null>;
}) {
  const gt = useGT();
  const [text, setText] = useAtom(chosen ? draftAtom : generalDraftAtom);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = chosen?.bot.name ?? "BotDeck";
  const canSend = disabledReason === null && !sending && text.trim() !== "";

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    const failure = await onSend(text.trim());
    if (failure === null) setText("");
    setError(failure);
    setSending(false);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 rounded-3xl border border-input bg-card p-2.5 shadow-composer focus-within:border-ring dark:shadow-none">
        <textarea
          id={HOME_COMPOSER_ID}
          ref={focusWithKeyboard}
          aria-label={gt`Message ${{ name }}`}
          aria-describedby={error === null ? undefined : "home-composer-error"}
          rows={2}
          value={text}
          readOnly={sending}
          disabled={disabledReason !== null}
          placeholder={disabledReason ?? gt`Message ${{ name }}`}
          className="field-sizing-content max-h-72 min-h-16 w-full resize-none bg-transparent px-2.5 pt-1.5 text-base leading-6 outline-none placeholder:text-placeholder disabled:cursor-not-allowed"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
        />
        <div className="flex items-center justify-between gap-2">
          {chosen && onChoose ? (
            <BotChooser bots={bots} chosen={chosen} onChoose={onChoose} />
          ) : (
            controls
          )}
          <Button
            size="icon-sm-pill"
            aria-label={gt`Send`}
            disabled={!canSend}
            onClick={() => void send()}
          >
            <ArrowUpIcon />
          </Button>
        </div>
      </div>
      {error === null ? null : (
        <p
          id="home-composer-error"
          role="alert"
          className="px-3 text-sm text-destructive-foreground"
        >
          {error}
        </p>
      )}
    </div>
  );
}

function BotChooser({
  bots,
  chosen,
  onChoose,
}: {
  bots: ReadonlyArray<BotEntry>;
  chosen: BotEntry;
  onChoose: (botId: string) => void;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            aria-label={gt`Writing to ${{ name: chosen.bot.name }}. Choose another bot`}
          />
        }
      >
        <BotAvatar avatar={chosen.bot.avatar} size="xs" />
        <span className="max-w-48 truncate">{chosen.bot.name}</span>
        <ChevronDownIcon className="size-3.5 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup value={chosen.bot.id} onValueChange={(value) => onChoose(String(value))}>
          {bots.map((entry) => (
            <MenuRadioItem
              key={entry.bot.id}
              value={entry.bot.id}
              label={entry.bot.name}
              closeOnClick
            >
              <ChooserLine entry={entry} />
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function ChooserLine({ entry }: { entry: BotEntry }) {
  const m = useMessages();
  const { status } = useBotPresence(entry);
  return (
    <span className="flex min-w-0 items-center gap-2.5 py-0.5">
      <BotAvatar avatar={entry.bot.avatar} size="sm" status={status} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm">{entry.bot.name}</span>
        <span className="truncate text-xs text-muted-foreground">
          {status === "available" ? entry.bot.title : m(BOT_STATUS_LABELS[status])}
        </span>
      </span>
    </span>
  );
}
