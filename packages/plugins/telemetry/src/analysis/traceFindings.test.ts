import { expect, it } from 'vitest';
import {
    DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
    DatabaseCaptureTraceGetResultV1Schema,
    DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
    DATABASE_FINDING_EVENT_REF,
    buildProductionCaptureFindingWorkflowSeedV1,
    databaseEndpointKey,
    databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { createCanonicalJsonSigningInput, PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createCaptureSelectedSourceReaders } from '../actions.js';
import { localCaptureBackground } from '../background.js';
import { DATABASE_CAPTURE_PLUGIN } from '../manifest.js';
import { captureSourcePartition } from '../partition.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';

it('returns canonical committed evidence on the selected Environment trace through the collector read Action', async () => {
    const f = createCaptureSqliteFixture();
    const abort = new AbortController();
    for (const migration of captureMigrations) await migration.up(f.db);
    const storage = { daemon: { database: async () => f.db } } as PluginServices['storage'];
    const lease = await localCaptureBackground.acquireRuntime({ signal: abort.signal, services: { storage } });
    const environment = { kind: 'environment', serverId: 'home', environmentId: 'production' } as const;
    const admissions: unknown[] = [];
    type DeploymentDatabases = NonNullable<PluginServices['deploymentDatabases']>;
    const deployments = {
        async admitTelemetryRead(input) {
            admissions.push(input);
            return {
                environment: { ...input, revision: 1 },
                collectorMachineId: 'collector',
                capabilities: { queries: true, traces: true, appLlmCost: false },
            };
        },
    } satisfies Pick<DeploymentDatabases, 'admitTelemetryRead'>;
    const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
        services: { storage, deploymentDatabases: deployments as DeploymentDatabases } });
    try {
        const partition = captureSourcePartition(environment, undefined);
        await lease.runtime.store.write([{ id: 'request', worktree: partition, kind: 'span', source: 'otlp', at: 100,
            traceId: 'trace', spanId: 'request', spanKind: 2, httpStatusCode: 503, durationMs: 40,
            endpointMethod: 'GET', endpointRoute: '/checkout', serviceName: 'checkout-api' }, {
            id: 'request2', worktree: partition, kind: 'span', source: 'otlp', at: 200,
            traceId: 'trace2', spanId: 'request2', spanKind: 2, httpStatusCode: 502, durationMs: 50,
            endpointMethod: 'GET', endpointRoute: '/checkout', serviceName: 'checkout-api' }]);
        const input = { source: environment, traceId: 'trace', page: { limit: 10 } };
        const traced = (traceId = input.traceId) => host.invokeAction(databaseActionLocalIdV1(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1), { ...input, traceId },
            { chosenMachine: { machineId: 'collector', installationId: 'install' } });
        const result = await traced();
        expect(result).toMatchObject({ ok: true, findings: [{
            kind: 'failing_endpoint', environmentObservation: { shapeKey: expect.any(String),
                reportedService: { kind: 'workload_reported', name: 'checkout-api' } }, sourceScope: { serverId: 'home', machineId: 'collector' },
            observedWindow: { fromMs: 100, toMs: 140 }, summary: { records: 1, totalTimeMs: 40 },
            verification: {
                observationKey: 'request',
                httpStatusCode: 503,
                readBefore: { action: DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, input },
                findAfter: { action: DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
                    input: { source: environment, since: 140, page: { limit: 10 } } },
            },
        }] });
        const before = DatabaseCaptureTraceGetResultV1Schema.parse(result);
        const after = DatabaseCaptureTraceGetResultV1Schema.parse(await traced('trace2'));
        if (!before.ok || !after.ok) throw new Error('Expected two admitted traces');
        expect(after.findings?.[0]?.environmentObservation).toEqual(before.findings?.[0]?.environmentObservation);
        expect(after.findings?.[0]?.evidenceIdentity).not.toBe(before.findings?.[0]?.evidenceIdentity);
        expect(admissions).toEqual(Array.from({ length: 2 }, () => ({ serverId: 'home', environmentId: 'production' })));
    } finally {
        abort.abort();
        await host.dispose();
        await lease.release();
        f.close();
    }
});

