import { DATABASE_TEST_TIMEOUT_MS } from '../../../../scripts/testing/vitestDatabaseTimeout';
import { describe, expect, it, vi } from 'vitest';
import { Hash } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { gzipSync } from 'node:zlib';
import protobuf from 'protobufjs';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { createCanonicalJsonSigningInput } from '@happier-dev/plugin-sdk';
import type { PluginWorktreeDatabaseMemberV1 } from '@happier-dev/plugin-sdk/database';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { CapturedDatabaseFindingV1Schema } from '@happier-dev/database-protocol';
import { otlpSchema } from './otlp/schema.js';
import { createCaptureRuntime } from './runtime.js';
import { readKeyFlowWindow } from './health.js';
import { createCaptureReader } from './read.js';
import { countCapturedQueryExecutions } from './analysis/requests.js';
import { captureMigrations } from './store/capture.js';
import { createCaptureSqliteFixture } from './testing/sqlite.js';
import instrumentedNodeApp from './testing/instrumentedNodeApp.traces.json' with { type: 'json' };
import { createDatabaseFindingPublisher, selectWorktreeFindingSubjects } from './telemetry/databaseFindings.js';

import { setTimeout as delay } from 'node:timers/promises';

const partition = 'account/machine/project/worktree';
const traceId = '1234567890abcdef1234567890abcdef';
const spanId = '1234567890abcdef';
const sql = "SELECT name FROM users WHERE password = 'private-password'";
const worktreeSourceScope = { serverId: 'home', machineId: 'machine' };
const worktreeSource = { kind: 'worktree', ...worktreeSourceScope, projectId: 'project', workspaceId: 'worktree' } as const;
const worktreeDatabaseMember = { kind: 'worktree', accountId: 'account', installationId: 'install', projectKey: 'project',
    workspace: { ...worktreeSourceScope, workspaceId: 'worktree', rootPath: '/worktree' },
    source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
} satisfies PluginWorktreeDatabaseMemberV1;
const worktreeDatabaseMemberKey = createCanonicalJsonSigningInput(worktreeDatabaseMember);
const worktreeFindingSubjects = new Map([[worktreeDatabaseMemberKey,
    async () => ({ subject: projectAutomationDatabaseFindingSubjectV1(worktreeSource.serverId, worktreeDatabaseMember) })]]);
function traceRequest(id = spanId) {
    return { resourceSpans: [{ resource: { attributes: [
        { key: 'service.version', value: { stringValue: 'build-123' } },
        { key: 'deployment.environment.name', value: { stringValue: 'staging' } },
        { key: 'deployment.environment', value: { stringValue: 'legacy-staging' } },
    ] }, scopeSpans: [{ spans: [{ traceId, spanId: id, name: sql, kind: 3,
        startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000000001000000',
        attributes: [{ key: 'db.statement', value: { stringValue: sql } },
            { key: 'db.query.parameter.password', value: { stringValue: 'private-password' } }],
    }] }] }] };
}

async function fixture(normalizeStatement = createPostgresqlObservationNormalizer()) {
    const sqlite = createCaptureSqliteFixture();
    for (const migration of captureMigrations) await migration.up(sqlite.db);
    const publications: string[][] = [];
    const runtime = await createCaptureRuntime({ database: sqlite.db, publish: keys => publications.push([...keys]),
        normalizeStatement,
    });
    return { ...sqlite, runtime, publications };
}

