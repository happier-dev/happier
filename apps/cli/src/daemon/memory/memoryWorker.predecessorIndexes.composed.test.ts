import { chmodSync, existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoredCredentials } from '@/persistence';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { applyEnvValues, restoreEnvValues, snapshotEnvValues } from '@/testkit/env/envSnapshot';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { openSqliteDatabaseSync } from '../persistence/sqliteSync';
import { fetchMemorySessionListVisibilityFixture } from './testkit/startMemoryWorker';

await import('./testkit/inProcessMemoryIndexer');

const CREDENTIALS: StoredCredentials = { token: 't', encryption: null };

/**
 * The two index files as Happier 0.2 leaves them: memory.sqlite at user_version 3 and deep.sqlite at user_version 1,
 * both readable by other users because 0.2 set permissions only on the folder.
 */
function writePredecessorIndexes(tier1DbPath: string, deepDbPath: string, sessionIds: readonly string[]) {
  const tier1 = openSqliteDatabaseSync(tier1DbPath);
  tier1.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE session_cursors (
      sessionId TEXT PRIMARY KEY, lastObservedSeq INTEGER NOT NULL DEFAULT 0, lastHintedSeq INTEGER NOT NULL DEFAULT 0,
      lastDeepIndexedSeq INTEGER NOT NULL DEFAULT 0, lastHintRunAtMs INTEGER NOT NULL DEFAULT 0,
      hintRunWindowStartMs INTEGER NOT NULL DEFAULT 0, hintRunWindowCount INTEGER NOT NULL DEFAULT 0,
      lastHintErrorAtMs INTEGER, lastDeepErrorAtMs INTEGER, consecutiveHintFailures INTEGER NOT NULL DEFAULT 0,
      consecutiveDeepFailures INTEGER NOT NULL DEFAULT 0, nextHintEligibleAtMs INTEGER NOT NULL DEFAULT 0,
      nextDeepEligibleAtMs INTEGER NOT NULL DEFAULT 0, updatedAtMs INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE summary_shards (
      shardId INTEGER PRIMARY KEY AUTOINCREMENT, sessionId TEXT NOT NULL, seqFrom INTEGER NOT NULL, seqTo INTEGER NOT NULL,
      createdAtFromMs INTEGER NOT NULL, createdAtToMs INTEGER NOT NULL, summary TEXT NOT NULL, keywordsText TEXT NOT NULL,
      entitiesText TEXT NOT NULL, decisionsText TEXT NOT NULL, UNIQUE (sessionId, seqFrom, seqTo));
    CREATE INDEX summary_shards_by_session_seqTo ON summary_shards(sessionId, seqTo);
    CREATE TABLE summary_terms (
      term TEXT NOT NULL, shardId INTEGER NOT NULL, PRIMARY KEY (term, shardId),
      FOREIGN KEY (shardId) REFERENCES summary_shards(shardId) ON DELETE CASCADE);
    CREATE INDEX summary_terms_term_idx ON summary_terms(term);
    CREATE TABLE memory_session_index_state (
      sessionId TEXT PRIMARY KEY, selectedByBackfillPolicy TEXT, coveragePolicyJson TEXT NOT NULL, status TEXT NOT NULL,
      queuedReason TEXT, lastQueuedAtMs INTEGER, lastStartedAtMs INTEGER, lastSuccessAtMs INTEGER, lastAttemptAtMs INTEGER,
      lastCompletedAtMs INTEGER, lastErrorAtMs INTEGER, lastErrorCode TEXT, lastErrorMessage TEXT,
      consecutiveFailures INTEGER NOT NULL DEFAULT 0, nextEligibleAtMs INTEGER NOT NULL DEFAULT 0,
      lastObservedSeq INTEGER NOT NULL DEFAULT 0, lastScannedSeq INTEGER NOT NULL DEFAULT 0,
      lastSemanticSeq INTEGER NOT NULL DEFAULT 0, lastHintedSeq INTEGER NOT NULL DEFAULT 0,
      lastDeepIndexedSeq INTEGER NOT NULL DEFAULT 0, rawRowsFetched INTEGER NOT NULL DEFAULT 0,
      semanticRowsFound INTEGER NOT NULL DEFAULT 0, semanticRowsIndexedLight INTEGER NOT NULL DEFAULT 0,
      semanticRowsIndexedDeep INTEGER NOT NULL DEFAULT 0, lightShardCount INTEGER NOT NULL DEFAULT 0,
      deepChunkCount INTEGER NOT NULL DEFAULT 0, skippedReason TEXT, updatedAtMs INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX memory_session_index_state_status_idx ON memory_session_index_state(status, updatedAtMs);
    CREATE TABLE memory_worker_runs (
      runId TEXT PRIMARY KEY, startedAtMs INTEGER NOT NULL, finishedAtMs INTEGER, trigger TEXT NOT NULL, indexMode TEXT NOT NULL,
      sessionsConsidered INTEGER NOT NULL DEFAULT 0, sessionsProcessed INTEGER NOT NULL DEFAULT 0,
      sessionsIndexed INTEGER NOT NULL DEFAULT 0, sessionsSkipped INTEGER NOT NULL DEFAULT 0,
      sessionsFailed INTEGER NOT NULL DEFAULT 0, rawRowsFetched INTEGER NOT NULL DEFAULT 0,
      semanticRowsFound INTEGER NOT NULL DEFAULT 0, lightShardsCreated INTEGER NOT NULL DEFAULT 0,
      deepChunksCreated INTEGER NOT NULL DEFAULT 0, errorCode TEXT, errorMessage TEXT);
    CREATE TABLE memory_worker_run_skip_reasons (
      runId TEXT NOT NULL, reason TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (runId, reason),
      FOREIGN KEY (runId) REFERENCES memory_worker_runs(runId) ON DELETE CASCADE);
    PRAGMA user_version=3;`);
  const deep = openSqliteDatabaseSync(deepDbPath);
  deep.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE message_chunks (
      chunkId INTEGER PRIMARY KEY AUTOINCREMENT, sessionId TEXT NOT NULL, seqFrom INTEGER NOT NULL, seqTo INTEGER NOT NULL,
      createdAtFromMs INTEGER NOT NULL, createdAtToMs INTEGER NOT NULL, text TEXT NOT NULL, UNIQUE (sessionId, seqFrom, seqTo));
    CREATE INDEX message_chunks_by_session_seqTo ON message_chunks(sessionId, seqTo);
    CREATE TABLE chunk_terms (
      term TEXT NOT NULL, chunkId INTEGER NOT NULL, PRIMARY KEY (term, chunkId),
      FOREIGN KEY (chunkId) REFERENCES message_chunks(chunkId) ON DELETE CASCADE);
    CREATE INDEX chunk_terms_term_idx ON chunk_terms(term);
    CREATE TABLE chunk_embeddings (
      sessionId TEXT NOT NULL, seqFrom INTEGER NOT NULL, seqTo INTEGER NOT NULL, provider TEXT NOT NULL, modelId TEXT NOT NULL,
      dims INTEGER NOT NULL, embedding BLOB NOT NULL, updatedAtMs INTEGER NOT NULL,
      PRIMARY KEY (sessionId, seqFrom, seqTo, provider, modelId));
    CREATE INDEX chunk_embeddings_provider_model_idx ON chunk_embeddings(provider, modelId);
    PRAGMA user_version=1;`);
  for (const sessionId of sessionIds) {
    tier1.prepare(`INSERT INTO summary_shards (sessionId, seqFrom, seqTo, createdAtFromMs, createdAtToMs, summary, keywordsText, entitiesText, decisionsText)
      VALUES (?, 1, 2, 1, 2, 'harbour decision', 'harbour', '', '');`).run(sessionId);
    tier1.prepare(`INSERT INTO session_cursors (sessionId, lastObservedSeq, lastHintedSeq, lastDeepIndexedSeq, updatedAtMs) VALUES (?, 2, 2, 2, 3);`).run(sessionId);
    deep.prepare(`INSERT INTO message_chunks (sessionId, seqFrom, seqTo, createdAtFromMs, createdAtToMs, text) VALUES (?, 1, 2, 1, 2, 'harbour decision');`).run(sessionId);
  }
  tier1.close();
  deep.close();
  for (const path of [tier1DbPath, deepDbPath]) chmodSync(path, 0o644);
}

function readRow(dbPath: string, sql: string, ...bindings: string[]): Record<string, unknown> {
  const db = openSqliteDatabaseSync(dbPath);
  try { return { ...(db.prepare(sql).get(...bindings) as Record<string, unknown>) }; }
  finally { db.close(); }
}

describe('memoryWorker with index files of an earlier Happier', () => {
  const envBackup = snapshotEnvValues(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
  const workers = new Set<Readonly<{ stop: () => void | Promise<void> }>>();
  let homeDir: string;
  /** What the Home answers for each Session's transcript. */
  let transcript: Map<string, string>;

  beforeEach(async () => {
    homeDir = await createTempDir('happier-memory-predecessor-');
    transcript = new Map([['kept', 'harbour decision']]);
    applyEnvValues({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: 'https://api.example.test', HAPPIER_WEBAPP_URL: 'https://app.example.test' });
    vi.resetModules();
    const axios = (await import('axios')).default;
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (new URL(String(url)).pathname === '/v1/account/encryption/currentness') {
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      throw new Error(`Unexpected HTTP path: ${String(url)}`);
    });
    const kept = { id: 'kept', seq: 2, createdAt: 1, updatedAt: 1, encryptionMode: 'plain',
      metadata: JSON.stringify(createTestMetadata({ machineId: 'machine_1' })) };
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionListPage: fetchMemorySessionListVisibilityFixture,
      fetchSessionsPage: vi.fn(async ({ archivedOnly }: { archivedOnly?: boolean }) => ({
        sessions: archivedOnly ? [] : [kept], nextCursor: null, hasNext: false })),
      fetchSessionById: vi.fn(async ({ sessionId }: { sessionId: string }) => sessionId === 'kept' ? kept : null),
    }));
    vi.doMock('@/session/replay/fetchEncryptedTranscriptMessages', () => ({
      fetchEncryptedTranscriptMessagesPage: vi.fn(async ({ sessionId, afterSeq }: { sessionId: string; afterSeq?: number }) => {
        const text = transcript.get(sessionId);
        return { messages: text && (afterSeq ?? 0) < 2 ? [{ id: 'message', seq: 2, createdAt: 2, messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } } }] : [],
          hasMore: false, nextBeforeSeq: null, nextAfterSeq: null };
      }),
    }));
  });

  afterEach(async () => {
    for (const worker of workers) await worker.stop();
    workers.clear();
    vi.restoreAllMocks();
    vi.doUnmock('@/session/transport/http/sessionsHttp');
    vi.doUnmock('@/session/replay/fetchEncryptedTranscriptMessages');
    vi.resetModules();
    restoreEnvValues(envBackup);
    await removeTempDir(homeDir);
  });

  const saveSettings = async (settings: Readonly<{ enabled: boolean; deleteOnDisable?: boolean }>) => {
    const { writeMemorySettingsToDisk } = await import('@/settings/memorySettings');
    await writeMemorySettingsToDisk({ v: 1, indexMode: 'deep', backfillPolicy: 'all_history', deleteOnDisable: false,
      deep: { minChunkMessages: 1 }, ...settings });
  };
  const resolvePaths = async () => (await import('./memoryIndexPaths')).resolveMemoryIndexPaths();
  const writeOldFiles = async (sessionIds: readonly string[]) => {
    const paths = await resolvePaths();
    await mkdir(paths.memoryDir, { recursive: true, mode: 0o700 });
    writePredecessorIndexes(paths.tier1DbPath, paths.deepDbPath, sessionIds);
    return paths;
  };
  const start = async () => {
    const { startMemoryWorker } = await import('./testkit/startMemoryWorker');
    const worker = await startMemoryWorker({ credentials: CREDENTIALS, machineId: 'machine_1' });
    workers.add(worker);
    return worker;
  };
  const search = async (query: string) => {
    const { searchTier2Memory } = await import('./searchMemory');
    const result = await searchTier2Memory({ dbPath: (await resolvePaths()).deepDbPath, previewChars: 200,
      query: { v: 1, query, scope: { type: 'global' }, mode: 'auto', maxResults: 10 } });
    if (!result.ok) throw new Error(result.errorCode);
    return result.hits.map(hit => hit.type === undefined ? hit.sessionId : null);
  };

  it('becomes ready on the first start and finds an earlier conversation', async () => {
    await writeOldFiles(['kept']);
    await saveSettings({ enabled: true });
    const worker = await start();
    await worker.waitForReady();
    await worker.ensureUpToDate();
    expect(worker.getWorkerStatus().state).not.toBe('error');
    await expect(search('harbour')).resolves.toEqual(['kept']);
  });

  it('starts with Memory off, leaves kept files alone and still removes a deleted Session from them', async () => {
    const paths = await writeOldFiles(['gone', 'kept']);
    await saveSettings({ enabled: false });
    const worker = await start();
    await worker.waitForReady();
    expect(worker.getWorkerStatus().state).toBe('disabled');
    expect(readRow(paths.tier1DbPath, 'PRAGMA user_version;')).toEqual({ user_version: 3 });
    expect(readRow(paths.deepDbPath, 'PRAGMA user_version;')).toEqual({ user_version: 1 });

    await worker.removeSessions(['gone']);
    expect(readRow(paths.tier1DbPath, 'SELECT COUNT(*) AS n FROM summary_shards WHERE sessionId = ?;', 'gone')).toEqual({ n: 0 });
    expect(readRow(paths.deepDbPath, 'SELECT COUNT(*) AS n FROM message_chunks WHERE sessionId = ?;', 'gone')).toEqual({ n: 0 });

    await saveSettings({ enabled: true });
    await worker.reloadSettings();
    await worker.ensureUpToDate();
    await expect(search('harbour')).resolves.toEqual(['kept']);
  });

  it('deletes the old files when Memory is off and the person chose to delete them', async () => {
    const paths = await writeOldFiles(['kept']);
    await saveSettings({ enabled: false, deleteOnDisable: true });
    const worker = await start();
    await worker.waitForReady();
    expect(existsSync(paths.tier1DbPath)).toBe(false);
    expect(existsSync(paths.deepDbPath)).toBe(false);
  });

  it('reads an edited conversation again when Memory was off at the start and is turned on', async () => {
    await saveSettings({ enabled: true });
    const before = await start();
    await before.ensureUpToDate();
    await expect(search('harbour')).resolves.toEqual(['kept']);
    await before.stop();
    expect(existsSync(join((await resolvePaths()).memoryDir, 'deep.sqlite'))).toBe(true);

    await saveSettings({ enabled: false });
    const after = await start();
    await after.waitForReady();
    transcript.set('kept', 'lighthouse decision');
    await after.noteSessionTranscriptRevised({ sessionId: 'kept', seq: 2 });
    await saveSettings({ enabled: true });
    await after.reloadSettings();
    await after.ensureUpToDate();
    await expect(search('lighthouse')).resolves.toEqual(['kept']);
    await expect(search('harbour')).resolves.toEqual([]);
  });
});
