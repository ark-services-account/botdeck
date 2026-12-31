/** The app's name, or the first of "Outlook 2", "Outlook 3" that is free. */
export function freeName(app: string, taken: ReadonlyArray<string>): string {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  for (let count = 1; ; count += 1) {
    const name = count === 1 ? app : `${app} ${count}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}