it('resolves a first Workflow from an exact admitted N+1 finding without reading bindings for a passive or refused trace', async () => {
    const f = createCaptureSqliteFixture();
    const abort = new AbortController();
    for (const migration of captureMigrations) await migration.up(f.db);
    const storage = { daemon: { database: async () => f.db } } as PluginServices['storage'];
    const lease = await localCaptureBackground.acquireRuntime({ signal: abort.signal, services: { storage } });
    const source = { kind: 'environment', serverId: 'home', environmentId: 'production' } as const;
    const subject = projectAutomationDatabaseFindingSubjectV1(source.serverId, {
        kind: 'environment_binding', environmentId: source.environmentId, address: { service: 'orders-db' },
    });
    const endpointKey = databaseEndpointKey({ engine: 'postgresql', hostname: 'orders-db.internal', port: 5432, database: 'orders' });
    const neighborKey = databaseEndpointKey({ engine: 'postgresql', hostname: 'neighbor.internal', port: 5432, database: 'orders' });
    const bindingReads: string[] = [];
    let canRead = true;
    let admits = 0;
    const allowed = new Map([[endpointKey, subject]]);
    type DeploymentDatabases = NonNullable<PluginServices['deploymentDatabases']>;
    const deployments = {
        async admitTelemetryRead(input) {
            admits++;
            if (!canRead) throw new PluginError({ code: 'deployment_access_denied' });
            return {
                environment: { ...input, revision: 1 }, collectorMachineId: 'collector', capabilities: { queries: true, traces: true },
                async readFindingWorkflowSubject(key: string) {
                    bindingReads.push(key);
                    return allowed.get(key);
                },
            };
        },
    } satisfies Pick<DeploymentDatabases, 'admitTelemetryRead'>;
    const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
        services: { storage, deploymentDatabases: deployments as DeploymentDatabases } });
    try {
        const worktree = captureSourcePartition(source, undefined);
        const record = (traceId: string, lastKey: string) => [
            { id: `${traceId}-request`, worktree, kind: 'span', source: 'otlp', at: 100, traceId, spanId: 'request', spanKind: 2, durationMs: 40 },
            ...[endpointKey, endpointKey, lastKey].map((databaseMemberKey, index) => ({
                id: `${traceId}-query-${index}`, worktree, kind: 'query' as const, source: 'otlp' as const,
                at: 102 + index, durationMs: 3, traceId, parentSpanId: 'request', shape: 'SELECT * FROM orders WHERE id = ?',
                statementKind: 'select' as const, parameterIdentity: `param-${index}`, databaseMemberKey,
            })),
        ] as const;
        await lease.runtime.store.write([...record('exact', endpointKey), ...record('mixed', neighborKey)]);
        const traced = (traceId: string, workflowFindingId?: string) => host.invokeAction(databaseActionLocalIdV1(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1),
            { source, traceId, page: { limit: 10 }, ...(workflowFindingId === undefined ? {} : { workflowFindingId }) },
            { chosenMachine: { machineId: 'collector', installationId: 'install' } });
        const visible = DatabaseCaptureTraceGetResultV1Schema.parse(await traced('exact'));
        const finding = visible.ok ? visible.findings?.find(row => row.kind === 'suspected_n_plus_one') : undefined;
        if (!finding) throw new Error('Expected retained suspected N+1 evidence');
        expect(bindingReads).toEqual([]);
        const selected = await traced('exact', finding.evidenceIdentity);
        expect(selected).toMatchObject({ ok: true, workflowSubject: subject });
        expect(admits).toBe(2);
        expect(bindingReads).toEqual([endpointKey]);
        if (!selected || typeof selected !== 'object' || !('workflowSubject' in selected)) throw new Error('Expected exact Workflow subject');
        const armed = DatabaseCaptureTraceGetResultV1Schema.parse(selected);
        if (!armed.ok || !('workflowSubject' in armed)) throw new Error('Expected admitted trace Workflow subject');
        expect(buildProductionCaptureFindingWorkflowSeedV1(finding, armed.workflowSubject)).toEqual({
            eventRef: DATABASE_FINDING_EVENT_REF, monitoringMachineId: 'collector',
            setupInput: { v: 1, subject, sourceScope: finding.sourceScope },
            initialFilter: { v: 1, all: [{ op: 'eq', field: '/observation/kind', value: 'suspected_n_plus_one' }] },
        });

        const mixed = DatabaseCaptureTraceGetResultV1Schema.parse(await traced('mixed'));
        const mixedFinding = mixed.ok ? mixed.findings?.find(row => row.kind === 'suspected_n_plus_one') : undefined;
        if (!mixedFinding) throw new Error('Expected mixed attribution to remain local trace evidence');
        expect(await traced('mixed', mixedFinding.evidenceIdentity)).toMatchObject({ ok: false, code: 'capture_source_unavailable' });
        expect(bindingReads).toEqual([endpointKey]);
        canRead = false;
        await expect(traced('exact', finding.evidenceIdentity)).rejects.toMatchObject({ code: 'deployment_access_denied' });
        expect(bindingReads).toEqual([endpointKey]);
    } finally {
        abort.abort();
        await host.dispose();
        await lease.release();
        f.close();
    }
});

