import { createHash } from 'node:crypto';
import { DATABASE_TEST_TIMEOUT_MS } from '../../../../scripts/testing/vitestDatabaseTimeout';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StorageTransaction } from '@happier-dev/plugin-sdk/storage';
import { createCaptureBackgroundOwner } from './background.js';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { createCaptureRuntime } from './runtime.js';
import { captureMigrations } from './store/capture.js';
import { createCaptureSqliteFixture } from './testing/sqlite.js';
import { createTelemetryAssignments } from './telemetry/assignments.js';
import { createCaptureSelectedSourceReaders } from './actions.js';
import { DatabaseCaptureQueryGetResultV1Schema, DatabaseCaptureStatusResultV1Schema } from '@happier-dev/database-protocol';

const partition = 'environment:production';
const token = 'fixture-exporter-token';
function body(index: number) { return { resourceSpans: [{ scopeSpans: [{ spans: [{
    traceId: '1234567890abcdef1234567890abcdef', spanId: String(index).padStart(16, '0'),
    kind: 3, name: 'database', startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000000001000000',
    attributes: [{ key: 'db.statement', value: { stringValue: 'SELECT 1' } }],
}] }] }] }; }
async function fixture() {
    const f = createCaptureSqliteFixture();
    for (const migration of captureMigrations) await migration.up(f.db);
    const runtime = await createCaptureRuntime({ database: f.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish: () => {} });
    const assignments = createTelemetryAssignments();
    assignments.replace([{ environmentId: 'production', tokenHash: createHash('sha256').update(token).digest('hex') }]);
    return { ...f, runtime, assignments };
}
function post(endpoint: string, index: number) {
    return fetch(endpoint + '/v1/traces', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(body(index)) });
}

