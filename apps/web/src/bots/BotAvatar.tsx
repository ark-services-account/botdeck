import type { Bot, BotAvatar as BotAvatarValue } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { cn } from "../lib/utils";
import type { BotStatus } from "./bots.logic";

/** Indexed by `BotAvatar.color`; the contract allows 0 to 11. */
const PALETTE = [
  "from-amber-200 to-orange-300 dark:from-amber-500/70 dark:to-orange-700/70",
  "from-orange-200 to-rose-300 dark:from-orange-500/70 dark:to-rose-700/70",
  "from-rose-200 to-pink-300 dark:from-rose-500/70 dark:to-pink-700/70",
  "from-pink-200 to-fuchsia-300 dark:from-pink-500/70 dark:to-fuchsia-700/70",
  "from-fuchsia-200 to-violet-300 dark:from-fuchsia-500/70 dark:to-violet-700/70",
  "from-violet-200 to-indigo-300 dark:from-violet-500/70 dark:to-indigo-700/70",
  "from-indigo-200 to-sky-300 dark:from-indigo-500/70 dark:to-sky-700/70",
  "from-sky-200 to-cyan-300 dark:from-sky-500/70 dark:to-cyan-700/70",
  "from-cyan-200 to-teal-300 dark:from-cyan-500/70 dark:to-teal-700/70",
  "from-teal-200 to-emerald-300 dark:from-teal-500/70 dark:to-emerald-700/70",
  "from-lime-200 to-green-300 dark:from-lime-500/70 dark:to-green-700/70",
  "from-stone-200 to-stone-400 dark:from-stone-500/70 dark:to-stone-700/70",
] as const;

const SIZES = {
  xs: "size-5 text-[0.625rem]",
  sm: "size-7 text-sm",
  md: "size-9 text-lg",
  lg: "size-12 text-2xl",
  xl: "size-16 text-3xl",
} as const;

const STATUS_DOTS: Record<BotStatus, string> = {
  "needs-you": "bg-warning",
  working: "bg-info",
  stuck: "bg-destructive",
  paused: "bg-muted-foreground",
  offline: "bg-muted-foreground/50",
  available: "bg-success",
};

export type BotAvatarSize = keyof typeof SIZES;

/** Decorative: the bot's name is always next to it, and `status` is spelt out beside or in a label. */
export function BotAvatar({
  avatar,
  size = "md",
  status,
  dimmed = false,
}: {
  avatar: BotAvatarValue;
  size?: BotAvatarSize;
  status?: BotStatus | undefined;
  dimmed?: boolean;
}) {
  return (
    <span aria-hidden className={cn("relative inline-flex shrink-0", dimmed && "opacity-60")}>
      <span
        className={cn(
          "flex items-center justify-center rounded-full bg-linear-135 leading-none select-none",
          SIZES[size],
          PALETTE[avatar.color] ?? PALETTE[0],
        )}
      >
        {avatar.emoji}
      </span>
      {status ? (
        <span
          className={cn(
            "absolute rounded-full border-2 border-background",
            size === "lg" || size === "xl"
              ? "end-0 bottom-0 size-3"
              : "-end-px -bottom-px size-2.5",
            STATUS_DOTS[status],
          )}
        />
      ) : null}
    </span>
  );
}

export function BotAvatarStack({
  bots,
  size = "sm",
}: {
  bots: ReadonlyArray<Pick<Bot, "id" | "avatar">>;
  size?: BotAvatarSize;
}) {
  return (
    <span aria-hidden className="flex shrink-0 -space-x-2">
      {bots.slice(0, 3).map((bot) => (
        <span key={bot.id} className="flex rounded-full ring-2 ring-background">
          <BotAvatar avatar={bot.avatar} size={size} />
        </span>
      ))}
    </span>
  );
}

const EMOJI = [
  "🦊",
  "🐙",
  "🦉",
  "🐝",
  "🐳",
  "🦜",
  "🐢",
  "🦔",
  "🐧",
  "🦋",
  "🧭",
  "🔎",
  "📬",
  "✍️",
  "📣",
  "📊",
  "🛠️",
  "🗂️",
  "🎨",
  "🎧",
  "🌱",
  "⚡",
  "🔥",
  "🌙",
  "☕",
  "🍋",
  "🚀",
  "🪴",
  "🧩",
  "💼",
] as const;

/** A picture none of the bots has yet, so a list of new ones can be told apart. */
export function nextAvatar(bots: ReadonlyArray<Pick<Bot, "avatar">>): BotAvatarValue {
  const taken = new Set(bots.map(({ avatar }) => avatar.emoji));
  return {
    emoji: EMOJI.find((emoji) => !taken.has(emoji)) ?? EMOJI[bots.length % EMOJI.length]!,
    color: bots.length % PALETTE.length,
  };
}

export function BotAvatarPicker({
  value,
  onChange,
}: {
  value: BotAvatarValue;
  onChange: (value: BotAvatarValue) => void;
}) {
  const gt = useGT();
  const cell =
    "flex cursor-pointer items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label={gt`Picture`} className="grid grid-cols-6 gap-1 sm:grid-cols-10">
        {EMOJI.map((emoji) => (
          <button
            key={emoji}
            type="button"
            aria-label={emoji}
            aria-pressed={value.emoji === emoji}
            className={cn(
              cell,
              "h-9 text-lg hover:bg-accent",
              value.emoji === emoji && "bg-accent",
            )}
            onClick={() => onChange({ ...value, emoji })}
          >
            {emoji}
          </button>
        ))}
      </div>
      <div role="group" aria-label={gt`Colour`} className="grid grid-cols-6 gap-1 sm:grid-cols-12">
        {PALETTE.map((classes, color) => (
          <button
            key={classes}
            type="button"
            aria-label={gt`Colour ${{ number: color + 1 }}`}
            aria-pressed={value.color === color}
            className={cn(cell, "h-9")}
            onClick={() => onChange({ ...value, color })}
          >
            <span
              className={cn(
                "size-6 rounded-full bg-linear-135",
                classes,
                value.color === color && "ring-2 ring-foreground ring-offset-2 ring-offset-popover",
              )}
            />
          </button>
        ))}
      </div>
    </div>
  );
}
