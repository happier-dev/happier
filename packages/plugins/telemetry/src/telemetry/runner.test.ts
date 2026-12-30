import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import type { BackgroundServiceContext, PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, type DaemonDatabaseService } from '@happier-dev/plugin-sdk/storage';
import { createCanonicalJsonSigningInput, PluginError } from '@happier-dev/plugin-sdk';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { CapturedDatabaseFindingV1Schema, databaseActionLocalIdV1, PRODUCTION_CAPTURE_FINDING_EVENT_REF_V1,
    selectUniqueCaptureDatabaseBindings, TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1, projectAutomationDatabaseFindingSubjectV1, type HostEventEnvelope, type HostEventId, type HostEventTarget } from '@happier-dev/plugin-sdk/events';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/event-setup-result';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { TriageScanResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { activate as activateAccount } from '../exceptions/accountRuntime.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from '../exceptions/issueRecord.js';
import { TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from '../exceptions/source.js';
import { createCaptureBackgroundOwner } from '../background.js';
import { captureMigrations, createCaptureStore } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import { runTelemetryCollector, telemetryCollectorRunner } from './runner.js';
import { createCaptureRuntime } from '../runtime.js';
import { createDatabaseFindingPublisher, selectWorktreeFindingSubjects, startDatabaseFindingProjection, terminalFindingKey } from './databaseFindings.js';
import { telemetryPartition } from './assignments.js';

it('projects worktree findings in one summary read across healthy traces with no wire evidence', async () => {
    const fixture = createCaptureSqliteFixture();
    try {
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const runtime = await createCaptureRuntime({ database: fixture.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
        const partition = 'worktree';
        const source = { kind: 'worktree', serverId: 'home', machineId: 'local', projectId: 'project', workspaceId: 'checkout' } as const;
        const target = { kind: 'worktree', accountId: 'account', installationId: 'installed', projectKey: 'project',
            workspace: { serverId: 'home', machineId: 'local', workspaceId: 'checkout', rootPath: '/checkout' },
            source: { kind: 'service', serviceId: 'app', variable: 'DATABASE_URL' } } as const;
        const subject = { kind: 'database', serverId: 'home', target } as const;
        const member = createCanonicalJsonSigningInput(target);
        const ids = Array.from({ length: 50 }, (_, index) => index.toString(16).padStart(32, '0'));
        const spanId = '0000000000000001';
        await runtime.store.write([
            ...ids.map((traceId, at) => ({ id: traceId, worktree: partition, kind: 'span' as const, source: 'otlp' as const,
                traceId, spanId, spanKind: 2, at })),
            ...[1, 2, 3].map(at => ({ id: `wire:${at}`, worktree: partition, kind: 'query' as const, source: 'wire' as const,
                traceId: ids[0]!, spanId, at, shape: 'SELECT ?', statementKind: 'select' as const,
                databaseMemberKey: member, parameterIdentity: String(at) })),
        ]);
        const emitted: unknown[] = [];
        const emit = (async (_event: string, value: unknown) => { emitted.push(value); }) as BackgroundServiceContext['services']['events']['plugin']['emit'];
        const publish = createDatabaseFindingPublisher(runtime, { signal: new AbortController().signal,
            services: { events: { plugin: { emit } }, logger: { warn() {} } } });
        const start = fixture.statements.length;
        await publish({ source, sourceScope: { serverId: 'home', machineId: 'local' }, partition, traceIds: ids,
            selectSubjects: trace => selectWorktreeFindingSubjects(trace, new Map([[member, async () => ({ subject })]])),
        });
        expect(emitted).toMatchObject([{ subject, observation: { kind: 'suspected_n_plus_one' } }]);
        const summaryReads = fixture.statements.slice(start).filter(sql => /SELECT[\s\S]+FROM captureSummaries/.test(sql));
        const coverageReads = summaryReads.filter(sql => sql.includes("summary.kind = 'coverage'"));
        expect(coverageReads).toEqual([expect.stringContaining('summary.worktree = ?')]);
        const evidenceReads = summaryReads.filter(sql => !coverageReads.includes(sql));
        expect(evidenceReads).toHaveLength(2); // one evidence query and one retention read before admitting the finding
        expect(evidenceReads.every(sql => !sql.includes('captureDetails'))).toBe(true);
    } finally { fixture.close(); }
});

describe('registered production collector runner', () => {
    it('clears a cold Analytics-only partition without opening capture', async () => {
        const fixture = createCaptureSqliteFixture();
        const owner = createCaptureBackgroundOwner();
        const lifetime = new AbortController();
        const subscription = Promise.withResolvers<() => Promise<void>>();
        const opens: string[] = [];
        for (const migration of owner.analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
        const daemon: DaemonDatabaseService = {
            async databaseExists(name) { return name === 'analytics'; },
            async database(name) { opens.push(name); return fixture.db; },
        };
        const context = { signal: lifetime.signal, services: { storage: { daemon } } };
        await owner.analyticsStore(context).ingest('environment:retired', [{ id: 'stale', name: 'buy', at: 1 }]);
        opens.length = 0;
        const running = runTelemetryCollector({ ...context, services: { ...context.services,
            deploymentTelemetry: {
                async readAssignments() { return []; },
                subscribeAssignmentsChanged(refresh) { subscription.resolve(refresh); return () => {}; },
                exposeEndpoint() { throw new Error('an idle collector cannot expose a receiver'); },
            },
        } }, owner);
        try {
            await (await Promise.race([subscription.promise, running.then(() => { throw new Error('collector stopped'); })]))();
            expect(await fixture.db.query('SELECT id FROM analyticsEvents')).toEqual([]);
            expect(opens).toEqual(['analytics']);
        } finally {
            lifetime.abort();
            try { await running; }
            finally { fixture.close(); }
        }
    });

    it('does not open a missing store at boot or when an uncaptured worktree is removed', async () => {
        const fixture = createCaptureSqliteFixture();
        const lifetime = new AbortController();
        const assignmentsRead = Promise.withResolvers<void>();
        let refreshAssignments: (() => Promise<void>) | undefined;
        const removal = Promise.withResolvers<
            (event: HostEventEnvelope<typeof MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1>) => void | Promise<void>
        >();
        let opens = 0;
        let initialized = false;
        const daemon: DaemonDatabaseService & { databaseExists(name: string): Promise<boolean> } = {
            async databaseExists() { return false; },
            async database(_name, options) {
                opens++;
                if (!initialized) {
                    for (const migration of options.migrations ?? []) await migration.up(fixture.db);
                    initialized = true;
                }
                return fixture.db;
            },
        };
        const local = createCaptureBackgroundOwner().run({ signal: lifetime.signal, services: {
            storage: { daemon },
            events: { host: { subscribe<Id extends HostEventId>(_target: HostEventTarget<Id>, listener: (event: HostEventEnvelope<Id>) => void | Promise<void>) {
                removal.resolve(listener as (event: HostEventEnvelope<typeof MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1>) => void | Promise<void>);
                return { dispose() {} };
            } } },
        } });
        const collector = runTelemetryCollector({ signal: lifetime.signal, services: {
            storage: { daemon },
            deploymentTelemetry: {
                async readAssignments() {
                    assignmentsRead.resolve();
                    return [];
                },
                subscribeAssignmentsChanged(refresh) {
                    refreshAssignments = refresh;
                    return () => { refreshAssignments = undefined; };
                },
                exposeEndpoint() { return () => {}; },
            },
        } }, createCaptureBackgroundOwner());
        const settled = Promise.all([local, collector]);
        try {
            await Promise.race([assignmentsRead.promise, settled]);
            await refreshAssignments!();
            const bootOpens = opens;
            const onRemoved = await removal.promise;
            await onRemoved({
                eventId: MACHINE_WORKTREE_REMOVED_HOST_EVENT_V1,
                scope: { kind: 'machine' },
                payload: { physicalRoot: '/uncaptured' },
            });
            expect({ bootOpens, removalOpens: opens - bootOpens }).toEqual({ bootOpens: 0, removalOpens: 0 });
        } finally {
            lifetime.abort();
            try { await settled; }
            finally { fixture.close(); }
        }
    });

    it('parks both unconfigured capture roles until an assignment is pushed', async () => {
        const fixture = createCaptureSqliteFixture();
        const owner = createCaptureBackgroundOwner();
        const lifetime = new AbortController();
        const findingCatalogReady = Promise.withResolvers<void>();
        const subscribe = vi.fn(() => ({ dispose() {} }));
        const execute = vi.fn(async (id: string, input: unknown) => {
            if (id === 'automation.event.sources.list') return { kind: 'page', revision: '1', definitions: [], nextCursor: null };
            if (id === 'automation.event.source.status.report') {
                if (typeof input === 'object' && input && 'state' in input && input.state === 'current') findingCatalogReady.resolve();
                return { ok: true };
            }
            throw new Error(`Unexpected fixture Action ${id}`);
        });
        const daemon: DaemonDatabaseService = { async database(_name, options) {
            for (const migration of options.migrations ?? []) await migration.up(fixture.db);
            return fixture.db;
        } };
        const readAssignments = vi.fn(async () => []);
        const exposeEndpoint = vi.fn(() => () => {});
        let pushAssignment: (() => Promise<void>) | undefined;
        const findingsContext = {
            plugin: { id: 'happier.telemetry', version: '1.0.0' },
            materialization: { pluginId: 'happier.telemetry', machineId: 'collector', materializationId: 'installed' },
            services: { events: { host: { subscribe } }, actions: { execute }, logger: { warn: vi.fn() } },
        } as unknown as BackgroundServiceContext;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
        const local = owner.run({ signal: lifetime.signal, services: { storage: { daemon },
            events: findingsContext.services.events } });
        const collector = runTelemetryCollector({ signal: lifetime.signal,
            findings: { context: findingsContext, serverId: 'home', machineId: 'collector' },
            services: { storage: { daemon }, deploymentTelemetry: {
                readAssignments,
                subscribeAssignmentsChanged(refresh) { pushAssignment = refresh; return () => { pushAssignment = undefined; }; },
                exposeEndpoint,
            } },
        }, owner);
        const settled = Promise.all([local, collector]);
        try {
            await Promise.race([findingCatalogReady.promise, settled]);
            const startupQueries = fixture.statements.length;
            const startupActions = execute.mock.calls.length;
            expect(readAssignments).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(vi.getTimerCount()).toBe(0);
            expect(readAssignments).toHaveBeenCalledTimes(1);
            expect(fixture.statements).toHaveLength(startupQueries);
            expect(execute).toHaveBeenCalledTimes(startupActions);
            expect(exposeEndpoint).not.toHaveBeenCalled();

            await pushAssignment!();
            expect(readAssignments).toHaveBeenCalledTimes(2);
        } finally {
            lifetime.abort();
            try { await settled; }
            finally { vi.useRealTimers(); fixture.close(); }
        }
    });

    it('recovers a pinned collector after a cold-start quota refusal once storage has headroom', async () => {
        const fixture = createCaptureSqliteFixture();
        const token = 'first-deployment-token';
        let tokenHash: string | null = null;
        const published = Promise.withResolvers<string>();
        const readAssignments = vi.fn(async () => [{ environmentId: 'pinned', tokenHash }]);
        let startupFailure: string | null = null;
        let notifyAssignmentChanged: (() => Promise<void>) | undefined;
        const services = {
            storage: { daemon: { async database(_name, options) {
                for (const migration of options.migrations ?? []) await migration.up(fixture.db);
                return fixture.db;
            } } satisfies DaemonDatabaseService },
            deploymentTelemetry: {
                readAssignments,
                subscribeAssignmentsChanged(refresh: () => Promise<void>) {
                    notifyAssignmentChanged = refresh;
                    return () => { notifyAssignmentChanged = undefined; };
                },
                reportReceiverStartupFailure(failure: string | null) { startupFailure = failure; },
                exposeEndpoint(read: () => string | null) {
                    const endpoint = read();
                    if (endpoint !== null) published.resolve(endpoint);
                    return () => {};
                },
            },
        };
        const restart = new AbortController();
        const owner = createCaptureBackgroundOwner();
        let running: Promise<void> | undefined;
        try {
            fixture.failWrites('daemon_database_quota_exceeded');
            await expect(runTelemetryCollector({ signal: new AbortController().signal, services }, owner))
                .rejects.toMatchObject({ code: 'daemon_database_quota_exceeded' });
            expect(readAssignments).toHaveBeenCalledTimes(1);
            expect(startupFailure).toBe('daemon_database_quota_exceeded');
            expect(owner.readRuntime()).toBeNull();

            fixture.failWrites(null);
            running = runTelemetryCollector({ signal: restart.signal, services }, owner);
            const endpoint = await Promise.race([
                published.promise,
                running.then(() => { throw new Error('Collector exited before publishing its endpoint'); }),
            ]);
            expect(startupFailure).toBeNull();
            const flush = () => fetch(`${endpoint}/v1/logs`, { method: 'POST',
                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [
                    { timeUnixNano: '1700000000000000000', body: { stringValue: 'deployed' } },
                ] }] }] }),
            });
            expect((await flush()).status).toBe(401);
            tokenHash = createHash('sha256').update(token).digest('hex');
            await notifyAssignmentChanged!();
            expect((await flush()).status).toBe(200);
            expect(await owner.readRuntime()?.store.listPartitions()).toEqual([telemetryPartition('pinned')]);
        } finally {
            restart.abort();
            try { await running; }
            finally { fixture.close(); }
        }
    });

    it.each(['machine', 'deployed-app', 'machine-with-unavailable-findings'] as const)('publishes the %s collector, joins shutdown and resumes assigned telemetry after role restart', async placement => {
        let deployedAppPort: number | undefined;
        if (placement === 'deployed-app') {
            const reservation = createServer();
            await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve));
            const address = reservation.address();
            if (!address || typeof address === 'string') throw new Error('missing test port');
            deployedAppPort = address.port;
            await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
        }
        const fixture = createCaptureSqliteFixture();
        const owner = createCaptureBackgroundOwner();
        const lifetime = new AbortController();
        const restartedLifetime = new AbortController();
        let readEndpoint: (() => string | null) | null = null;
        const endpointNow = () => readEndpoint?.();
        let subscriptions = 0;
        let reads = 0;
        let assigned = true;
        let refresh: (() => Promise<void>) | undefined;
        let published = 0;
        const token = 'production-token';
        let initialized = false;
        const storage: DaemonDatabaseService = { async database(_name, options) {
            if (!initialized) {
                for (const migration of options.migrations ?? []) await migration.up(fixture.db);
                initialized = true;
            }
            return fixture.db;
        } };
        const subscribeToFindings = vi.fn(() => {
            throw new PluginError({ code: 'plugin_service_unavailable' });
        });
        const findingsContext = { services: { events: { host: { subscribe: subscribeToFindings } },
            logger: { warn: vi.fn() } } } as unknown as BackgroundServiceContext;
        const start = (signal: AbortSignal) => runTelemetryCollector({ signal,
            ...(placement === 'machine-with-unavailable-findings'
                ? { findings: { context: findingsContext, serverId: 'home', machineId: 'collector' } } : {}),
            services: { storage: { daemon: storage },
            deploymentTelemetry: {
                ...(deployedAppPort === undefined ? {} : { deployedAppPort }),
                async readAssignments() { reads++; return assigned ? [{ environmentId: 'A', tokenHash: createHash('sha256').update(token).digest('hex') }] : []; },
                subscribeAssignmentsChanged(notify) { refresh = notify; subscriptions++; return () => { subscriptions--; }; },
                exposeEndpoint(read) { published++; readEndpoint = read; return () => { published--; readEndpoint = null; }; },
            },
        } }, owner);
        const settled = start(lifetime.signal);
        void settled.catch(() => {});
        let restarted: Promise<void> | undefined;
        try {
            const endpointPattern = placement === 'deployed-app' ? /^http:\/\/0\.0\.0\.0:/ : /^http:\/\/127\.0\.0\.1:/;
            await vi.waitFor(() => expect(endpointNow()).toMatch(endpointPattern));
            if (deployedAppPort !== undefined) expect(new URL(endpointNow()!).port).toBe(String(deployedAppPort));
            if (placement === 'machine-with-unavailable-findings') {
                expect(subscribeToFindings).toHaveBeenCalledTimes(1);
                expect(findingsContext.services.logger.warn).toHaveBeenCalledWith(expect.any(String), { code: 'plugin_service_unavailable' });
            }
            const endpoint = endpointNow();
            const response = await fetch(`${endpoint}/v1/logs`, { method: 'POST',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: '1700000000000000000', body: { stringValue: 'observed' } }] }] }] }),
            });
            expect(response.status).toBe(200);
            await owner.readRuntime()?.ingest.settled();
            expect(await owner.readRuntime()?.store.listPartitions()).toEqual(['environment:A']);
            expect(reads).toBe(1);
            expect(subscriptions).toBe(1);
            assigned = false;
            await refresh?.();
            expect(published).toBe(0);
            expect(readEndpoint).toBeNull();
            await expect(fetch(`${endpoint}/v1/logs`, { method: 'POST', body: '{}' })).rejects.toThrow();
            assigned = true;
            await refresh?.();
            expect(published).toBe(1);
            expect(endpointNow()).toMatch(endpointPattern);
            expect(await owner.readRuntime()?.store.listPartitions()).toEqual([]);
            expect((await fetch(`${endpointNow()}/v1/logs`, { method: 'POST',
                headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
                body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: '1700000001000000000', body: { stringValue: 'reassigned' } }] }] }] }),
            })).status).toBe(200);
            await owner.readRuntime()?.ingest.settled();
            lifetime.abort();
            await settled;
            expect(readEndpoint).toBeNull();
            expect(subscriptions).toBe(0);
            expect(owner.readRuntime()).toBeNull();
            await expect(fetch(`${endpoint}/v1/logs`, { method: 'POST', body: '{}' })).rejects.toThrow();

            restarted = start(restartedLifetime.signal);
            void restarted.catch(() => {});
            await vi.waitFor(() => expect(endpointNow()).toMatch(endpointPattern));
            if (deployedAppPort !== undefined) expect(new URL(endpointNow()!).port).toBe(String(deployedAppPort));
            const restartedEndpoint = endpointNow();
            expect((await fetch(`${restartedEndpoint}/v1/logs`, { method: 'POST', headers: {
                Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
            }, body: '{}' })).status).toBe(200);
            expect(await owner.readRuntime()?.store.listPartitions()).toContain('environment:A');
            expect(reads).toBe(4);
            expect(subscriptions).toBe(1);
        } finally {
            lifetime.abort(); restartedLifetime.abort();
            try { await Promise.all([settled, restarted]); }
            finally { fixture.close(); }
        }
    });
});

