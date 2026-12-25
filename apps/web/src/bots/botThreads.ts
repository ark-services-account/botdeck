import type { ScopedThreadRef } from "@t3tools/contracts";

type BotThreadLookup = (botId: string) => ScopedThreadRef | null;

let lookup: BotThreadLookup = () => null;

/** Set once by `state.ts`. A leaf module, so route code can resolve a bot without importing state. */
export function setBotThreadLookup(next: BotThreadLookup) {
  lookup = next;
}

/** The home thread behind `/bots/$botId`, or null until its environment has listed the bot. */
export function botHomeThreadRef(botId: string): ScopedThreadRef | null {
  return lookup(botId);
}
