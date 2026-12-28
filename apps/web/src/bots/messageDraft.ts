import { Atom } from "effect/reactivity";

function savedDraft(key: string): string {
  try {
    return window.sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

/**
 * A half-written message. Kept while the person looks elsewhere in the app, and by the tab itself,
 * so updating to a new version does not lose it.
 */
export function messageDraftAtom(name: string) {
  const key = `botdeck:draft:${name}`;
  const text = Atom.make(savedDraft(key)).pipe(Atom.keepAlive);
  return Atom.writable(
    (get) => get(text),
    (context, next: string) => {
      context.set(text, next);
      try {
        if (next) window.sessionStorage.setItem(key, next);
        else window.sessionStorage.removeItem(key);
      } catch {
        // Storage is full or blocked, so the draft lasts as long as the page.
      }
    },
  ).pipe(Atom.keepAlive, Atom.withLabel(`web-bots:${name}`));
}
