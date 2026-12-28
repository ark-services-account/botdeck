import { useAtomValue } from "@effect/atom-react";
import type { Bot, BotRoomId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { ArrowUpIcon, UsersIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { BotAvatar } from "./BotAvatar";
import { EVERYONE, mentionAtCaret } from "./bots.logic";
import { messageDraftAtom } from "./messageDraft";

const draftAtom = Atom.family((roomId: BotRoomId) => messageDraftAtom(`room-draft:${roomId}`));

export function RoomComposer({
  roomId,
  members,
  disabledReason,
  onSend,
}: {
  roomId: BotRoomId;
  members: ReadonlyArray<Bot>;
  disabledReason: string | null;
  onSend: (text: string) => void;
}) {
  const gt = useGT();
  const text = useAtomValue(draftAtom(roomId));
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [highlight, setHighlight] = useState(0);
  // Escape closes the list for the mention at this position only.
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const setText = (next: string) => appAtomRegistry.set(draftAtom(roomId), next);

  const mention = mentionAtCaret(
    text,
    caret,
    [...members, EVERYONE].map(({ name }) => name),
  );
  const matches =
    mention === null || mention.start === dismissedAt
      ? []
      : [...members, ...(members.length > 1 ? [EVERYONE] : [])].filter(({ name }) =>
          name.toLowerCase().startsWith(mention.query),
        );
  // A finished name with nothing longer to offer needs no list.
  const suggestions =
    matches.length === 1 && matches[0]!.name.toLowerCase() === mention?.query ? [] : matches;
  const active = Math.min(highlight, suggestions.length - 1);
  const canSend = disabledReason === null && text.trim() !== "";

  const complete = (bot: Pick<Bot, "name">) => {
    if (mention === null) return;
    const inserted = `@${bot.name} `;
    const next = text.slice(0, mention.start) + inserted + text.slice(caret);
    const nextCaret = mention.start + inserted.length;
    setText(next);
    setCaret(nextCaret);
    setHighlight(0);
    const input = inputRef.current;
    input?.focus();
    // After React writes the new value, which would otherwise put the caret at the end.
    requestAnimationFrame(() => input?.setSelectionRange(nextCaret, nextCaret));
  };
  const send = () => {
    if (!canSend) return;
    onSend(text.trim());
    setText("");
    setCaret(0);
    setDismissedAt(null);
  };

  return (
    <div className="relative">
      {suggestions.length > 0 ? (
        <ul
          id="room-mentions"
          role="listbox"
          aria-label={gt`Bots in this room`}
          className="absolute bottom-full left-0 z-10 mb-2 flex max-h-60 w-64 max-w-full flex-col overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg/5"
        >
          {suggestions.map((bot, index) => (
            <li
              key={bot.id}
              id={`room-mention-${index}`}
              role="option"
              aria-selected={index === active}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5",
                index === active && "bg-accent",
              )}
              onMouseMove={() => setHighlight(index)}
              // Keeps focus, and so the caret, in the text box.
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => complete(bot)}
            >
              {"avatar" in bot ? (
                <BotAvatar avatar={bot.avatar} size="sm" />
              ) : (
                <UsersIcon aria-hidden className="mx-1 size-5 text-muted-foreground" />
              )}
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm">{bot.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {"title" in bot ? bot.title : <T>All the bots here answer</T>}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-end gap-2 rounded-3xl border border-input bg-card p-2.5 shadow-composer focus-within:border-ring dark:shadow-none">
        <textarea
          ref={inputRef}
          role="combobox"
          aria-label={gt`Message`}
          aria-autocomplete="list"
          aria-expanded={suggestions.length > 0}
          aria-controls="room-mentions"
          aria-activedescendant={suggestions.length > 0 ? `room-mention-${active}` : undefined}
          rows={1}
          value={text}
          disabled={disabledReason !== null}
          placeholder={disabledReason ?? gt`Message the room. @ names a bot`}
          className="field-sizing-content max-h-48 min-h-8 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-1 text-base outline-none placeholder:text-placeholder disabled:cursor-not-allowed sm:text-sm sm:leading-6"
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart);
            setHighlight(0);
          }}
          onSelect={(event) => {
            const { selectionStart } = event.currentTarget;
            setCaret(selectionStart);
            if (mention === null) setDismissedAt(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (suggestions.length > 0) {
              const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
              if (step !== 0) {
                event.preventDefault();
                setHighlight((active + step + suggestions.length) % suggestions.length);
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                complete(suggestions[active]!);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setDismissedAt(mention?.start ?? null);
                return;
              }
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
        />
        <Button size="icon-sm-pill" aria-label={gt`Send`} disabled={!canSend} onClick={send}>
          <ArrowUpIcon />
        </Button>
      </div>
    </div>
  );
}