it('preserves the original emission failure with no terminal checkpoint for queued findings', async () => {
    const fixture = createCaptureSqliteFixture();
    try {
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const runtime = await createCaptureRuntime({ database: fixture.db,
            normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
        const partition = 'environment:assigned';
        const traceId = 'trace';
        const requestId = 'request';
        await runtime.store.write([
            { id: requestId, worktree: partition, kind: 'span', source: 'otlp', at: 1, traceId,
                spanId: requestId, spanKind: 2, endpointRoute: '/orders' },
            ...['orders', 'items'].flatMap(table => [1, 2, 3].map(at => ({
                id: `${table}-${at}`, worktree: partition, kind: 'query' as const, source: 'otlp' as const,
                at, traceId, spanId: `${table}-${at}`, parentSpanId: requestId,
                shape: `SELECT * FROM ${table} WHERE id = $1`, statementKind: 'select' as const,
                parameterIdentity: String(at), databaseMemberKey: 'database',
            }))),
        ]);
        const emissionError = Object.assign(new Error('Event transport failed'), { code: 'event_transport_unavailable' });
        let attempted = 0;
        const services = { logger: { warn() {} }, events: { plugin: {
            async emit() {
                if (++attempted === 2) throw emissionError;
                return { status: 'admitted' as const, sequence: attempted, subscriberCount: 1 };
            },
        } } };
        const publish = createDatabaseFindingPublisher(runtime, { signal: new AbortController().signal, services });
        const pending = publish({
            source: { kind: 'environment', serverId: 'home', environmentId: 'assigned' },
            sourceScope: { serverId: 'home', machineId: 'collector' },
            partition, traceIds: [traceId],
            selectSubjects: trace => new Map(trace.repeatedQueries.map(repetition => [repetition, { subject: {
                kind: 'database', serverId: 'home', target: { kind: 'binding', bindingId: 'orders-link' },
            } }])),
        });
        await expect(pending).rejects.toBe(emissionError);
        expect(attempted).toBe(2);
        expect(await fixture.db.query('SELECT findingId FROM captureDatabaseFindings')).toEqual([]);
    } finally { fixture.close(); }
});

it('upgrades legacy finding rows across multiple migration pages without losing live dedupe', async () => {
    const fixture = createCaptureSqliteFixture();
    try {
        const compact = captureMigrations.find(migration => migration.id === 'compact-database-findings')!;
        for (const migration of captureMigrations.filter(migration => migration.version < compact.version)) await migration.up(fixture.db);
        const findings = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumAffectedRows + 1;
        await fixture.db.execute(`INSERT INTO captureDatabaseFindingOccurrences VALUES
            ('a', 'first', 'trace-early', 10), ('a', 'first', 'trace-late', 20)`);
        await fixture.db.execute(`WITH RECURSIVE old(id) AS (
            SELECT 1 UNION ALL SELECT id + 1 FROM old WHERE id < ?
        ) INSERT INTO captureDatabaseFindingOccurrences SELECT 'b', CAST(id AS TEXT), 'trace', 30 FROM old`, [findings]);
        await fixture.db.transaction(tx => compact.up(tx));
        expect(await fixture.db.query('SELECT worktree,COUNT(*) AS findings FROM captureDatabaseFindings GROUP BY worktree')).toEqual([
            { worktree: 'a', findings: 1 }, { worktree: 'b', findings },
        ]);
        expect(await fixture.db.query(`SELECT at FROM captureDatabaseFindings WHERE worktree = 'a'`)).toEqual([{ at: 20 }]);
        const store = createCaptureStore(fixture.db, () => {});
        expect(await store.existingDatabaseFindings('a', ['first'])).toEqual(new Set(['first']));
        await store.clear('a');
        expect(await store.existingDatabaseFindings('a', ['first'])).toEqual(new Set());
        expect(await store.existingDatabaseFindings('b', [String(findings)])).toEqual(new Set([String(findings)]));
    } finally { fixture.close(); }
});

it('projects production exceptions with zero unarmed finding admissions and one per armed finding group', async () => {
    const fixture = createCaptureSqliteFixture();
    const lifetime = new AbortController();
    const materialization = { pluginId: 'happier.telemetry', machineId: 'collector', materializationId: 'installed' };
    const subject = { kind: 'environment' as const, serverId: 'home', environmentId: 'assigned' };
    const eventRef = PRODUCTION_CAPTURE_FINDING_EVENT_REF_V1;
    const issues = createInMemoryAccountCollection({ definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
        pluginId: materialization.pluginId });
    const { activate, PLUGIN_MANIFEST } = await import('../manifest.js');
    const scan = PLUGIN_MANIFEST.contributes.targetedPluginContributions
        .find(contribution => contribution.id === TELEMETRY_EXCEPTION_SOURCE_V1.localId)?.operations.scan;
    const instanceConfig = TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1.accountDataInstance;
    if (!scan || !instanceConfig) throw new Error('Production Exceptions source is unavailable');
    const { sourceInstanceId: exceptionSourceId, draft } = instanceConfig;
    const instance = { v: 1, instance: { source: TELEMETRY_EXCEPTION_SOURCE_V1, sourceInstanceId: exceptionSourceId },
        localInstanceKey: draft.localInstanceKey, configuration: draft.configuration, binding: draft.binding } as const;
    const accountStorage = { collection: () => issues.collection };
    let endpoint: (() => string | null) | undefined;
    let invalidate: (() => void) | undefined;
    let definitions: readonly PluginCheckpointedEventSourceDefinitionV1[] = [];
    const admissions: Array<Readonly<{ occurrenceId: string; occurredAt: number; payload: unknown }>> = [];
    const databaseFindings: unknown[] = [];
    const databaseSubject = projectAutomationDatabaseFindingSubjectV1(subject.serverId, {
        kind: 'environment_binding', environmentId: subject.environmentId, address: { service: 'orders' },
    });
    const binding = { engine: 'postgresql', hostname: 'orders-db.test', port: 5432, database: 'orders', subject: databaseSubject };
    const store = createCaptureStore(fixture.db, () => {});
    const partition = telemetryPartition(subject.environmentId);
    async function retainCheckpoint(finding: unknown) {
        const { observation } = CapturedDatabaseFindingV1Schema.parse(finding);
        await store.retainDatabaseFindings(partition, [{
            findingId: terminalFindingKey(observation.evidenceIdentity), at: observation.observedWindow.toMs,
        }]);
    }
    let selectedBindings = [binding];
    let openingBinding: Promise<void> | undefined;
    let notifyBindingsChanged: (() => void) | undefined;
    let updateBindingConnection: ((connected: boolean) => void) | undefined;
    let updateDatabaseDemand: ((demand: true | ReadonlySet<string>) => void) | undefined;
    let databaseDemand: true | ReadonlySet<string> = new Set();
    let selectedBindingReads = 0;
    let bindingLookups = 0;
    const admitted = new Map<string, number>();
    const conflicts: string[] = [];
    const current = vi.fn();
    const token = 'fixture-exporter';
    const neighborToken = 'fixture-neighbor';
    const hashToken = (value: string) => createHash('sha256').update(value).digest('hex');
    // The Home Actions and signed invalidation are the boundary. HTTP ingest, capture SQLite and the SDK observer are real.
    const context = {
        plugin: { id: materialization.pluginId, version: '1.0.0' },
        contribution: { id: 'telemetry-collector', qualifiedId: 'happier.telemetry/backgroundServices/telemetry-collector' },
        materialization,
        surface: 'background',
        signal: lifetime.signal,
        invokedAtMs: Date.now(),
        services: {
            storage: { daemon: { async database(_name: string, options: Parameters<DaemonDatabaseService['database']>[1]) {
                for (const migration of options?.migrations ?? []) await migration.up(fixture.db);
                return fixture.db;
            } }, account: accountStorage },
            deploymentTelemetry: {
                serverId: subject.serverId,
                async readAssignments() { return [
                    { environmentId: subject.environmentId, tokenHash: hashToken(token), capabilities: { exceptions: true } },
                    { environmentId: 'neighbor', tokenHash: hashToken(neighborToken) },
                ]; },
                subscribeAssignmentsChanged() { return () => {}; },
                databaseBindings: {
                    async read(environmentId: string) {
                        bindingLookups++;
                        if (environmentId !== subject.environmentId || (databaseDemand !== true && !databaseDemand.size)) return [];
                        selectedBindingReads++;
                        await openingBinding;
                        return selectUniqueCaptureDatabaseBindings(selectedBindings, databaseDemand);
                    },
                    subscribeChanged(listener: (change: { kind: 'reset' | 'retired' } | { kind: 'changes'; environmentIds: string[] }) => void) {
                        notifyBindingsChanged = () => listener({ kind: 'changes', environmentIds: [subject.environmentId] });
                        updateBindingConnection = connected => listener({ kind: connected ? 'reset' : 'retired' });
                        updateDatabaseDemand = demand => { databaseDemand = demand; listener({ kind: 'reset' }); };
                        return () => { notifyBindingsChanged = undefined; updateBindingConnection = undefined; updateDatabaseDemand = undefined; };
                    },
                },
                exposeEndpoint(read: () => string | null) { endpoint = read; return () => { endpoint = undefined; }; },
            },
            events: { plugin: { async emit(_event: string, payload: unknown) { databaseFindings.push(payload); } },
                host: { subscribe(_target: unknown, receive: (change: unknown) => void) {
                invalidate = () => receive({ eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' }, payload: {} });
                return { dispose() { invalidate = undefined; } };
            } } },
            actions: { async execute(id: string, input: unknown) {
                if (id === 'automation.event.sources.list') return { kind: 'page', revision: String(definitions.length + 1), definitions, nextCursor: null };
                if (id === 'automation.event.source.status.report') { current(input); return { ok: true }; }
                if (id === 'automation.event.admit') {
                    const observation = input as (typeof admissions)[number];
                    admissions.push(observation);
                    const first = admitted.get(observation.occurrenceId);
                    if (first !== undefined && first !== observation.occurredAt) {
                        conflicts.push(observation.occurrenceId);
                        // Leave the Home round asynchronous so a runaway retry cannot starve the assertion.
                        await new Promise<void>(resolve => setImmediate(resolve));
                        return { results: [{ kind: 'blocked', checkpointSafe: false, reason: 'occurrenceConflict' }] };
                    }
                    admitted.set(observation.occurrenceId, observation.occurredAt);
                    return { results: [{ kind: 'admitted', checkpointSafe: true, runId: 'workflow-run' }] };
                }
                throw new Error(`Unexpected fixture Action ${id}`);
            } },
        },
    } as unknown as BackgroundServiceContext;
    const host = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount },
        services: { storage: { account: accountStorage } as unknown as BackgroundServiceContext['services']['storage'],
            // The scan also walks Environments shared with the Account; this one owns its issues and has none.
            actions: { async execute(id: string) {
                if (id === 'deployments.environments.list') return { ok: true, items: [], nextCursor: null };
                throw new Error(`Unexpected scan Action ${id}`);
            } } as unknown as BackgroundServiceContext['services']['actions'],
            deploymentDatabases: { async admitTelemetryRead(address: { serverId: string; environmentId: string }) {
                expect(address).toMatchObject({ serverId: subject.serverId, environmentId: subject.environmentId });
                return { environment: { ...address, revision: 1 }, collectorMachineId: materialization.machineId,
                    capabilities: resolveDeploymentTelemetryCapabilitiesV1({ exceptions: true }) };
            } } as BackgroundServiceContext['services']['deploymentDatabases'] } });
    const running = telemetryCollectorRunner(context);
    let sequence = 0;
    async function sendTrace(exporter: string, serviceName = 'web', parameters?: readonly number[],
        sql = 'SELECT $1::integer AS id', unrelatedTraces = 0) {
        const spanId = (++sequence).toString(16).padStart(16, '0');
        const traceId = spanId.padStart(32, '0');
        const startTimeUnixNano = BigInt(Date.now()) * 1_000_000n;
        const response = await fetch(`${endpoint?.()}/v1/traces`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${exporter}` },
            body: JSON.stringify({ resourceSpans: [{
                resource: { attributes: [{ key: 'service.name', value: { stringValue: serviceName } }] },
                scopeSpans: [{ spans: [{ traceId, spanId, name: 'GET /orders', kind: 2,
                    startTimeUnixNano: String(startTimeUnixNano), endTimeUnixNano: String(startTimeUnixNano + 1_000_000n),
                    status: { code: parameters ? 1 : 2 },
                    ...(parameters ? {} : { events: [{ name: 'exception', timeUnixNano: String(startTimeUnixNano), attributes: [
                        { key: 'exception.type', value: { stringValue: 'OrderError' } },
                        { key: 'exception.message', value: { stringValue: 'Order submission failed' } },
                    ] }] }), attributes: [
                        { key: 'http.request.method', value: { stringValue: 'GET' } },
                        { key: 'http.route', value: { stringValue: '/orders' } },
                        { key: 'http.response.status_code', value: { intValue: parameters ? '200' : '500' } },
                    ] }, ...(parameters ?? []).map(parameter => ({
                        traceId, spanId: (++sequence).toString(16).padStart(16, '0'), parentSpanId: spanId,
                        name: 'SELECT', kind: 3, startTimeUnixNano: String(startTimeUnixNano),
                        endTimeUnixNano: String(startTimeUnixNano + 500_000n), attributes: [
                            { key: 'db.system.name', value: { stringValue: 'postgresql' } },
                            { key: 'server.address', value: { stringValue: 'orders-db.test' } },
                            { key: 'server.port', value: { intValue: '5432' } },
                            { key: 'db.namespace', value: { stringValue: 'orders' } },
                            { key: 'db.query.text', value: { stringValue: sql } },
                            { key: 'db.query.parameter.1', value: { intValue: String(parameter) } },
                        ],
                    })), ...Array.from({ length: unrelatedTraces }, (_, index) => ({
                        traceId: (10_000 + index).toString(16).padStart(32, '0'),
                        spanId: (10_000 + index).toString(16).padStart(16, '0'),
                        name: 'unrelated request', kind: 2, startTimeUnixNano: String(startTimeUnixNano),
                        endTimeUnixNano: String(startTimeUnixNano + 500_000n),
                    }))] }],
            }] }),
        });
        expect(response.status).toBe(200);
        return traceId;
    }
    try {
        await vi.waitFor(() => expect(endpoint?.()).toMatch(/^http:\/\/127\.0\.0\.1:/));
        expect(bindingLookups).toBe(0);
        await sendTrace(token, 'web', [5, 6, 7]);
        await vi.waitFor(() => expect(bindingLookups).toBe(1));
        expect(selectedBindingReads).toBe(0);
        expect(databaseFindings).toHaveLength(0);
        updateDatabaseDemand?.(new Set([databaseSubject.target.bindingId]));
        const scanStart = fixture.statements.length;
        const opening = Promise.withResolvers<void>();
        openingBinding = opening.promise;
        await sendTrace(token, 'web', [5, 6, 7], 'SELECT $1::integer AS id', 49);
        try {
            await vi.waitFor(() => expect(selectedBindingReads).toBe(1));
            const findingReads = fixture.statements.slice(scanStart).filter(sql =>
                /WITH (?:candidates|databaseTraces) AS MATERIALIZED/.test(sql));
            // Evidence is scanned only once the armed binding read has answered.
            expect(findingReads).toHaveLength(0);
            await sendTrace(neighborToken);
            expect(databaseFindings).toHaveLength(0);
        } finally {
            openingBinding = undefined;
            opening.resolve();
        }
        await vi.waitFor(() => expect(databaseFindings).toHaveLength(1));
        await retainCheckpoint(databaseFindings[0]);
        expect(selectedBindingReads).toBe(1);
        const readIssues = async () => {
            const result = TriageScanResultV1Schema.parse(await host.invokeAction(scan, {
                v: 1, instance, page: { kind: 'initial', limit: 10 },
            }, { surface: 'plugin', accountScope: { serverId: subject.serverId, accountId: 'owner' } }));
            if (result.kind === 'failed') throw new Error(`Triage rejected native Exceptions: ${result.failure.code}`);
            return result.observations;
        };
        const issueWithCount = (value: number) => expect.objectContaining({ kind: 'present',
            snapshot: expect.objectContaining({ scopeUnitId: subject.environmentId, title: expect.stringContaining('OrderError'),
                state: expect.objectContaining({ presentation: 'active' }), facts: expect.arrayContaining([
                    expect.objectContaining({ id: 'events', value: expect.objectContaining({ kind: 'number', value }) }),
                ]) }),
        });
        expect(await readIssues()).toEqual([]);
        await sendTrace(token);
        await vi.waitFor(async () => expect(await readIssues()).toEqual([issueWithCount(1)]));
        const [issue] = await readIssues();
        if (issue?.kind !== 'present') throw new Error('Expected the projected Exception');
        expect(admissions).toEqual([]);
        const event = PLUGIN_MANIFEST.contributes.events.find(candidate => candidate.id === eventRef.localId);
        expect(event?.automation?.subjectKinds).toEqual(['environment']);
        const setup = event?.automation?.source?.setupActionRef;
        if (setup?.pluginId !== materialization.pluginId) throw new Error('Production finding setup is unavailable');
        const { sourceInstanceId, sourceContractVersion, sourceConfig } = PluginEventAutomationSetupResultV1Schema.parse(
            await host.invokeAction(setup.localId, { v: 1, source: subject }));
        definitions = [{ automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'trigger',
            triggerRevision: 1, eventRef, sourceInstanceId, sourceSelectorId: '22222222-2222-4222-8222-222222222222',
            sourceContractVersion, sourceConfig,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
            filter: null, maximumObservationAgeMs: null }];
        invalidate?.();
        await vi.waitFor(() => expect(current.mock.calls).toContainEqual([expect.objectContaining({ kind: 'catalogReconciliation', adoptedRevision: '2' })]));
        await vi.waitFor(() => expect(current.mock.calls).toContainEqual([expect.objectContaining({ kind: 'source', state: 'observing' })]));
        await sendTrace(neighborToken);
        const productionScanStart = fixture.statements.length;
        await sendTrace(token, 'web', undefined, undefined, 49);
        await vi.waitFor(() => expect(admissions).toHaveLength(1));
        const productionReads = fixture.statements.slice(productionScanStart).filter(sql =>
            /SELECT[\s\S]+FROM captureSummaries/.test(sql) && !sql.includes('databaseTraces'));
        expect(productionReads).toHaveLength(1);
        expect(productionReads[0]).not.toContain('captureDetails');
        // A count-only arrival updates the collector. The Account summary changes on explicit refresh.
        expect(await readIssues()).toEqual([issueWithCount(1)]);
        expect(await host.invokeAction(databaseActionLocalIdV1(TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1), {
            serverId: subject.serverId, environmentId: subject.environmentId, issueId: issue.localRef.entryId,
        }, { surface: 'plugin', accountScope: { serverId: subject.serverId, accountId: 'owner' } })).toMatchObject({
            projection: 'ready', issue: { count: 2 },
        });
        expect(await readIssues()).toEqual([issueWithCount(2)]);
        expect(await readIssues()).toMatchObject([{ localRef: issue.localRef }]);
        await sendTrace(token);
        await sendTrace(token, 'billing');
        await vi.waitFor(() => expect(admissions).toHaveLength(2));
        await sendTrace(token, 'web', [5, 5], 'SELECT $1::integer AS repeated_id');
        const traceId = await sendTrace(token, 'web', [5, 6, 7]);
        await sendTrace(neighborToken, 'web', [5, 6, 7]);
        await sendTrace(token, 'search');
        await vi.waitFor(() => expect(admissions).toHaveLength(3));
        expect(admissions).toEqual([['web', 'failing_endpoint'], ['billing', 'failing_endpoint'],
            ['search', 'failing_endpoint']].map(([name, kind]) => expect.objectContaining({
            eventRef, subjectContexts: [{ role: 'operand', subject }],
            payload: { subject, groupKey: expect.stringMatching(/^[a-zA-Z0-9_-]{43}$/), observation: expect.objectContaining({ kind,
                environmentObservation: { shapeKey: expect.any(String), reportedService: { kind: 'workload_reported', name } },
                verification: expect.objectContaining({ readBefore: expect.objectContaining({
                    input: expect.objectContaining({ source: subject }),
                }) }),
            }) },
        })));
        const groupKeys = admissions.map(({ payload }) => (payload as { groupKey: string }).groupKey);
        expect(new Set(groupKeys).size).toBe(3);
        const [query] = await store.list({ worktree: partition, traceId, kind: 'query', limit: 1 });
        const evidence = await Array.fromAsync(store.databaseFindingEvidence(partition, [traceId]));
        expect(evidence[0]?.endpointKeys.get(query.id)).toMatch(/^[a-zA-Z0-9_-]{43}$/);
        expect(JSON.stringify(await store.detail(partition, query.id))).not.toContain('orders-db.test');
        await vi.waitFor(() => expect(databaseFindings).toContainEqual(expect.objectContaining({ subject: databaseSubject,
            observation: expect.objectContaining({ kind: 'suspected_n_plus_one' }),
        })));
        expect(databaseFindings).toHaveLength(2);
        await retainCheckpoint(databaseFindings[1]);
        expect(JSON.stringify(databaseFindings)).not.toContain('orders-db.test');
        expect(selectedBindingReads).toBe(1);
        selectedBindings = [binding, { ...binding, subject: { ...databaseSubject,
            target: { ...databaseSubject.target, bindingId: 'other-orders-link' },
        } }];
        notifyBindingsChanged?.();
        await sendTrace(token, 'web', [5, 6, 7], 'SELECT $1::integer AS ambiguous_id');
        await vi.waitFor(() => expect(selectedBindingReads).toBe(2));
        selectedBindings = [binding];
        notifyBindingsChanged?.();
        for (let occurrence = 1; occurrence < 1_000; occurrence++) {
            await sendTrace(token, 'web', [8, 9, 10]);
        }
        await sendTrace(token, 'web', [5, 6, 7, 8], 'SELECT $1::integer AS distinct_id');
        await vi.waitFor(() => expect(databaseFindings.at(-1)).toMatchObject({
            observation: { summary: { calls: '4' } },
        }));
        expect(databaseFindings).toHaveLength(3);
        await retainCheckpoint(databaseFindings.at(-1));
        await vi.waitFor(async () => {
            expect(await fixture.db.query(`SELECT COUNT(*) AS occurrences FROM captureDatabaseFindings
                WHERE worktree = ? GROUP BY findingId ORDER BY occurrences DESC`, [partition])).toEqual([
                { occurrences: 1 }, { occurrences: 1 }, { occurrences: 1 },
            ]);
        });
        expect(selectedBindingReads).toBe(3);
        updateDatabaseDemand?.(new Set());
        notifyBindingsChanged?.();
        await sendTrace(token, 'web', [5, 6, 7], 'SELECT $1::integer AS unarmed_id');
        expect(selectedBindingReads).toBe(3);
        updateDatabaseDemand?.(true);
        updateBindingConnection?.(false);
        await sendTrace(token, 'web', [5, 6, 7], 'SELECT $1::integer AS disconnected_id');
        expect(selectedBindingReads).toBe(3);
        updateBindingConnection?.(true);
        await sendTrace(token, 'web', [5, 6, 7], 'SELECT $1::integer AS reconnected_id');
        await vi.waitFor(() => expect(databaseFindings).toHaveLength(4));
        expect(selectedBindingReads).toBe(4);
        await vi.waitFor(async () => expect(await store.pendingProductionFindings(partition)).toHaveLength(0));
        await store.clear(partition);
        await sendTrace(token);
        await vi.waitFor(() => expect(conflicts).toContain(admissions[0].occurrenceId));
        await sendTrace(token, 'after-clear');
        await vi.waitFor(() => expect(admitted.size).toBe(4));
        expect(admissions.at(-1)?.payload).toMatchObject({ observation: {
            environmentObservation: { reportedService: { name: 'after-clear' } },
        } });
        expect(conflicts).toEqual([admissions[0].occurrenceId]);
        await vi.waitFor(async () => expect(await store.pendingProductionFindings(partition)).toHaveLength(0));
        // Recreate a restart with two saved observations and a third arriving on the wake.
        await fixture.db.execute('UPDATE captureFindingRepresentatives SET published = 0 WHERE worktree = ?', [partition]);
        const start = fixture.statements.length;
        await sendTrace(token, 'after-reload');
        await vi.waitFor(() => expect(admitted.size).toBe(5));
        await vi.waitFor(async () => expect(await store.pendingProductionFindings(partition)).toHaveLength(0));
        expect(fixture.statements.slice(start).filter(sql =>
            sql.startsWith('UPDATE captureFindingRepresentatives SET published = 1'))).toHaveLength(1);
    } finally {
        lifetime.abort();
        try { await running; }
        finally {
            try { await host.dispose(); }
            finally { fixture.close(); }
        }
    }
}, 60_000);

describe('production database finding demand', () => {
    async function observeBatches(armed: boolean, batches: number) {
        const fixture = createCaptureSqliteFixture();
        try {
            for (const migration of captureMigrations) await migration.up(fixture.db);
            const runtime = await createCaptureRuntime({ database: fixture.db, normalizeStatement: createPostgresqlObservationNormalizer(), publish() {} });
            const environmentId = 'assigned';
            const partition = telemetryPartition(environmentId);
            const subject = { kind: 'database', serverId: 'home', target: { kind: 'binding', bindingId: 'orders-link' } } as const;
            let reads = 0;
            const source = {
                async read() { reads++; return armed ? [{ engine: 'postgresql', hostname: 'orders-db.test', port: 5432, database: 'orders', subject }] : []; },
                subscribeChanged() { return () => {}; },
            } as unknown as Parameters<typeof startDatabaseFindingProjection>[0]['source'];
            const context = { signal: new AbortController().signal, services: { logger: { warn() {} }, events: { plugin: { async emit() {} } } } } as unknown as BackgroundServiceContext;
            const projection = startDatabaseFindingProjection({ context, runtime, source, serverId: 'home', machineId: 'collector' });
            projection.assignmentsChanged([environmentId]);
            const start = fixture.statements.length;
            for (let batch = 0; batch < batches; batch++) {
                const traceId = batch.toString(16).padStart(32, '0');
                await runtime.store.write([{ id: traceId, worktree: partition, kind: 'span', source: 'otlp', traceId, spanId: '0000000000000001', spanKind: 2, at: batch }]);
                projection.tracesCommitted(partition, [traceId]);
            }
            await new Promise<void>(resolve => setImmediate(resolve));
            await projection.stop();
            return { reads, evidenceReads: fixture.statements.slice(start).filter(sql => /SELECT[\s\S]+FROM captureSummaries/.test(sql)).length };
        } finally { fixture.close(); }
    }

    it('reads no capture evidence for batches while no database finding automation is armed', async () => {
        expect(await observeBatches(false, 5)).toEqual({ reads: 1, evidenceReads: 0 });
    });

    it('still scans every batch for an armed database finding automation and reads the bindings once', async () => {
        const { reads, evidenceReads } = await observeBatches(true, 5);
        expect(reads).toBe(1);
        expect(evidenceReads).toBeGreaterThanOrEqual(5);
    });
});
