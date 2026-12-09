import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';

import { openHomeSearchDb } from './homeSearchDb';
import { startHomeSearchLifecycle } from './homeSearchLifecycle';

describe('W26-M Server Home search loop cost contracts', () => {
    it('reuses connection-local home_search_scope across consecutive keystrokes with identical session constraints and invalidates on scope changes', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-home-search-w26m-scope-'));
        const db = await openHomeSearchDb({ dbPath: join(root, 'search.sqlite') });
        try {
            db.upsertMany([
                { id: 'm-1', sessionId: 's-0', seq: 1, createdAtMs: 1, text: 'alpha beta gamma needle' },
                { id: 'm-2', sessionId: 's-999', seq: 5, createdAtMs: 2, text: 'alpha beta delta needle' },
            ]);
            const visibleSessions = Array.from({ length: 1_000 }, (_, index) => ({
                sessionId: `s-${index}`,
                maximumSeq: null,
            }));

            const runSpy = vi.spyOn(StatementSync.prototype, 'run');
            const queries = ['a*', 'al*', 'alp*', 'alph*', 'alpha'];
            for (const q of queries) {
                const hits = db.search({ query: q, sessionConstraints: visibleSessions, maxResults: 10 });
                expect(hits.map((hit) => hit.id).sort()).toEqual(['m-1', 'm-2']);
            }
            const runsForFiveKeystrokes = runSpy.mock.calls.length;
            runSpy.mockRestore();

            // First search populates home_search_scope (1 DELETE + ceil(1000/450)=3 INSERTs = 4 runs).
            // Consecutive 4 keystrokes with identical constraints must execute 0 scope writes.
            expect(runsForFiveKeystrokes).toBeLessThanOrEqual(4);

            // Real scope revocation / ceiling reduction must immediately invalidate and exclude hidden rows.
            const narrowed = visibleSessions.map((entry) =>
                entry.sessionId === 's-999' ? { sessionId: 's-999', maximumSeq: 4 } : entry,
            );
            const narrowedHits = db.search({ query: 'alpha', sessionConstraints: narrowed, maxResults: 10 });
            expect(narrowedHits.map((hit) => hit.id)).toEqual(['m-1']);
        } finally {
            db.close();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('avoids unbounded prepared statement compilation across varying medium session counts', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-home-search-w26m-stmt-'));
        const db = await openHomeSearchDb({ dbPath: join(root, 'search.sqlite') });
        try {
            db.upsert({ id: 'm-1', sessionId: 's-0', seq: 1, createdAtMs: 1, text: 'command palette latency target' });

            const preparedSqls: string[] = [];
            const originalPrepare = DatabaseSync.prototype.prepare;
            const prepareSpy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
                preparedSqls.push(sql);
                return originalPrepare.call(this, sql);
            });
            try {
                for (let count = 50; count < 60; count += 1) {
                    const constraints = Array.from({ length: count }, (_, index) => ({
                        sessionId: `s-${index}`,
                        maximumSeq: null,
                    }));
                    const hits = db.search({ query: 'latency', sessionConstraints: constraints, maxResults: 5 });
                    expect(hits.map((hit) => hit.id)).toEqual(['m-1']);
                }
            } finally {
                prepareSpy.mockRestore();
            }

            const ftsSelectPrepares = preparedSqls.filter((sql) => sql.includes('FROM home_search_fts'));
            // Previously prepared 10 distinct WITH authorized_sessions(VALUES ...) statements.
            expect(ftsSelectPrepares.length).toBeLessThanOrEqual(2);
        } finally {
            db.close();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('keeps homeSearchLifecycle.prepare settled without redundant reconciliation on repeated identical visible session sets', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-home-search-w26m-lifecycle-'));
        let canonicalReads = 0;
        const lifecycle = startHomeSearchLifecycle({
            dbPath: join(root, 'search.sqlite'),
            homeServerIdentityId: 'home-1',
            storagePolicy: 'plaintext_only',
            readCanonicalMessagesPage: async ({ sessionIds }) => {
                canonicalReads += 1;
                return {
                    messages: sessionIds.includes('s-1')
                        ? [{
                            id: 'm-1',
                            sessionId: 's-1',
                            seq: 1,
                            createdAtMs: 100,
                            role: 'user',
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'steady search needle' } } },
                        }]
                        : [],
                };
            },
        });
        try {
            const visibleIds = Array.from({ length: 200 }, (_, index) => `s-${index}`);
            await lifecycle.prepare(visibleIds);
            const readsAfterColdPrepare = canonicalReads;
            for (let i = 0; i < 5; i += 1) {
                await lifecycle.prepare(visibleIds);
                const res = lifecycle.search({
                    v: 1,
                    query: 'needle',
                    scope: { type: 'global' },
                    mode: 'auto',
                }, {
                    visibleSessions: visibleIds.map((sessionId) => ({ sessionId, maximumSeq: null })),
                });
                expect(res.ok).toBe(true);
                if (res.ok) expect(res.hits).toHaveLength(1);
            }
            expect(canonicalReads).toBe(readsAfterColdPrepare);
        } finally {
            await lifecycle.stop();
            await rm(root, { recursive: true, force: true });
        }
    });
});
