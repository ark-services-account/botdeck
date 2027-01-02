import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as HostUpdates from "./HostUpdates.ts";

const REVISION = "0123456789ab";

const layerDependencies = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "host-updates-test-" }),
  OrchestrationEventStore.layer,
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory), Layer.provideMerge(NodeServices.layer));

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const folder = path.join(stateDir, "host-update");
  yield* fs.makeDirectory(folder, { recursive: true });
  const offer = (status: string) =>
    Effect.gen(function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* fs.writeFileString(
        path.join(folder, "host.json"),
        JSON.stringify({
          status,
          revision: REVISION,
          version: "1.11",
          problem: "",
          since: now,
          checkedAt: now,
        }),
      );
    });
  /** What the script on the host would read. */
  const answer = Effect.gen(function* () {
    const file = path.join(folder, "server.json");
    if (!(yield* fs.exists(file))) return null;
    return (JSON.parse(yield* fs.readFileString(file)) as { readonly go: string | null }).go;
  });
  return { offer, answer };
});

it.layer(layerDependencies)("HostUpdates", (it) => {
  it.effect("lets an update in only once it is quiet, unless the person asks for it", () =>
    Effect.gen(function* () {
      const { offer, answer } = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      const updates = yield* HostUpdates.make;
      yield* offer("ready");

      yield* updates.set({ automatic: true });
      assert.strictEqual(yield* answer, null, "the server has only just started");

      yield* TestClock.adjust("6 minutes");
      yield* updates.set({ automatic: true });
      assert.strictEqual(yield* answer, REVISION);

      const due = DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: 1 }));
      yield* sql`
        INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json, project_id,
          workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode, created_by,
          creation_source, created_at, updated_at, next_run_at, last_run_status, run_count)
        VALUES ('t', 't', 'p', 1, '{}', 'p', '{}', '{}', 'r', 'i', 'u', 's', ${due}, ${due}, ${due},
          'never', 0)
      `;
      yield* updates.set({ automatic: true });
      assert.strictEqual(yield* answer, null, "a routine is about to run");

      yield* updates.set({ automatic: false });
      yield* updates.set({ installNow: true });
      assert.strictEqual(yield* answer, REVISION);

      // A failed version stays out until the person asks again, which is the script's to count.
      yield* updates.set({ automatic: false });
      yield* offer("by-hand");
      yield* updates.set({ installNow: true });
      assert.strictEqual(yield* answer, null, "a person has to install this one");
    }).pipe(Effect.scoped),
  );
});