it('binds two same-shape repetitions to their own findings in the database-scoped trace', async () => {
    const f = createCaptureSqliteFixture();
    const abort = new AbortController();
    for (const migration of captureMigrations) await migration.up(f.db);
    const storage = { daemon: { database: async () => f.db } } as PluginServices['storage'];
    const lease = await localCaptureBackground.acquireRuntime({ signal: abort.signal, services: { storage } });
    const databaseMember = {
        kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
        workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/project' },
        source: { kind: 'service', serviceId: 'orders', variable: 'DATABASE_URL' },
    } as const;
    const { serverId, machineId, workspaceId } = databaseMember.workspace;
    const source = { kind: 'worktree', serverId, machineId, workspaceId, projectId: databaseMember.projectKey } as const;
    const partition = captureSourcePartition(source, databaseMember.accountId);
    const { store } = lease.runtime;
    const databaseMemberKey = createCanonicalJsonSigningInput(databaseMember);
    const shape = 'select name from orders where id = ?';
    const traceId = 'both-requests';
    try {
        await store.write(['span-a', 'span-b'].flatMap((spanId, i) => {
            const at = 100 + i * 100;
            return [
                { id: `retained-${spanId}`, worktree: partition, kind: 'span' as const, source: 'otlp' as const,
                    at, traceId, spanId, spanKind: 2, durationMs: 40 },
                ...Array.from({ length: 3 }, (_, query) => ({
                    id: `${spanId}-query-${query}`, worktree: partition, kind: 'query' as const, source: 'otlp' as const,
                    at: at + query + 1, durationMs: 2, traceId, parentSpanId: spanId, shape,
                    statementKind: 'select' as const, databaseMemberKey, parameterIdentity: `param-${query}`,
                })),
            ];
        }));
        const reader = createCaptureSelectedSourceReaders({ source, partition, databaseMember, runtime: lease.runtime });
        const trace = DatabaseCaptureTraceGetResultV1Schema.parse(await reader.getCapturedTrace({
            source, databaseTarget: databaseMember, traceId, page: { limit: 10 },
        }));
        if (!trace.ok) throw new Error('Expected the retained scoped trace');
        const byObservation = new Map(trace.findings?.map(finding => [finding.verification.observationKey, finding.evidenceIdentity]));
        expect(byObservation.size).toBe(2);
        expect([...trace.repeatedQueries].sort((a, b) => a.requestSpanId.localeCompare(b.requestSpanId)), 'Each repetition carries the producer’s own finding identity').toEqual([
            expect.objectContaining({ requestSpanId: 'span-a', shape, findingEvidenceIdentity: byObservation.get('retained-span-a') }),
            expect.objectContaining({ requestSpanId: 'span-b', shape, findingEvidenceIdentity: byObservation.get('retained-span-b') }),
        ]);
    } finally {
        abort.abort();
        await lease.release();
        f.close();
    }
});
