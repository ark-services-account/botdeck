import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import { useLocalStorage } from "../hooks/useLocalStorage";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { RELEASE_FILE, RELEASES, type Release } from "./releases";

export const CURRENT_VERSION = RELEASES[0].version;

const Feed = Schema.Struct({
  build: Schema.String,
  releases: Schema.Array(
    Schema.Struct({
      version: Schema.String,
      date: Schema.String,
      changes: Schema.Array(Schema.String),
    }),
  ),
});
const decodeFeed = Schema.decodeUnknownOption(Feed);

export interface AvailableUpdate {
  readonly build: string;
  /** Empty when the build changed without a new version. */
  readonly releases: ReadonlyArray<Release>;
}

export const releasesAfter = (version: string, releases: ReadonlyArray<Release>) =>
  releases.filter((release) => Number(release.version) > Number(version));

const updateAtom = Atom.make<AvailableUpdate | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("botdeck:available-update"),
);
export const useAvailableUpdate = () => useAtomValue(updateAtom);

const hiddenBuildAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("botdeck:hidden-update"),
);
export const useHiddenBuild = () => useAtomValue(hiddenBuildAtom);
export const hideUpdate = (build: string) => appAtomRegistry.set(hiddenBuildAtom, build);

const openAtom = Atom.make(false).pipe(Atom.keepAlive, Atom.withLabel("botdeck:whats-new-open"));
export const useWhatsNewOpen = () => useAtomValue(openAtom);
export const setWhatsNewOpen = (open: boolean) => appAtomRegistry.set(openAtom, open);

/** The script this page was started with, or null on a dev server, which publishes no build. */
function ownBuild(): string | null {
  const src = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
  const path = src === undefined ? "" : new URL(src).pathname.slice(1);
  return path.startsWith("assets/") ? path : null;
}

/** Any failure means "not known yet": the server may be restarting, or older than this file. */
export async function checkForUpdate(): Promise<void> {
  const own = ownBuild();
  if (own === null) return;
  try {
    const response = await fetch(`/${RELEASE_FILE}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return;
    const feed = Option.getOrNull(decodeFeed(await response.json()));
    if (feed === null) return;
    const known = appAtomRegistry.get(updateAtom);
    if (feed.build === own) {
      if (known !== null) appAtomRegistry.set(updateAtom, null);
    } else if (feed.build !== known?.build) {
      appAtomRegistry.set(updateAtom, {
        build: feed.build,
        releases: releasesAfter(CURRENT_VERSION, feed.releases),
      });
    }
  } catch {
    // The next check tries again.
  }
}

/** Loads the new version, unless that could lose something half done. */
export function reloadIfUnused(): void {
  if (appAtomRegistry.get(updateAtom) === null) return;
  const open = document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]');
  const typed = Array.from(
    document.querySelectorAll<HTMLElement>("textarea, input, [contenteditable='true']"),
  ).some((field) =>
    field instanceof HTMLInputElement
      ? !["checkbox", "radio", "button", "range", "hidden"].includes(field.type) &&
        field.value !== ""
      : field instanceof HTMLTextAreaElement
        ? field.value !== ""
        : field.textContent.trim() !== "",
  );
  if (open === null && !typed) window.location.reload();
}

const Preference = Schema.Struct({
  /** Null until the person has answered. */
  show: Schema.NullOr(Schema.Boolean),
  /** The newest version whose notes were on screen on this device. */
  seen: Schema.NullOr(Schema.String),
});
const NO_PREFERENCE: typeof Preference.Type = { show: null, seen: null };

export const useWhatsNewPreference = () =>
  useLocalStorage("botdeck:whats-new:v1", NO_PREFERENCE, Preference);
