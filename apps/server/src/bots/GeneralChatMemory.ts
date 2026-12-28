import {
  type BotMemory,
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { ProjectionStoreV2Error } from "../orchestration-v2/ProjectionStore.ts";
import * as BotStore from "./BotStore.ts";

type ChatThread = Pick<
  OrchestrationV2AppThread,
  "id" | "projectId" | "lineage" | "guestShare" | "delegatedFrom" | "worktreePath"
>;

const terms = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu));

function snapshot(memories: ReadonlyArray<BotMemory>, message: string) {
  // Adapters wrap external context in tags. A note must not be able to close its own tag.
  const entries = memories.map(({ source, author, text, updatedAt }) => ({
    quoted: JSON.stringify({ source, bot: author?.name, text })
      .replaceAll("<", "\\u003c")
      .replaceAll(/[\u0085\u2028\u2029]/gu, " "),
    text,
    updatedAt,
  }));
  // Keep a stable snapshot for provider caching. Only rank facts when they cannot all fit.
  const limit = 16_000;
  const render = (facts: string[]) =>
    '{"omitted":' + (entries.length - facts.length) + ',"sharedFacts":[' + facts.join(",") + "]}";
  const full = render(entries.map((entry) => entry.quoted));
  if (full.length <= limit) return full;
  const query = terms(message);
  const ranked = entries
    .map((entry) => ({
      ...entry,
      matches: Array.from(terms(entry.text)).filter((word) => query.has(word)).length,
    }))
    .sort((a, b) => b.matches - a.matches || b.updatedAt.localeCompare(a.updatedAt));
  const facts: string[] = [];
  let remaining = limit - render([]).length;
  for (const { quoted } of ranked) {
    if (quoted.length + 1 > remaining) continue;
    facts.push(quoted);
    remaining -= quoted.length + 1;
  }
  return render(facts);
}

export const make = Effect.gen(function* () {
  const store = yield* Effect.serviceOption(BotStore.BotStore);
  return Effect.fn("GeneralChatMemory.forProvider")(
    function* (
      id: ThreadId,
      readThread: Effect.Effect<ChatThread, ProjectionStoreV2Error>,
      message: string,
    ) {
      if (!id.startsWith("chat-") || Option.isNone(store)) return [];
      const thread = yield* readThread;
      if (
        thread.id !== id ||
        thread.guestShare != null ||
        thread.delegatedFrom !== undefined ||
        thread.worktreePath !== null ||
        thread.lineage.parentThreadId !== null ||
        !isListedThreadLineage(thread.lineage) ||
        thread.projectId !== (yield* store.value.computerProjectId())
      )
        return [];
      const memories = yield* store.value.listMemories(null);
      // An empty snapshot withdraws the last fact in an already running chat.
      return [{ key: "shared_brain", text: snapshot(memories, message) }];
    },
    Effect.catch(() =>
      Effect.logWarning("Could not read the shared brain for general chat.").pipe(Effect.as([])),
    ),
  );
});
