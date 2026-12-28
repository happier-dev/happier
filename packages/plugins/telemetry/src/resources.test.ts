import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { describe, expect, it, vi } from 'vitest';
import { createCanonicalJsonSigningInput, definePlugin, PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1, type DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginDynamicResourceInvocationOptionsV1 } from '@happier-dev/plugin-sdk/resources';
import { PluginServiceListFieldResourceResultV1Schema } from '@happier-dev/plugin-sdk/ui';
import { readTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';
import * as database from '@happier-dev/database-protocol';
import { createCaptureActions, createCaptureSelectedSourceReaders } from './actions.js';
import { createCaptureBackgroundOwner, localCaptureBackground } from './background.js';
import { captureSourcePartition } from './partition.js';
import { createCaptureSqliteFixture } from './testing/sqlite.js';
import { captureMigrations } from './store/capture.js';
import { DATABASE_CAPTURE_PLUGIN } from './manifest.js';
import type { ExceptionIssueRecord } from './exceptions/issueRecord.js';

const source = { kind: 'worktree' as const, serverId: 'home', machineId: 'machine', projectId: 'project', workspaceId: 'workspace' };
const unavailable = () => { throw new Error('Unused public host service'); };

it.each([
    { view: 'query', input: { source, id: 'query' } },
    { view: 'trace', input: { source, traceId: 'trace', page: { limit: 10 } } },
])('refuses to open a live $view detail Resource', async launchInput => {
    const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
    try {
        const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
        if (!resource?.createProducer) throw new Error('Capture Resource is missing');
        const options = createTestResourceInvocationContext({ context: { kind: 'surface', mountInstanceKey: 'detail', launchInput } });
        await expect(resource.createProducer(options).then(async producer => {
            await producer.dispose();
        })).rejects.toMatchObject({ code: 'plugin_resource_producer_placement_unavailable' });
    } finally { await host.dispose(); }
});

it('follows the issue count and last occurrence across own records and the admitted collector, without following a legacy grant', async () => {
    const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
    try {
        const resource = host.registration('resources', 'environment-open-issues');
        expect(resource).toBeDefined();
        if (!resource) throw new Error('The Environment issue read is not registered');
        const row = (rowId: string, status: ExceptionIssueRecord['status'], lastSeenAtMs: number) => ({
            rowId, revision: 1, value: { id: rowId, environmentId: 'app', fingerprint: rowId, title: rowId, status,
                count: 1, firstSeenAtMs: 1, lastSeenAtMs, asOfMs: lastSeenAtMs, createdAtMs: 1, updatedAtMs: lastSeenAtMs },
        });
        let resolvedLastSeenAtMs = 4;
        const own = vi.fn(async (_query: { cursor?: string }) => _query.cursor === 'own-next'
            ? { rows: [row('resolved', 'resolved', resolvedLastSeenAtMs)], changeCursor: 2 }
            : { rows: [row('same-id', 'open', 3)], nextCursor: 'own-next', changeCursor: 2 });
        const shared = vi.fn(async () => ({ rows: [{ ...row('legacy', 'open', 20), ownerAccountId: 'legacy-owner', access: 'view' }] }));
        const collector = vi.fn(async (_environmentId: string, cursor?: string) => {
            const { fingerprint: _fingerprint, ...visible } = row(cursor ? 'second-member' : 'member', cursor ? 'ignored' : 'open', cursor ? 5 : 7).value;
            return { kind: 'page' as const, items: [visible], ...(cursor ? {} : { nextCursor: 'collector-next' }) };
        });
        const dispose = vi.fn();
        let notifyHost: ((environmentId?: string) => void) | undefined;
        const watch = vi.fn((selection: { prefixes?: readonly (readonly string[])[] }, callback: () => void) => {
            // The host filters indexed changes and still delivers sharing resets without index metadata.
            notifyHost = environmentId => {
                if (!environmentId || !selection.prefixes || selection.prefixes.some(([id]) => id === environmentId)) callback();
            };
            return { dispose };
        });
        // The SDK Account Collection is the transport and envelope boundary.
        const accountStorage = { collection: () => ({ query: own, sharing: { sharedWithMe: shared }, watch }) } as unknown as
            NonNullable<PluginDynamicResourceInvocationOptionsV1['accountStorage']>;
        const signal = new AbortController().signal;
        const context = {
            accountScope: { serverId: 'home', accountId: 'reader' }, signal,
            services: { storage: { account: accountStorage }, actions: { async execute(action: unknown, input: { environmentId?: string; environmentIds?: readonly string[]; cursor?: string }) {
                if (action === 'deployments.environments.list') return { ok: true, items: (input.environmentIds ?? []).map(id => ({
                    id, serverId: 'home', telemetryMachineId: id === 'empty' ? undefined : 'member-colocated-collector',
                })), nextCursor: null };
                expect(action).not.toBe('deployments.environments.get');
                if (input.environmentId === 'offline') throw new PluginError({ code: 'telemetry_collector_unavailable' });
                return collector(input.environmentId!, input.cursor);
            } } },
        };
        const options = createTestResourceInvocationContext({ accountStorage, signal, async readAction(ref, input) {
            // Supply the resource's real same-plugin Account Action; Home and the collector are transport boundaries.
            const actions = (await import('./exceptions/sourceActions.js')).TELEMETRY_EXCEPTION_SOURCE_ACTIONS;
            if (!(ref.localId in actions)) throw new Error('Unregistered Telemetry read');
            const action = actions[ref.localId as keyof typeof actions];
            const run = action.run as (request: unknown, context: unknown) => Promise<import('@happier-dev/plugin-sdk').JsonValue>;
            return { ok: true, result: await run(input, context) };
        }, context: {
            kind: 'surface', mountInstanceKey: 'services', launchInput: {
                entity: 'service', serverId: 'home', environmentIds: ['app', 'empty', 'offline'], includeTrend: false,
            },
        } });
        const notify = vi.fn();
        const observation = await resource.observe(notify, options);
        const value = await resource.read(options);
        const snapshot = PluginServiceListFieldResourceResultV1Schema.parse(JSON.parse(String(value)));
        expect(snapshot.items[0]?.facts).toMatchObject({ 'open-issues': { value: 2 }, 'last-issue-seen': { value: 7 } });
        const entry = snapshot.items[0]?.facts?.['latest-issue-entry']?.value;
        expect(typeof entry === 'string' && readTriageEntryRouteSegmentV1(entry)).toEqual({
            source: { pluginId: 'happier.telemetry', localId: 'exceptions' },
            kindId: 'exception', collisionScope: 'environment:app', entryId: 'member',
        });
        expect(snapshot.items[1]).toEqual({ environmentId: 'empty', value: null,
            facts: { 'open-issues': { value: 0 }, 'last-issue-seen': { value: null } } });
        expect(snapshot.items[2]).toEqual({ environmentId: 'offline', value: null, facts: { 'last-issue-seen': { value: null } } });
        const index = { index: 'by-environment', prefixes: [['app'], ['empty'], ['offline']], order: 'asc' };
        expect(own.mock.calls.map(([query]) => query)).toEqual([index, { ...index, cursor: 'own-next' }]);
        expect(shared).not.toHaveBeenCalled();
        expect(collector.mock.calls).toEqual([['app', undefined], ['app', 'collector-next']]);
        resolvedLastSeenAtMs = 8;
        notifyHost?.('another-environment');
        expect(notify).toHaveBeenCalledTimes(0);
        notifyHost?.('app');
        expect(notify).toHaveBeenCalledOnce();
        const refreshed = PluginServiceListFieldResourceResultV1Schema.parse(JSON.parse(String(await resource.read(options))));
        expect(refreshed.items[0]?.facts).toMatchObject({ 'open-issues': { value: 2 }, 'last-issue-seen': { value: 8 } });
        notifyHost?.();
        expect(notify).toHaveBeenCalledTimes(2);
        await observation.dispose();
        expect(dispose).toHaveBeenCalledOnce();
    } finally { await host.dispose(); }
});

describe('capture demanded Resource through real public Actions', () => {
    it('refreshes Worktree status on coverage loss without reading preferences for captured rows', async () => {
        const fixture = createCaptureSqliteFixture();
        const lifetime = new AbortController();
        const getPreference = vi.fn(async () => null);
        const storage = {
            daemon: { async database() { return fixture.db; } }, account: { kv: { get: getPreference } },
        } as unknown as PluginServices['storage'];
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN, services: { storage } });
        const caller = { requesterAccount: { accountId: 'account' }, chosenMachine: { machineId: source.machineId, installationId: 'installation' } };
        const partition = captureSourcePartition(source, caller.requesterAccount.accountId);
        try {
            const options = createTestResourceInvocationContext({ ...caller, signal: lifetime.signal, context: {
                kind: 'surface', mountInstanceKey: 'worktree-status', launchInput: { view: 'status', input: { source } },
            }, async readAction(ref, input) { return { ok: true, result: await host.invokeAction(ref.localId, input, caller) }; } });
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Capture Resource is missing');
            const producer = await resource.createProducer(options);
            const reads: ReturnType<typeof producer.read>[] = [];
            const watch = await producer.observe(() => { reads.push(producer.read(options)); }, options);
            try {
                const readStatus = (serialized: unknown) => database.DatabaseCaptureResourceSnapshotV1Schema.parse(JSON.parse(String(serialized)));
                expect(readStatus(await producer.read(options))).toMatchObject({ result: { ok: true, enabled: false } });
                getPreference.mockClear();
                const kinds = ['query', 'span', 'log'] as const;
                for (let at = 0; at < 20; at++) {
                    await lease.runtime.store.write(kinds.map(kind => ({ id: `${kind}-${at}`, kind, at, worktree: partition, source: 'otlp' })));
                }
                await Promise.all(reads);
                expect(reads).toHaveLength(0);
                expect(getPreference).not.toHaveBeenCalled();
                lease.runtime.recordCoverage(partition, 'unsupported_frame', '/project');
                expect(reads).toHaveLength(1);
                expect(readStatus(await reads[0])).toMatchObject({ result: { coverage: { lostObservations: 1, reason: 'unsupported_frame' } } });
                expect(getPreference).toHaveBeenCalledOnce();
            } finally { await Promise.allSettled(reads); await watch.dispose(); await producer.dispose(); }
        } finally { await host.dispose(); await lease.release(); lifetime.abort(); fixture.close(); }
    });

    it('pushes committed product events to an open Live now demand without polling or re-admission', async () => {
        const fixture = createCaptureSqliteFixture();
        const owner = localCaptureBackground;
        const lifetime = new AbortController();
        for (const migration of owner.analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
        const daemonStorage = { database: async () => fixture.db };
        const address = { serverId: 'home', environmentId: 'app' };
        const admitTelemetryRead = vi.fn(async () => ({
            environment: { ...address, revision: 1 }, collectorMachineId: 'collector', capabilities: { events: true },
        }));
        const deploymentDatabases = { admitTelemetryRead } as unknown as PluginServices['deploymentDatabases'];
        const options = createTestResourceInvocationContext({
            signal: lifetime.signal, daemonStorage, deploymentDatabases,
            context: { kind: 'surface', mountInstanceKey: 'live', launchInput: { view: 'analytics-live', input: address } },
        });
        const store = owner.analyticsStore({ signal: lifetime.signal, services: { storage: { daemon: daemonStorage } } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
        try {
            vi.setSystemTime(3_600_000);
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Capture Resource registration is missing');
            const producer = await resource.createProducer(options);
            try {
                const read = async () => JSON.parse(String(await producer.read(options)));
                const updates: Promise<unknown>[] = [];
                const observation = await producer.observe(() => { updates.push(read()); }, options);
                try {
                    expect(await read()).toMatchObject({ view: 'analytics-live', result: { recentEvents: [] } });
                    const reads = fixture.queryRows.length;
                    await vi.advanceTimersByTimeAsync(60_000);
                    expect(fixture.queryRows).toHaveLength(reads);
                    const event = { id: 'one', name: 'checkout_started', at: Date.now() - 10, actorId: 'actor' };
                    await store.ingest('environment:elsewhere', [event]);
                    expect(updates).toHaveLength(0);
                    await store.ingest('environment:app', [event]);
                    await store.ingest('environment:app', [event]);
                    expect(await Promise.all(updates)).toMatchObject([
                        { view: 'analytics-live', result: { recentEvents: [{ id: event.id }] } },
                    ]);
                    expect(admitTelemetryRead).toHaveBeenCalledOnce();
                } finally { await observation.dispose(); }
                await store.ingest('environment:app', [{ id: 'after-close', name: 'checkout', at: Date.now() }]);
                expect(updates).toHaveLength(1);
            } finally { await producer.dispose(); }
        } finally {
            vi.useRealTimers();
            lifetime.abort();
            await store.close();
            await host.dispose();
            fixture.close();
        }
    });

    it('reads one mounted Environment batch and releases its selected push subscriptions', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        // The daemon SQL handle and host Environment admission are SDK boundaries.
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const admitTelemetryRead = vi.fn(async (input: { environmentId: string }) => ({
            environment: { serverId: 'home', environmentId: input.environmentId, revision: 1 }, collectorMachineId: 'collector',
            capabilities: { metrics: true },
        }));
        const deploymentDatabases = { admitTelemetryRead } as unknown as PluginServices['deploymentDatabases'];
        const lifetime = new AbortController();
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
        const options: PluginDynamicResourceInvocationOptionsV1 = { signal: lifetime.signal, deploymentDatabases,
            daemonStorage: storage.daemon,
            context: { kind: 'surface', mountInstanceKey: 'requests', launchInput: {
                entity: 'service', serverId: 'home', environmentIds: ['app', 'empty'],
            } },
            resources: { describe: unavailable, read: unavailable, watch: unavailable, invokeDemand: unavailable, notifyDemands: unavailable },
            observeAction: unavailable,
            async readAction() { return { ok: false, errorCode: 'deployment_target_role_unavailable',
                error: 'The nested Action has no original collector admission' }; },
        };
        try {
            const until = database.TELEMETRY_REQUESTS_WINDOW_MS_V1 + 1000;
            vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
            vi.setSystemTime(until);
            await lease.runtime.store.write(['web', 'worker'].map((serviceName, index) => ({ id: serviceName,
                kind: 'span' as const, spanKind: 2, source: 'otlp' as const, worktree: 'environment:app', at: 1500 + index,
                serviceName, durationMs: index + 1 })));
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Resource registration missing');
            const producer = await resource.createProducer(options);
            let invalidations = 0;
            let invalidatedScopes: PluginDynamicResourceInvocationOptionsV1['invalidatedScopes'];
            const observation = await producer.observe((change) => {
                invalidations++;
                invalidatedScopes = change && 'length' in change ? change : undefined;
            }, options);
            try {
                const first = PluginServiceListFieldResourceResultV1Schema.parse(JSON.parse(String(await producer.read(options))));
                expect(first).toMatchObject({ items: [
                    { environmentId: 'app', value: 2, provenance: { basis: 'sampled_spans', window: { since: 1000, until } },
                        facts: { 'http-p95': { value: 2, provenance: { basis: 'sampled_spans' } },
                            'http-error-rate': { value: 0, provenance: { basis: 'sampled_spans' } } } },
                    { environmentId: 'empty', value: null, provenance: { completeness: 'unknown' }, trend: [],
                        facts: { 'http-p95': { value: null }, 'http-error-rate': { value: null } } },
                ] });
                expect(admitTelemetryRead.mock.calls.map(([input]) => input.environmentId)).toEqual(['app', 'empty']);
                await vi.advanceTimersByTimeAsync(60_000);
                expect(admitTelemetryRead).toHaveBeenCalledTimes(2);
                expect(invalidations).toBe(0);
                await lease.runtime.store.write([{ id: 'elsewhere', kind: 'span', source: 'otlp', worktree: 'environment:elsewhere', at: 1500 }]);
                expect(invalidations).toBe(0);
                await lease.runtime.store.write([
                    { id: 'unrelated-log', kind: 'log', source: 'otlp', worktree: 'environment:app', at: 1500 },
                    { id: 'unrelated-query', kind: 'query', source: 'otlp', worktree: 'environment:empty', at: 1500 },
                ]);
                expect(invalidations).toBe(0);
                const batch = ['app', 'empty'].map(environmentId => ({ id: 'more', kind: 'span' as const, spanKind: 2,
                    source: 'otlp' as const, worktree: `environment:${environmentId}`, serviceName: 'third', durationMs: 1, at: 2100 }));
                await lease.runtime.store.write(batch);
                expect(invalidations).toBe(1);
                await lease.runtime.store.write(batch);
                expect(invalidations).toBe(1);
                vi.setSystemTime(until + 200);
                expect(JSON.parse(String(await producer.read(options)))).toMatchObject({ items: [
                    { environmentId: 'app', value: 3, provenance: { window: { since: 1200, until: until + 200 } } },
                    { environmentId: 'empty', value: 1 },
                ] });
                expect(admitTelemetryRead).toHaveBeenCalledTimes(2);
                const summaryOptions: PluginDynamicResourceInvocationOptionsV1 = { ...options, context: {
                    kind: 'surface', mountInstanceKey: 'summary', launchInput: {
                        entity: 'service', serverId: 'home', environmentIds: ['app'], includeTrend: false,
                    },
                } };
                const summary = await resource.createProducer(summaryOptions);
                try {
                    expect(JSON.parse(String(await summary.read(summaryOptions)))).toMatchObject({ items: [{
                        environmentId: 'app', value: 3, trend: [], facts: {
                            'http-p95': { value: 2 }, 'http-error-rate': { value: 0 },
                        },
                    }] });
                    expect(admitTelemetryRead.mock.calls.map(([input]) => input.environmentId)).toEqual(['app', 'empty', 'app']);
                } finally { await summary.dispose(); }
                const query = vi.spyOn(fixture.db, 'query');
                await lease.runtime.store.write([{ id: 'one-scope-change', kind: 'span', spanKind: 2,
                    source: 'otlp', worktree: 'environment:app', serviceName: 'one-scope', durationMs: 1, at: 2190 }]);
                expect(invalidations).toBe(2);
                query.mockClear();
                const next = PluginServiceListFieldResourceResultV1Schema.parse(JSON.parse(String(await producer.read({
                    ...options, invalidatedScopes,
                }))));
                expect(next.items.map(({ environmentId, value }) => [environmentId, value])).toEqual([['app', 4], ['empty', 1]]);
                const selects = (partition: string) => query.mock.calls.filter(([sql, bindings]) =>
                    /^\s*(SELECT|WITH)\b/i.test(sql) && bindings?.includes(partition)).length;
                const reads = { changed: selects('environment:app'), sibling: selects('environment:empty') };
                console.log('Telemetry SQL reads after one changed partition', reads);
                expect(reads.changed).toBeGreaterThan(0);
                expect(reads.sibling).toBe(0);
                query.mockClear();
                await producer.read(options);
                expect(selects('environment:app')).toBeGreaterThan(0);
                expect(selects('environment:empty')).toBeGreaterThan(0);
                await observation.dispose(); await producer.dispose();
                await lease.runtime.clear('environment:app');
                expect(invalidations).toBe(2);
            } finally { await observation.dispose(); await producer.dispose(); }
        } finally { vi.useRealTimers(); lifetime.abort(); await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('shows HTTP counts without latency from histograms with mixed units', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const deploymentDatabases = { admitTelemetryRead: async ({ environmentId }: { environmentId: string }) => ({
            environment: { serverId: 'home', environmentId, revision: 1 }, collectorMachineId: 'collector',
            capabilities: { metrics: true },
        }) } as unknown as PluginServices['deploymentDatabases'];
        const lifetime = new AbortController();
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        const since = 1000;
        const until = since + database.TELEMETRY_REQUESTS_WINDOW_MS_V1;
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(until);
        try {
            const { normalizeOtlpEnvelope } = await import('./otlp/normalization.js');
            for (const [environmentId, units] of [
                ['matching', ['s', 's']], ['seconds-first', ['s', 'ms']], ['milliseconds-first', ['ms', 's']],
            ] as const) {
                const { metrics } = normalizeOtlpEnvelope('metrics', { resourceMetrics: units.map((unit, index) => ({
                    resource: { attributes: [
                        { key: 'service.name', value: { stringValue: 'api' } },
                        { key: 'service.instance.id', value: { stringValue: `replica-${index}` } },
                    ] },
                    scopeMetrics: [{ metrics: [{ name: 'http.server.request.duration', unit,
                        histogram: { aggregationTemporality: 1, dataPoints: [{
                            startTimeUnixNano: String(BigInt(since) * 1_000_000n),
                            timeUnixNano: String(BigInt(until) * 1_000_000n),
                            count: '100', explicitBounds: [1], bucketCounts: ['100', '0'],
                        }] } }] }],
                })) }, unavailable);
                await lease.runtime.store.write(metrics.map(metric => ({ worktree: `environment:${environmentId}`, kind: 'metric', metric })));
            }
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Resource registration missing');
            const options = createTestResourceInvocationContext({ signal: lifetime.signal, deploymentDatabases, daemonStorage: storage.daemon,
                context: { kind: 'surface', mountInstanceKey: 'requests', launchInput: {
                    entity: 'service', serverId: 'home', environmentIds: ['matching', 'seconds-first', 'milliseconds-first'],
                } },
            });
            const producer = await resource.createProducer(options);
            try {
                const result = PluginServiceListFieldResourceResultV1Schema.parse(JSON.parse(String(await producer.read(options))));
                expect(result.items).toMatchObject([
                    { environmentId: 'matching', value: 200, facts: { 'http-p95': { value: 950 } } },
                    { environmentId: 'seconds-first', value: 200, facts: { 'http-p95': { value: null } } },
                    { environmentId: 'milliseconds-first', value: 200, facts: { 'http-p95': { value: null } } },
                ]);
                for (const environmentId of ['seconds-first', 'milliseconds-first']) {
                    const latency = await host.invokeAction(databaseActionLocalIdV1(database.TELEMETRY_METRICS_READ_ACTION_ID_V1), {
                        serverId: 'home', environmentId, since, until, measure: { kind: 'http', statistic: 'p95' },
                    });
                    expect(latency).toMatchObject({ result: { status: 'unknown',
                        measurements: { reasons: ['incompatible_series'], completeness: 'unknown' } }, trend: [] });
                    expect(latency).not.toHaveProperty('result.measurements.p50Ms');
                    expect(latency).not.toHaveProperty('result.measurements.p95Ms');
                }
            } finally { await producer.dispose(); }
        } finally { vi.useRealTimers(); lifetime.abort(); await host.dispose(); await lease.release(); fixture.close(); }
    });

    it.each(['environment', 'worktree'] as const)('keeps one admitted rolling capture list live for %s', async kind => {
        const fixture = createCaptureSqliteFixture();
        const lifetime = new AbortController();
        const consumer = new AbortController();
        const selected = kind === 'worktree' ? source : { kind, serverId: 'home', environmentId: 'app' };
        const partition = captureSourcePartition(selected, 'requester');
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const daemonStorage = { database: async () => fixture.db };
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage: { daemon: daemonStorage } } });
        const admitTelemetryRead = vi.fn(async ({ environmentId }: { environmentId: string }) => {
            expect(environmentId).toBe('app');
            return { environment: { serverId: 'home', environmentId, revision: 1 }, collectorMachineId: 'machine',
                capabilities: { logs: true } };
        });
        const deploymentDatabases = { admitTelemetryRead } as unknown as PluginServices['deploymentDatabases'];
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
        const options = { signal: consumer.signal, requesterAccount: { accountId: 'requester' },
            chosenMachine: { machineId: 'machine', installationId: 'installation' }, daemonStorage, deploymentDatabases,
            context: { kind: 'surface' as const, mountInstanceKey: 'rolling-logs', launchInput: { view: 'logs', windowMs: 100,
                input: { source: selected, page: { limit: 10 } } } },
            resources: { describe: unavailable, read: unavailable, watch: unavailable, invokeDemand: unavailable, notifyDemands: unavailable },
            observeAction: unavailable, readAction: unavailable,
        };
        try {
            vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
            vi.setSystemTime(1_000);
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Capture Resource is missing');
            const log = (id: string, at: number, worktree = partition) => ({ id, at, worktree, kind: 'log' as const, source: 'otlp' as const });
            lease.runtime.ingest.recordLoss(partition, 'invalid_telemetry', 10);
            await lease.runtime.store.write([log('old-window', 925)]);
            const producer = await resource.createProducer(options);
            const snapshots: Promise<unknown>[] = [];
            const read = async () => database.DatabaseCaptureResourceSnapshotV1Schema.parse(JSON.parse(String(await producer.read(options))));
            const observation = await producer.observe(() => { snapshots.push(read()); }, options);
            try {
                expect(await read()).toMatchObject({ view: 'logs', window: { since: 900, until: 1_000 },
                    result: { source: selected, items: [{ id: 'old-window' }] } });
                const queryCount = fixture.queryRows.length;
                await vi.advanceTimersByTimeAsync(60_000);
                expect(snapshots).toHaveLength(0);
                expect(fixture.queryRows).toHaveLength(queryCount);
                expect(admitTelemetryRead).toHaveBeenCalledTimes(kind === 'environment' ? 1 : 0);
                vi.setSystemTime(1_150);
                await lease.runtime.store.write([log('other', 1_028, 'environment:unrelated')]);
                expect(snapshots).toHaveLength(0);
                await lease.runtime.store.write([log('new', 1_125)]);
                expect(await Promise.all(snapshots)).toMatchObject([{ view: 'logs', window: { since: 1_050, until: 1_150 },
                    result: { source: selected, items: [{ id: 'new' }] }, coverage: { lostObservations: 0, reason: null } }]);
                expect(fixture.queryRows).toHaveLength(queryCount + 1);
                lease.runtime.recordCoverage('environment:unrelated', 'invalid_telemetry');
                expect(snapshots).toHaveLength(1);
                lease.runtime.recordCoverage(partition, 'invalid_telemetry');
                expect(await snapshots.at(-1)).toMatchObject({
                    coverage: { lostObservations: 0, reason: 'invalid_telemetry' },
                    result: { source: selected, items: [{ id: 'new' }] },
                });
                expect(fixture.queryRows).toHaveLength(queryCount + 2);
                expect(admitTelemetryRead).toHaveBeenCalledTimes(kind === 'environment' ? 1 : 0);
                // Once the window has moved past the gap, its rows are complete again.
                vi.setSystemTime(1_251);
                expect(await read()).toMatchObject({ window: { since: 1_151 }, coverage: { lostObservations: 0, reason: null } });
                await observation.dispose(); await producer.dispose();
                await lease.runtime.store.write([log('after-close', 1_040)]);
                expect(snapshots).toHaveLength(2);
            } finally { await observation.dispose(); await producer.dispose(); }
        } finally { vi.useRealTimers(); consumer.abort(); lifetime.abort(); await host.dispose(); await lease.release(); fixture.close(); }
    });


    it.each(['finite', 'rolling'] as const)('pushes %s cost operands and stops on disposal', async mode => {
        const fixture = createCaptureSqliteFixture(), owner = localCaptureBackground;
        const lifetime = new AbortController(), consumer = new AbortController();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const selectedSource = { kind: 'environment' as const, serverId: 'home', environmentId: 'app' };
        const admitTelemetryRead = vi.fn(async () => ({
            environment: { serverId: 'home', environmentId: 'app', revision: 1 }, collectorMachineId: 'collector',
            capabilities: { queries: true, traces: true, appLlmCost: true },
        }));
        const deploymentDatabases = { admitTelemetryRead } as unknown as PluginServices['deploymentDatabases'];
        const lease = await owner.acquireRuntime({ signal: lifetime.signal, services: { storage } });
        const partition = captureSourcePartition(selectedSource, undefined);
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        const options = { signal: consumer.signal, requesterAccount: { accountId: 'requester' },
            chosenMachine: { machineId: 'collector', installationId: 'installation' }, daemonStorage: storage.daemon, deploymentDatabases,
            context: { kind: 'surface', mountInstanceKey: 'costs', launchInput: mode === 'rolling'
                ? { view: 'costs', windowMs: 100, input: { source: selectedSource, serviceName: 'api', groupByRoute: true } }
                : { view: 'costs', input: { source: selectedSource, since: 0, until: 100 } } },
            resources: { describe: unavailable, read: unavailable, watch: unavailable, invokeDemand: unavailable, notifyDemands: unavailable },
            observeAction: unavailable,
            async readAction(ref, input) {
                if (mode === 'rolling') throw new Error('admitted rolling reads must use their selected source');
                return { ok: true, result: await host.invokeAction(ref.localId, input) };
            },
        } satisfies PluginDynamicResourceInvocationOptionsV1;
        try {
            vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(100);
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            expect(resource).toBeDefined();
            if (!resource?.createProducer) throw new Error('Resource registration missing');
            const creation = resource.createProducer(options);
            await expect(creation).resolves.toBeDefined();
            const producer = await creation;
            let invalidations = 0;
            const observation = await producer.observe(() => { invalidations++; }, options);
            try {
                expect(JSON.parse(String(await producer.read(options)))).toMatchObject({ view: 'costs', result: {
                    ok: true, items: [], coverage: { callCount: 0 } } });
                const tokens = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: null };
                await lease.runtime.store.write([{ id: 'call', kind: 'span', source: 'otlp', worktree: partition, at: 1, serviceName: 'api',
                    genAi: { provider: null, modelId: 'model', requestedModel: 'model', operation: 'chat', tokens,
                        tokenCategories: tokens, reportedCost: null } }]);
                expect(invalidations).toBe(1);
                const snapshot = database.DatabaseCaptureResourceSnapshotV1Schema.parse(JSON.parse(String(await producer.read(options))));
                expect(snapshot).toMatchObject({ view: 'costs', result: { ok: true, coverage: { callCount: 1 }, items: [{ tokens }] } });
                expect(admitTelemetryRead).toHaveBeenCalledTimes(1);
                await lease.runtime.store.write([{ id: 'unrelated-log', kind: 'log', source: 'otlp', worktree: partition, at: 2 }]);
                expect(invalidations).toBe(1);
                await observation.dispose(); await producer.dispose();
                await lease.runtime.clear(partition);
                expect(invalidations).toBe(1);
            } finally { await observation.dispose(); await producer.dispose(); }
        } finally { vi.useRealTimers(); consumer.abort(); lifetime.abort(); await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('pushes the selected Metrics overview only on collector changes until the viewer closes it', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const lifetime = new AbortController();
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const admitTelemetryRead = vi.fn(async () => ({
            collectorMachineId: 'collector', capabilities: { metrics: true },
        }));
        const deploymentDatabases = { admitTelemetryRead } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        try {
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Resource registration missing');
            const options = {
                signal: lifetime.signal, requesterAccount: { accountId: 'requester' },
                chosenMachine: { machineId: 'collector', installationId: 'installation' },
                daemonStorage: storage.daemon, deploymentDatabases,
                context: { kind: 'surface', mountInstanceKey: 'metrics', launchInput: { view: 'metrics', windowMs: 100_000,
                    input: { view: 'overview', serverId: 'home', environmentId: 'app' } } },
                resources: { describe: unavailable, read: unavailable, watch: unavailable, invokeDemand: unavailable, notifyDemands: unavailable },
                observeAction: unavailable, readAction: unavailable,
            } satisfies PluginDynamicResourceInvocationOptionsV1;
            const producer = await resource.createProducer(options);
            let invalidations = 0;
            const watch = await producer.observe(() => { invalidations++; }, options);
            const span = (environment: string) => ({ id: environment, kind: 'span' as const, spanKind: 2, source: 'otlp' as const,
                worktree: `environment:${environment}`, at: Date.now() - 10, serviceName: 'api', durationMs: 18 });
            try {
                expect(JSON.parse(String(await producer.read(options)))).toMatchObject({ view: 'metrics', result: { services: [], selected: null } });
                await lease.runtime.store.write([span('unrelated')]);
                expect(invalidations).toBe(0);
                await lease.runtime.store.write([span('app')]);
                expect(invalidations).toBe(1);
                const snapshot = database.DatabaseCaptureResourceSnapshotV1Schema.parse(JSON.parse(String(await producer.read(options))));
                expect(snapshot).toMatchObject({ view: 'metrics', result: { selected: { serviceName: 'api' } } });
                expect(admitTelemetryRead).toHaveBeenCalledTimes(1);
            } finally { await watch.dispose(); await producer.dispose(); }
            await lease.runtime.clear('environment:app');
            expect(invalidations).toBe(1);
        } finally { lifetime.abort(); await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('pushes Product status for a late event and a second client’s actor erasure without moving sample time', async () => {
        const owner = localCaptureBackground;
        const fixture = createCaptureSqliteFixture();
        for (const migration of [...captureMigrations, ...owner.analyticsDatabaseDefinition.migrations]) await migration.up(fixture.db);
        const lifetime = new AbortController();
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const source = { kind: 'environment' as const, serverId: 'home', environmentId: 'late-events' };
        const partition = captureSourcePartition(source, undefined);
        const deploymentDatabases = {
            async admitTelemetryRead() {
                return { environment: { environmentId: source.environmentId }, collectorMachineId: 'collector', capabilities: { events: true } };
            },
            async admitTelemetryClear() {},
        } as unknown as PluginServices['deploymentDatabases'];
        const host = await createPluginTestkit({
            manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN, services: { storage, deploymentDatabases },
        });
        const chosenMachine = { machineId: 'collector', installationId: 'installation' };
        try {
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Capture Resource is missing');
            const options = createTestResourceInvocationContext({
                signal: lifetime.signal, requesterAccount: { accountId: 'viewer' }, chosenMachine,
                daemonStorage: storage.daemon, deploymentDatabases,
                context: { kind: 'surface', mountInstanceKey: 'product', launchInput: { view: 'status', input: { source } } },
            });
            const producer = await resource.createProducer(options);
            const invalidate = vi.fn();
            const watch = await producer.observe(invalidate, options);
            try {
                const readStatus = async () => database.DatabaseCaptureResourceSnapshotV1Schema.parse(JSON.parse(String(await producer.read(options))));
                const store = owner.analyticsStore({ signal: lifetime.signal, services: { storage } });
                const at = Date.now();
                const newest = { id: 'newest', actorId: 'newest-visitor', name: '$pageview', at };
                const older = { ...newest, id: 'older', actorId: 'older-visitor', at: at - 60_000 };

                await expect(store.ingest(partition, [newest])).resolves.toEqual({ accepted: 1 });
                expect(invalidate).toHaveBeenCalledTimes(1);
                const first = await readStatus();
                expect(first).toMatchObject({ view: 'status', result: { ok: true, analyticsRevision: 1, capabilityLastSampleAt: { events: at } } });

                await expect(store.ingest(partition, [older])).resolves.toEqual({ accepted: 1 });
                expect(invalidate).toHaveBeenCalledTimes(2);
                const late = await readStatus();
                expect(late).toMatchObject({ result: { analyticsRevision: 2, capabilityLastSampleAt: { events: at } } });

                await expect(host.invokeAction(databaseActionLocalIdV1(database.TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1),
                    { serverId: source.serverId, environmentId: source.environmentId, actorId: older.actorId },
                    { requesterAccount: { accountId: 'second-client' }, chosenMachine })).resolves.toEqual({ deleted: 1 });
                expect(invalidate).toHaveBeenCalledTimes(3);
                const erased = await readStatus();
                expect(erased).toMatchObject({ result: { analyticsRevision: 3, capabilityLastSampleAt: { events: at } } });

                await expect(store.ingest(partition, [newest])).resolves.toEqual({ accepted: 0 });
                expect(invalidate).toHaveBeenCalledTimes(3);
                expect(await readStatus()).toEqual(erased);
            } finally { await watch.dispose(); await producer.dispose(); }
        } finally { lifetime.abort(); await host.dispose(); fixture.close(); }
    });

    it('pushes a fresh live analytics snapshot after a write to the admitted Environment', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of localCaptureBackground.analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
        const lifetime = new AbortController();
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const admitTelemetryRead = vi.fn(async () => ({
            environment: { environmentId: 'app' }, collectorMachineId: 'collector', capabilities: { events: true },
        }));
        const deploymentDatabases = { admitTelemetryRead } as unknown as PluginServices['deploymentDatabases'];
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
        try {
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Resource registration missing');
            const options = {
                signal: lifetime.signal, requesterAccount: { accountId: 'requester' },
                chosenMachine: { machineId: 'collector', installationId: 'installation' },
                daemonStorage: storage.daemon, deploymentDatabases,
                context: { kind: 'surface', mountInstanceKey: 'live', launchInput: { view: 'analytics-live',
                    input: { serverId: 'home', environmentId: 'app' } } },
                resources: { describe: unavailable, read: unavailable, watch: unavailable, invokeDemand: unavailable, notifyDemands: unavailable },
                observeAction: unavailable, readAction: unavailable,
            } satisfies PluginDynamicResourceInvocationOptionsV1;
            const producer = await resource.createProducer(options);
            const invalidate = vi.fn();
            const watch = await producer.observe(invalidate, options);
            try {
                const read = async () => JSON.parse(String(await producer.read(options)));
                expect(await read()).toMatchObject({ view: 'analytics-live', result: { recentEvents: [] } });
                const store = localCaptureBackground.analyticsStore({ signal: lifetime.signal, services: { storage } });
                const event = { id: 'view', name: '$pageview', path: '/first', at: Date.now() };
                await store.ingest('environment:other', [event]);
                expect(invalidate).not.toHaveBeenCalled();
                await store.ingest('environment:app', [event]);
                expect(invalidate).toHaveBeenCalledOnce();
                expect(await read()).toMatchObject({ view: 'analytics-live', result: {
                    recentEvents: [event], activePages: [{ key: '/first', events: 1 }],
                } });
                expect(admitTelemetryRead).toHaveBeenCalledOnce();
            } finally { await watch.dispose(); await producer.dispose(); }
        } finally { lifetime.abort(); await host.dispose(); fixture.close(); }
    });

    it('pushes the latest retained exception without writing Account issue metadata', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const lifetime = new AbortController();
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const admitTelemetryRead = vi.fn(async () => ({ collectorMachineId: 'collector', capabilities: { exceptions: true } }));
        const deploymentDatabases = { admitTelemetryRead } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases } });
        try {
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Resource registration missing');
            const options = {
                signal: lifetime.signal, requesterAccount: { accountId: 'requester' },
                chosenMachine: { machineId: 'collector', installationId: 'installation' },
                daemonStorage: storage.daemon, deploymentDatabases,
                context: { kind: 'surface', mountInstanceKey: 'status', launchInput: { view: 'status',
                    input: { source: { kind: 'environment', serverId: 'home', environmentId: 'app' } } } },
                resources: { describe: unavailable, read: unavailable, watch: unavailable, invokeDemand: unavailable, notifyDemands: unavailable },
                observeAction: unavailable, readAction: unavailable,
            } satisfies PluginDynamicResourceInvocationOptionsV1;
            const producer = await resource.createProducer(options);
            let invalidations = 0;
            const watch = await producer.observe(() => { invalidations++; }, options);
            const occurrence = (environment: string, at: number) => ({ id: `${environment}:${at}`, kind: 'exception' as const,
                worktree: `environment:${environment}`, at, fingerprint: 'same-issue', origin: 'span' as const,
                serviceName: 'api', type: 'TypeError', message: 'Unexpected value', detail: {} });
            try {
                const read = async () => database.DatabaseCaptureResourceSnapshotV1Schema.parse(JSON.parse(String(await producer.read(options))));
                expect(await read()).toMatchObject({ view: 'status', result: { capabilityLastSampleAt: { exceptions: null } } });
                await lease.runtime.store.write([occurrence('other', 4)]);
                expect(invalidations).toBe(0);
                await lease.runtime.store.write([occurrence('app', 5), occurrence('app', 6)]);
                expect(invalidations).toBe(1);
                expect(await read()).toMatchObject({ view: 'status', result: { capabilityLastSampleAt: { exceptions: 6 } } });
                await lease.runtime.store.write([occurrence('app', 7)]);
                expect(invalidations).toBe(2);
                expect(await read()).toMatchObject({ view: 'status', result: { capabilityLastSampleAt: { exceptions: 7 } } });
                expect(admitTelemetryRead).toHaveBeenCalledTimes(1);
            } finally { await watch.dispose(); await producer.dispose(); }
            await lease.runtime.store.write([occurrence('app', 8)]);
            expect(invalidations).toBe(2);
        } finally { lifetime.abort(); await host.dispose(); await lease.release(); fixture.close(); }
    });

    it.each(['rolling', 'all-retained', 'grouped'])('follows %s Worktree database queries with one access read and excludes other database rows', async range => {
        const windowMs = range === 'rolling' ? 60_000 : undefined;
        const grouped = range === 'grouped';
        const traceId = 'a'.repeat(32);
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        // The daemon SQL handle and the Workbench Action transport are the host boundaries.
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const lifetime = new AbortController();
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
        const target = {
            kind: 'worktree', accountId: 'requester', installationId: 'installation', projectKey: source.projectId,
            workspace: { serverId: source.serverId, workspaceId: source.workspaceId, machineId: source.machineId, rootPath: '/project' },
            source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
        } as const;
        const readAction: PluginDynamicResourceInvocationOptionsV1['readAction'] = async (ref, input) => {
            expect(ref).toMatchObject({ localId: databaseActionLocalIdV1(database.DATABASE_ACCESS_READ_ACTION_ID_V1) });
            expect(input).toEqual({ target });
            return { ok: true, result: { setBy: 'machine', agentAccess: 'read', access: { canRead: true, canWrite: false } } };
        };
        const admit = vi.fn(readAction);
        let captureEnabled = false;
        let preferenceFailure: PluginError | undefined;
        // Requester Account KV is the host boundary for this preference.
        const preference = vi.fn(async () => {
            if (preferenceFailure) throw preferenceFailure;
            return captureEnabled ? { value: true, version: 1 } : null;
        });
        const accountStorage = { kv: { get: preference } } as NonNullable<PluginDynamicResourceInvocationOptionsV1['accountStorage']>;
        const options = createTestResourceInvocationContext({
            signal: lifetime.signal, requesterAccount: { accountId: 'requester' },
            chosenMachine: { machineId: source.machineId, installationId: 'installation' },
            daemonStorage: storage.daemon, readAction: admit, accountStorage,
            context: { kind: 'surface', mountInstanceKey: 'worktree-database', launchInput: {
                view: 'queries', ...(windowMs === undefined ? {} : { windowMs }), input: { source, databaseTarget: target, page: { limit: 1 }, ...(grouped && { queryView: { kind: 'groups' } }) },
            } },
        });
        const row = (id: string, member: DatabaseWorktreeTargetV1 = target) => ({ id, kind: 'query' as const, source: 'wire' as const,
            worktree: captureSourcePartition(source, 'requester'), at: Date.now() - 1, shape: 'select ?',
            databaseMemberKey: createCanonicalJsonSigningInput(member) });
        const other = (id: string) => row(id, { ...target, source: { ...target.source, variable: 'OTHER_DATABASE_URL' } });
        try {
            const retained = { ...row('retained'), at: Date.now() - 120_000 };
            const selected = { ...row('selected'), at: Date.now() - 100, traceId, parentSpanId: 'query-parent' };
            const resource = host.registration('resources', grouped
                ? DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1 : database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Capture Resource is missing');
            const producer = await resource.createProducer(options);
            const notify = vi.fn();
            const watch = await producer.observe(notify, options);
            try {
                const read = async () => database.DatabaseCaptureResourceSnapshotV1Schema.parse(JSON.parse(String(await producer.read(options))));
                if (grouped) {
                    const coverage = vi.spyOn(lease.runtime.ingest, 'readCoverage');
                    expect(await read()).toMatchObject({ view: 'queries', result: { ok: true, groups: [] },
                        coverage: { lostObservations: 0 }, worktreeSetup: { enabled: false } });
                    expect(coverage).toHaveBeenCalledOnce();
                    expect(admit).toHaveBeenCalledOnce();
                    expect(preference).toHaveBeenCalledOnce();
                    captureEnabled = true;
                    expect(await read()).toMatchObject({ worktreeSetup: { enabled: true } });
                    preferenceFailure = new PluginError({ code: 'plugin_account_storage_unavailable' });
                    await expect(read()).rejects.toMatchObject({ code: 'plugin_account_storage_unavailable' });
                    // Without their encryption key here, nobody can say whether they turned it on.
                    preferenceFailure = new PluginError({ code: 'requester_account_material_unavailable' });
                    expect((await read() as { worktreeSetup?: object }).worktreeSetup).not.toHaveProperty('enabled');
                    preferenceFailure = undefined;
                    coverage.mockRestore();
                }
                await lease.runtime.store.write([selected, retained, other('other')]);
                notify.mockClear();
                const baseline = await read();
                if (grouped) {
                    expect(baseline).toMatchObject({ view: 'queries', result: { groups: [{
                        shape: 'select ?', calls: 2, executionsPerRequest: null,
                    }] } });
                    expect(baseline).not.toHaveProperty('worktreeSetup');
                    const preferenceCalls = preference.mock.calls.length;
                    expect(await read()).toMatchObject({ result: { ok: true, groups: [{ calls: 2 }] } });
                    expect(preference).toHaveBeenCalledTimes(preferenceCalls);
                    await lease.runtime.store.write([other('unrelated-member-arrival')]);
                    console.info('unrelated member invalidations', notify.mock.calls.length);
                    expect.soft(notify).not.toHaveBeenCalled();
                    notify.mockClear();
                    await lease.runtime.store.write([{
                        id: 'request', worktree: selected.worktree, kind: 'span', source: 'otlp',
                        at: selected.at - 1, traceId, spanId: 'request', spanKind: 2, endpointRoute: '/widgets',
                    }]);
                    expect(notify).toHaveBeenCalledOnce();
                    expect(await read()).toMatchObject({ view: 'queries', result: { groups: [{
                        calls: 2, executionsPerRequest: null,
                    }] } });
                    await lease.runtime.store.write([{
                        id: 'query-parent', worktree: selected.worktree, kind: 'query', source: 'otlp',
                        at: selected.at - 1, traceId, spanId: 'query-parent', parentSpanId: 'request', spanKind: 3,
                    }]);
                    expect(notify).toHaveBeenCalledTimes(2);
                    expect(await read()).toMatchObject({ view: 'queries', result: { groups: [{
                        calls: 2, executionsPerRequest: 1, exampleRequest: { traceId, route: '/widgets' },
                    }] } });
                    expect(admit).toHaveBeenCalledOnce();
                    return;
                }
                expect(baseline).toMatchObject({ view: 'queries', result: { ok: true, items: [{ id: 'selected' }] } });
                if (baseline.view !== 'queries' || !baseline.result.ok) throw new Error('Expected an admitted query page');
                expect(baseline.result.nextCursor).toEqual(windowMs === undefined ? { at: selected.at, id: selected.id } : undefined);
                await lease.runtime.store.write([{ ...other('other-arrival'), kind: 'transaction' },
                    { ...row('unassigned'), databaseMemberKey: undefined }]);
                expect(notify).not.toHaveBeenCalled();
                const next = { ...row('next'), kind: 'transaction' as const, outcome: 'commit',
                    at: windowMs === undefined ? Date.now() + 100 : selected.at + 1 };
                await lease.runtime.store.write([next]);
                expect(notify).toHaveBeenCalledOnce();
                expect(await read()).toMatchObject({ view: 'queries', result: { ok: true, items: [{ id: 'next', kind: 'transaction', outcome: 'commit' }] } });
                await lease.runtime.store.write([next]);
                expect(notify).toHaveBeenCalledOnce();
                lease.runtime.recordCoverage(captureSourcePartition(source, 'requester'), 'next_batch_overflow', '/project');
                expect(notify).toHaveBeenCalledTimes(2);
                expect(await read()).toMatchObject({
                    view: 'queries', coverage: { lostObservations: windowMs === undefined ? 1 : 0, reason: 'next_batch_overflow' },
                    result: { ok: true, items: [{ id: 'next' }] },
                });
                expect(admit).toHaveBeenCalledOnce();
            } finally { await watch.dispose(); await producer.dispose(); }
            await lease.runtime.store.write([row('closed')]);
            expect(notify).toHaveBeenCalledTimes(2);
        } finally { lifetime.abort(); await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('keeps the retained Worktree gap in Queries and the Capture Status Action after reopening SQLite', async () => {
        const directory = mkdtempSync(join(tmpdir(), 'capture-coverage-'));
        const path = join(directory, 'capture.sqlite');
        const partition = captureSourcePartition(source, 'requester');
        const selected = { databaseTarget: {
            kind: 'worktree', accountId: 'requester', installationId: 'installation', projectKey: source.projectId,
            workspace: { serverId: source.serverId, workspaceId: source.workspaceId, machineId: source.machineId, rootPath: '/project' },
            source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
        } } as const;
        const gap = { lostObservations: 2, reason: 'unknown_message' };
        const first = createCaptureSqliteFixture(path);
        let reopened: ReturnType<typeof createCaptureSqliteFixture> | undefined;
        const lifetime = new AbortController();
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
        async function verify(fixture: typeof first, seed: boolean) {
            const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
            const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage } });
            try {
                if (seed) {
                    lease.runtime.ingest.recordLoss(partition, gap.reason, gap.lostObservations, '/project');
                    lease.runtime.ingest.offer([{ id: 'retained', kind: 'query', source: 'wire', worktree: partition,
                        at: 1, databaseMemberKey: createCanonicalJsonSigningInput(selected.databaseTarget) }]);
                    await lease.runtime.ingest.settled();
                }
                expect(await lease.runtime.store.detail(partition, 'coverage')).toEqual(gap);
                const options = createTestResourceInvocationContext({
                    signal: lifetime.signal, requesterAccount: { accountId: 'requester' },
                    chosenMachine: { machineId: source.machineId, installationId: 'installation' },
                    daemonStorage: storage.daemon,
                    readAction: async () => ({ ok: true, result: { setBy: 'machine', agentAccess: 'read', access: { canRead: true, canWrite: false } } }),
                    context: { kind: 'surface', mountInstanceKey: 'coverage-reopen', launchInput: {
                        view: 'queries', input: { source, ...selected, page: { limit: 10 } },
                    } },
                });
                const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
                if (!resource?.createProducer) throw new Error('Capture Resource is missing');
                const producer = await resource.createProducer(options);
                try {
                    const readers = createCaptureSelectedSourceReaders({ source, partition, runtime: lease.runtime });
                    const plugin = definePlugin({ id: 'happier.telemetry', version: '0.0.0', displayName: 'Capture Status',
                        actions: createCaptureActions(readers) });
                    const actions = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
                    try {
                        const status = await actions.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_STATUS_ACTION_ID_V1), { source });
                        const queries = database.DatabaseCaptureResourceSnapshotV1Schema.parse(JSON.parse(String(await producer.read(options))));
                        expect({ status, queries }).toMatchObject({
                            status: { ok: true, coverage: gap },
                            queries: { view: 'queries', coverage: gap, result: { ok: true, items: [{ id: 'retained' }] } },
                        });
                    } finally { await actions.dispose(); }
                } finally { await producer.dispose(); }
            } finally { await lease.release(); }
        }
        try {
            for (const migration of captureMigrations) await migration.up(first.db);
            await verify(first, true);
            first.close();
            reopened = createCaptureSqliteFixture(path);
            await verify(reopened, false);
        } finally {
            lifetime.abort();
            await host.dispose();
            if (reopened) reopened.close();
            else first.close();
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it('reads only the selected retained query detail through the finite Action', async () => {
        const fixture = createCaptureSqliteFixture(), owner = createCaptureBackgroundOwner();
        const lifetime = new AbortController();
        const lease = await owner.acquireRuntime({ signal: lifetime.signal, services: { storage: { daemon: { async database(_id, definition) {
            for (const migration of definition?.migrations ?? []) await migration.up(fixture.db);
            return fixture.db;
        } } } } });
        const partition = captureSourcePartition(source, 'account'), runtime = lease.runtime;
        // These are post-admission reader fixtures; ACCESS source authorization is not substituted here.
        const readers = createCaptureSelectedSourceReaders({ source, partition, runtime });
        const plugin = definePlugin({ id: 'happier.telemetry', version: '0.0.0', displayName: 'Capture detail control',
            actions: createCaptureActions(readers) });
        const host = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        const selection = { id: 'older', worktree: partition, kind: 'query', source: 'wire', at: 1,
            shape: 'select ?', detail: { value: 'before' } } as const;
        const selectedQueries = Array.from({ length: 9_999 }, (_, index) => ({
            id: `selected-${index}`, worktree: partition, kind: 'query' as const, source: 'wire' as const,
            at: index + 2, shape: 'select ?', detail: { value: 'unopened' },
        }));
        const neighborQueries = Array.from({ length: 1_000 }, (_, index) => ({
            ...selection, worktree: captureSourcePartition({ ...source, workspaceId: `neighbor-${index}` }, 'account'),
        }));
        try {
            await runtime.store.write([selection, ...selectedQueries, ...neighborQueries]);
            const read = () => host.invokeAction(databaseActionLocalIdV1(database.DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1),
                { source, id: selection.id });
            await expect(read()).resolves.toEqual({ ok: true, source, detail: { value: 'before' } });
            await runtime.store.write([{ ...selection, detail: { value: 'after' } },
                { ...neighborQueries[0]!, detail: { value: 'neighbor changed' } }]);
            await expect(read()).resolves.toEqual({ ok: true, source, detail: { value: 'after' } });
            await runtime.clear(partition);
            await expect(read()).resolves.toEqual({ ok: true, source, detail: null });
        } finally {
            await host.dispose();
            lifetime.abort(); await lease.release(); fixture.close();
        }
    });

    it('skips SQLite runtime acquisition for Services column when all admitted environments have metrics disabled', async () => {
        const databaseOpens = vi.fn(async () => { throw new Error('SQLite runtime should not open when metrics are disabled'); });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
        try {
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Capture Resource is missing');
            const options = createTestResourceInvocationContext({
                daemonStorage: { database: databaseOpens } as unknown as NonNullable<PluginDynamicResourceInvocationOptionsV1['daemonStorage']>,
                deploymentDatabases: {
                    admitTelemetryRead: async ({ serverId, environmentId }) => ({
                        environment: { serverId, environmentId, revision: 1 },
                        collectorMachineId: 'collector',
                        capabilities: { metrics: false, appLlmCost: false, exceptions: false, events: false },
                    }),
                } as unknown as NonNullable<PluginDynamicResourceInvocationOptionsV1['deploymentDatabases']>,
                context: {
                    kind: 'surface', mountInstanceKey: 'services-disabled',
                    launchInput: { entity: 'service', serverId: 'home', environmentIds: ['env-a', 'env-b'], includeTrend: false },
                },
            });
            const producer = await resource.createProducer(options);
            try {
                const raw = await producer.read(options);
                const snapshot = PluginServiceListFieldResourceResultV1Schema.parse(JSON.parse(String(raw)));
                expect(snapshot.items.map(item => item.environmentId)).toEqual(['env-a', 'env-b']);
                expect(snapshot.items.every(item => item.value === null)).toBe(true);
                expect(databaseOpens).toHaveBeenCalledTimes(0);
            } finally {
                await producer.dispose();
            }
        } finally {
            await host.dispose();
        }
    });

    it('does not re-parse finite capture snapshot pages already validated by the registered Action', async () => {
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
        const caller = { requesterAccount: { accountId: 'account' }, chosenMachine: { machineId: source.machineId, installationId: 'installation' } };
        let enabledReads = 0;
        const statusResult = {
            ok: true as const,
            source,
            active: false,
            coverage: { lostObservations: 0, reason: null },
        };
        Object.defineProperty(statusResult, 'enabled', {
            enumerable: true,
            get() {
                enabledReads += 1;
                return true;
            },
        });
        try {
            const options = createTestResourceInvocationContext({
                ...caller,
                context: {
                    kind: 'surface', mountInstanceKey: 'worktree-status-finite',
                    launchInput: { view: 'status', input: { source } },
                },
                async readAction() {
                    return { ok: true, result: statusResult };
                },
            });
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Capture Resource is missing');
            const producer = await resource.createProducer(options);
            try {
                const raw = await producer.read(options);
                expect(JSON.parse(String(raw))).toMatchObject({ view: 'status', result: { ok: true, enabled: true } });
                // JSON.stringify reads each field once; a redundant schema.parse() doubles every field read.
                expect(enabledReads).toBe(1);
            } finally {
                await producer.dispose();
            }
        } finally {
            await host.dispose();
        }
    });

    it('admits a finite costs launch input once instead of re-parsing capture.input', async () => {
        const fixture = createCaptureSqliteFixture();
        const consumer = new AbortController();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const selectedSource = { kind: 'environment' as const, serverId: 'home', environmentId: 'app' };
        const deploymentDatabases = {
            admitTelemetryRead: vi.fn(async () => ({
                environment: { serverId: 'home', environmentId: 'app', revision: 1 },
                collectorMachineId: 'collector',
                capabilities: { queries: true, traces: true, appLlmCost: true },
            })),
        } as unknown as PluginServices['deploymentDatabases'];
        const host = await createPluginTestkit({
            manifest: DATABASE_CAPTURE_PLUGIN.manifest,
            module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, deploymentDatabases },
        });
        const { DatabaseCaptureCostsReadInputV1Schema: nativeCostsInputSchema } = await import('../../../plugin-sdk/src/database/databaseCaptureCosts.js');
        const parseSpy = vi.spyOn(nativeCostsInputSchema._zod, 'run');
        try {
            const options = {
                signal: consumer.signal,
                requesterAccount: { accountId: 'requester' },
                chosenMachine: { machineId: 'collector', installationId: 'installation' },
                daemonStorage: storage.daemon,
                deploymentDatabases,
                context: {
                    kind: 'surface',
                    mountInstanceKey: 'costs-single-parse',
                    launchInput: { view: 'costs', input: { source: selectedSource, since: 0, until: 100 } },
                },
                resources: { describe: unavailable, read: unavailable, watch: unavailable, invokeDemand: unavailable, notifyDemands: unavailable },
                observeAction: unavailable,
                readAction: unavailable,
            } satisfies PluginDynamicResourceInvocationOptionsV1;
            const resource = host.registration('resources', database.DATABASE_CAPTURE_RESOURCE_ID_V1);
            if (!resource?.createProducer) throw new Error('Capture Resource is missing');
            const producer = await resource.createProducer(options);
            try {
                // DatabaseCaptureResourceInputV1Schema.parse(launch) already validated the finite costs input once.
                expect(parseSpy).toHaveBeenCalledTimes(1);
            } finally {
                await producer.dispose();
            }
        } finally {
            parseSpy.mockRestore();
            consumer.abort();
            await host.dispose();
            fixture.close();
        }
    });
});