describe('authenticated collector writer admission through HTTP and SQLite', () => {
    it('wakes finding demand only when a trace changes in the committed capture store', async () => {
        const f = await fixture();
        let wakes = 0;
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition },
            admit: request => f.assignments.admit(request), onTraceBatchCommitted: () => { wakes++; } });
        try {
            expect((await post(receiver.endpoint, 1)).status).toBe(200);
            expect(wakes).toBe(1);
            expect((await post(receiver.endpoint, 1)).status).toBe(200);
            expect.soft(wakes).toBe(1);
            expect((await post(receiver.endpoint, 2)).status).toBe(200);
            expect(wakes).toBe(2);
        } finally { await receiver.release(); f.close(); }
    });

    it('reports the latest retained sample for each Environment capability independently', async () => {
        const f = await fixture();
        f.assignments.replace([{ environmentId: 'production', tokenHash: createHash('sha256').update(token).digest('hex'),
            capabilities: { metrics: true, appLlmCost: true, exceptions: true } }]);
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => f.assignments.admit(request) });
        const source = { kind: 'environment', serverId: 'home', environmentId: 'production' } as const;
        const status = createCaptureSelectedSourceReaders({ source, partition, runtime: f.runtime }).captureStatus;
        const postSignal = (signal: 'metrics' | 'traces', payload: unknown) => fetch(receiver.endpoint + '/v1/' + signal, {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
            body: JSON.stringify(payload),
        });
        try {
            expect((await post(receiver.endpoint, 1)).status).toBe(200);
            expect(await status({ source })).toMatchObject({ ok: true, capabilityLastSampleAt: {
                metrics: null, appLlmCost: null, exceptions: null,
            } });
            expect((await postSignal('metrics', { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'runtime.heap',
                gauge: { dataPoints: ['1700000020000000000', '1700000010000000000'].map(timeUnixNano => ({ timeUnixNano, asInt: '42' })) },
            }] }] }] })).status).toBe(200);
            expect((await postSignal('traces', { resourceSpans: [{ scopeSpans: [{ spans: [{
                traceId: '1234567890abcdef1234567890abcdef', spanId: '0000000000000002',
                kind: 3, name: 'chat', startTimeUnixNano: '1700000030000000000', endTimeUnixNano: '1700000030001000000',
                attributes: [{ key: 'gen_ai.request.model', value: { stringValue: 'fixture-model' } },
                    { key: 'gen_ai.operation.name', value: { stringValue: 'chat' } },
                    { key: 'gen_ai.usage.input_tokens', value: { intValue: '8' } }],
                events: [{ timeUnixNano: '1700000030000500000', name: 'exception',
                    attributes: [{ key: 'exception.type', value: { stringValue: 'FixtureError' } }] }],
            }] }] }] })).status).toBe(200);
            expect(await status({ source })).toMatchObject({ ok: true, capabilityLastSampleAt: {
                metrics: 1700000020000, appLlmCost: 1700000030000, exceptions: 1700000030000,
            } });
        } finally {
            await receiver.release();
            f.close();
        }
    });

    it('reports the selected Environment’s latest accepted observation through capture status', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => f.assignments.admit(request) });
        const source = { kind: 'environment', serverId: 'home', environmentId: 'production' } as const;
        const status = createCaptureSelectedSourceReaders({ source, partition, runtime: f.runtime }).captureStatus;
        try {
            f.runtime.ingest.recordLoss(partition, 'invalid_telemetry');
            await f.runtime.ingest.write([{ id: 'other', worktree: 'environment:other', kind: 'span', source: 'otlp', at: 1700000000001 }]);
            expect(await status({ source })).toMatchObject({ ok: true, lastReceivedAt: null });
            expect((await post(receiver.endpoint, 1)).status).toBe(200);
            expect(await status({ source })).toMatchObject({ ok: true, lastReceivedAt: 1700000000000 });
            await f.runtime.clear(partition);
            expect(await status({ source })).toMatchObject({ ok: true, lastReceivedAt: null });
        } finally { await receiver.release(); f.close(); }
    });

    it('looks up only retained App LLM calls and opens the selected call’s exact trace', async () => {
        const f = await fixture();
        const source = { kind: 'environment', serverId: 'home', environmentId: 'production' } as const;
        const reads = createCaptureSelectedSourceReaders({ source, partition, runtime: f.runtime });
        const tokens = { input: 12, output: 3, total: null, reasoning: null, cacheRead: null, cacheWrite: null };
        const genAi = { provider: 'example', requestedModel: null, modelId: 'test-model', operation: 'chat',
            tokens, tokenCategories: null, reportedCost: { amount: 0.002, currency: 'USD' } };
        const span = { worktree: partition, kind: 'span', source: 'otlp', spanKind: 2,
            at: 1000, serviceName: 'api', serviceVersion: 'v2' } as const;
        try {
            await f.runtime.ingest.write([
                { ...span, id: 'first', traceId: 'trace-a', genAi },
                { ...span, id: 'selected', at: 1001, traceId: 'trace-b', genAi },
                { ...span, id: 'ordinary', at: 1002, traceId: 'ordinary' },
                { ...span, id: 'neighbor', traceId: 'wrong-env', worktree: 'environment:neighbor', genAi },
                { ...span, id: 'older-release', traceId: 'wrong-version', serviceVersion: 'v1', genAi },
                { ...span, id: 'outside-window', at: 2000, traceId: 'wrong-window', genAi },
            ]);
            const input = { source, page: { limit: 2 }, since: 1000, until: 2000,
                appLlmCalls: { serviceName: 'api', serviceVersion: 'v2' } };
            const listed = await reads.listCapturedTraces(input);
            expect(listed.items.map(call => [call.id, call.traceId])).toEqual([['selected', 'trace-b'], ['first', 'trace-a']]);
            expect(listed.items[0]).toMatchObject({ serviceVersion: 'v2', genAi });
            const selected = listed.items.find(call => call.id === 'selected');
            if (!selected?.traceId) throw new Error('Expected the selected retained call’s trace');
            expect(await reads.getCapturedTrace({ source, traceId: selected.traceId, page: { limit: 5 } })).toMatchObject({
                traceId: 'trace-b', summaries: [{ id: 'selected' }],
            });
        } finally { f.close(); }
    });

    it('returns redacted log bodies at rest from one authenticated batch and one list query', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => f.assignments.admit(request) });
        try {
            const response = await fetch(receiver.endpoint + '/v1/logs', { method: 'POST', headers: {
                'content-type': 'application/json', authorization: 'Bearer ' + token,
            }, body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: Array.from({ length: 5 }, (_, index) => ({
                timeUnixNano: String(index + 1), body: { stringValue: `request-${index} Authorization: Bearer super-secret-token\nsecond line` },
            })) }] }] }) });
            expect(response.status).toBe(200);
            f.statements.length = 0;
            const rows = await f.runtime.store.list({ worktree: partition, kind: 'log', limit: 10 });
            expect(rows).toHaveLength(5);
            expect(f.statements).toHaveLength(1);
            for (const row of rows) {
                expect(row.bodyPrefix).toContain('request-');
                expect(row.bodyPrefixTruncated).toBe(true);
                expect(row.bodyPrefix).not.toContain('super-secret-token');
                expect(row.bodyPrefix).not.toContain('second line');
            }
            const source = { kind: 'environment', serverId: 'home', environmentId: 'production' } as const;
            const reads = createCaptureSelectedSourceReaders({ source, partition, runtime: f.runtime });
            const detail = DatabaseCaptureQueryGetResultV1Schema.parse(await reads.getCapturedQuery({ source, id: rows[0]!.id }));
            expect(detail).toMatchObject({ ok: true, detail: { secretMasking: 'incomplete' } });
            expect(JSON.stringify(detail)).not.toContain('super-secret-token');
            expect(JSON.stringify(detail)).toContain('second line');
        } finally { await receiver.release(); f.close(); }
    });

    it('waits before reading concurrent bodies and acknowledges only committed batches', async () => {
        const f = await fixture(), requests: IncomingMessage[] = [];
        const exporterCount = 20;
        let admitted = () => {};
        const allAdmitted = new Promise<void>(resolve => { admitted = resolve; });
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => {
            requests.push(request); if (requests.length === exporterCount) admitted(); return f.assignments.admit(request);
        } });
        let held: ReturnType<typeof f.holdNextCommit> | undefined;
        const responses: Promise<Response>[] = [];
        try {
            expect((await post(receiver.endpoint, 1)).status).toBe(200);
            expect(await f.runtime.store.list({ worktree: partition, kind: 'query', limit: 10 })).toHaveLength(1);
            requests.length = 0;
            held = f.holdNextCommit();
            let firstAcknowledged = false;
            responses.push(post(receiver.endpoint, 2).then(response => { firstAcknowledged = true; return response; }));
            await held.entered;
            for (let index = 3; index < exporterCount + 2; index++) responses.push(post(receiver.endpoint, index));
            await allAdmitted;
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(firstAcknowledged).toBe(false);
            expect(requests.slice(1).every(request => !request.readableDidRead)).toBe(true);
            expect(requests.slice(1).some(request => request.readableFlowing === true)).toBe(false);
            held.release();
            for (const response of await Promise.all(responses)) { expect(response.status).toBe(200); expect(await response.json()).toEqual({}); }
            expect(await f.runtime.store.list({ worktree: partition, kind: 'query', limit: exporterCount + 1 })).toHaveLength(exporterCount + 1);
            expect(f.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 0, reason: null });
        } finally { held?.release(); await Promise.allSettled(responses); await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
    });

    it('releases the writer when an authenticated exporter aborts while waiting', async () => {
        const f = await fixture();
        let admitted = () => {}, waiting: IncomingMessage | undefined;
        const queued = new Promise<void>(resolve => { admitted = resolve; });
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => {
            if (waiting === undefined) waiting = request;
            else { waiting = request; admitted(); }
            return f.assignments.admit(request);
        } });
        const held = f.holdNextCommit();
        const first = post(receiver.endpoint, 1);
        await held.entered;
        const payload = JSON.stringify(body(2));
        const client = httpRequest(receiver.endpoint + '/v1/traces', { method: 'POST', headers: {
            'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), authorization: 'Bearer ' + token,
        } });
        client.on('error', () => {});
        client.write(payload.slice(0, 10));
        try {
            await queued;
            if (!waiting) throw new Error('Missing queued request');
            const aborted = new Promise<void>(resolve => waiting?.once('aborted', resolve));
            client.destroy();
            await aborted;
            expect(waiting.aborted).toBe(true);
            held.release();
            expect((await first).status).toBe(200);
            await new Promise<void>(resolve => setImmediate(resolve));
            let settled = false;
            void f.runtime.ingest.settled().then(() => { settled = true; });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(settled).toBe(true);
            expect((await post(receiver.endpoint, 3)).status).toBe(200);
        } finally { held.release(); client.destroy(); await first; await receiver.release(); f.close(); }
    });

    it('returns 507 on quota exhaustion and recovers on the next successful write without Clear', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => f.assignments.admit(request) });
        const source = { kind: 'environment', serverId: 'home', environmentId: 'production' } as const;
        const read = createCaptureSelectedSourceReaders({ source, partition, runtime: f.runtime }).captureStatus;
        const status = async () => DatabaseCaptureStatusResultV1Schema.parse(await read({ source }));
        const gap = { lostObservations: 2, reason: 'daemon_database_quota_exceeded' };
        try {
            expect((await post(receiver.endpoint, 1)).status).toBe(200);
            f.failWrites('daemon_database_quota_exceeded');
            const failed = await post(receiver.endpoint, 2);
            expect(failed.status).toBe(507);
            expect(await failed.json()).toMatchObject({ code: 8, message: 'collector storage full' });
            const secondFailed = await post(receiver.endpoint, 3);
            expect(secondFailed.status).toBe(507);
            expect(await secondFailed.json()).toMatchObject({ code: 8, message: 'collector storage full' });
            expect.soft(await status()).toMatchObject({ ok: true, storageFull: true, coverage: gap });
            // Disk recovers without Clear, retention, or restart.
            f.failWrites(null);
            expect((await post(receiver.endpoint, 3)).status).toBe(200);
            const recovered = await status();
            expect.soft(recovered).not.toHaveProperty('storageFull');
            expect.soft(recovered).toMatchObject({ ok: true, coverage: gap });
            expect.soft(await f.runtime.store.detail(partition, 'coverage')).toEqual(gap);
            await f.runtime.clear(partition);
            expect(f.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 0, reason: null });
            expect((await post(receiver.endpoint, 4)).status).toBe(200);
            expect((await f.runtime.store.list({ worktree: partition, kind: 'query', limit: 10 })).map(row => row.spanId).sort()).toEqual(['0000000000000004']);
        } finally { await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
    });

    it('reopens the latest refused-export gap before any successful write and clears it durably', { timeout: DATABASE_TEST_TIMEOUT_MS }, async () => {
        const directory = await mkdtemp(join(tmpdir(), 'capture-refused-gap-'));
        const path = join(directory, 'capture.sqlite');
        const lifetime = new AbortController();
        // The daemon KV API is a separate persistence boundary from the quota-limited SQLite store.
        const values = new Map<string, Awaited<ReturnType<StorageTransaction['get']>>>();
        const kv: StorageTransaction = {
            async get<T extends Parameters<StorageTransaction['set']>[1]>(key: string) { return (values.get(key) ?? null) as T | null; },
            async set(key, value) { values.set(key, value); },
            async delete(key) { values.delete(key); },
        };
        async function open(db: ReturnType<typeof createCaptureSqliteFixture>['db']) {
            const daemon = { ...kv, database: async () => db };
            return createCaptureBackgroundOwner().acquireRuntime({ signal: lifetime.signal, services: { storage: { daemon } } });
        }
        try {
            const first = createCaptureSqliteFixture(path);
            try {
                for (const migration of captureMigrations) await migration.up(first.db);
                const lease = await open(first.db);
                const assignments = createTelemetryAssignments();
                assignments.replace([{ environmentId: 'production', tokenHash: createHash('sha256').update(token).digest('hex') }]);
                const receiver = await lease.runtime.acquireReceiver({ port: 0, context: { partition },
                    admit: request => assignments.admit(request) });
                try {
                    lease.runtime.ingest.recordLoss(partition, 'invalid_telemetry', 6);
                    expect((await post(receiver.endpoint, 1)).status).toBe(200);
                    first.failWrites('daemon_database_quota_exceeded');
                    for (const index of [2, 3]) expect((await post(receiver.endpoint, index)).status).toBe(507);
                } finally { await receiver.release(); await lease.release(); }
            } finally { first.close(); }

            const reopened = createCaptureSqliteFixture(path);
            try {
                const restored = await open(reopened.db);
                try {
                    expect(await restored.runtime.ingest.readCoverage(partition)).toEqual({
                        lostObservations: 8, reason: 'daemon_database_quota_exceeded',
                    });
                    expect(await restored.runtime.store.list({ worktree: partition, kind: 'query', limit: 10 }))
                        .toMatchObject([{ spanId: '0000000000000001' }]);
                    await restored.runtime.clear(partition);
                } finally { await restored.release(); }
                const cleared = await open(reopened.db);
                try { expect(cleared.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 0, reason: null }); }
                finally { await cleared.release(); }
            } finally { reopened.close(); }
        } finally { lifetime.abort(); await rm(directory, { recursive: true, force: true }); }
    });

    it('retains both gaps when deployed capture recovers after exhausting the shared store', async () => {
        const f = await fixture();
        const localPartition = 'local-worktree';
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => f.assignments.admit(request) });
        try {
            f.failWrites('daemon_database_quota_exceeded');
            // Local Capture hits quota first on the shared runtime.
            await f.runtime.ingest.exclusive(() => f.runtime.ingest.write([
                { id: 'local-1', worktree: localPartition, kind: 'query', source: 'wire', at: 1 },
            ]));
            expect(f.runtime.ingest.coverage(localPartition)).toEqual({ lostObservations: 1, reason: 'daemon_database_quota_exceeded' });
            // Deployed upload still reaches the writer, returns 507, and records loss against its own Environment.
            const deployedFailed = await post(receiver.endpoint, 1);
            expect(deployedFailed.status).toBe(507);
            expect(f.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 1, reason: 'daemon_database_quota_exceeded' });
            // Once storage recovers, both partitions retain their loss evidence.
            f.failWrites(null);
            expect((await post(receiver.endpoint, 2)).status).toBe(200);
            expect(f.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 1, reason: 'daemon_database_quota_exceeded' });
            expect(f.runtime.ingest.coverage(localPartition)).toEqual({ lostObservations: 1, reason: 'daemon_database_quota_exceeded' });
        } finally { await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
    });

    it('returns 503 only after the actual persistent store reports a failure', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => f.assignments.admit(request) });
        try {
            expect((await post(receiver.endpoint, 1)).status).toBe(200);
            f.failWrites('SQLITE_IOERR');
            expect((await post(receiver.endpoint, 2)).status).toBe(503);
            expect(f.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 1, reason: 'SQLITE_IOERR' });
        } finally { await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
    });

    it('refuses a retired Environment at commit after its admitted upload has started', async () => {
        const f = await fixture();
        const reading = Promise.withResolvers<void>();
        const received = Promise.withResolvers<number | undefined>();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => {
            request.on('newListener', event => { if (event === 'data') reading.resolve(); });
            return f.assignments.admit(request);
        } });
        const upload = httpRequest(`${receiver.endpoint}/v1/traces`, { method: 'POST', headers: {
            'content-type': 'application/json', authorization: 'Bearer ' + token,
        } }, response => { response.resume(); received.resolve(response.statusCode); });
        upload.on('error', received.reject);
        const payload = JSON.stringify(body(1));
        upload.write(payload.slice(0, 10));
        try {
            await reading.promise;
            f.assignments.replace([]);
            await f.runtime.clear(partition);
            upload.end(payload.slice(10));
            expect(await received.promise).toBe(503);
            expect(await f.runtime.store.list({ worktree: partition, limit: 10 })).toEqual([]);
        } finally { upload.destroy(); await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
    });

    it('deduplicates retried OTLP logs and log exceptions deterministically when log.record.uid is omitted while keeping identical records within one batch', async () => {
        const f = await fixture();
        f.assignments.replace([{ environmentId: 'production', tokenHash: createHash('sha256').update(token).digest('hex'),
            capabilities: { exceptions: true } }]);
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => f.assignments.admit(request) });
        const payload = {
            resourceLogs: [{
                resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] },
                scopeLogs: [{
                    logRecords: [
                        { timeUnixNano: '1700000000000000000', severityNumber: 9, body: { stringValue: 'first line' } },
                        { timeUnixNano: '1700000000000000000', severityNumber: 9, body: { stringValue: 'repeated line' } },
                        { timeUnixNano: '1700000000000000000', severityNumber: 9, body: { stringValue: 'repeated line' } },
                        {
                            timeUnixNano: '1700000001000000000', severityNumber: 17, body: { stringValue: 'boom' },
                            attributes: [
                                { key: 'exception.type', value: { stringValue: 'Error' } },
                                { key: 'exception.message', value: { stringValue: 'disk full' } },
                            ],
                        },
                    ],
                }],
            }],
        };
        const sendLogs = () => fetch(`${receiver.endpoint}/v1/logs`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
            body: JSON.stringify(payload),
        });
        try {
            expect((await sendLogs()).status).toBe(200);
            expect((await sendLogs()).status).toBe(200);
            const logs = await f.runtime.store.list({ worktree: partition, kind: 'log', limit: 20 });
            expect(logs).toHaveLength(4);
            const groups = await f.runtime.store.exceptionGroups({ worktree: partition, limit: 10 });
            expect(groups).toHaveLength(1);
            expect(groups[0]!.count).toBe(1);
        } finally { await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
    });

    it('hashes secret-bearing log.record.uid at normalization so retries deduplicate without retaining raw secrets in storage', async () => {
        const f = await fixture();
        f.assignments.replace([{ environmentId: 'production', tokenHash: createHash('sha256').update(token).digest('hex'),
            capabilities: { exceptions: true } }]);
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition }, admit: request => f.assignments.admit(request) });
        const secretUid = 'Bearer secret-uid-token-999';
        const payload = {
            resourceLogs: [{
                resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] },
                scopeLogs: [{
                    logRecords: [{
                        timeUnixNano: '1700000002000000000', severityNumber: 17, body: { stringValue: 'failed' },
                        attributes: [
                            { key: 'log.record.uid', value: { stringValue: secretUid } },
                            { key: 'exception.type', value: { stringValue: 'Error' } },
                            { key: 'exception.message', value: { stringValue: 'boom' } },
                        ],
                    }],
                }],
            }],
        };
        const sendLogs = () => fetch(`${receiver.endpoint}/v1/logs`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
            body: JSON.stringify(payload),
        });
        try {
            expect((await sendLogs()).status).toBe(200);
            expect((await sendLogs()).status).toBe(200);
            const logs = await f.runtime.store.list({ worktree: partition, kind: 'log', limit: 10 });
            expect(logs).toHaveLength(1);
            const detail = await f.runtime.store.detail(partition, logs[0]!.id);
            const groups = await f.runtime.store.exceptionGroups({ worktree: partition, limit: 10 });
            expect(groups).toHaveLength(1);
            expect(groups[0]!.count).toBe(1);
            const persisted = JSON.stringify({ logs, detail, groups });
            expect(persisted).not.toContain('secret-uid-token-999');
        } finally { await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
    });
});
