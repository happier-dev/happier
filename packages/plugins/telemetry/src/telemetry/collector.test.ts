import type { DaemonDatabaseRow, DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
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

    it('admits candidate preflights through one trailing read and reads once per sequential miss', async () => {
        const database = await fixture();
        const requests = 4;
        const staleReadStarted = Promise.withResolvers<void>();
        const releaseStaleRead = Promise.withResolvers<void>();
        const preflightsArrived = Promise.withResolvers<void>();
        const serving = { environmentId: 'A', tokenHash: hash('token-A') };
        let assignments: readonly TelemetryAssignment[] = [serving];
        let preflights = 0;
        let reads = 0;
        const runtime: typeof database.runtime = { ...database.runtime,
            acquireReceiver: options => database.runtime.acquireReceiver({ ...options, admit(request, signal) {
                const result = options.admit!(request, signal);
                if (request.headers.authorization === 'Bearer candidate-A' && ++preflights === requests) preflightsArrived.resolve();
                return result;
            } }),
        };
        const collector = await startTelemetryCollector({ port: 0, runtime, subscribeAssignmentsChanged: () => () => {},
            readAssignments: async () => {
                reads++;
                const snapshot = assignments;
                if (reads === 2) {
                    staleReadStarted.resolve();
                    await releaseStaleRead.promise;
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
            const junk = send('junk');
            await staleReadStarted.promise;
            assignments = [serving, { environmentId: 'A', tokenHash: hash('candidate-A') }];
            const concurrent = Promise.all(Array.from({ length: requests }, () => send('candidate-A')));
            await preflightsArrived.promise;
            releaseStaleRead.resolve();
            expect((await junk).status).toBe(401);
            expect((await concurrent).map(response => response.status)).toEqual(Array(requests).fill(200));
            expect(reads - 2).toBe(1);
            for (let index = 0; index < requests; index++) {
                expect((await send(`unknown-${index}`)).status).toBe(401);
            }
            expect(reads - 3).toBe(requests);
        } finally { releaseStaleRead.resolve(); await collector.stop(); database.close(); }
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
