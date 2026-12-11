import type { SqliteDatabaseSync } from '../../persistence/sqliteSync';
import type {
  MemoryIndexQueueDbHandle,
  MemorySessionIndexStateUpdate,
  MemoryWorkerRunUpdate,
} from './memoryIndexQueueTypes';

function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

function nullableInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null;
}

function intOrZero(value: unknown): number {
  return nullableInt(value) ?? 0;
}

export function ensureMemoryIndexQueueSchema(db: SqliteDatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_session_index_state (
      sessionId TEXT PRIMARY KEY,
      selectedByBackfillPolicy TEXT,
      coveragePolicyJson TEXT NOT NULL,
      status TEXT NOT NULL,
      queuedReason TEXT,
      lastQueuedAtMs INTEGER,
      lastStartedAtMs INTEGER,
      lastSuccessAtMs INTEGER,
      lastAttemptAtMs INTEGER,
      lastCompletedAtMs INTEGER,
      lastErrorAtMs INTEGER,
      lastErrorCode TEXT,
      lastErrorMessage TEXT,
      consecutiveFailures INTEGER NOT NULL DEFAULT 0,
      nextEligibleAtMs INTEGER NOT NULL DEFAULT 0,
      lastObservedSeq INTEGER NOT NULL DEFAULT 0,
      lastScannedSeq INTEGER NOT NULL DEFAULT 0,
      lastSemanticSeq INTEGER NOT NULL DEFAULT 0,
      lastHintedSeq INTEGER NOT NULL DEFAULT 0,
      lastDeepIndexedSeq INTEGER NOT NULL DEFAULT 0,
      rawRowsFetched INTEGER NOT NULL DEFAULT 0,
      semanticRowsFound INTEGER NOT NULL DEFAULT 0,
      semanticRowsIndexedLight INTEGER NOT NULL DEFAULT 0,
      semanticRowsIndexedDeep INTEGER NOT NULL DEFAULT 0,
      lightShardCount INTEGER NOT NULL DEFAULT 0,
      deepChunkCount INTEGER NOT NULL DEFAULT 0,
      skippedReason TEXT,
      updatedAtMs INTEGER NOT NULL DEFAULT 0
    );
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS memory_session_index_state_status_idx
    ON memory_session_index_state(status, updatedAtMs);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_worker_runs (
      runId TEXT PRIMARY KEY,
      startedAtMs INTEGER NOT NULL,
      finishedAtMs INTEGER,
      trigger TEXT NOT NULL,
      indexMode TEXT NOT NULL,
      sessionsConsidered INTEGER NOT NULL DEFAULT 0,
      sessionsProcessed INTEGER NOT NULL DEFAULT 0,
      sessionsIndexed INTEGER NOT NULL DEFAULT 0,
      sessionsSkipped INTEGER NOT NULL DEFAULT 0,
      sessionsFailed INTEGER NOT NULL DEFAULT 0,
      rawRowsFetched INTEGER NOT NULL DEFAULT 0,
      semanticRowsFound INTEGER NOT NULL DEFAULT 0,
      lightShardsCreated INTEGER NOT NULL DEFAULT 0,
      deepChunksCreated INTEGER NOT NULL DEFAULT 0,
      errorCode TEXT,
      errorMessage TEXT
    );
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS memory_worker_runs_started_at_idx
    ON memory_worker_runs(startedAtMs DESC);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_worker_run_skip_reasons (
      runId TEXT NOT NULL,
      reason TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (runId, reason),
      FOREIGN KEY (runId) REFERENCES memory_worker_runs(runId) ON DELETE CASCADE
    );
  `);
}

export function createMemoryIndexQueueDb(db: SqliteDatabaseSync): MemoryIndexQueueDbHandle {
  const sessionStatusStmt = db.prepare('SELECT status, lastErrorCode FROM memory_session_index_state WHERE sessionId = ?');
  const upsertSessionStateStmt = db.prepare(`
    INSERT INTO memory_session_index_state (
      sessionId, selectedByBackfillPolicy, coveragePolicyJson, status, queuedReason,
      lastQueuedAtMs, lastStartedAtMs, lastSuccessAtMs, lastAttemptAtMs, lastCompletedAtMs,
      lastErrorAtMs, lastErrorCode, lastErrorMessage, consecutiveFailures, nextEligibleAtMs,
      lastObservedSeq, lastScannedSeq, lastSemanticSeq, lastHintedSeq, lastDeepIndexedSeq,
      rawRowsFetched, semanticRowsFound, semanticRowsIndexedLight, semanticRowsIndexedDeep,
      lightShardCount, deepChunkCount, skippedReason, updatedAtMs
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    )
    ON CONFLICT(sessionId) DO UPDATE SET
      selectedByBackfillPolicy = excluded.selectedByBackfillPolicy,
      coveragePolicyJson = excluded.coveragePolicyJson,
      status = excluded.status,
      queuedReason = excluded.queuedReason,
      lastQueuedAtMs = excluded.lastQueuedAtMs,
      lastStartedAtMs = excluded.lastStartedAtMs,
      lastSuccessAtMs = excluded.lastSuccessAtMs,
      lastAttemptAtMs = excluded.lastAttemptAtMs,
      lastCompletedAtMs = excluded.lastCompletedAtMs,
      lastErrorAtMs = excluded.lastErrorAtMs,
      lastErrorCode = excluded.lastErrorCode,
      lastErrorMessage = excluded.lastErrorMessage,
      consecutiveFailures = excluded.consecutiveFailures,
      nextEligibleAtMs = excluded.nextEligibleAtMs,
      lastObservedSeq = excluded.lastObservedSeq,
      lastScannedSeq = excluded.lastScannedSeq,
      lastSemanticSeq = excluded.lastSemanticSeq,
      lastHintedSeq = excluded.lastHintedSeq,
      lastDeepIndexedSeq = excluded.lastDeepIndexedSeq,
      rawRowsFetched = excluded.rawRowsFetched,
      semanticRowsFound = excluded.semanticRowsFound,
      semanticRowsIndexedLight = excluded.semanticRowsIndexedLight,
      semanticRowsIndexedDeep = excluded.semanticRowsIndexedDeep,
      lightShardCount = excluded.lightShardCount,
      deepChunkCount = excluded.deepChunkCount,
      skippedReason = excluded.skippedReason,
      updatedAtMs = excluded.updatedAtMs
    WHERE
      memory_session_index_state.selectedByBackfillPolicy IS NOT excluded.selectedByBackfillPolicy OR
      memory_session_index_state.coveragePolicyJson IS NOT excluded.coveragePolicyJson OR
      memory_session_index_state.status IS NOT excluded.status OR
      memory_session_index_state.queuedReason IS NOT excluded.queuedReason OR
      memory_session_index_state.lastQueuedAtMs IS NOT excluded.lastQueuedAtMs OR
      memory_session_index_state.lastStartedAtMs IS NOT excluded.lastStartedAtMs OR
      memory_session_index_state.lastSuccessAtMs IS NOT excluded.lastSuccessAtMs OR
      memory_session_index_state.lastAttemptAtMs IS NOT excluded.lastAttemptAtMs OR
      memory_session_index_state.lastCompletedAtMs IS NOT excluded.lastCompletedAtMs OR
      memory_session_index_state.lastErrorAtMs IS NOT excluded.lastErrorAtMs OR
      memory_session_index_state.lastErrorCode IS NOT excluded.lastErrorCode OR
      memory_session_index_state.lastErrorMessage IS NOT excluded.lastErrorMessage OR
      memory_session_index_state.consecutiveFailures IS NOT excluded.consecutiveFailures OR
      memory_session_index_state.nextEligibleAtMs IS NOT excluded.nextEligibleAtMs OR
      memory_session_index_state.lastObservedSeq IS NOT excluded.lastObservedSeq OR
      memory_session_index_state.lastScannedSeq IS NOT excluded.lastScannedSeq OR
      memory_session_index_state.lastSemanticSeq IS NOT excluded.lastSemanticSeq OR
      memory_session_index_state.lastHintedSeq IS NOT excluded.lastHintedSeq OR
      memory_session_index_state.lastDeepIndexedSeq IS NOT excluded.lastDeepIndexedSeq OR
      memory_session_index_state.rawRowsFetched IS NOT excluded.rawRowsFetched OR
      memory_session_index_state.semanticRowsFound IS NOT excluded.semanticRowsFound OR
      memory_session_index_state.semanticRowsIndexedLight IS NOT excluded.semanticRowsIndexedLight OR
      memory_session_index_state.semanticRowsIndexedDeep IS NOT excluded.semanticRowsIndexedDeep OR
      memory_session_index_state.lightShardCount IS NOT excluded.lightShardCount OR
      memory_session_index_state.deepChunkCount IS NOT excluded.deepChunkCount OR
      memory_session_index_state.skippedReason IS NOT excluded.skippedReason OR
      memory_session_index_state.updatedAtMs IS NOT excluded.updatedAtMs;
  `);
  const upsertRunStmt = db.prepare(`
    INSERT INTO memory_worker_runs (
      runId, startedAtMs, finishedAtMs, trigger, indexMode, sessionsConsidered,
      sessionsProcessed, sessionsIndexed, sessionsSkipped, sessionsFailed, rawRowsFetched,
      semanticRowsFound, lightShardsCreated, deepChunksCreated, errorCode, errorMessage
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(runId) DO UPDATE SET
      startedAtMs = excluded.startedAtMs,
      finishedAtMs = excluded.finishedAtMs,
      trigger = excluded.trigger,
      indexMode = excluded.indexMode,
      sessionsConsidered = excluded.sessionsConsidered,
      sessionsProcessed = excluded.sessionsProcessed,
      sessionsIndexed = excluded.sessionsIndexed,
      sessionsSkipped = excluded.sessionsSkipped,
      sessionsFailed = excluded.sessionsFailed,
      rawRowsFetched = excluded.rawRowsFetched,
      semanticRowsFound = excluded.semanticRowsFound,
      lightShardsCreated = excluded.lightShardsCreated,
      deepChunksCreated = excluded.deepChunksCreated,
      errorCode = excluded.errorCode,
      errorMessage = excluded.errorMessage
    WHERE
      memory_worker_runs.startedAtMs IS NOT excluded.startedAtMs OR
      memory_worker_runs.finishedAtMs IS NOT excluded.finishedAtMs OR
      memory_worker_runs.trigger IS NOT excluded.trigger OR
      memory_worker_runs.indexMode IS NOT excluded.indexMode OR
      memory_worker_runs.sessionsConsidered IS NOT excluded.sessionsConsidered OR
      memory_worker_runs.sessionsProcessed IS NOT excluded.sessionsProcessed OR
      memory_worker_runs.sessionsIndexed IS NOT excluded.sessionsIndexed OR
      memory_worker_runs.sessionsSkipped IS NOT excluded.sessionsSkipped OR
      memory_worker_runs.sessionsFailed IS NOT excluded.sessionsFailed OR
      memory_worker_runs.rawRowsFetched IS NOT excluded.rawRowsFetched OR
      memory_worker_runs.semanticRowsFound IS NOT excluded.semanticRowsFound OR
      memory_worker_runs.lightShardsCreated IS NOT excluded.lightShardsCreated OR
      memory_worker_runs.deepChunksCreated IS NOT excluded.deepChunksCreated OR
      memory_worker_runs.errorCode IS NOT excluded.errorCode OR
      memory_worker_runs.errorMessage IS NOT excluded.errorMessage;
  `);
  const deleteRunSkipReasonsStmt = db.prepare(`DELETE FROM memory_worker_run_skip_reasons WHERE runId = ?;`);
  const insertRunSkipReasonStmt = db.prepare(`
    INSERT INTO memory_worker_run_skip_reasons (runId, reason, count) VALUES (?, ?, ?);
  `);
  const pruneOlderRunsStmt = db.prepare(`
    DELETE FROM memory_worker_runs
    WHERE runId NOT IN (
      SELECT runId FROM memory_worker_runs
      ORDER BY startedAtMs DESC, runId DESC
      LIMIT 1
    );
  `);
  const pruneOrphanSkipReasonsStmt = db.prepare(`
    DELETE FROM memory_worker_run_skip_reasons
    WHERE runId NOT IN (SELECT runId FROM memory_worker_runs);
  `);
  const aggregateStmt = db.prepare(`
    SELECT
      COUNT(*) AS selectedSessionCount,
      SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queuedSessionCount,
      SUM(CASE WHEN status IN ('indexing_light', 'indexing_deep') THEN 1 ELSE 0 END) AS indexingSessionCount,
      SUM(CASE WHEN status = 'indexed' THEN 1 ELSE 0 END) AS indexedSessionCount,
      SUM(CASE WHEN status = 'empty' THEN 1 ELSE 0 END) AS emptySessionCount,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedSessionCount,
      SUM(CASE WHEN status IN ('waiting_idle', 'waiting_rate_limit', 'backing_off') THEN 1 ELSE 0 END) AS waitingSessionCount,
      MIN(CASE WHEN status = 'queued' THEN lastQueuedAtMs ELSE NULL END) AS oldestQueuedAtMs,
      SUM(rawRowsFetched) AS rawRowsFetched,
      SUM(semanticRowsFound) AS semanticRowsFound,
      SUM(semanticRowsIndexedLight) AS semanticRowsIndexedLight,
      SUM(semanticRowsIndexedDeep) AS semanticRowsIndexedDeep,
      SUM(lightShardCount) AS lightShardCount,
      SUM(deepChunkCount) AS deepChunkCount
    FROM memory_session_index_state;
  `);
  const latestRunStmt = db.prepare(`
    SELECT
      runId, startedAtMs, finishedAtMs, trigger, indexMode, sessionsConsidered,
      sessionsProcessed, sessionsIndexed, sessionsSkipped, sessionsFailed, rawRowsFetched,
      semanticRowsFound, lightShardsCreated, deepChunksCreated, errorCode, errorMessage
    FROM memory_worker_runs
    ORDER BY startedAtMs DESC
    LIMIT 1;
  `);
  const latestRunSkipReasonsStmt = db.prepare(`
    SELECT reason, count
    FROM memory_worker_run_skip_reasons
    WHERE runId = ?;
  `);

  return {
    getMemorySessionIndexStatus: sessionId => {
      const row = sessionStatusStmt.get(sessionId);
      return row && typeof row === 'object' && 'status' in row && typeof row.status === 'string'
        ? row.status : null;
    },
    getMemorySessionIndexErrorCode: sessionId => {
      const row = sessionStatusStmt.get(sessionId);
      return row && typeof row === 'object' && 'lastErrorCode' in row && typeof row.lastErrorCode === 'string'
        ? row.lastErrorCode : null;
    },
    recordMemorySessionIndexState: (state: MemorySessionIndexStateUpdate) => {
      const id = String(state.sessionId ?? '').trim();
      if (!id) return;
      upsertSessionStateStmt.run(
        id,
        nullableText(state.selectedByBackfillPolicy),
        nullableText(state.coveragePolicyJson) ?? '{"type":"full"}',
        String(state.status),
        nullableText(state.queuedReason),
        nullableInt(state.lastQueuedAtMs),
        nullableInt(state.lastStartedAtMs),
        nullableInt(state.lastSuccessAtMs),
        nullableInt(state.lastAttemptAtMs),
        nullableInt(state.lastCompletedAtMs),
        nullableInt(state.lastErrorAtMs),
        nullableText(state.lastErrorCode),
        nullableText(state.lastErrorMessage),
        intOrZero(state.consecutiveFailures),
        intOrZero(state.nextEligibleAtMs),
        intOrZero(state.lastObservedSeq),
        intOrZero(state.lastScannedSeq),
        intOrZero(state.lastSemanticSeq),
        intOrZero(state.lastHintedSeq),
        intOrZero(state.lastDeepIndexedSeq),
        intOrZero(state.rawRowsFetched),
        intOrZero(state.semanticRowsFound),
        intOrZero(state.semanticRowsIndexedLight),
        intOrZero(state.semanticRowsIndexedDeep),
        intOrZero(state.lightShardCount),
        intOrZero(state.deepChunkCount),
        nullableText(state.skippedReason),
        intOrZero(state.updatedAtMs),
      );
    },
    recordMemoryWorkerRun: (run: MemoryWorkerRunUpdate) => {
      const runId = String(run.runId ?? '').trim();
      if (!runId) return;
      db.exec('BEGIN IMMEDIATE');
      try {
        upsertRunStmt.run(
          runId,
          intOrZero(run.startedAtMs),
          nullableInt(run.finishedAtMs),
          nullableText(run.trigger) ?? 'unknown',
          nullableText(run.indexMode) ?? 'unknown',
          intOrZero(run.sessionsConsidered),
          intOrZero(run.sessionsProcessed),
          intOrZero(run.sessionsIndexed),
          intOrZero(run.sessionsSkipped),
          intOrZero(run.sessionsFailed),
          intOrZero(run.rawRowsFetched),
          intOrZero(run.semanticRowsFound),
          intOrZero(run.lightShardsCreated),
          intOrZero(run.deepChunksCreated),
          nullableText(run.errorCode),
          nullableText(run.errorMessage),
        );
        const nextSkipReasons = new Map<string, number>();
        if (run.skipReasons) {
          for (const [reason, count] of Object.entries(run.skipReasons)) {
            const normalizedReason = nullableText(reason);
            const normalizedCount = intOrZero(count);
            if (!normalizedReason || normalizedCount <= 0) continue;
            nextSkipReasons.set(normalizedReason, normalizedCount);
          }
        }
        const existingSkipRows = latestRunSkipReasonsStmt.all(runId) as Array<{ reason?: unknown; count?: unknown }>;
        let skipReasonsEqual = existingSkipRows.length === nextSkipReasons.size;
        if (skipReasonsEqual) {
          for (const row of existingSkipRows) {
            const reason = String(row.reason ?? "");
            if (nextSkipReasons.get(reason) !== intOrZero(row.count)) {
              skipReasonsEqual = false;
              break;
            }
          }
        }
        if (!skipReasonsEqual) {
          deleteRunSkipReasonsStmt.run(runId);
          for (const [normalizedReason, normalizedCount] of nextSkipReasons) {
            insertRunSkipReasonStmt.run(runId, normalizedReason, normalizedCount);
          }
        }
        const prunedRuns = pruneOlderRunsStmt.run() as { changes?: number | bigint } | undefined;
        if (Number(prunedRuns?.changes ?? 0) > 0) {
          pruneOrphanSkipReasonsStmt.run();
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    getMemoryIndexQueueTelemetry: () => {
      const aggregate = aggregateStmt.get() as any;
      const latestRun = latestRunStmt.get() as any;
      const lastRun = latestRun
        ? {
            runId: String(latestRun.runId),
            startedAtMs: intOrZero(latestRun.startedAtMs),
            finishedAtMs: nullableInt(latestRun.finishedAtMs),
            trigger: String(latestRun.trigger ?? ''),
            indexMode: String(latestRun.indexMode ?? ''),
            sessionsConsidered: intOrZero(latestRun.sessionsConsidered),
            sessionsProcessed: intOrZero(latestRun.sessionsProcessed),
            sessionsIndexed: intOrZero(latestRun.sessionsIndexed),
            sessionsSkipped: intOrZero(latestRun.sessionsSkipped),
            sessionsFailed: intOrZero(latestRun.sessionsFailed),
            rawRowsFetched: intOrZero(latestRun.rawRowsFetched),
            semanticRowsFound: intOrZero(latestRun.semanticRowsFound),
            lightShardsCreated: intOrZero(latestRun.lightShardsCreated),
            deepChunksCreated: intOrZero(latestRun.deepChunksCreated),
            errorCode: nullableText(latestRun.errorCode),
            errorMessage: nullableText(latestRun.errorMessage),
            skipReasons: (() => {
              const map: Record<string, number> = {};
              const rows = latestRunSkipReasonsStmt.all(String(latestRun.runId)) as Array<{ reason?: unknown; count?: unknown }>;
              for (const row of rows) {
                const reason = String(row.reason ?? '');
                const count = intOrZero(row.count);
                if (reason.length > 0 && count > 0) map[reason] = count;
              }
              return map;
            })(),
          }
        : null;

      return {
        selectedSessionCount: intOrZero(aggregate?.selectedSessionCount),
        queuedSessionCount: intOrZero(aggregate?.queuedSessionCount),
        indexingSessionCount: intOrZero(aggregate?.indexingSessionCount),
        indexedSessionCount: intOrZero(aggregate?.indexedSessionCount),
        emptySessionCount: intOrZero(aggregate?.emptySessionCount),
        failedSessionCount: intOrZero(aggregate?.failedSessionCount),
        waitingSessionCount: intOrZero(aggregate?.waitingSessionCount),
        oldestQueuedAtMs: nullableInt(aggregate?.oldestQueuedAtMs),
        rawRowsFetched: intOrZero(aggregate?.rawRowsFetched),
        semanticRowsFound: intOrZero(aggregate?.semanticRowsFound),
        semanticRowsIndexedLight: intOrZero(aggregate?.semanticRowsIndexedLight),
        semanticRowsIndexedDeep: intOrZero(aggregate?.semanticRowsIndexedDeep),
        lightShardCount: intOrZero(aggregate?.lightShardCount),
        deepChunkCount: intOrZero(aggregate?.deepChunkCount),
        lastRun,
      };
    },
  };
}
