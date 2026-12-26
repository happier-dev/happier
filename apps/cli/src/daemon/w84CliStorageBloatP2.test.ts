import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { openSqliteDatabaseSync } from "@/daemon/persistence/sqliteSync";
import { createMemoryIndexQueueDb, ensureMemoryIndexQueueSchema } from "@/daemon/memory/queue/memoryIndexQueueDb";
import { createVoiceDiagnosticStore } from "@/daemon/voiceDiagnostics/store";
import { writeSessionExitReport, writeSessionExitReportSync } from "@/session/diagnostics/sessionExitReport";

function readTotalChanges(db: ReturnType<typeof openSqliteDatabaseSync>): number {
  const row = db.prepare("SELECT total_changes() AS n;").get() as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

describe("W84-STORAGE-BLOAT-100K-P2: CLI local SQLite & disk write efficiency", () => {
  it("1. memoryIndexQueueDb skips no-op SQLite row updates on identical session state and worker runs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "happier-w84-cli-queue-"));
    try {
      const db = openSqliteDatabaseSync(join(dir, "queue.sqlite"));
      ensureMemoryIndexQueueSchema(db);
      const queueDb = createMemoryIndexQueueDb(db);

      const sessionState = {
        sessionId: "sess-w84-1",
        selectedByBackfillPolicy: "last_30_days",
        coveragePolicyJson: "{\"type\":\"full\"}",
        status: "indexed" as const,
        queuedReason: "new_messages",
        lastQueuedAtMs: 1_000,
        lastStartedAtMs: 1_050,
        lastSuccessAtMs: 1_200,
        lastAttemptAtMs: 1_050,
        lastCompletedAtMs: 1_200,
        lastErrorAtMs: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        consecutiveFailures: 0,
        nextEligibleAtMs: 0,
        lastObservedSeq: 42,
        lastScannedSeq: 42,
        lastSemanticSeq: 42,
        lastHintedSeq: 42,
        lastDeepIndexedSeq: 42,
        rawRowsFetched: 120,
        semanticRowsFound: 80,
        semanticRowsIndexedLight: 80,
        semanticRowsIndexedDeep: 80,
        lightShardCount: 4,
        deepChunkCount: 16,
        skippedReason: null,
        updatedAtMs: 1_200,
      };

      // Initial insert
      queueDb.recordMemorySessionIndexState(sessionState);
      const changesAfterInsert = readTotalChanges(db);

      // 20 identical re-writes
      for (let i = 0; i < 20; i += 1) {
        queueDb.recordMemorySessionIndexState(sessionState);
      }
      const repeatSessionChanges = readTotalChanges(db) - changesAfterInsert;

      // Worker run initial insert with 5 skip reasons
      const runPayload = {
        runId: "run-w84-1",
        startedAtMs: 2_000,
        finishedAtMs: 2_500,
        trigger: "tick",
        indexMode: "deep",
        sessionsConsidered: 10,
        sessionsProcessed: 10,
        sessionsIndexed: 5,
        sessionsSkipped: 5,
        sessionsFailed: 0,
        rawRowsFetched: 200,
        semanticRowsFound: 150,
        lightShardsCreated: 5,
        deepChunksCreated: 20,
        skipReasons: {
          empty: 1,
          excluded: 1,
          up_to_date: 1,
          backing_off: 1,
          rate_limited: 1,
        },
      };
      queueDb.recordMemoryWorkerRun(runPayload);
      const changesAfterRunInsert = readTotalChanges(db);

      for (let i = 0; i < 10; i += 1) {
        queueDb.recordMemoryWorkerRun(runPayload);
      }
      const repeatRunChanges = readTotalChanges(db) - changesAfterRunInsert;

      console.info("W84_CLI_QUEUE_SQLITE", JSON.stringify({ repeatSessionChanges, repeatRunChanges }));
      expect(repeatSessionChanges).toBe(0);
      expect(repeatRunChanges).toBe(0);

      // Real change still persists cleanly
      queueDb.recordMemorySessionIndexState({ ...sessionState, lastObservedSeq: 43, updatedAtMs: 1_300 });
      expect(readTotalChanges(db) - changesAfterRunInsert - repeatRunChanges).toBe(1);
      queueDb.recordMemoryWorkerRun({ ...runPayload, sessionsIndexed: 6, skipReasons: { empty: 2 } });
      expect(queueDb.getMemoryIndexQueueTelemetry().lastRun?.sessionsIndexed).toBe(6);
      expect(queueDb.getMemoryIndexQueueTelemetry().lastRun?.skipReasons).toEqual({ empty: 2 });

      db.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("2. voiceDiagnostics store writes compact machine-read metadata JSON", async () => {
    const dir = await mkdtemp(join(tmpdir(), "happier-w84-cli-voice-"));
    try {
      const store = createVoiceDiagnosticStore({ happyHomeDir: dir, policy: { enabled: true, consentVersion: 1, captureSttInput: true } });
      const captured = await store.capture({
        direction: "stt_input",
        format: "pcm16",
        bytes: Buffer.from([1, 2, 3, 4]),
        durationMs: 250,
        sessionId: "sess-1",
        providerId: "prov-1",
        attemptId: "att-1",
      });
      expect(captured).not.toBeNull();
      const raw = await readFile(captured!.metadataPath, "utf8");
      const bytes = Buffer.byteLength(raw, "utf8");
      console.info("W84_CLI_VOICE_META_BYTES", JSON.stringify({ bytes, hasNewlineIndent: raw.includes("\n  ") }));
      expect(raw.includes("\n  ")).toBe(false);
      expect(JSON.parse(raw)).toMatchObject({ direction: "stt_input", format: "pcm16", durationMs: 250, byteLength: 4 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("3. sessionExitReport writes compact JSON and skips identical disk rewrites", async () => {
    const dir = await mkdtemp(join(tmpdir(), "happier-w84-cli-exit-"));
    try {
      const report = {
        observedAt: 1_700_000_000_000,
        observedBy: "daemon" as const,
        reason: "child_exited",
        code: 0,
        signal: null,
        terminationKind: "graceful",
        stderrTail: "done",
      };
      const pathA = await writeSessionExitReport({ baseDir: dir, sessionId: "s-1", pid: 1234, report });
      const rawA = await readFile(pathA, "utf8");
      const bytesA = Buffer.byteLength(rawA, "utf8");
      const statBefore = await stat(pathA);

      // Pause briefly to distinguish mtime on redundant rewrite
      await new Promise((r) => setTimeout(r, 25));
      await writeSessionExitReport({ baseDir: dir, sessionId: "s-1", pid: 1234, report });
      const statAfterAsync = await stat(pathA);

      await new Promise((r) => setTimeout(r, 25));
      writeSessionExitReportSync({ baseDir: dir, sessionId: "s-1", pid: 1234, report });
      const statAfterSync = await stat(pathA);

      console.info("W84_CLI_EXIT_REPORT", JSON.stringify({
        bytes: bytesA,
        hasNewlineIndent: rawA.includes("\n  "),
        asyncRewrote: statAfterAsync.mtimeMs !== statBefore.mtimeMs,
        syncRewrote: statAfterSync.mtimeMs !== statAfterAsync.mtimeMs,
      }));
      expect(rawA.includes("\n  ")).toBe(false);
      expect(statAfterAsync.mtimeMs).toBe(statBefore.mtimeMs);
      expect(statAfterSync.mtimeMs).toBe(statAfterAsync.mtimeMs);
      expect(JSON.parse(rawA)).toMatchObject({ sessionId: "s-1", pid: 1234, reason: "child_exited", code: 0 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
