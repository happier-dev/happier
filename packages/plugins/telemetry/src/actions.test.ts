import { once } from 'node:events';
import { createServer, Server } from 'node:net';
import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type AccountKvTransaction, type DaemonDatabaseRow, type DaemonDatabaseService,
    type PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { configureProjectCapture, createCaptureActions, createCaptureSelectedSourceReaders } from './actions.js';
import { createCanonicalJsonSigningInput, definePlugin, PluginError, type PluginServiceLaunchEnvironmentRuntimeV1 } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as database from '@happier-dev/database-protocol';
import { createCaptureBackgroundOwner, localCaptureBackground } from './background.js';
import { DATABASE_CAPTURE_PLUGIN } from './manifest.js';
import { readCapturePreference } from './configuration.js';
import { captureSourcePartition } from './partition.js';
import { createCaptureRuntime } from './runtime.js';
import { captureMigrations } from './store/capture.js';
import { createCaptureSqliteFixture } from './testing/sqlite.js';

const project = { serverId: 'home', machineId: 'machine', projectId: 'project' };

function accountStorageFixture() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('CREATE TABLE preferences(key TEXT PRIMARY KEY,value TEXT,version INTEGER)');
    const transaction: AccountKvTransaction = {
        async get(key) {
            const row = sqlite.prepare('SELECT value,version FROM preferences WHERE key=?').get(key);
            return row ? { version: Number(row.version), value: JSON.parse(String(row.value)) } : null;
        },
        async set(key, value, options) {
            const row = sqlite.prepare('SELECT version FROM preferences WHERE key=?').get(key);
            expect(row ? Number(row.version) : 'absent').toBe(options.expectedVersion);
            const version = row ? Number(row.version) + 1 : 1;
            sqlite.prepare('INSERT INTO preferences VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,version=excluded.version')
                .run(key, JSON.stringify(value), version);
            return { version };
        },
        async delete() { throw new Error('Unused persistence operation'); },
    };
    // Account KV is the persistence boundary; real SQLite enforces its CAS and transaction contract.
    const storage: PluginAccountStorageScope = {
        kv: { ...transaction, async list() { return { items: [] }; }, async transaction(run) {
            sqlite.exec('BEGIN');
            try { const result = await run(transaction); sqlite.exec('COMMIT'); return result; }
            catch (error) { sqlite.exec('ROLLBACK'); throw error; }
        } },
        collection() { throw new Error('Unused persistence operation'); },
    };
    return { storage, close: () => sqlite.close() };
}

