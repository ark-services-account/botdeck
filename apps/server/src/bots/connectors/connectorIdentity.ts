/** Where an app says who is signed in, so two accounts of it can be told apart. */
const GRAPH = { url: "https://graph.microsoft.com/v1.0/me", fields: ["mail", "userPrincipalName"] };
const SOURCES: ReadonlyMap<
  string,
  { readonly url: string; readonly fields: ReadonlyArray<string> }
> = new Map([
  ["microsoft_365", GRAPH],
  ["outlook", GRAPH],
  ["one_drive", GRAPH],
  ["share_point", GRAPH],
  ["excel", GRAPH],
  ["microsoft_teams", GRAPH],
  [
    "gmail",
    {
      url: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
      fields: ["emailAddress"],
    },
  ],
  [
    "googlecalendar",
    { url: "https://www.googleapis.com/calendar/v3/calendars/primary", fields: ["id"] },
  ],
  ["github", { url: "https://api.github.com/user", fields: ["login"] }],
]);

export const identityUrl = (app: string): string | null => SOURCES.get(app)?.url ?? null;

export function identityIn(app: string, answer: unknown): string | null {
  if (typeof answer !== "object" || answer === null) return null;
  for (const field of SOURCES.get(app)?.fields ?? []) {
    const value = (answer as Record<string, unknown>)[field];
    if (typeof value === "string" && value !== "") return value.slice(0, 200);
  }
  return null;
}
