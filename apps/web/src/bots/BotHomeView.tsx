import type { BotAvatar as BotAvatarValue } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { BotAvatar } from "./BotAvatar";
import { type BotStatus, dayPart } from "./bots.logic";
import { BOT_TEMPLATES, type BotTemplate } from "./botTemplates";

/** Two to a row on a phone and five beside a desk, with a short last row kept in the middle. */
export const homeCardClass = "w-[calc((100%-0.625rem)/2)] sm:w-[calc((100%-2.5rem)/5)]";

const rowClass =
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-safe:transition-colors";

export const homeCardLinkClass = cn(
  rowClass,
  "flex h-full flex-col items-center gap-2.5 rounded-2xl border border-border bg-card px-3 py-4 text-center hover:bg-accent/60",
);
export const homeRecentClass = cn(
  rowClass,
  "flex min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 hover:bg-accent/60",
);

export function HomeGreeting() {
  const [part] = useState(() => dayPart(new Date().getHours()));
  return (
    <div className="flex flex-col items-center gap-4">
      <img src="/icon.svg" width="48" height="48" alt="BotDeck" />
      <h1 className="font-reading text-center text-3xl leading-tight tracking-tight text-balance sm:text-4xl">
        {part === "morning" ? (
          <T>Good morning</T>
        ) : part === "afternoon" ? (
          <T>Good afternoon</T>
        ) : (
          <T>Good evening</T>
        )}
      </h1>
    </div>
  );
}

export function HomeTabs({
  direct,
  onChange,
}: {
  direct: boolean;
  onChange: (direct: boolean) => void;
}) {
  return (
    <div className="mx-auto flex rounded-full bg-muted p-1">
      {[false, true].map((value) => (
        <button
          key={String(value)}
          type="button"
          aria-pressed={direct === value}
          onClick={() => onChange(value)}
          className="cursor-pointer rounded-full px-4 py-1.5 text-sm text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm"
        >
          {value ? <T>Message a bot</T> : <T>General chat</T>}
        </button>
      ))}
    </div>
  );
}

export function HomeNewBotCard({ onClick }: { onClick: () => void }) {
  return (
    <li className={homeCardClass}>
      <button
        type="button"
        onClick={onClick}
        className={cn(
          rowClass,
          "flex h-full w-full cursor-pointer flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-input px-3 py-4 text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground",
        )}
      >
        <span className="flex size-12 items-center justify-center rounded-full bg-accent">
          <PlusIcon aria-hidden className="size-5" />
        </span>
        <T>New bot</T>
      </button>
    </li>
  );
}

export function HomeCard({
  avatar,
  name,
  title,
  status,
  unread = false,
  dimmed = false,
  children,
}: {
  avatar: BotAvatarValue;
  name: string;
  title: string;
  status?: BotStatus;
  unread?: boolean;
  dimmed?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      <BotAvatar avatar={avatar} size="lg" status={status} dimmed={dimmed} />
      <span className="flex w-full min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 items-center justify-center gap-1.5">
          <span className="truncate text-sm font-medium">{name}</span>
          {unread ? (
            <span className="size-2 shrink-0 rounded-full bg-primary">
              <span className="sr-only">
                <T>New message</T>
              </span>
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "line-clamp-2 text-xs text-balance",
            status === "needs-you"
              ? "font-medium text-warning-foreground"
              : "text-muted-foreground",
          )}
        >
          {title}
        </span>
        {children}
      </span>
    </>
  );
}

export function HomeTemplates({ onPick }: { onPick: (template: BotTemplate) => void }) {
  const m = useMessages();
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="px-3 text-xs font-medium text-muted-foreground">
        <T>Bot templates</T>
      </h2>
      <ul className="flex flex-wrap gap-2 px-1">
        {BOT_TEMPLATES.map((template) => (
          <li key={template.id}>
            <button
              type="button"
              onClick={() => onPick(template)}
              className={cn(
                rowClass,
                "flex min-h-9 cursor-pointer items-center gap-2 rounded-full border border-border px-3 text-sm text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              <span aria-hidden>{template.avatar.emoji}</span>
              {m(template.title)}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export const HOME_COMPOSER_ID = "home-composer";

/** Focuses on arrival, but not where that would throw an on-screen keyboard over the page. */
const focusWithKeyboard = (element: HTMLTextAreaElement | null) => {
  if (element && window.matchMedia("(pointer: fine)").matches) {
    element.focus({ preventScroll: true });
  }
};

export function HomeComposerBox({
  name,
  value,
  onChange,
  onSend,
  controls,
  disabledReason,
  sending,
  error,
}: {
  name: string;
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  controls: ReactNode;
  disabledReason: string | null;
  sending: boolean;
  error: string | null;
}) {
  const gt = useGT();
  const canSend = disabledReason === null && !sending && value.trim() !== "";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 rounded-3xl border border-input bg-card p-2.5 shadow-composer focus-within:border-ring dark:shadow-none">
        <textarea
          id={HOME_COMPOSER_ID}
          ref={focusWithKeyboard}
          aria-label={gt`Message ${{ name }}`}
          aria-describedby={error === null ? undefined : "home-composer-error"}
          rows={2}
          value={value}
          readOnly={sending}
          disabled={disabledReason !== null}
          placeholder={disabledReason ?? gt`Message ${{ name }}`}
          className="field-sizing-content max-h-72 min-h-16 w-full resize-none bg-transparent px-2.5 pt-1.5 text-base leading-6 outline-none placeholder:text-placeholder disabled:cursor-not-allowed"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (canSend) onSend();
          }}
        />
        <div className="flex items-center justify-between gap-2">
          {controls}
          <Button size="icon-sm-pill" aria-label={gt`Send`} disabled={!canSend} onClick={onSend}>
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
