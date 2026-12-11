import { mkdir, mkdtemp, open, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { openSqliteDatabaseSync } from "@/daemon/persistence/sqliteSync";
import { createMemoryIndexQueueDb, ensureMemoryIndexQueueSchema } from "@/daemon/memory/queue/memoryIndexQueueDb";
import { createLogRetentionOwner, LOG_TOTAL_BUDGET_BYTES, storageLogRoots } from "@/utils/logs/logRetention";
import { resolvePluginStorePaths } from "@/plugins/store/paths";
import {
  cleanupUnreferencedPluginGenerations,
  persistInstallationStateRevision,
  readInstallationStateRevision,
  type PluginInstallationStateRevision,
} from "@/plugins/store/registry/generationStore";
import { createEmptyPluginRegistryCommitRecord } from "@/plugins/store/registry/commitRecord";

function readCount(db: ReturnType<typeof openSqliteDatabaseSync>, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table};`).get() as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

function readTotalChanges(db: ReturnType<typeof openSqliteDatabaseSync>): number {
  const row = db.prepare("SELECT total_changes() AS n;").get() as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

function makeStateRevision(revisionId: string, updatedAtMs: number): PluginInstallationStateRevision {
  return {
    t: "happier_plugin_installations_v1",
    schemaVersion: 1,
    revisionId,
    createdAtMs: updatedAtMs,
    plugins: {},
    rollbackRetention: [],
  };
}

describe("W86-P03-S9: CLI bounded local maintenance", () => {
  it("1. memory_worker_runs stays bounded to the single latest row matching its sole LIMIT 1 reader", async () => {
    const dir = await mkdtemp(join(tmpdir(), "happier-w86-cli-runs-"));
    try {
      const db = openSqliteDatabaseSync(join(dir, "tier1.sqlite"));
      // Explicitly verify orphan cleanup even when SQLite foreign_keys pragma is OFF (default).
      db.exec("PRAGMA foreign_keys = OFF;");
      ensureMemoryIndexQueueSchema(db);
      const queueDb = createMemoryIndexQueueDb(db);

      for (let i = 1; i <= 25; i += 1) {
        queueDb.recordMemoryWorkerRun({
          runId: `run-${String(i).padStart(2, "0")}`,
          startedAtMs: i * 1_000,
          finishedAtMs: i * 1_000 + 250,
          trigger: "tick",
          indexMode: "deep",
          sessionsConsidered: 10,
          sessionsProcessed: 10,
          sessionsIndexed: 2,
          sessionsSkipped: 8,
          sessionsFailed: 0,
          skipReasons: { empty: 3, up_to_date: 4, backing_off: 1 },
        });
      }

      const runRowsAfter25 = readCount(db, "memory_worker_runs");
      const skipRowsAfter25 = readCount(db, "memory_worker_run_skip_reasons");

      // Repeated identical writes on the latest run must still issue 0 SQLite changes (W84 invariant).
      const changesBeforeRepeat = readTotalChanges(db);
      for (let i = 0; i < 10; i += 1) {
        queueDb.recordMemoryWorkerRun({
          runId: "run-25",
          startedAtMs: 25_000,
          finishedAtMs: 25_250,
          trigger: "tick",
          indexMode: "deep",
          sessionsConsidered: 10,
          sessionsProcessed: 10,
          sessionsIndexed: 2,
          sessionsSkipped: 8,
          sessionsFailed: 0,
          skipReasons: { empty: 3, up_to_date: 4, backing_off: 1 },
        });
      }
      const repeatChanges = readTotalChanges(db) - changesBeforeRepeat;

      // Out-of-order older run must not displace the newest run.
      queueDb.recordMemoryWorkerRun({
        runId: "run-older",
        startedAtMs: 500,
        finishedAtMs: 600,
        trigger: "tick",
        indexMode: "deep",
        skipReasons: { empty: 1 },
      });
      const telemetry = queueDb.getMemoryIndexQueueTelemetry();
      const finalRunRows = readCount(db, "memory_worker_runs");
      const finalSkipRows = readCount(db, "memory_worker_run_skip_reasons");

      console.info("W86_S9_MEMORY_WORKER_RUNS", JSON.stringify({
        runRowsAfter25,
        skipRowsAfter25,
        repeatChanges,
        finalRunRows,
        finalSkipRows,
        latestRunId: telemetry.lastRun?.runId,
      }));

      expect(runRowsAfter25).toBe(1);
      expect(skipRowsAfter25).toBe(3);
      expect(repeatChanges).toBe(0);
      expect(finalRunRows).toBe(1);
      expect(finalSkipRows).toBe(3);
      expect(telemetry.lastRun?.runId).toBe("run-25");
      expect(telemetry.lastRun?.skipReasons).toEqual({ empty: 3, up_to_date: 4, backing_off: 1 });

      db.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("2. cleanupUnreferencedPluginGenerations prunes unreferenced plugins/state-revisions/ while honoring commit fence", async () => {
    const dir = await mkdtemp(join(tmpdir(), "happier-w86-cli-staterev-"));
    try {
      const paths = resolvePluginStorePaths({ happyHomeDir: dir });
      await mkdir(paths.stateRevisionsDir, { recursive: true });
      await mkdir(paths.generationsDir, { recursive: true });

      for (let i = 1; i <= 5; i += 1) {
        await persistInstallationStateRevision({
          paths,
          state: makeStateRevision(`state-${i}`, 1_000 + i),
        });
      }

      const currentState = makeStateRevision("state-5", 1_005);
      const baseCommit = createEmptyPluginRegistryCommitRecord({
        transactionId: "tx-5",
        createdAtMs: 1_005,
        creatorPid: process.pid,
        creatorInstanceId: "inst-1",
      });
      const commit = { ...baseCommit, installationState: { revisionId: "state-5" } };

      // Stale commit must NOT prune state revisions.
      await cleanupUnreferencedPluginGenerations({
        paths,
        commit,
        state: currentState,
        isCommitCurrent: async () => false,
      });
      const dirsAfterStaleCommit = (await readdir(paths.stateRevisionsDir)).sort();

      // Current commit prunes all unreferenced prior state-revisions.
      await cleanupUnreferencedPluginGenerations({
        paths,
        commit,
        state: currentState,
        isCommitCurrent: async () => true,
      });
      const dirsAfterCurrentCommit = (await readdir(paths.stateRevisionsDir)).sort();
      const loaded = await readInstallationStateRevision({ paths, reference: { revisionId: "state-5" }, commit });

      console.info("W86_S9_STATE_REVISIONS", JSON.stringify({
        dirsAfterStaleCommit,
        dirsAfterCurrentCommit,
        loadedRevisionId: loaded.revisionId,
      }));

      expect(dirsAfterStaleCommit).toEqual(["state-1", "state-2", "state-3", "state-4", "state-5"]);
      expect(dirsAfterCurrentCommit).toEqual(["state-5"]);
      expect(loaded.revisionId).toBe("state-5");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("3. logRetention enforces canonical LOG_TOTAL_BUDGET_BYTES across all 4 sibling CLI log roots when days=null", async () => {
    const dir = await mkdtemp(join(tmpdir(), "happier-w86-cli-logroots-"));
    try {
      const MiB = 1024 * 1024;
      const roots = storageLogRoots(dir);
      const siblingRoots = roots.slice(1);
      expect(siblingRoots).toHaveLength(4);

      for (const root of siblingRoots) {
        await mkdir(root, { recursive: true });
        for (const [name, size, mtime] of [
          ["newest.log", 600 * MiB, 300],
          ["middle.log", 300 * MiB, 200],
          ["oldest.log", 200 * MiB, 100],
        ] as const) {
          const handle = await open(join(root, name), "w");
          await handle.truncate(size);
          await handle.close();
          await utimes(join(root, name), mtime, mtime);
        }
      }

      const errors: unknown[] = [];
      const owner = createLogRetentionOwner({
        happyHomeDir: dir,
        currentLogPaths: () => [],
        onError: (err) => errors.push(err),
      });

      const pass = await owner.run(null, Date.now());
      const remainingByRoot = await Promise.all(
        siblingRoots.map(async (root) => (await readdir(root)).sort()),
      );

      console.info("W86_S9_SIBLING_LOG_BUDGET", JSON.stringify({
        budgetBytes: LOG_TOTAL_BUDGET_BYTES,
        pruned: pass.pruned,
        remainingByRoot,
        errorCount: errors.length,
      }));

      expect(errors).toEqual([]);
      expect(pass.pruned).toBe(4);
      for (const files of remainingByRoot) {
        expect(files).toEqual(["middle.log", "newest.log"]);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
