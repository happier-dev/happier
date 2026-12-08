import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';

import { openHomeSearchDb } from './homeSearchDb';
import { createHomeSearchIndexer } from './homeSearchIndexer';

describe('Home search FTS5 performance cost contracts', () => {
    it('executes one FTS5 MATCH statement instead of ceil(N/450) repeated FTS5 scans for large visible session sets', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-home-search-cost-scope-'));
        const db = await openHomeSearchDb({ dbPath: join(root, 'search.sqlite') });
        try {
            db.upsertMany([
                { id: 'm-1', sessionId: 's-0', seq: 1, createdAtMs: 1, text: 'common needle alpha' },
                { id: 'm-2', sessionId: 's-1999', seq: 1, createdAtMs: 2, text: 'common needle needle needle' },
            ]);
            const visibleSessions = Array.from({ length: 2_000 }, (_, index) => ({
                sessionId: `s-${index}`,
                maximumSeq: null,
            }));

            const allSpy = vi.spyOn(StatementSync.prototype, 'all');
            const hits = db.search({ query: 'needle', sessionConstraints: visibleSessions, maxResults: 10 });
            const statementAllCalls = allSpy.mock.calls.length;
            allSpy.mockRestore();

            expect(hits.map((hit) => hit.id)).toEqual(['m-2', 'm-1']);
            // Previously ran ceil(2000 / 450) = 5 separate FTS5 MATCH queries.
            expect(statementAllCalls).toBe(1);
        } finally {
            db.close();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('never issues full-table FTS5 scans on live upsert or session removal', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-home-search-cost-rowid-'));
        const dbPath = join(root, 'search.sqlite');
        const preparedSqls: string[] = [];
        const originalPrepare = DatabaseSync.prototype.prepare;
        const prepareSpy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
            preparedSqls.push(sql);
            return originalPrepare.call(this, sql);
        });

        const db = await openHomeSearchDb({ dbPath });
        try {
            db.upsertMany(Array.from({ length: 500 }, (_, index) => ({
                id: `m-${index}`,
                sessionId: `s-${index % 20}`,
                seq: index + 1,
                createdAtMs: index + 1,
                text: `indexed message ${index}`,
            })));
            db.upsert({ id: 'm-new', sessionId: 's-1', seq: 999, createdAtMs: 999, text: 'brand new live message' });
            db.removeSession('s-0');
        } finally {
            prepareSpy.mockRestore();
            db.close();
        }

        // Verify no DELETE against home_search_fts filters on unindexed id/session_id columns.
        const fullScanFtsDeletes = preparedSqls.filter((sql) =>
            /DELETE\s+FROM\s+home_search_fts\s+WHERE\s+(id|session_id)\b/iu.test(sql),
        );
        expect(fullScanFtsDeletes).toEqual([]);

        // Verify query plan for rowid-backed session delete uses rowid seek, not full FTS scan.
        const inspectDb = new DatabaseSync(dbPath);
        try {
            const plan = inspectDb.prepare(
                'EXPLAIN QUERY PLAN DELETE FROM home_search_fts WHERE rowid IN (SELECT rowid FROM home_search_messages WHERE session_id = ?)',
            ).all('s-1') as Array<{ detail?: string }>;
            expect(plan.some((step) => String(step.detail ?? '').includes('INDEX 0:='))).toBe(true);
            expect(plan.some((step) => /SCAN home_search_fts VIRTUAL TABLE INDEX 0:\s*$/u.test(String(step.detail ?? '')))).toBe(false);
        } finally {
            inspectDb.close();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('batches session removals in indexer.reconcile into O(1) transactions and skips empty-index removal on start', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-home-search-cost-reconcile-'));
        const db = await openHomeSearchDb({ dbPath: join(root, 'search.sqlite') });
        const execSpy = vi.spyOn(DatabaseSync.prototype, 'exec');
        const sessionIds = Array.from({ length: 60 }, (_, index) => `s-${index}`);
        const indexer = createHomeSearchIndexer({
            db,
            readCanonicalMessagesPage: async () => ({ messages: [] }),
        });
        try {
            execSpy.mockClear();
            indexer.start(sessionIds);
            await indexer.whenReady();
            const startCommits = execSpy.mock.calls.filter(([sql]) => sql === 'COMMIT').length;
            // After clear(), start() should not execute 60 per-session removeSession transactions.
            expect(startCommits).toBeLessThanOrEqual(2);

            db.upsert({ id: 'm-seed', sessionId: 's-0', seq: 1, createdAtMs: 1, text: 'seed message' });
            execSpy.mockClear();
            await indexer.reconcile(sessionIds);
            const reconcileCommits = execSpy.mock.calls.filter(([sql]) => sql === 'COMMIT').length;
            // Reconciling 60 sessions must batch removals into 1 transaction instead of 60.
            expect(reconcileCommits).toBeLessThanOrEqual(2);
        } finally {
            execSpy.mockRestore();
            await indexer.stop();
            db.close();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('centers NFKC-normalized non-ASCII snippets without running Intl.Segmenter over the whole document', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-home-search-cost-snippet-'));
        const db = await openHomeSearchDb({ dbPath: join(root, 'search.sqlite') });
        const text = `Réponse — 東京 ${'alpha beta gamma '.repeat(400)}UniqueNeedle42 ${'delta '.repeat(100)}`;
        db.upsert({ id: 'm-non-ascii', sessionId: 's-1', seq: 1, createdAtMs: 1, text });

        const { Segmenter } = Intl as typeof Intl & { Segmenter: { prototype: { segment(input: string): Iterable<unknown> } } };
        const segmentSpy = vi.spyOn(Segmenter.prototype, 'segment');
        try {
            const hits = db.search({ query: 'uniqueneedle42' });
            expect(hits).toHaveLength(1);
            expect(hits[0]!.snippet).toContain('UniqueNeedle42');
            expect(segmentSpy).not.toHaveBeenCalled();
        } finally {
            segmentSpy.mockRestore();
            db.close();
            await rm(root, { recursive: true, force: true });
        }
    });
});
