import { getDomain, parse } from "tldts";

const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\])$/;

/**
 * The host a saved site stands for, from an address or a bare host, or null when it is not one. A
 * public suffix such as `co.uk` or `github.io` is refused, as everyone's sites are below it.
 */
export function vaultSite(text: string): string | null {
  const trimmed = text.trim();
  const address = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!URL.canParse(address)) return null;
  const { protocol, hostname, username, password } = new URL(address);
  if ((protocol !== "https:" && protocol !== "http:") || username !== "" || password !== "")
    return null;
  const host = hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "");
  if (LOOPBACK.test(host)) return host;
  const { domain, isIp } = parse(host, { allowPrivateDomains: true });
  return isIp === true || domain !== null ? host : null;
}

/** The host of a page a secret may be typed into: https, or this computer itself. */
export function secureHost(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const { protocol, hostname } = new URL(url);
  if (protocol === "https:") return hostname.replace(/\.$/, "");
  return protocol === "http:" && LOOPBACK.test(hostname) ? hostname : null;
}

export const isUnder = (host: string, sites: ReadonlyArray<string>) =>
  sites.some((site) => host === site || host.endsWith(`.${site}`));

/** What the pages of one site share, so script on one may reach another. */
export function siteOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const { protocol, hostname } = new URL(url);
  if (protocol !== "https:" && protocol !== "http:") return null;
  return getDomain(hostname, { allowPrivateDomains: true }) ?? hostname;
}
