import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type DaemonDatabaseRow, type DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { startTelemetryCollector } from './collector.js';
import type { TelemetryAssignment } from './assignments.js';
import { createCaptureRuntime } from '../runtime.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
async function fixture() {
    const database = createCaptureSqliteFixture();
    for (const migration of captureMigrations) await migration.up(database.db);
    const runtime = await createCaptureRuntime({ database: database.db, publish: () => {},
        normalizeStatement: () => { throw new Error('No SQL in fixture'); } });
    return { ...database, runtime };
}

describe('production collector assignment lifecycle', () => {
    it('reports an unavailable inventory instead of silently retaining offline-removed data', async () => {
        const database = await fixture();
        let reads = 0;
        let failReads = false;
        const unavailable = await createCaptureRuntime({ database: { ...database.db, async query<T extends DaemonDatabaseRow>(statement: string, params?: readonly DaemonDatabaseValue[]) {
            if (failReads) throw new Error('storage_unavailable');
            return database.db.query<T>(statement, params);
        } },
            publish: () => {}, normalizeStatement: () => { throw new Error('No SQL in fixture'); } });
        try {
            failReads = true;
            await expect(startTelemetryCollector({ port: 0, runtime: unavailable,
                readAssignments: async () => { reads++; return []; }, subscribeAssignmentsChanged: () => () => {},
            })).rejects.toThrow('storage_unavailable');
            expect(reads).toBe(0);
        } finally { database.close(); }
    });

    it('uses the shared runtime, rotates on push and removes only withdrawn environment partitions', async () => {
        const database = await fixture();
        const { runtime } = database;
        for (const partition of ['environment:offline-removed', 'environment:A', 'environment:B', 'local-worktree']) {
            await runtime.store.write([{ id: partition, worktree: partition, kind: 'span', source: 'otlp', at: 1 }]);
        }
        let assignments: readonly TelemetryAssignment[] = [{ environmentId: 'A', tokenHash: hash('token-A') }, { environmentId: 'B', tokenHash: hash('token-B') }];
        let reads = 0;
        let notify: (() => Promise<void>) | undefined;
        let subscribed = 0;
        const collector = await startTelemetryCollector({ port: 0, runtime,
            readAssignments: async () => { reads++; return assignments; },
            subscribeAssignmentsChanged: refresh => { notify = refresh; subscribed++; return () => { subscribed--; }; },
        });
        const send = (token: string) => fetch(`${collector.endpoint()}/v1/traces`, {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: '{}',
        });
        try {
            expect(collector.endpoint()).toMatch(/^http:\/\/127\.0\.0\.1:/);
            expect(reads).toBe(1);
            expect(subscribed).toBe(1);
            expect(await runtime.store.listPartitions()).toEqual(['environment:A', 'environment:B', 'local-worktree']);
            expect((await send('token-A')).status).toBe(200);
            const originalEndpoint = collector.endpoint();
            assignments = [{ environmentId: 'A', tokenHash: hash('rotated-A') }, { environmentId: 'B', tokenHash: null }];
            await notify?.();
            expect(reads).toBe(2);
            expect(collector.endpoint()).toBe(originalEndpoint);
            expect((await send('token-A')).status).toBe(401);
            expect((await send('rotated-A')).status).toBe(200);
            expect(await runtime.store.listPartitions()).toContain('environment:B');
            assignments = [{ environmentId: 'B', tokenHash: null }];
            await notify?.();
            expect(await runtime.store.listPartitions()).toEqual(['environment:B', 'local-worktree']);
            expect((await send('rotated-A')).status).toBe(401);
            assignments = [];
            await notify?.();
            expect(collector.endpoint()).toBeNull();
            expect(await runtime.store.listPartitions()).toEqual(['local-worktree']);
            expect(reads).toBe(6);
        } finally { await collector.stop(); expect(subscribed).toBe(0); await runtime.ingest.settled(); database.close(); }
    });

    it.each([true, false])('reconciles offline withdrawals without scanning Worktrees (has current assignment: %s)', async (assigned) => {
        const database = await fixture();
        const { runtime } = database;
        const count = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows + 1;
        for (let i = 0; i < count; i++) {
            await database.db.execute('INSERT INTO captureSummaries(id,worktree,kind,source,at) VALUES(?,?,?,?,?)',
                ['query', JSON.stringify(['account', 'home', 'machine', 'project', `local-${i}`]), 'query', 'wire', 1]);
        }
        const markers = [{ findingId: 'finding-1', at: 100 }];
        await runtime.store.retainDatabaseFindings('environment:offline-finding-only', markers);
        await runtime.store.retainDatabaseFindings('environment:active', markers);
        const coverage = { lostObservations: 3, reason: 'next_batch_overflow' };
        await runtime.store.write(['environment:offline-coverage', 'environment:active'].map(worktree => ({
            id: 'coverage', worktree, kind: 'coverage', source: 'capture', at: 2, detail: coverage,
        })));
        const firstRead = database.queryRows.length;
        const collector = await startTelemetryCollector({ port: 0, runtime,
            readAssignments: async () => assigned ? [{ environmentId: 'active', tokenHash: hash('token-active') }] : [],
            subscribeAssignmentsChanged: () => () => {},
        });
        try {
            // Inventory returns three Environment partitions. Only withdrawals
            // read their own pre-clear coverage, including finding-only partitions.
            const [inventoryRows, ...coverageRows] = database.queryRows.slice(firstRead);
            expect(inventoryRows).toBe(3);
            expect(coverageRows.sort()).toEqual(assigned ? [0, 1] : [0, 1, 1]);
            expect(await runtime.store.existingDatabaseFindings('environment:offline-finding-only', ['finding-1'])).toEqual(new Set());
            expect((await runtime.store.existingDatabaseFindings('environment:active', ['finding-1'])).has('finding-1')).toBe(assigned);
            expect(await runtime.store.readCoverage('environment:offline-coverage')).toBeUndefined();
            expect((await runtime.store.readCoverage('environment:active'))?.coverage).toEqual(assigned ? coverage : undefined);
            expect(collector.endpoint() !== null).toBe(assigned);
            expect(await runtime.store.list({ worktree: JSON.stringify(['account', 'home', 'machine', 'project', 'local-0']), limit: 1 }))
                .toEqual([expect.objectContaining({ id: 'query' })]);
        } finally { await collector.stop(); await runtime.ingest.settled(); database.close(); }
    });

    it('coalesces overlapping concurrent misses into one read, fences sequential misses per change epoch, and resets on change event', async () => {
        const database = await fixture();
        const requests = 4;
        const missReadStarted = Promise.withResolvers<void>();
        const releaseMissRead = Promise.withResolvers<void>();
        const overlappingArrived = Promise.withResolvers<void>();
        const serving = { environmentId: 'A', tokenHash: hash('token-A') };
        let assignments: readonly TelemetryAssignment[] = [serving];
        let notify: (() => Promise<void>) | undefined;
        let overlapping = 0;
        let reads = 0;
        const runtime: typeof database.runtime = { ...database.runtime,
            acquireReceiver: options => database.runtime.acquireReceiver({ ...options, admit(request, signal) {
                const result = options.admit!(request, signal);
                if (request.headers.authorization === 'Bearer overlapping-unknown' && ++overlapping === requests) overlappingArrived.resolve();
                return result;
            } }),
        };
        const collector = await startTelemetryCollector({ port: 0, runtime,
            subscribeAssignmentsChanged: refresh => { notify = refresh; return () => {}; },
            readAssignments: async () => {
                reads++;
                const snapshot = assignments;
                if (reads === 2) {
                    missReadStarted.resolve();
                    await releaseMissRead.promise;
                }
                return snapshot;
            },
        });
        const send = (token: string) => fetch(`${collector.endpoint()}/v1/traces`, {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: '{}',
        });
        try {
            expect((await send('token-A')).status).toBe(200);
            expect(reads).toBe(1);
            // Overlapping concurrent unknown bearers coalesce into 1 single-flight read (not 2).
            const firstMiss = send('junk');
            await missReadStarted.promise;
            const concurrent = Promise.all(Array.from({ length: requests }, () => send('overlapping-unknown')));
            await overlappingArrived.promise;
            releaseMissRead.resolve();
            expect((await firstMiss).status).toBe(401);
            expect((await concurrent).map(response => response.status)).toEqual(Array(requests).fill(401));
            expect(reads).toBe(2);
            // Sequential unknown bearers in the same changeEpoch trigger 0 additional Home reads.
            for (let index = 0; index < requests; index++) {
                expect((await send(`unknown-${index}`)).status).toBe(401);
            }
            expect(reads).toBe(2);
            // A subscribeAssignmentsChanged event advances changeEpoch, reconciles, and resets the miss fence.
            assignments = [serving, { environmentId: 'A', tokenHash: hash('candidate-A') }];
            await notify?.();
            expect(reads).toBe(3);
            expect((await send('candidate-A')).status).toBe(200);
            expect(reads).toBe(3);
            // In the new epoch, at most 1 miss read runs, then subsequent misses are fenced again.
            expect((await send('unknown-after-change-0')).status).toBe(401);
            expect(reads).toBe(4);
            for (let index = 1; index < requests; index++) {
                expect((await send(`unknown-after-change-${index}`)).status).toBe(401);
            }
            expect(reads).toBe(4);
        } finally { releaseMissRead.resolve(); await collector.stop(); database.close(); }
    });

    it('reopens the miss fence when a change event arrives while a miss read is in flight', async () => {
        const database = await fixture();
        const missReadStarted = Promise.withResolvers<void>();
        const releaseMissRead = Promise.withResolvers<void>();
        const serving = { environmentId: 'A', tokenHash: hash('token-A') };
        let assignments: readonly TelemetryAssignment[] = [serving];
        let notify: (() => Promise<void>) | undefined;
        let reads = 0;
        const collector = await startTelemetryCollector({ port: 0, runtime: database.runtime,
            subscribeAssignmentsChanged: refresh => { notify = refresh; return () => {}; },
            readAssignments: async () => {
                reads++;
                const snapshot = assignments;
                if (reads === 2) {
                    missReadStarted.resolve();
                    await releaseMissRead.promise;
                }
                return snapshot;
            },
        });
        const send = (token: string) => fetch(`${collector.endpoint()}/v1/traces`, {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: '{}',
        });
        try {
            expect(reads).toBe(1);
            const staleMiss = send('junk');
            await missReadStarted.promise;
            assignments = [serving, { environmentId: 'A', tokenHash: hash('candidate-A') }];
            const changeHandled = notify?.();
            releaseMissRead.resolve();
            expect((await staleMiss).status).toBe(401);
            await changeHandled;
            expect(reads).toBe(3);
            expect((await send('candidate-A')).status).toBe(200);
            // Because changeEpoch advanced while the earlier miss read was in flight,
            // the new epoch still allows a single miss read for a pre-push candidate.
            assignments = [serving, { environmentId: 'A', tokenHash: hash('candidate-A') }, { environmentId: 'A', tokenHash: hash('candidate-B') }];
            expect((await send('candidate-B')).status).toBe(200);
            expect(reads).toBe(4);
        } finally { releaseMissRead.resolve(); await collector.stop(); database.close(); }
    });

    it('refuses a miss when the assignment read fails and recovers on a later request', async () => {
        const database = await fixture();
        let unavailable = false;
        let reads = 0;
        const collector = await startTelemetryCollector({ port: 0, runtime: database.runtime,
            subscribeAssignmentsChanged: () => () => {},
            readAssignments: async () => {
                reads++;
                if (unavailable) throw new Error('fixture Home unavailable');
                return [{ environmentId: 'A', tokenHash: hash('token-A') },
                    ...(reads > 1 ? [{ environmentId: 'A', tokenHash: hash('candidate-A') }] : [])];
            },
        });
        const send = (token: string) => fetch(`${collector.endpoint()}/v1/traces`, {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: '{}',
        });
        try {
            unavailable = true;
            expect((await send('candidate-A')).status).toBe(401);
            expect(reads).toBe(2);
            expect((await send('token-A')).status).toBe(200);
            expect(reads).toBe(2);
            unavailable = false;
            expect((await send('candidate-A')).status).toBe(200);
            expect(reads).toBe(3);
        } finally { await collector.stop(); database.close(); }
    });

    it('publishes only changed assignment snapshots, including a changed token', async () => {
        const database = await fixture();
        let tokenHash = hash('initial');
        const reconciled: (readonly TelemetryAssignment[])[] = [];
        const collector = await startTelemetryCollector({ port: 0, runtime: database.runtime,
            subscribeAssignmentsChanged: () => () => {},
            readAssignments: async () => [{ environmentId: 'A', tokenHash, capabilities: { exceptions: true } }],
            onAssignmentsReconciled: assignments => reconciled.push(assignments),
        });
        try {
            await collector.refresh();
            expect(reconciled).toHaveLength(1);
            tokenHash = hash('rotated');
            await collector.refresh();
            expect(reconciled).toHaveLength(2);
            expect(reconciled[1]?.[0]?.tokenHash).toBe(tokenHash);
        } finally { await collector.stop(); database.close(); }
    });

    it('keeps no receiver with zero assignments and opens on the next pushed assignment', async () => {
        const database = await fixture();
        let notify: (() => Promise<void>) | undefined;
        let assignments: readonly TelemetryAssignment[] = [];
        let reads = 0;
        const collector = await startTelemetryCollector({ port: 0, runtime: database.runtime,
            readAssignments: async () => { reads++; return assignments; },
            subscribeAssignmentsChanged: refresh => { notify = refresh; return () => {}; },
        });
        try {
            expect(collector.endpoint()).toBeNull();
            expect(reads).toBe(1);
            assignments = [{ environmentId: 'new', tokenHash: null }];
            await notify?.();
            expect(collector.endpoint()).toMatch(/^http:\/\/127\.0\.0\.1:/);
            expect(reads).toBe(2);
        } finally { await collector.stop(); database.close(); }
    });
});
