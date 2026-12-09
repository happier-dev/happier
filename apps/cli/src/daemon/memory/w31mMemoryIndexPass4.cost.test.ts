import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as redaction from '@happier-dev/protocol/bugs/reports/redaction';
import { describe, expect, it, vi } from 'vitest';

import { openSqliteDatabaseSync } from '@/daemon/persistence/sqliteSync';
import type { StoredCredentials } from '@/persistence';
import type { RawSessionListRow } from '@/session/transport/http/sessionsHttp';

import { getMemoryWindow } from './getMemoryWindow';
import { createMemorySessionLocalityReader, refreshMemoryInventoryOnce, INITIAL_MEMORY_INVENTORY_STATE } from './inventory/refreshMemoryInventory';
import * as selectSessionsModule from './inventory/selectSessionsForBackfill';
import { createMemoryIndexQueueDb, ensureMemoryIndexQueueSchema } from './queue/memoryIndexQueueDb';

describe('W31-M CLI memory indexing & retrieval Pass 4 cost contracts', () => {
  it('getMemoryWindow (external) defers extraction & redactBugReportSensitiveText until the final bounded snippet window', async () => {
    const pages = Array.from({ length: 4 }, (_, pageIndex) => ({
      items: Array.from({ length: 100 }, (_, itemIndex) => {
        const globalIndex = pageIndex * 100 + itemIndex;
        return {
          id: `ext-item-${globalIndex}`,
          createdAtMs: 10_000 + globalIndex,
          raw: {
            role: globalIndex % 2 === 0 ? ('user' as const) : ('agent' as const),
            content: {
              type: 'text' as const,
              text: `Transcript turn ${globalIndex} with sk-secret-token-${globalIndex}`,
            },
          },
        };
      }),
      hasMore: pageIndex < 3,
      nextCursor: pageIndex < 3 ? `page-${pageIndex + 1}` : null,
    }));

    const redactSpy = vi.spyOn(redaction, 'redactBugReportSensitiveText');
    try {
      const result = await getMemoryWindow({
        source: {
          type: 'external_transcript',
          agentId: 'claude',
          sourceKey: 'native',
          nativeSessionId: 'native-1',
        },
        sourceItemId: 'ext-item-250',
        paddingMessages: 3,
        fetchExternalTranscriptPage: async ({ cursor }) => {
          const idx = cursor ? Number(cursor.replace('page-', '')) : 0;
          return pages[idx] ?? null;
        },
      });

      expect(result.externalSnippets).toHaveLength(7);
      expect(result.externalSnippets?.map((s) => s.sourceItemId)).toEqual([
        'ext-item-247',
        'ext-item-248',
        'ext-item-249',
        'ext-item-250',
        'ext-item-251',
        'ext-item-252',
        'ext-item-253',
      ]);
      // Previously extracted + double-redacted all 300 scanned items across pages 0..2 (600 redactions!)
      // instead of only bounding to <= 2 * padding + 1 + 2 * padding (<= 13) redactions total.
      expect(redactSpy.mock.calls.length).toBeLessThanOrEqual(16);
    } finally {
      redactSpy.mockRestore();
    }
  });

  it('memoryIndexQueueDb batches recordMemoryWorkerRun in one transaction and serves latest run via index seek', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-w31m-queue-'));
    try {
      const db = openSqliteDatabaseSync(join(dir, 'queue.sqlite'));
      ensureMemoryIndexQueueSchema(db);
      const queueDb = createMemoryIndexQueueDb(db);

      const skipReasons: Record<string, number> = {};
      for (let i = 0; i < 25; i += 1) {
        skipReasons[`reason_${i}`] = i + 1;
      }

      const execSpy = vi.spyOn(db, 'exec');
      try {
        queueDb.recordMemoryWorkerRun({
          runId: 'run-batch-1',
          startedAtMs: 1_000,
          finishedAtMs: 2_000,
          trigger: 'tick',
          indexMode: 'deep',
          sessionsConsidered: 25,
          sessionsProcessed: 25,
          sessionsIndexed: 0,
          sessionsSkipped: 25,
          sessionsFailed: 0,
          skipReasons,
        });
        const beginCalls = execSpy.mock.calls.filter(([sql]) => /^BEGIN\s+IMMEDIATE/i.test(String(sql).trim()));
        const commitCalls = execSpy.mock.calls.filter(([sql]) => /^COMMIT/i.test(String(sql).trim()));
        expect(beginCalls).toHaveLength(1);
        expect(commitCalls).toHaveLength(1);
      } finally {
        execSpy.mockRestore();
      }

      // Seed additional runs and verify EXPLAIN QUERY PLAN uses an index without temp B-tree sort.
      for (let i = 2; i <= 50; i += 1) {
        queueDb.recordMemoryWorkerRun({
          runId: `run-batch-${i}`,
          startedAtMs: 1_000 * i,
          finishedAtMs: 1_000 * i + 100,
          trigger: 'tick',
          indexMode: 'deep',
        });
      }

      const planRows = db
        .prepare('EXPLAIN QUERY PLAN SELECT runId FROM memory_worker_runs ORDER BY startedAtMs DESC LIMIT 1;')
        .all() as Array<{ detail?: string }>;
      const planText = planRows.map((row) => String(row.detail ?? '')).join(' | ');
      expect(planText).not.toMatch(/USE TEMP B-TREE FOR ORDER BY/i);
      expect(planText).toMatch(/memory_worker_runs_started_at_idx/i);

      const telemetry = queueDb.getMemoryIndexQueueTelemetry();
      expect(telemetry.lastRun?.runId).toBe('run-batch-50');
      db.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refreshMemoryInventory avoids per-session JSON.stringify ciphertext copies and per-row selectSessionsForBackfill rescans', async () => {
    const credentials: StoredCredentials = {
      token: 'tok',
      encryption: {
        type: 'legacy',
        secret: new Uint8Array(32).fill(7),
      },
    };
    const reader = createMemorySessionLocalityReader({ machineId: 'm-1', credentials });
    const ciphertext = 'A'.repeat(4096);
    const encryptedSessions: RawSessionListRow[] = Array.from({ length: 100 }, (_, i) => ({
      id: `sess-${i}`,
      seq: i + 1,
      createdAt: 1_000_000,
      updatedAt: 1_000_000,
      active: false,
      activeAt: 1_000_000,
      metadata: '',
      metadataVersion: 1,
      metadataLayoutVersion: 1,
      ownerMetadata: { t: 'encrypted', c: `${ciphertext}-${i}` },
      agentState: null,
      agentStateVersion: 0,
      dataEncryptionKey: null,
      encryptionMode: 'e2ee',
    } as unknown as RawSessionListRow));

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      for (const session of encryptedSessions) {
        reader.isOnMachine(session, 'e2ee');
      }
      // Second pass must hit digest cache too, still with 0 JSON.stringify calls.
      for (const session of encryptedSessions) {
        reader.isOnMachine(session, 'e2ee');
      }
      expect(stringifySpy).toHaveBeenCalledTimes(0);
    } finally {
      stringifySpy.mockRestore();
    }

    const nowMs = 1_700_000_000_000;
    const backfillSessions: RawSessionListRow[] = Array.from({ length: 200 }, (_, i) => ({
      id: `bf-${i}`,
      seq: i + 1,
      createdAt: nowMs - 1_000,
      updatedAt: nowMs - 1_000,
      meaningfulActivityAt: nowMs - 1_000,
      active: false,
      activeAt: nowMs - 1_000,
      metadata: '{}',
      metadataVersion: 1,
      agentState: null,
      agentStateVersion: 0,
      dataEncryptionKey: null,
      encryptionMode: 'plain',
    } as unknown as RawSessionListRow));

    const selectSpy = vi.spyOn(selectSessionsModule, 'selectSessionsForBackfill');
    try {
      const refreshed = await refreshMemoryInventoryOnce({
        backfillPolicy: 'last_30_days',
        includeArchivedSessions: false,
        enabledAtMs: nowMs - 10_000,
        pageLimit: 200,
        nowMs,
        state: INITIAL_MEMORY_INVENTORY_STATE,
        seenSessionIds: new Set(),
        fetchSessionsPage: async () => ({
          sessions: backfillSessions,
          nextCursor: null,
          hasNext: false,
        }),
      });
      expect(refreshed.sessionIds).toHaveLength(200);
      // Previously invoked selectSessionsForBackfill 201 times (1x page + 200x per-row eligibility).
      expect(selectSpy.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      selectSpy.mockRestore();
    }
  });
});