async function post(endpoint: string, signal: 'traces' | 'logs' | 'metrics', body: unknown) {
    return fetch(`${endpoint}/v1/${signal}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

describe('capture runtime through real HTTP and SQLite', () => {
    it('shows the requests, queries and N+1 of an unprepared app that only uses the OpenTelemetry http and pg instrumentations', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition } });
        try {
            // One recorded export, as sent: `GET /orders` runs one query, `GET /customers` runs one for its list and one per row.
            expect((await post(receiver.endpoint, 'traces', instrumentedNodeApp)).status).toBe(200);
            await f.runtime.ingest.settled();
            const reader = createCaptureReader(f.runtime.store);
            const endpoints = await reader.endpoints({ worktree: partition, limit: 10, pageSize: 100 });
            expect(endpoints.map(({ method, route }) => `${method} ${route}`).sort()).toEqual(['GET /customers', 'GET /orders']);
            const requests = (await f.runtime.store.list({ worktree: partition, limit: 100 })).filter(row => row.endpointRoute);
            const queries = Object.fromEntries(await Promise.all(requests.map(async ({ endpointRoute, traceId: requestTrace }) => {
                const request = await reader.trace({ worktree: partition, traceId: requestTrace!, pageSize: 100 });
                return [endpointRoute, { count: countCapturedQueryExecutions(request.summaries), repeated: request.repeatedQueries.map(({ kind, repetitionCount, shape: repeatedShape }) => ({ kind, repetitionCount, repeatedShape })) }];
            })));
            expect(queries).toEqual({
                '/orders': { count: 1, repeated: [] },
                '/customers': { count: 13, repeated: [{ kind: 'suspected_n_plus_one', repetitionCount: 12,
                    repeatedShape: expect.stringContaining('from insights_probe_customers where order_id =') }] },
            });
        } finally { await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
    });
    it('decodes an admitted gzip export while the Capture writer is busy', async () => {
        const normalizeStatement = vi.fn(createPostgresqlObservationNormalizer());
        const f = await fixture(normalizeStatement);
        const held = Promise.withResolvers<void>();
        const releaseWriter = Promise.withResolvers<void>();
        const writer = f.runtime.ingest.exclusive(async () => { held.resolve(); await releaseWriter.promise; });
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition },
            admit: () => ({ accepted: true, context: { partition } }) });
        await held.promise;
        const pending = fetch(`${receiver.endpoint}/v1/traces`, { method: 'POST', headers: {
            'content-type': 'application/json', 'content-encoding': 'gzip',
        }, body: gzipSync(JSON.stringify(traceRequest())) });
        try {
            await vi.waitFor(() => expect(normalizeStatement).toHaveBeenCalledTimes(1));
            expect(await f.runtime.store.list({ worktree: partition, kind: 'query', limit: 1 })).toEqual([]);
        } finally {
            releaseWriter.resolve();
            try {
                await writer;
                expect((await pending).status).toBe(200);
            } finally { await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
        }
    });

    it('persists wire observations while an admitted exporter is still uploading', async () => {
        const f = await fixture();
        const admitted = Promise.withResolvers<void>();
        const received = Promise.withResolvers<number | undefined>();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition },
            admit() { admitted.resolve(); return { accepted: true, context: { partition } }; } });
        const upload = request(`${receiver.endpoint}/v1/traces`, { method: 'POST', headers: { 'content-type': 'application/json' } },
            response => { response.resume(); received.resolve(response.statusCode); });
        upload.on('error', received.reject);
        upload.write('{');
        try {
            await admitted.promise;
            // Let the receiver enter the body read with the connection still open.
            await new Promise<void>(resolve => setImmediate(resolve));
            f.runtime.observeWire([{
                id: 'wire-while-uploading', kind: 'transaction', connectionId: 'wire', startedAt: 1,
                durationMs: 1, outcome: 'commit', executionIds: [],
            }], { partition });
            await vi.waitFor(async () => {
                expect(await f.runtime.store.list({ worktree: partition, kind: 'transaction', limit: 1 }))
                    .toMatchObject([{ id: 'wire-while-uploading' }]);
            });
        } finally {
            upload.end('}');
            try { await received.promise; }
            finally { await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
        }
    });

    it('retains the same log identity and attributes from JSON and protobuf on one receiver', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition } });
        const uid = 'capture-parity-log';
        const entry = { traceId, spanId, timeUnixNano: '1700000000000000000',
            attributes: [{ key: 'log.record.uid', value: { stringValue: uid } }] };
        const envelope = (ids: { traceId: string | Buffer; spanId: string | Buffer }, bytesValue: string) =>
            ({ resourceLogs: [{
                resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] },
                scopeLogs: [{ logRecords: [{ ...entry, ...ids, body: { kvlistValue: { values: [
                    { key: 'payload', value: { bytesValue } },
                    { key: 'count', value: { intValue: '9223372036854775807' } },
                ] } } }] }],
            }] });
        const type = protobuf.Root.fromJSON(otlpSchema).lookupType('opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest');
        const jsonBody = envelope({ traceId, spanId }, '-_8');
        const binary = type.encode(type.fromObject(envelope({
            traceId: Buffer.from(traceId, 'hex'), spanId: Buffer.from(spanId, 'hex'),
        }, '+/8='))).finish();
        const read = async () => {
            const rows = await f.runtime.store.list({ worktree: partition, kind: 'log', limit: 10 });
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ traceId, spanId, serviceName: 'api' });
            return { row: rows[0], detail: await f.runtime.store.detail(partition, rows[0]!.id) };
        };
        try {
            const json = await post(receiver.endpoint, 'logs', jsonBody);
            expect(json.status).toBe(200);
            expect(await json.json()).toEqual({});
            const jsonCapture = await read();
            await f.runtime.clear(partition);

            const proto = await fetch(`${receiver.endpoint}/v1/logs`, { method: 'POST',
                headers: { 'content-type': 'application/x-protobuf' }, body: Buffer.from(binary) });
            expect(proto.status).toBe(200);
            expect((await proto.arrayBuffer()).byteLength).toBe(0);
            const protobufCapture = await read();
            expect.soft(jsonCapture.detail).toEqual(protobufCapture.detail);
            expect.soft(jsonCapture.row).toEqual(protobufCapture.row);

            expect((await post(receiver.endpoint, 'logs', jsonBody)).status).toBe(200);
            expect(await read()).toEqual(protobufCapture);
        } finally {
            await receiver.release();
            await f.runtime.ingest.settled();
            f.close();
        }
    });

    it('clears stored and pending capture after physical Worktree removal without changing neighboring coverage', async () => {
        const f = await fixture();
        const physicalRootIdentity = await mkdtemp(join(tmpdir(), 'happier-capture-removed-'));
        const pendingPartition = 'account/machine/project/pending';
        const neighbor = 'account/machine/project/neighbor';
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition, physicalRootIdentity } });
        const readSelected = () => f.runtime.store.list({ worktree: partition, limit: 10 });
        try {
            const response = await post(receiver.endpoint, 'traces', traceRequest());
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({});
            expect(await readSelected()).toHaveLength(1);
            const neighborEvent = { id: 'keep', worktree: neighbor, kind: 'log', source: 'otlp', at: 1 } as const;
            f.runtime.ingest.offer([neighborEvent]);
            await f.runtime.ingest.settled();
            const readNeighbor = () => f.runtime.store.list({ worktree: neighbor, limit: 10 });
            const neighborBefore = await readNeighbor();
            f.runtime.recordCoverage(neighbor, 'store_busy', '/physical/neighbor');
            f.runtime.recordCoverage(pendingPartition, 'store_busy', physicalRootIdentity);
            const beforeRemoval = f.publications.length;
            await rm(physicalRootIdentity, { recursive: true });
            await expect(stat(physicalRootIdentity)).rejects.toMatchObject({ code: 'ENOENT' });
            await f.runtime.removeWorktree(physicalRootIdentity);
            expect(await readSelected()).toEqual([]);
            expect(f.runtime.ingest.coverage(pendingPartition)).toEqual({ lostObservations: 0, reason: null });
            expect(f.runtime.ingest.coverage(neighbor)).toEqual({ lostObservations: 1, reason: 'store_busy' });
            expect(await readNeighbor()).toEqual(neighborBefore);
            expect(f.publications.slice(beforeRemoval)).not.toContainEqual([neighbor]);
        } finally {
            await receiver.release();
            await f.runtime.ingest.settled();
            f.close();
            await rm(physicalRootIdentity, { recursive: true, force: true });
        }
    });

    it.each([['local', false], ['deployed', true]] as const)('names a %s request without a route and counts only statements as queries', async (_place, deployed) => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition },
            ...(deployed ? { admit: () => ({ accepted: true as const, context: { partition } }) } : {}) });
        const text = (key: string, stringValue: string) => ({ key, value: { stringValue } });
        // What the Node.js HTTP and pg instrumentations export for one request to a plain server.
        const span = (id: string, parentSpanId: string | undefined, kind: number, name: string, attributes: unknown[]) => ({
            traceId, spanId: id, parentSpanId, kind, name, attributes,
            startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000000001000000' });
        const pool = 'aaaaaaaaaaaaaaaa'; const query = 'bbbbbbbbbbbbbbbb';
        try {
            expect((await post(receiver.endpoint, 'traces', { resourceSpans: [{ scopeSpans: [{ spans: [
                span(spanId, undefined, 2, 'GET', [text('http.method', 'GET'), text('http.target', '/orders/7?token=private-password')]),
                span(pool, spanId, 3, 'pg-pool.connect', [text('db.system', 'postgresql'), text('db.name', 'shop')]),
                span(query, spanId, 3, sql, [text('db.system', 'postgresql'), text('db.statement', sql)]),
            ] }] }] })).status).toBe(200);
            await f.runtime.ingest.settled();
            const rows = await f.runtime.store.list({ worktree: partition, limit: 10 });
            const named = Object.fromEntries(rows.map(row => [row.spanId, [row.kind, row.shape]]));
            // A deployed application's raw paths can name people; only a developer's own Machine keeps them.
            expect(named[spanId]).toEqual(['span', deployed ? 'GET' : 'GET /orders/7']);
            expect(named[pool]).toEqual(['span', 'pg-pool.connect']);
            expect(named[query]).toEqual(['query', expect.stringContaining('?')]);
            const details = await Promise.all(rows.map(row => f.runtime.store.detail(partition, row.id)));
            expect(JSON.stringify([rows, details])).not.toContain('private-password');
            if (deployed) expect(JSON.stringify([rows, details])).not.toContain('/orders/7');
        } finally { await receiver.release(); await f.runtime.ingest.settled(); f.close(); }
    });

    it('lists masked query summaries and first-line log previews and returns full detail on demand', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition } });
        try {
            const response = await post(receiver.endpoint, 'traces', traceRequest());
            expect(response.status).toBe(200);
            await f.runtime.ingest.settled();
            const beforeRead = f.statements.length;
            const rows = await f.runtime.store.list({ worktree: partition, kind: 'query', limit: 20 });
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ source: 'otlp', traceId, spanId, durationMs: 1 });
            expect(rows[0]?.shape).toContain('?');
            expect(f.statements.slice(beforeRead).some(statement => statement.includes('captureDetails'))).toBe(false);
            expect(JSON.stringify(rows)).not.toMatch(/private-password|parameters|maskedSql/);
            const id = rows[0]?.id;
            if (!id) throw new Error('Missing captured query');
            expect(await f.runtime.store.detail(partition, id)).toMatchObject({ span: { serviceVersion: 'build-123', deploymentEnvironmentName: 'staging', deploymentEnvironment: 'legacy-staging', database: { statementKind: 'select', maskedSql: expect.any(String) } } });
            expect(await f.runtime.store.detail('another-account/machine/project/worktree', id)).toBeNull();
            expect(JSON.stringify(await f.runtime.store.detail(partition, id))).not.toContain('private-password');

            const repeated = await post(receiver.endpoint, 'traces', traceRequest());
            expect(repeated.status).toBe(200);
            await f.runtime.ingest.settled();
            expect(f.publications).toEqual([[partition]]);

            const logBody = 'request completed\nrequest detail';
            const logs = await post(receiver.endpoint, 'logs', { resourceLogs: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } },
                { key: 'service.version', value: { stringValue: 'build-log' } },
                { key: 'deployment.environment', value: { stringValue: 'production' } }] }, scopeLogs: [{ logRecords: [{
                traceId, spanId, severityNumber: 13, timeUnixNano: '1700000000001000000', body: { stringValue: logBody },
            }] }] }] });
            expect(logs.status).toBe(200);
            await f.runtime.ingest.settled();
            const logRows = await f.runtime.store.list({ worktree: partition, kind: 'log', limit: 20 });
            expect(logRows).toHaveLength(1);
            expect(logRows[0]).toMatchObject({ traceId, spanId, serviceName: 'api', severityNumber: 13,
                bodyPrefix: 'request completed', bodyPrefixTruncated: true });
            expect(JSON.stringify(logRows)).not.toContain('request detail');
            expect(await f.runtime.store.detail(partition, logRows[0]!.id)).toMatchObject({ log: {
                serviceVersion: 'build-log', deploymentEnvironmentName: 'production', deploymentEnvironment: 'production', body: logBody,
            } });
            expect(f.publications).toEqual([[partition], [partition]]);
        } finally {
            await receiver.release();
            await f.runtime.ingest.settled();
            f.close();
        }
    });

    it('keeps sequential log exports when a store commit spans the export interval', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition } });
        const held = f.holdNextCommit();
        const count = 8;
        const statuses: number[] = [];
        const release = held.entered.then(() => delay(1_000)).then(held.release);
        try {
            for (let index = 0; index < count; index++) {
                const response = await post(receiver.endpoint, 'logs', { resourceLogs: [{
                    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] },
                    scopeLogs: [{ logRecords: [{ severityNumber: 9,
                        timeUnixNano: String(1_700_000_000_000_000_000n + BigInt(index) * 1_000_000n),
                        body: { stringValue: `request ${index} completed` } }] }],
                }] });
                statuses.push(response.status);
                await response.json();
                if (index + 1 < count) await delay(200);
            }
            await f.runtime.ingest.settled();
            expect(statuses).toEqual(Array(count).fill(200));
            expect(await f.runtime.store.list({ worktree: partition, kind: 'log', limit: count })).toHaveLength(count);
            expect(f.publications).toEqual(Array.from({ length: count }, () => [partition]));
        } finally {
            held.release();
            await receiver.release();
            await release;
            await f.runtime.ingest.settled();
            f.close();
        }
    });

    it('publishes one change for an OTLP request that stores a point and records partial loss', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition, capabilities: { metrics: true } } });
        const point = {
            startTimeUnixNano: '1700000000000000000', timeUnixNano: '1700000000100000000',
            count: '1', sum: 0.05, explicitBounds: [1], bucketCounts: ['1', '0'],
        };
        const metrics = (dataPoints: readonly unknown[]) => ({ resourceMetrics: [{
            scopeMetrics: [{ metrics: [{ name: 'http.server.request.duration', unit: 's',
                histogram: { aggregationTemporality: 1, dataPoints },
            }] }],
        }] });
        const hashUpdate = vi.spyOn(Hash.prototype, 'update');
        try {
            const response = await post(receiver.endpoint, 'metrics', metrics([point, { ...point, timeUnixNano: '0' }]));
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({ partialSuccess: { rejectedDataPoints: '1' } });
            const metricHashes = hashUpdate.mock.calls.filter(([data]) =>
                typeof data === 'string' && data.includes('http.server.request.duration'));
            expect(metricHashes).toHaveLength(1);
            expect(await f.runtime.store.metricPoints({ worktree: partition, since: 1_700_000_000_000, until: 1_700_000_001_000 })).toHaveLength(1);
            expect(f.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 1, reason: 'invalid_telemetry' });
            expect(f.publications).toEqual([[partition]]);

            const repeated = await post(receiver.endpoint, 'metrics', metrics([point]));
            expect(repeated.status).toBe(200);
            expect(await repeated.json()).toEqual({});
            expect(f.publications).toEqual([[partition]]);

            const rejected = await post(receiver.endpoint, 'metrics', metrics([{ ...point, timeUnixNano: '0' }]));
            expect(rejected.status).toBe(200);
            expect(await rejected.json()).toMatchObject({ partialSuccess: { rejectedDataPoints: '1' } });
            expect(f.publications).toEqual([[partition], [partition]]);

            const flushed = await post(receiver.endpoint, 'metrics', metrics([point]));
            expect(flushed.status).toBe(200);
            expect(await flushed.json()).toEqual({});
            expect(await f.runtime.store.detail(partition, 'coverage')).toEqual({ lostObservations: 2, reason: 'invalid_telemetry' });
            expect(f.publications).toEqual([[partition], [partition]]);
        } finally {
            hashUpdate.mockRestore();
            await receiver.release();
            f.close();
        }
    });

    it('rejects unsupported OTLP points without invalidating retained Key flow measurements', { timeout: DATABASE_TEST_TIMEOUT_MS }, async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({
            port: 0, context: { partition: 'environment:app', capabilities: { metrics: true } },
        });
        const point = { timeUnixNano: '1700000000100000000', asInt: '128' };
        const send = (metric: unknown) => post(receiver.endpoint, 'metrics', { resourceMetrics: [{
            resource: { attributes: [{ key: 'service.name', value: { stringValue: 'worker' } }] },
            scopeMetrics: [{ metrics: [{ name: 'v8js.memory.heap.used', unit: 'By',
                gauge: { dataPoints: [point] },
            }, metric] }],
        }] });
        const read = () => readKeyFlowWindow(f.runtime, { environmentId: 'app', serviceName: 'worker',
            since: 1_700_000_000_000, until: 1_700_000_001_000,
            measure: { kind: 'runtime', metricName: 'v8js.memory.heap.used', statistic: 'latest' },
        });
        try {
            const unsupported = await send({ name: 'job.duration', unit: 's',
                summary: { dataPoints: [{ timeUnixNano: point.timeUnixNano, count: '1', sum: 0.1,
                    quantileValues: [{ quantile: 0.5, value: 0.1 }] }] },
            });
            expect(unsupported.status).toBe(200);
            expect(await unsupported.json()).toMatchObject({ partialSuccess: { rejectedDataPoints: '1' } });
            expect((await read()).measurements).toMatchObject({ value: 128, completeness: 'complete', reasons: [] });

            const malformed = await send({ name: 'v8js.memory.heap.used', unit: 'By',
                gauge: { dataPoints: [{ ...point, timeUnixNano: '0' }] },
            });
            expect(malformed.status).toBe(200);
            expect(await malformed.json()).toMatchObject({ partialSuccess: { rejectedDataPoints: '1' } });
            expect((await read()).measurements).toMatchObject({ completeness: 'unknown', reasons: ['capture_coverage_lost'] });
        } finally { await receiver.release(); f.close(); }
    });

    it('acknowledges and retains overlapping trace, log and metric exports without replay', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition, capabilities: { metrics: true } } });
        const held = f.holdNextCommit();
        try {
            const traces = () => post(receiver.endpoint, 'traces', traceRequest());
            const logs = () => post(receiver.endpoint, 'logs', { resourceLogs: [{ scopeLogs: [{ logRecords: [{
                traceId, spanId, timeUnixNano: '1700000000001000000', body: { stringValue: 'request completed' },
            }] }] }] });
            const tracesPending = traces();
            await held.entered;
            const logsPending = logs();
            const metricsPending = post(receiver.endpoint, 'metrics', { resourceMetrics: [{ scopeMetrics: [{ metrics: [{
                name: 'api.requests', gauge: { dataPoints: [{ timeUnixNano: '1700000000001000000', asInt: '1' }] },
            }] }] }] });
            // Give both exporters a turn on the real listener while SQLite still holds the first commit.
            await delay(150);
            held.release();
            const responses = await Promise.all([tracesPending, logsPending, metricsPending]);
            const retained = await Promise.all([
                f.runtime.store.list({ worktree: partition, kind: 'query', limit: 10 }),
                f.runtime.store.list({ worktree: partition, kind: 'log', limit: 10 }),
                f.runtime.store.metricPoints({ worktree: partition, since: 1_700_000_000_000, until: 1_700_000_001_000 }),
            ]);
            expect(retained.map(rows => rows.length)).toEqual([1, 1, 1]);
            expect(responses.map(response => response.status)).toEqual([200, 200, 200]);
            expect(await Promise.all(responses.map(response => response.json()))).toEqual([{}, {}, {}]);
            expect(await f.runtime.store.list({ worktree: partition, kind: 'query', limit: 10 })).toEqual([
                expect.objectContaining({ traceId, spanId }),
            ]);
            expect(await f.runtime.store.list({ worktree: partition, kind: 'log', limit: 10 })).toEqual([
                expect.objectContaining({ traceId, spanId, bodyPrefix: 'request completed' }),
            ]);
            expect(f.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 0, reason: null });
            expect(f.publications).toEqual([[partition], [partition], [partition]]);
        } finally {
            held.release();
            await receiver.release();
            await f.runtime.ingest.settled();
            f.close();
        }
    });

    it('counts observations refused by degraded storage, then clears and resumes', async () => {
        const f = await fixture();
        const receiver = await f.runtime.acquireReceiver({ port: 0, context: { partition } });
        try {
            f.failWrites('daemon_database_quota_exceeded');
            const failedCommit = await post(receiver.endpoint, 'traces', traceRequest());
            expect(failedCommit.status).toBe(200);
            expect(await failedCommit.json()).toMatchObject({ partialSuccess: { rejectedSpans: '1' } });
            expect(f.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 1, reason: 'daemon_database_quota_exceeded' });
            const dropped = await post(receiver.endpoint, 'traces', traceRequest('2234567890abcdef'));
            expect(dropped.status).toBe(200);
            expect(await dropped.json()).toMatchObject({ partialSuccess: { rejectedSpans: '1' } });
            expect(f.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 2, reason: 'daemon_database_quota_exceeded' });

            f.failWrites(null);
            await f.runtime.clear(partition);
            expect(f.runtime.ingest.coverage(partition)).toEqual({ lostObservations: 0, reason: null });
            expect((await post(receiver.endpoint, 'traces', traceRequest('3234567890abcdef'))).status).toBe(200);
            await f.runtime.ingest.settled();
            expect(await f.runtime.store.list({ worktree: partition, limit: 20 })).toEqual([
                expect.objectContaining({ spanId: '3234567890abcdef' }),
            ]);
        } finally {
            await receiver.release();
            await f.runtime.ingest.settled();
            f.close();
        }
    });

    it('keeps a wire observation while projecting an unrelated Worktree trace', async () => {
        const f = await fixture();
        const publisher = createDatabaseFindingPublisher(f.runtime, {
            signal: new AbortController().signal,
            services: { logger: { warn() {} }, events: { plugin: {
                async emit() { throw new Error('A single request without SQL is not a database finding'); },
                subscribe() { throw new Error('Finding publication does not subscribe'); },
            } } },
        });
        try {
            await f.runtime.ingest.exclusive(() => f.runtime.ingest.write([{
                kind: 'span', id: 'checkout', source: 'otlp', at: 1,
                worktree: partition, traceId, spanId, spanKind: 2, endpointRoute: '/checkout',
            }]));
            const projection = publisher({ source: worktreeSource, sourceScope: worktreeSourceScope, partition, traceIds: [traceId],
                selectSubjects: trace => selectWorktreeFindingSubjects(trace, worktreeFindingSubjects),
            });
            f.runtime.observeWire([{ id: 'wire-transaction', kind: 'transaction', connectionId: 'wire', startedAt: 2,
                durationMs: 1, outcome: 'commit', executionIds: [],
            }], { partition });
            await projection;
            await f.runtime.ingest.settled();
            expect(await f.runtime.store.list({ worktree: partition, kind: 'transaction', limit: 10 }))
                .toEqual([expect.objectContaining({ id: 'wire-transaction', source: 'wire' })]);
        } finally {
            await f.runtime.ingest.settled();
            f.close();
        }
    });

    it('does not hold the ingest writer while a Worktree finding report is pending', async () => {
        const f = await fixture();
        const reportStarted = Promise.withResolvers<void>();
        const releaseReport = Promise.withResolvers<void>();
        const subject = projectAutomationDatabaseFindingSubjectV1(worktreeSource.serverId, worktreeDatabaseMember);
        const publisher = createDatabaseFindingPublisher(f.runtime, {
            signal: new AbortController().signal,
            services: { logger: { warn() {} }, events: { plugin: {
                async emit() { throw new Error('The pending report should own this finding'); },
                subscribe() { throw new Error('Finding publication does not subscribe'); },
            } } },
        });
        try {
            await f.runtime.ingest.exclusive(() => f.runtime.ingest.write([
                { kind: 'span', id: 'report-request', source: 'otlp', at: 1,
                    worktree: partition, traceId, spanId, spanKind: 2, endpointRoute: '/orders' },
                ...[1, 2].map(index => ({
                    kind: 'query' as const, id: `report-query-${index}`, source: 'wire' as const, at: index + 1,
                    worktree: partition, traceId, spanId: `1234567890abcde${index}`, parentSpanId: spanId,
                    executionIdentity: `report-execution-${index}`, databaseMemberKey: worktreeDatabaseMemberKey,
                    shape: 'SELECT ?', statementKind: 'select' as const, parameterIdentity: `report-parameter-${index}`,
                })),
            ]));
            const publication = publisher({ source: worktreeSource, sourceScope: worktreeSourceScope, partition, traceIds: [traceId],
                async selectSubjects(trace) {
                    return new Map(trace.worktreeRepetitions?.map(repetition => [repetition, {
                        subject,
                        report: async () => { reportStarted.resolve(); await releaseReport.promise; },
                    }]));
                },
            });
            await reportStarted.promise;
            f.runtime.observeWire([{ id: 'unrelated-wire', kind: 'transaction', connectionId: 'wire', startedAt: 3,
                durationMs: 1, outcome: 'commit', executionIds: [],
            }], { partition });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(await f.runtime.store.list({ worktree: partition, kind: 'transaction', limit: 10 })).toEqual([
                expect.objectContaining({ id: 'unrelated-wire' }),
            ]);
            releaseReport.resolve();
            await publication;
            await f.runtime.ingest.settled();
        } finally {
            releaseReport.resolve();
            await f.runtime.ingest.settled();
            f.close();
        }
    });

    it.each([false, true])('admits a projected Worktree finding only from retained evidence (cleared = %s)', async cleared => {
        const f = await fixture();
        const sqlReads = vi.spyOn(f.db, 'query');
        const events: unknown[] = [];
        const publisher = createDatabaseFindingPublisher(f.runtime, {
            signal: new AbortController().signal,
            services: { logger: { warn() {} }, events: { plugin: {
                async emit(_localId, payload) {
                    events.push(payload);
                    return { status: 'admitted', sequence: events.length, subscriberCount: 1 };
                },
                subscribe() { throw new Error('Finding publication does not subscribe'); },
            } } },
        });
        async function recordOrders(requestTraceId: string, start: number) {
            await f.runtime.ingest.exclusive(() => f.runtime.ingest.write([{
                kind: 'span', id: `orders-${requestTraceId}`, source: 'otlp', at: start,
                worktree: partition, traceId: requestTraceId, spanId, spanKind: 2, endpointRoute: '/orders',
            }, ...[1, 2].map(index => ({
                kind: 'query' as const, id: `wire-${requestTraceId}-${index}`, source: 'wire' as const, at: start + index,
                worktree: partition, traceId: requestTraceId, spanId: `1234567890abcde${index}`, parentSpanId: spanId,
                executionIdentity: `execution-${requestTraceId}-${index}`, databaseMemberKey: worktreeDatabaseMemberKey,
                shape: 'SELECT ?', statementKind: 'select' as const, parameterIdentity: `parameter-${index}`,
            }))]));
        }
        try {
            await recordOrders(traceId, 1);
            await publisher({ source: worktreeSource, sourceScope: worktreeSourceScope, partition, traceIds: [traceId],
                async selectSubjects(trace) {
                    const selected = await selectWorktreeFindingSubjects(trace, worktreeFindingSubjects);
                    expect(selected.size).toBe(1);
                    if (cleared) await f.runtime.clear(partition);
                    return selected;
                },
            });
            expect(sqlReads.mock.calls.filter(([sql]) => sql.includes('requestSpanVersions AS'))).toHaveLength(0);
            await expect(createCaptureReader(f.runtime.store).trace({ worktree: 'another-account', traceId, pageSize: 10,
                includeWorktreeRepetitions: true })).resolves.toMatchObject({
                retained: false, summaries: [], worktreeRepetitions: [],
            });
            expect(events).toEqual(cleared ? [] : [
                expect.objectContaining({ observation: expect.objectContaining({ kind: 'suspected_n_plus_one' }) }),
            ]);
            if (!cleared) {
                const secondTraceId = '2274567890abcdef1234567890abcdef';
                await recordOrders(secondTraceId, 5);
                await publisher({ source: worktreeSource, sourceScope: worktreeSourceScope, partition,
                    traceIds: [traceId, secondTraceId], selectSubjects: trace => selectWorktreeFindingSubjects(trace, worktreeFindingSubjects),
                });
                const observations = events.map(event => CapturedDatabaseFindingV1Schema.parse(event).observation);
                const [first, repeated, second] = observations.map(observation => observation.evidenceIdentity);
                expect(observations).toHaveLength(3);
                expect(repeated).toBe(first);
                expect(second).not.toBe(first);
            }
        } finally {
            await f.runtime.ingest.settled();
            f.close();
        }
    });

    it('commits wire observations from both partitions in one batch after a held OTLP write', async () => {
        const f = await fixture();
        const first = await f.runtime.acquireReceiver({ port: 0, context: { partition } });
        const otherPartition = 'another-account/machine/project/worktree';
        const observeTransaction = (worktree: string) => f.runtime.observeWire([{
            id: 'wire-transaction', kind: 'transaction', connectionId: 'wire', startedAt: 1,
            durationMs: 1, outcome: 'commit', executionIds: [],
        }], { partition: worktree });
        const held = f.holdNextCommit();
        try {
            const tracesPending = post(first.endpoint, 'traces', traceRequest());
            await held.entered;
            observeTransaction(otherPartition);
            observeTransaction(partition);
            expect(f.publications).toEqual([]);
            held.release();
            expect((await tracesPending).status).toBe(200);
            await f.runtime.ingest.settled();
            expect(f.runtime.ingest.coverage()).toEqual({ lostObservations: 0, reason: null });
            expect(await f.runtime.store.list({ worktree: otherPartition, kind: 'transaction', limit: 10 })).toEqual([
                expect.objectContaining({ id: 'wire-transaction' }),
            ]);
            expect(await f.runtime.store.list({ worktree: partition, kind: 'transaction', limit: 10 })).toEqual([
                expect.objectContaining({ id: 'wire-transaction' }),
            ]);
            expect(f.publications).toEqual([[partition], [otherPartition, partition]]);
        } finally {
            held.release();
            await first.release();
            await f.runtime.ingest.settled();
            f.close();
        }
    });
});
