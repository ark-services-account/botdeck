import {
  VAULT_PASSWORD_MAX,
  VAULT_USERNAME_MAX,
  type VaultImportInput,
  type VaultItem,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";

export type ImportedLogin = VaultImportInput["logins"][number] & {
  readonly key: number;
  readonly host: string;
  /** An earlier row has the same website and username with another password. */
  readonly repeated: boolean;
};

/** Rows of a comma-separated file. A quoted value may hold commas, line breaks and doubled quotes. */
export function parseCsv(text: string): ReadonlyArray<ReadonlyArray<string>> {
  const rows: Array<Array<string>> = [];
  let row: Array<string> = [];
  let value = "";
  let quoted = false;
  const endRow = () => {
    row.push(value);
    if (row.length > 1 || value !== "") rows.push(row);
    row = [];
    value = "";
  };
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quoted) {
      if (character !== '"') value += character;
      else if (source[index + 1] === '"') {
        value += '"';
        index += 1;
      } else quoted = false;
    } else if (character === '"' && value === "") quoted = true;
    else if (character === ",") {
      row.push(value);
      value = "";
    } else if (character === "\n") endRow();
    else value += character;
  }
  endRow();
  return rows;
}

// Chrome, Edge, Safari and 1Password, then Bitwarden and Firefox.
const COLUMNS = {
  name: ["name", "title"],
  url: ["url", "website", "login_uri"],
  username: ["username", "login_username"],
  password: ["password", "login_password"],
} as const;

const originOf = (url: string) => {
  const address = /^[a-z][a-z\d+.-]*:/i.test(url) ? url : `https://${url}`;
  if (!URL.canParse(address)) return null;
  const { protocol, origin, hostname } = new URL(address);
  return protocol === "https:" || protocol === "http:"
    ? { origin, host: hostname.toLowerCase().replace(/^www\./, "") }
    : null;
};

/** The logins in a password manager's export, or null when it is not one. */
export function readLoginCsv(
  text: string,
): { readonly logins: ReadonlyArray<ImportedLogin>; readonly unusable: number } | null {
  const [header = [], ...rows] = parseCsv(text);
  const titles = header.map((title) => title.trim().toLowerCase());
  const columnOf = (names: ReadonlyArray<string>) =>
    titles.findIndex((title) => names.includes(title));
  const [name, url, username, password] = [
    columnOf(COLUMNS.name),
    columnOf(COLUMNS.url),
    columnOf(COLUMNS.username),
    columnOf(COLUMNS.password),
  ];
  if (url < 0 || username < 0 || password < 0) return null;
  const logins: Array<ImportedLogin> = [];
  const passwords = new Map<string, Array<string>>();
  let unusable = 0;
  for (const [key, row] of rows.entries()) {
    const site = originOf((row[url] ?? "").trim());
    const user = (row[username] ?? "").trim();
    const secret = row[password] ?? "";
    if (
      site === null ||
      site.origin.length > 300 ||
      secret === "" ||
      secret.length > VAULT_PASSWORD_MAX ||
      user.length > VAULT_USERNAME_MAX
    ) {
      unusable += 1;
      continue;
    }
    const login = loginKey(site.host, user);
    const seen = passwords.get(login) ?? [];
    if (seen.includes(secret)) continue;
    passwords.set(login, [...seen, secret]);
    logins.push({
      key,
      name: ((row[name] ?? "").trim() || site.host).slice(0, 80).trim(),
      site: site.origin,
      host: site.host,
      username: user,
      password: Redacted.make(secret),
      repeated: seen.length > 0,
    });
  }
  return { logins, unusable };
}

const loginKey = (host: string, username: string) => `${host}\n${username.toLowerCase()}`;

/** Tells whether the vault has a login for the same website and username. */
export function savedLogins(items: ReadonlyArray<VaultItem>) {
  const keys = new Set(
    items.flatMap((item) =>
      item.kind === "login" ? item.sites.map((site) => loginKey(site, item.username)) : [],
    ),
  );
  return ({ host, username }: ImportedLogin) => keys.has(loginKey(host, username));
}
