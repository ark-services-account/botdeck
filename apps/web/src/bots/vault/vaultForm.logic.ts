import type { VaultItem } from "@t3tools/contracts";

export const splitSites = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((site) => site.trim())
    .filter((site) => site !== "");

/** `04/28`, `4/2028` or `0428` as a month and a full year, or null. */
export function parseExpiry(text: string): { month: number; year: number } | null {
  const match = /^\s*(\d{1,2})\s*[/ -]?\s*((?:20)?\d{2})\s*$/.exec(text);
  if (match === null) return null;
  const month = Number(match[1]);
  const year = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { month, year: year < 100 ? 2000 + year : year };
}

export const formatExpiry = ({ month, year }: { month: number; year: number }) =>
  `${String(month).padStart(2, "0")}/${String(year).slice(-2)}`;

/** A card is good until the end of its month. */
export const isExpired = (item: VaultItem, now: Date) =>
  item.kind === "card" &&
  (item.expiryYear < now.getFullYear() ||
    (item.expiryYear === now.getFullYear() && item.expiryMonth < now.getMonth() + 1));

const MAIL_SERVERS: Readonly<Record<string, string>> = {
  "gmail.com": "imap.gmail.com",
  "googlemail.com": "imap.gmail.com",
  "icloud.com": "imap.mail.me.com",
  "me.com": "imap.mail.me.com",
  "yahoo.com": "imap.mail.yahoo.com",
  "yahoo.co.uk": "imap.mail.yahoo.com",
  "fastmail.com": "imap.fastmail.com",
};
export const mailServerFor = (address: string) =>
  MAIL_SERVERS[address.split("@")[1]?.trim().toLowerCase() ?? ""] ?? "";
