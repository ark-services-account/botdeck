import { type Bot, type BotId, botsAbove } from "@t3tools/contracts";

type Placed = {
  readonly environmentId: string;
  readonly bot: Pick<Bot, "id" | "reportsTo" | "group">;
};

export interface OrgNode<E> {
  readonly entry: E;
  readonly reports: ReadonlyArray<OrgNode<E>>;
}

export const inBotPicker = ({ bot }: { bot: Pick<Bot, "reportsTo" | "showInPicker"> }) =>
  bot.showInPicker ?? bot.reportsTo === null;

export interface OrgGroup<E> {
  /** Null for the bots in no group, which come first. */
  readonly name: string | null;
  readonly nodes: ReadonlyArray<OrgNode<E>>;
}

/** One computer's bots as the org chart has them, the top ones under their group's name. */
export function orgChart<E extends Placed>(entries: ReadonlyArray<E>): ReadonlyArray<OrgGroup<E>> {
  const known = new Set(entries.map(({ bot }) => bot.id));
  const under = (id: BotId): ReadonlyArray<OrgNode<E>> =>
    entries
      .filter(({ bot }) => bot.reportsTo === id)
      .map((entry) => ({ entry, reports: under(entry.bot.id) }));
  const top = entries
    .filter(({ bot }) => bot.reportsTo === null || !known.has(bot.reportsTo))
    .map((entry) => ({ entry, reports: under(entry.bot.id) }));
  const names = [
    ...(top.some(({ entry }) => entry.bot.group === null) ? [null] : []),
    ...groupNames(top.map(({ entry }) => entry)),
  ];
  return names.map((name) => ({
    name,
    nodes: top.filter(({ entry }) => entry.bot.group === name),
  }));
}

export const groupNames = (entries: ReadonlyArray<Placed>): ReadonlyArray<string> =>
  [...new Set(entries.flatMap(({ bot }) => bot.group ?? []))].sort((left, right) =>
    left.localeCompare(right),
  );

/** Every bot below this one, however far down. */
export function botsBelow<E extends Placed>(
  entries: ReadonlyArray<E>,
  { environmentId, bot }: Placed,
): ReadonlyArray<E> {
  const team = entries.filter((entry) => entry.environmentId === environmentId);
  const bots = team.map((entry) => entry.bot);
  return team.filter((entry) => botsAbove(bots, entry.bot.id).includes(bot.id));
}

/** The bots this one can report to: any on its computer that is not itself or below it. */
export function possibleManagers<E extends Placed>(
  entries: ReadonlyArray<E>,
  entry: Placed,
): ReadonlyArray<E> {
  const below = new Set(botsBelow(entries, entry).map(({ bot }) => bot.id));
  return entries.filter(
    ({ environmentId, bot }) =>
      environmentId === entry.environmentId && bot.id !== entry.bot.id && !below.has(bot.id),
  );
}