describe('capture Action producer bindings', () => {
    it.each([false, true])('uses the admitted Account preference for Service Start (%s)', async requesterEnabled => {
        const fixture = createCaptureSqliteFixture(), custodian = accountStorageFixture(), requester = accountStorageFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const lifetime = new AbortController();
        const storage = { daemon: { async database() { return fixture.db; } }, account: custodian.storage };
        const running = localCaptureBackground.run({ signal: lifetime.signal, services: {
            storage, events: { host: { subscribe: () => ({ dispose() {} }) } },
        } });
        const contributions: PluginServiceLaunchEnvironmentRuntimeV1[] = [];
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: {
            ...DATABASE_CAPTURE_PLUGIN, async activate(api) {
                return await DATABASE_CAPTURE_PLUGIN.activate({ ...api, serviceLaunchEnvironments: {
                    register(id, runtime) {
                        api.serviceLaunchEnvironments.register(id, runtime);
                        contributions.push(runtime);
                    },
                } });
            },
        }, services: { storage } });
        const contribution = contributions[0];
        let result: Awaited<ReturnType<PluginServiceLaunchEnvironmentRuntimeV1['prepare']>> | undefined;
        try {
            if (!contribution) throw new Error('Expected the admitted Capture launch contribution');
            await configureProjectCapture({ project, enabled: !requesterEnabled }, custodian.storage, async () => {});
            await configureProjectCapture({ project, enabled: requesterEnabled }, requester.storage, async () => {});
            const input = {
                workspace: { id: 'guest-worktree', serverId: project.serverId, machineId: project.machineId, rootPath: '/work/repo' },
                project, requester: { accountId: 'guest', installationId: 'machine-installation' }, serviceId: 'web',
                executionPlacement: { mode: 'spawn' as const, machineId: project.machineId },
                physicalRootIdentity: '/physical/guest-worktree', assignedPorts: {},
                async requestListenerPorts(keys: readonly string[]) {
                    return { kind: 'ready' as const, assignment: { ports: [], listenerPorts: Object.fromEntries(keys.map(key => [key, 0])) } };
                },
                async readEnvironment() { return { projectedEnvironment: {}, provenance: {} }; },
                readAccountKv: requester.storage.kv.get,
            };
            result = await contribution.prepare(input);
            if (requesterEnabled) {
                expect(result).toMatchObject({ kind: 'replace', defaults: { OTEL_EXPORTER_OTLP_ENDPOINT: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/) } });
            } else {
                expect(result).toEqual({ kind: 'unchanged' });
            }
        } finally {
            if (result?.kind === 'replace') await result.release();
            lifetime.abort();
            await running;
            await host.dispose();
            fixture.close();
            custodian.close();
            requester.close();
        }
    });

    it('dispatches both required Environment status SQL reads before the cold coverage read settles', async () => {
        const fixture = createCaptureSqliteFixture();
        const coverageStarted = Promise.withResolvers<void>();
        const releaseCoverage = Promise.withResolvers<void>();
        const source = { kind: 'environment' as const, serverId: project.serverId, environmentId: 'environment' };
        let coverageReads = 0;
        let sampleReads = 0;
        try {
            for (const migration of captureMigrations) await migration.up(fixture.db);
            const partition = captureSourcePartition(source, undefined);
            const runtime = await createCaptureRuntime({
                database: { ...fixture.db, async query<T extends DaemonDatabaseRow>(...args: Parameters<typeof fixture.db.query>) {
                    const [statement] = args;
                    if (statement.includes("summary.kind = 'coverage'")) {
                        coverageReads++;
                        coverageStarted.resolve();
                        await releaseCoverage.promise;
                    }
                    if (statement.includes('AS appLlmCost') && statement.includes('AS exceptions')) sampleReads++;
                    return fixture.db.query<T>(...args);
                } },
                normalizeStatement: createPostgresqlObservationNormalizer(), publish() {},
            });
            await runtime.store.write([{ id: 'request', worktree: partition, at: 1217, kind: 'span', source: 'otlp', spanKind: 2 }]);
            const readers = createCaptureSelectedSourceReaders({ source, partition, runtime, assignmentStamped: true });
            const plugin = definePlugin({ id: database.DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, version: '0.0.0',
                displayName: 'Capture status', actions: createCaptureActions(readers) });
            const host = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
            try {
                const read = host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1), { source });
                await Promise.race([coverageStarted.promise, read]);
                const dispatchedBeforeCoverageSettled = coverageReads + sampleReads;
                releaseCoverage.resolve();
                const result = database.DatabaseCaptureStatusResultV1Schema.parse(await read);
                expect(result).toMatchObject({ ok: true, source, lastReceivedAt: 1217, environmentReadiness: 'receiving',
                    coverage: { lostObservations: 0 } });
                expect({ coverageReads, sampleReads }).toEqual({ coverageReads: 1, sampleReads: 1 });
                expect(dispatchedBeforeCoverageSettled).toBe(2);
            } finally { await host.dispose(); }
        } finally { fixture.close(); }
    });

    it('sets the Capture preference on a cold daemon without opening Capture SQLite', async () => {
        const fixture = createCaptureSqliteFixture(), account = accountStorageFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        let databaseOpens = 0;
        const storage = { daemon: { async database() { databaseOpens++; return fixture.db; } }, account: account.storage };
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN, services: { storage } });
        const caller = { requesterAccount: { accountId: 'account' }, chosenMachine: { machineId: project.machineId, installationId: 'installed' } };
        try {
            for (const enabled of [true, false]) {
                await expect(host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1),
                    { project, enabled }, caller)).resolves.toMatchObject({ ok: true, enabled });
            }
            expect(databaseOpens).toBe(0);
        } finally { await host.dispose(); fixture.close(); account.close(); }
    });

    it('groups the selected Worktree database across retained pages and keeps execution and request links', async () => {
        const fixture = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(fixture.db);
            const runtime = await createCaptureRuntime({ database: fixture.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
            const source = { kind: 'worktree' as const, ...project, workspaceId: 'workspace' };
            const databaseTarget = {
                kind: 'worktree' as const, accountId: 'acc', installationId: 'inst', projectKey: project.projectId,
                workspace: { serverId: project.serverId, machineId: project.machineId, workspaceId: source.workspaceId, rootPath: '/workspace' },
                source: { kind: 'service' as const, serviceId: 'web', variable: 'DATABASE_URL' },
            };
            const databaseMemberKey = createCanonicalJsonSigningInput(databaseTarget);
            const readers = createCaptureSelectedSourceReaders({ source, partition: 'selected', runtime, databaseMember: databaseTarget });
            const shape = 'select name from users where id = ?';
            const traceId = 'a'.repeat(32);
            const base = { worktree: 'selected', at: 10, kind: 'query' as const, source: 'wire' as const, databaseMemberKey };
            const first = { ...base, id: 'wire-a', shape, statementKind: 'select' as const, traceId,
                spanId: 'sql-a', executionIdentity: 'tag-a', parameterIdentity: 'user-a', durationMs: 8 };
            await runtime.store.write([
                first,
                { ...first, id: 'app-a', source: 'otlp', parentSpanId: 'request',
                    spanKind: 3, durationMs: 13, callsite: 'users.ts:42' },
                { ...first, id: 'wire-b', spanId: 'sql-b', parentSpanId: 'request', executionIdentity: undefined,
                    parameterIdentity: 'user-b', durationMs: 4, at: 11 },
                { id: 'request-row', worktree: 'selected', kind: 'span', source: 'otlp', at: 5, traceId,
                    spanId: 'request', spanKind: 2, endpointMethod: 'GET', endpointRoute: '/users' },
                ...Array.from({ length: PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows + 1 },
                    (_, i) => ({ ...base, id: `begin-${i}`, shape: 'begin', statementKind: 'control' as const, at: 30 })),
                { ...base, id: 'transaction', kind: 'transaction', at: 13 },
                { ...first, id: 'other-database', databaseMemberKey: 'other', at: 15 },
                { ...first, id: 'unattributed-query', databaseMemberKey: undefined, at: 16 },
            ]);
            runtime.observeWire([{ id: 'unknown', kind: 'execution', startedAt: 200, connectionId: 'pg', protocol: 'simple',
                durationMs: 0, outcome: 'success', rawSql: '', sqlUnavailable: true, parameters: [],
                role: 'query', statementIndex: 0 }],
            { partition: 'selected' }, databaseMemberKey);
            await runtime.ingest.settled();
            const input = { source, databaseTarget, page: { limit: 1 } };
            const grouped = { ...input, queryView: { kind: 'groups' as const } };
            const flat = await readers.listCapturedQueries(input);
            expect(flat.ok && flat.items[0]?.id).toBe('unknown');
            const start = fixture.queryRows.length;
            const admitted = database.DatabaseCaptureQueriesListInputV1Schema.parse(grouped);
            const firstPage = database.DatabaseCaptureQueriesListResultV1Schema.parse(await readers.listCapturedQueries(admitted));
            const cost = fixture.queryRows.slice(start);
            expect(firstPage).toMatchObject({ ok: true, items: [], nextGroupOffset: 1, groups: [{
                shape, calls: 2, p95Ms: 8, executionsPerRequest: 2, likelyNPlusOne: true,
                callsite: 'users.ts:42', exampleRequest: { traceId, spanId: 'request', method: 'GET', route: '/users' },
            }] });
            const second = await readers.listCapturedQueries({ ...grouped, queryView: { kind: 'groups', offset: 1 } });
            expect(second).toMatchObject({ groups: [{ shape: null, calls: 1, p95Ms: 0, executionsPerRequest: null, likelyNPlusOne: false }] });
            expect(second).not.toHaveProperty('nextGroupOffset');
            const drill = await readers.listCapturedQueries({ ...input, queryView: { kind: 'executions', shape } });
            expect(drill).toMatchObject({ items: [{ id: 'wire-b' }], nextCursor: { id: 'wire-b', at: 11 } });
            expect(await readers.listCapturedQueries({
                ...input, page: { limit: 1, before: { id: 'wire-b', at: 11 } }, queryView: { kind: 'executions', shape },
            })).toMatchObject({ items: [{ id: 'wire-a', callsite: 'users.ts:42' }] });
            await runtime.store.write(Array.from({ length: 300 }, (_, i) =>
                ({ ...first, worktree: `unrelated-${i}`, id: 'wire-a' })));
            const afterUnrelatedWrites = fixture.queryRows.length;
            expect(await readers.listCapturedQueries(grouped)).toEqual(firstPage);
            expect(fixture.queryRows.slice(afterUnrelatedWrites)).toEqual(cost);
            const detail = await readers.getCapturedQuery({ ...input, id: 'unknown' });
            expect(detail).toMatchObject({ ok: true, detail: { sql: null } });
        } finally { fixture.close(); }
    });

    it('returns one host-sized page and a usable cursor for wide retained query and trace summaries', async () => {
        const fixture = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(fixture.db);
            let calls = 0;
            const runtime = await createCaptureRuntime({ database: { ...fixture.db, async query<T extends DaemonDatabaseRow>(...args: Parameters<typeof fixture.db.query>) {
                calls++;
                const rows = await fixture.db.query<T>(...args);
                // Scalar-only worker result rows are encoded as JSON, excluding the array delimiters.
                if (Buffer.byteLength(JSON.stringify(rows)) - 2 > PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultBytes) {
                    throw Object.assign(new Error('Fixture SQLite result exceeds the host limit'), { code: 'daemon_database_result_too_large' });
                }
                return rows;
            } }, normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
            const source = { kind: 'worktree' as const, ...project, workspaceId: 'workspace' };
            const readers = createCaptureSelectedSourceReaders({ source, partition: 'selected', runtime });
            await runtime.store.write(['query', 'span'].flatMap(kind => Array.from({ length: 100 }, (_, at) => ({
                id: `${kind}-${at}`, worktree: 'selected', kind: kind as 'query' | 'span', source: 'otlp' as const, at,
                ...(kind === 'query' ? { shape: 'select '.padEnd(500, 'x') } : { spanKind: 2, endpointRoute: '/items'.padEnd(500, 'x') }),
            }))));
            for (const read of [readers.listCapturedQueries, readers.listCapturedTraces]) {
                calls = 0;
                const first = await read({ source, page: { limit: 100 } });
                expect(calls).toBeLessThanOrEqual(4);
                expect(first.items.length).toBeGreaterThan(0);
                expect(first.nextCursor).toEqual({ at: first.items.at(-1)?.at, id: first.items.at(-1)?.id });
                const next = await read({ source, page: { limit: 100, before: first.nextCursor } });
                expect(next.items[0]?.at).toBe(first.items.at(-1)!.at - 1);
            }
            const routes = Array.from({ length: 64 }, (_, at) => `/items/${at}/`.padEnd(600, 'x'));
            await runtime.store.write(routes.map((endpointRoute, at) => ({
                id: `ranked-${at}`, worktree: 'selected', kind: 'span', source: 'otlp', at,
                spanKind: 2, durationMs: at, endpointMethod: 'GET', endpointRoute,
            })));
            const ranked = await readers.listCapturedEndpoints({ source, page: { limit: routes.length }, orderBy: 'meanDurationDesc' });
            expect(ranked.items.map(row => row.route)).toEqual([...routes].reverse());
            expect(ranked).not.toHaveProperty('nextCursor');
        } finally { fixture.close(); }
    });

    it.each(['api', ''])('pages only requests for the selected endpoint through the public Trace-list Action (%s)', async serviceName => {
        const fixture = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(fixture.db);
            const runtime = await createCaptureRuntime({ database: fixture.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
            const source = { kind: 'worktree' as const, ...project, workspaceId: 'workspace' };
            const endpoint = { serviceName, method: 'GET', route: '/items' };
            const request = { worktree: 'selected', kind: 'span' as const, source: 'otlp' as const,
                spanKind: 2, serviceName: endpoint.serviceName || null, endpointMethod: endpoint.method, endpointRoute: endpoint.route };
            await runtime.store.write([
                { ...request, id: 'matching-new', at: 5 }, { ...request, id: 'matching-old', at: 1 },
                { ...request, id: 'other-route', at: 6, endpointRoute: '/other' },
                { ...request, id: 'other-method', at: 7, endpointMethod: 'POST' },
                { ...request, id: 'other-service', at: 8, serviceName: 'web' },
                { ...request, id: 'other-source', at: 9, worktree: 'other' },
            ]);
            const plugin = definePlugin({ id: database.DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, version: '0.0.0', displayName: 'Capture control',
                actions: createCaptureActions(createCaptureSelectedSourceReaders({ source, partition: 'selected', runtime })),
            });
            const host = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
            try {
                const action = databaseActionLocalIdV1(database.DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1);
                const first = database.DatabaseCaptureTracesListResultV1Schema.parse(await host.invokeAction(action, { source, endpoint, page: { limit: 1 } }));
                expect(first).toMatchObject({ ok: true, items: [{ id: 'matching-new' }] });
                if (!first.ok) throw new Error('Expected the endpoint requests');
                expect(first.items).toHaveLength(1);
                const next = await host.invokeAction(action, { source, endpoint, page: { limit: 1, before: first.nextCursor } });
                expect(next).toMatchObject({ ok: true, items: [{ id: 'matching-old' }] });
            } finally { await host.dispose(); }
        } finally { fixture.close(); }
    });

    it('registers canonical public Actions over the real SQLite reader and excludes demanded bodies from summaries', async () => {
        const fixture = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(fixture.db);
            const runtime = await createCaptureRuntime({ database: fixture.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
            const source = { kind: 'worktree' as const, ...project, workspaceId: 'workspace' };
            await runtime.store.write([{ id: 'query', worktree: 'selected', kind: 'query', source: 'wire', at: 1,
                shape: 'select ?', detail: { sql: 'select ?', parameters: ['masked'] } },
                { id: 'request', worktree: 'selected', kind: 'span', source: 'otlp', at: 2, traceId: 'trace', spanId: 'root', spanKind: 2, durationMs: 30, endpointMethod: 'GET', endpointRoute: '/items', outcome: 'error' },
                { id: 'child', worktree: 'selected', kind: 'span', source: 'otlp', at: 3, traceId: 'trace', spanId: 'child', parentSpanId: 'root', spanKind: 3, durationMs: 20 },
                { id: 'log', worktree: 'selected', kind: 'log', source: 'otlp', at: 4, traceId: 'trace', spanId: 'child',
                    detail: { log: { body: 'selected log' } } },
                { id: 'other-query', worktree: 'other', kind: 'query', source: 'wire', at: 4, detail: { sql: 'other' } },
            ]);
            // This declaration test exercises the reader callback; source admission has its own host boundary.
            const plugin = definePlugin({ id: database.DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, version: '0.0.0', displayName: 'Capture control',
                actions: createCaptureActions(createCaptureSelectedSourceReaders({ source, partition: 'selected', runtime })),
            });
            const host = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
            try {
                const status = await host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1), { source });
                expect(status).toEqual({ ok: true, source, coverage: { lostObservations: 0, reason: null } });
                fixture.statements.length = 0;
                const list = await host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1), { source, page: { limit: 1 } });
                expect(database.DatabaseCaptureQueriesListResultV1Schema.parse(list)).toMatchObject({ ok: true, items: [{ id: 'query', shape: 'select ?' }] });
                expect(JSON.stringify(list)).not.toContain('parameters');
                await expect(host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1), { source, page: { limit: 1 } }))
                    .resolves.toMatchObject({ ok: true, items: [{ id: 'log', bodyPrefix: 'selected log', bodyPrefixTruncated: false }] });
                expect(fixture.statements.some(statement => statement.startsWith('SELECT body FROM captureDetails'))).toBe(false);
                expect(await host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1), { source, id: 'query' }))
                    .toEqual({ ok: true, source, detail: { sql: 'select ?', parameters: ['masked'] } });
                await expect(host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1), { source, id: 'other-query' }))
                    .resolves.toEqual({ ok: true, source, detail: null });
                const trace = await host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1), { source, traceId: 'trace', page: { limit: 2 } });
                expect(database.DatabaseCaptureTraceGetResultV1Schema.parse(trace)).toMatchObject({ ok: true,
                    slowChildSpans: [{ id: 'child', parentSpanId: 'root', durationMs: 20 }],
                    logCorrelations: [{ logId: 'log', traceId: 'trace', spanId: 'child', spanObservationId: 'child' }],
                });
                const endpoints = await host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1), { source, page: { limit: 2 } });
                expect(database.DatabaseCaptureEndpointsListResultV1Schema.parse(endpoints)).toMatchObject({ ok: true,
                    items: [{ requestCount: 1, errorCount: 1, errorRate: 1 }],
                });
                await runtime.store.write([{ id: 'other', worktree: 'selected', kind: 'span', source: 'otlp', at: 2,
                    traceId: 'other', spanId: 'root', spanKind: 2, durationMs: 900, endpointMethod: 'POST', endpointRoute: '/items' }]);
                const endpointAction = database.databaseActionLocalIdV1(database.DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1);
                await runtime.store.write([{ id: 'without-route', worktree: 'selected', kind: 'span', source: 'otlp',
                    at: 10, traceId: 'without-route', spanId: 'root', spanKind: 2, httpStatusCode: 200 }]);
                const ungrouped = await host.invokeAction(endpointAction, { source, page: { limit: 1 }, since: 9, until: 11 });
                expect(ungrouped, 'hasCapturedRequests identifies requests without a route template')
                    .toMatchObject({ ok: true, items: [], hasCapturedRequests: true });
                await expect(host.invokeAction(endpointAction, { source, page: { limit: 1 }, since: 11, until: 12 }))
                    .resolves.not.toHaveProperty('hasCapturedRequests');
                const beforeRanked = fixture.statements.length;
                const ranked = await host.invokeAction(endpointAction, { source, page: { limit: 1 }, orderBy: 'meanDurationDesc' });
                expect(ranked).toMatchObject({ ok: true, items: [{ method: 'POST', route: '/items', totalDurationMs: 900 }] });
                expect(ranked).not.toHaveProperty('nextCursor');
                expect(fixture.statements.length - beforeRanked).toBe(1);
                const beforeRoute = fixture.statements.length;
                expect(await host.invokeAction(endpointAction, { source, page: { limit: 1 }, route: { method: 'POST', route: '/items' } }))
                    .toMatchObject({ ok: true, items: [{ method: 'POST', route: '/items' }] });
                expect(fixture.statements.length - beforeRoute).toBe(1);
                const endpoint = { serviceName: '', method: 'GET', route: '/items' };
                const selection = { source, endpoint, page: { limit: 1 }, since: 1, until: 5 };
                const selected = database.DatabaseCaptureEndpointsListResultV1Schema.parse(await host.invokeAction(
                    databaseActionLocalIdV1(database.DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1), selection));
                expect(selected).toMatchObject({ ok: true, items: [{ ...endpoint, totalDurationMs: 30 }], finding: {
                    kind: 'endpoint_latency', summary: { records: 1, totalTimeMs: 30 }, verification: {
                        readBefore: { action: database.DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1, input: selection },
                        findAfter: { action: database.DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
                            input: { source, endpoint, page: { limit: 1 }, since: 5 } },
                    },
                } });
                expect(selected).not.toHaveProperty('nextCursor');
                await expect(host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1), { source, page: { limit: 0 } })).rejects.toThrow();
                const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
                try { runtime.recordCoverage('selected', 'unsupported_frame'); }
                finally { clock.mockRestore(); }
                await expect(host.invokeAction(endpointAction, selection)).resolves.toMatchObject({
                    finding: { coverage: { status: 'complete' } },
                });
                runtime.recordCoverage('other', 'store_busy');
                const statusAction = databaseActionLocalIdV1(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1);
                await expect(host.invokeAction(statusAction, { source })).resolves.toMatchObject({
                    coverage: { lostObservations: 1, reason: 'unsupported_frame' },
                });
                await expect(host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_CLEAR_ACTION_ID_V1), { source }))
                    .resolves.toEqual({ ok: true });
                await expect(host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1), { source, page: { limit: 1 } }))
                    .resolves.toMatchObject({ ok: true, items: [] });
                await expect(host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1), { source, id: 'query' }))
                    .resolves.toEqual({ ok: true, source, detail: null });
                await expect(host.invokeAction(statusAction, { source })).resolves.toMatchObject({ coverage: { lostObservations: 0 } });
                await expect(runtime.store.list({ worktree: 'other', kind: 'query', limit: 1 }))
                    .resolves.toMatchObject([{ id: 'other-query' }]);
                expect(runtime.ingest.coverage('other').lostObservations).toBe(1);
            } finally { await host.dispose(); }
        } finally { fixture.close(); }
    });

    it('keeps the I/O gap visible and resumes real HTTP writes at the next batch', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const runtime = await createCaptureRuntime({ database: fixture.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
        const receiver = await runtime.acquireReceiver({ port: 0, context: { partition: 'selected' } });
        const send = (index: number) => fetch(`${receiver.endpoint}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: String(index), body: { stringValue: `log-${index}` } }] }] }] }) });
        try {
            expect((await send(1)).status).toBe(200);
            await runtime.ingest.settled();
            expect(await runtime.store.list({ worktree: 'selected', kind: 'log', limit: 10 })).toHaveLength(1);
            fixture.failWrites('SQLITE_IOERR');
            expect((await send(2)).status).toBe(200);
            await runtime.ingest.settled();
            fixture.failWrites(null);
            expect(runtime.ingest.coverage('selected').reason).toBe('SQLITE_IOERR');
            expect(await (await send(3)).json()).toEqual({});
            expect(runtime.ingest.coverage('selected').reason).toBe('SQLITE_IOERR');
            expect(await (await send(4)).json()).toEqual({});
            await runtime.ingest.settled();
            expect(await runtime.store.list({ worktree: 'selected', kind: 'log', limit: 10 })).toHaveLength(3);
        } finally { fixture.failWrites(null); await receiver.release(); await runtime.ingest.settled(); fixture.close(); }
    });

    it('persists project capture preference before stopping its real receiver and preserves another project', async () => {
        const fixture = createCaptureSqliteFixture(), account = accountStorageFixture();
        const owner = createCaptureBackgroundOwner(), lifetime = new AbortController();
        const storage: DaemonDatabaseService = { async database(_id, definition) {
            for (const migration of definition?.migrations ?? []) await migration.up(fixture.db);
            return fixture.db;
        } };
        const running = owner.run({ signal: lifetime.signal, services: { storage: { daemon: storage }, events: { host: { subscribe: () => ({ dispose() {} }) } } } });
        let lease: Awaited<ReturnType<typeof owner.acquireLocalCapture>> | undefined;
        try {
            const stop = (scope: typeof project) => owner.stopProjectCapture(scope, 'account');
            const configure = (scope: typeof project, enabled: boolean) => configureProjectCapture({ project: scope, enabled }, account.storage, stop);
            expect(await configure(project, true)).toEqual({ enabled: true });
            lease = await vi.waitFor(() => owner.acquireLocalCapture({ enabled: true, projectScope: project, ownerAccountId: 'account', physicalRootIdentity: '/physical/selected', partition: 'selected', urls: [], otlpPort: 0, signal: lifetime.signal }));
            expect((await fetch(`${lease.endpoint}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
            expect(await configure({ ...project, projectId: 'other' }, false)).toEqual({ enabled: false });
            expect((await fetch(`${lease.endpoint}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
            expect(await configure(project, false)).toEqual({ enabled: false });
            expect(await readCapturePreference(account.storage.kv.get, project)).toBe(false);
            await expect(fetch(`${lease.endpoint}/v1/logs`, { method: 'POST', body: '{}' })).rejects.toThrow();
            await expect(configureProjectCapture({ project, enabled: true }, undefined, stop))
                .rejects.toMatchObject({ code: 'plugin_service_unavailable' });
        } finally { await lease?.release(); lifetime.abort(); await running; fixture.close(); account.close(); }
    });

    // An encrypted person on somebody else's computer: without their key it can't be read whether they turned Capture on.
    it.each(['requester_account_material_unavailable', 'plugin_account_storage_unavailable'])(
        'names why Capture can neither be read nor turned on after %s, and never calls it off', async code => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const refused = async () => { throw new PluginError({ code }); };
        // Account KV is the host boundary; this is its typed refusal.
        const account = { kv: { get: refused, set: refused, delete: refused, list: refused, transaction: refused },
            collection() { throw new Error('Unused persistence operation'); } } satisfies PluginAccountStorageScope;
        const lifetime = new AbortController();
        const storage = { daemon: { async database() { return fixture.db; } }, account };
        const running = localCaptureBackground.run({ signal: lifetime.signal, services: { storage, events: { host: { subscribe: () => ({ dispose() {} }) } } } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN, services: { storage } });
        const caller = { requesterAccount: { accountId: 'guest' }, chosenMachine: { machineId: project.machineId, installationId: 'installed' } };
        try {
            const status = () => host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1),
                { source: { kind: 'worktree', ...project, workspaceId: 'selected' } }, caller);
            await expect(status()).rejects.toMatchObject({ code });
            await expect(host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1), { project, enabled: true }, caller))
                .rejects.toMatchObject({ code });
        } finally { lifetime.abort(); await running; await host.dispose(); fixture.close(); }
    });

    it.each(['ready', 'failed', 'cancelled'] as const)('reports selected preparation until the local listener settles as %s', async outcome => {
        const fixture = createCaptureSqliteFixture(), account = accountStorageFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const owner = localCaptureBackground, lifetime = new AbortController(), launchSignal = new AbortController();
        const storage = { daemon: { async database() { return fixture.db; } }, account: account.storage };
        const running = owner.run({ signal: lifetime.signal, services: { storage, events: { host: { subscribe: () => ({ dispose() {} }) } } } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN, services: { storage } });
        const caller = { requesterAccount: { accountId: 'account' }, chosenMachine: { machineId: project.machineId, installationId: 'installed' } };
        const source = { kind: 'worktree' as const, ...project, workspaceId: 'selected' };
        const status = (selected: typeof source, invocation = caller) =>
            host.invokeAction(database.databaseActionLocalIdV1(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1), { source: selected }, invocation);
        const partition = captureSourcePartition(source, caller.requesterAccount.accountId);
        const occupied = createServer();
        let port = 0;
        const heldBinding: { resume?: () => void } = {};
        const bindRequested = Promise.withResolvers<void>();
        let pending: ReturnType<typeof owner.acquireLocalCapture> | undefined;
        try {
            await host.invokeAction(database.databaseActionLocalIdV1(database.DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1), { project, enabled: true }, caller);
            if (outcome === 'failed') {
                occupied.listen(0, '127.0.0.1');
                await once(occupied, 'listening');
                const address = occupied.address();
                if (!address || typeof address === 'string') throw new Error('Expected an occupied TCP port');
                port = address.port;
            }
            // Hold only the external bind. The receiver still settles through the real OS listener.
            const listen = Server.prototype.listen;
            const held = vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...args: unknown[]) {
                heldBinding.resume = () => { Reflect.apply(listen, this, args); };
                bindRequested.resolve();
                return this;
            });
            try {
                pending = owner.acquireLocalCapture({ enabled: true, projectScope: project, ownerAccountId: caller.requesterAccount.accountId,
                    physicalRootIdentity: '/physical/selected', partition, urls: [], otlpPort: port, signal: launchSignal.signal });
                await Promise.race([bindRequested.promise, pending.then(() => { throw new Error('The receiver did not try to bind'); })]);
            } finally { held.mockRestore(); }
            if (!heldBinding.resume) throw new Error('The receiver did not try to bind');
            await expect(status(source)).resolves.toMatchObject({ ok: true, enabled: true, preparing: true });
            expect(await status({ ...source, workspaceId: 'other' })).not.toHaveProperty('preparing');
            expect(await status(source, { ...caller, requesterAccount: { accountId: 'another-account' } })).not.toHaveProperty('preparing');
            if (outcome === 'cancelled') {
                launchSignal.abort();
                expect(await status(source)).not.toHaveProperty('preparing');
            }
            heldBinding.resume();
            delete heldBinding.resume;
            const settled = await pending;
            expect(await status(source)).not.toHaveProperty('preparing');
            if (outcome === 'ready') {
                expect(settled.endpoint).toBeDefined();
                expect((await fetch(`${settled.endpoint}/v1/traces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(200);
            } else if (outcome === 'failed') {
                expect(settled.failures).toMatchObject([{ name: 'otlp', code: 'EADDRINUSE' }]);
            } else {
                expect(settled.endpoint).toBeUndefined();
            }
        } finally {
            heldBinding.resume?.();
            await (await pending)?.release();
            if (occupied.listening) await new Promise<void>(resolve => occupied.close(() => resolve()));
            lifetime.abort();
            await running;
            await host.dispose();
            fixture.close();
            account.close();
        }
    });

    it('reports restart for a stopped capture binding until the selected launch releases it', async () => {
        const fixture = createCaptureSqliteFixture(), account = accountStorageFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const owner = localCaptureBackground, lifetime = new AbortController();
        const storage = { daemon: { async database() { return fixture.db; } }, account: account.storage };
        const running = owner.run({ signal: lifetime.signal, services: { storage, events: { host: { subscribe: () => ({ dispose() {} }) } } } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN, services: { storage } });
        const caller = { requesterAccount: { accountId: 'account' }, chosenMachine: { machineId: project.machineId, installationId: 'installed' } };
        const source = { kind: 'worktree' as const, ...project, workspaceId: 'selected' };
        const other = { ...source, workspaceId: 'other' };
        const status = (selected: typeof source, invocation = caller) =>
            host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1), { source: selected }, invocation);
        const configure = (enabled: boolean) => host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1), { project, enabled }, caller);
        const launch = (selected: typeof source, otlpPort?: number) => owner.acquireLocalCapture({ enabled: true, projectScope: project,
            ownerAccountId: caller.requesterAccount.accountId, physicalRootIdentity: `/physical/${selected.workspaceId}`,
            partition: captureSourcePartition(selected, caller.requesterAccount.accountId), urls: [], otlpPort, signal: lifetime.signal });
        let selected: Awaited<ReturnType<typeof launch>> | undefined, withoutBinding: Awaited<ReturnType<typeof launch>> | undefined;
        try {
            await expect(configure(true)).resolves.toMatchObject({ ok: true, enabled: true });
            selected = await launch(source, 0);
            withoutBinding = await launch(other);
            expect(selected.endpoint).toBeDefined();
            expect(await status(source)).not.toHaveProperty('restartRequired');
            await expect(configure(false)).resolves.toMatchObject({ ok: true, enabled: false });
            expect(await status(source)).toMatchObject({ ok: true, enabled: false, restartRequired: true });
            expect(await status(other)).not.toHaveProperty('restartRequired');
            expect(await status(source, { ...caller, requesterAccount: { accountId: 'another-account' } })).not.toHaveProperty('restartRequired');
            await expect(configure(true)).resolves.toMatchObject({ ok: true, enabled: true });
            expect(await status(source)).toMatchObject({ ok: true, enabled: true, restartRequired: true });
            await selected.release();
            expect(await status(source)).not.toHaveProperty('restartRequired');
        } finally { await selected?.release(); await withoutBinding?.release(); lifetime.abort(); await running; await host.dispose(); fixture.close(); account.close(); }
    });

    it('lets a Machine Use grantee configure and clear only their own capture', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const custodian = { accountId: 'custodian', ...accountStorageFixture() };
        const guest = { accountId: 'guest', ...accountStorageFixture() };
        const anotherPerson = { accountId: 'another-person', ...accountStorageFixture() };
        const accounts = [custodian, guest, anotherPerson];
        const lifetime = new AbortController();
        const unusedStorage = async () => { throw new Error('Unused storage scope'); };
        const unusedScope = {
            get: unusedStorage,
            set: unusedStorage,
            delete: unusedStorage,
            list: unusedStorage,
            transaction: unusedStorage,
            consistency() { throw new Error('Unused storage scope'); },
        };
        const storage = {
            daemon: {
                ...unusedScope,
                async get() { return null; },
                getMany: unusedStorage,
                async database() { return fixture.db; },
            },
            account: custodian.storage,
            ephemeral: unusedScope,
            daemonSession: unusedScope,
        };
        const services = { storage, events: { host: { subscribe: () => ({ dispose() {} }) } } };
        const running = localCaptureBackground.run({ signal: lifetime.signal, services });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN, services: { storage } });
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services });
        const source = { kind: 'worktree' as const, ...project, workspaceId: 'shared-worktree' };
        const launches: Awaited<ReturnType<typeof localCaptureBackground.acquireLocalCapture>>[] = [];
        // The Home admission test covers Can use. This host supplies per-requester KV on the same daemon store.
        const caller = (account: typeof guest) => ({
            requesterAccount: { accountId: account.accountId },
            chosenMachine: { machineId: project.machineId, installationId: 'installed' },
            services: { storage: { ...storage, account: account.storage } },
        });
        const configure = (account: typeof guest, enabled: boolean) => host.invokeAction(
            databaseActionLocalIdV1(database.DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1), { project, enabled }, caller(account));
        const status = (account: typeof guest) => host.invokeAction(
            databaseActionLocalIdV1(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1), { source }, caller(account));
        const samples = (account: typeof guest) => lease.runtime.store.list({
            worktree: captureSourcePartition(source, account.accountId), kind: 'query', limit: 10,
        });
        try {
            for (const account of accounts) {
                const partition = captureSourcePartition(source, account.accountId);
                await expect(configure(account, true)).resolves.toEqual({ ok: true, enabled: true });
                launches.push(await localCaptureBackground.acquireLocalCapture({ enabled: true, projectScope: project,
                    ownerAccountId: account.accountId, physicalRootIdentity: '/physical/shared-worktree',
                    partition, urls: [], otlpPort: 0, signal: lifetime.signal }));
                expect(launches.at(-1)?.endpoint).toBeDefined();
                await lease.runtime.store.write([{ id: account.accountId, worktree: partition, kind: 'query', source: 'wire', at: 1 }]);
                await expect(samples(account)).resolves.toMatchObject([{ id: account.accountId }]);
            }
            await expect(configure(guest, false)).resolves.toEqual({ ok: true, enabled: false });
            await expect(host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_CLEAR_ACTION_ID_V1), { source }, caller(guest)))
                .resolves.toEqual({ ok: true });
            await expect(status(guest)).resolves.toMatchObject({ enabled: false, restartRequired: true });
            await expect(samples(guest)).resolves.toEqual([]);
            for (const account of [custodian, anotherPerson]) {
                const captured = await status(account);
                expect(captured).toMatchObject({ enabled: true });
                expect(captured).not.toHaveProperty('restartRequired');
                await expect(samples(account)).resolves.toMatchObject([{ id: account.accountId }]);
            }
        } finally {
            for (const launch of launches) await launch.release();
            await lease.release();
            lifetime.abort();
            await running;
            await host.dispose();
            fixture.close();
            for (const account of accounts) account.close();
        }
    });
});
