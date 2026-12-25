import { useAtomValue } from "@effect/atom-react";
import type { BotRoomId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";

// The server does not say which room a work thread belongs to, so remember where it was opened from.
const roomByThreadAtom = Atom.make<ReadonlyMap<string, BotRoomId>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-bots:room-by-thread"),
);

export function rememberRoomThread(threadId: ThreadId, roomId: BotRoomId) {
  appAtomRegistry.update(roomByThreadAtom, (rooms) => new Map(rooms).set(threadId, roomId));
}

export const useRoomOfThread = (threadId: ThreadId): BotRoomId | null =>
  useAtomValue(roomByThreadAtom, (rooms) => rooms.get(threadId) ?? null);
