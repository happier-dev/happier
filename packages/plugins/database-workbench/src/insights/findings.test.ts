import { describe, expect, it } from 'vitest';
import { definePlugin, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, createTestResourceInvocationContext, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import {
    DatabaseFindingsListResultV1Schema,
    DatabaseFindingReadResultV1Schema,
    DatabaseFindingBriefBuildResultV1Schema,
    type DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import {
    DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
    DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
    DATABASE_STATS_READ_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { createDatabaseActions } from '../actions.js';
import { savedQueryInputTypes, savedQueryOptionResources } from '../savedCatalogue.js';
import { createMemoryDaemonStorageFixture } from '../daemonStorage.testkit.js';
import { createDatabaseRuntime } from '../runtime.js';
import { createDatabaseConnectionResourceRuntime } from '../resources.js';
import { createDatabaseInsightProducers } from './findings.js';
import { createNativeFindingFixture, target, invocation } from './nativeFixture.testkit.js';

const logger = { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} };

function createDismissalStorageFixture() {
    let snapshots = 0;
    const fixture = createMemoryDaemonStorageFixture(() => { snapshots++; });
    return { ...fixture, snapshots: () => snapshots };
}

describe('production finding dismissal', () => {
    it('dismisses the selected Environment evidence for the requesting agent only', async () => {
        const { storage, entries } = createDismissalStorageFixture();
        const source = { kind: 'environment', serverId: 'home', environmentId: 'production' } as const;
        const operand = { source, evidenceKey: 'observed-failure' };
        const admit = async () => { throw new Error('Production capture must use Environment admission'); };
        const plugin = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, actions: createDatabaseActions(
            createDatabaseInsightProducers({ admit, executeResolvedOperation: async () => { throw new Error('Unexpected statistics read'); } }),
        ) });
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
            logger, storage,
            deploymentDatabases: {
                admit,
                listTargets: admit,
                resolve: admit,
                async admitTelemetryRead(environment) {
                    if (environment.environmentId === 'refused') throw new PluginError({ code: 'source_access_denied' });
                    return { environment: { ...environment, revision: 1 }, collectorMachineId: 'collector', capabilities: {} };
                },
            },
        } });
        const alice = { requesterAccount: { accountId: 'alice' }, surface: 'agent' as const, agentCaller: true, sessionId: 'session' };
        const bob = { requesterAccount: { accountId: 'bob' } };
        const read = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1);
        const dismiss = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1);
        try {
            expect(await kit.invokeAction(read, operand, alice)).toEqual({ ok: true, dismissed: false });
            expect(await kit.invokeAction(dismiss, operand, alice)).toEqual({ ok: true });
            expect(await kit.invokeAction(read, operand, alice)).toEqual({ ok: true, dismissed: true });
            expect(await kit.invokeAction(read, operand, bob)).toEqual({ ok: true, dismissed: false });
            expect(await kit.invokeAction(read, { ...operand, source: { ...source, environmentId: 'other' } }, alice))
                .toEqual({ ok: true, dismissed: false });
            await expect(kit.invokeAction(dismiss, { ...operand, source: { ...source, environmentId: 'refused' } }, bob)).rejects.toMatchObject({ code: 'source_access_denied' });
            expect(entries.size).toBe(1);
        } finally { await kit.dispose(); }
    });
});

describe('selected native finding identity', () => {
    it.each([false, true])('uses the serving placement for an Environment finding with no caller Machine (held demand: %s)', async held => {
        const native = await createNativeFindingFixture();
        const selected = { kind: 'deployment_service', environment: { serverId: 'server', projectSourceId: 'project', environmentId: 'environment' },
            deploymentId: 'deployed', targetLinkId: 'link', serviceId: 'postgres', database: 'main' } satisfies DatabaseTargetV1;
        const sourceScope = { serverId: 'server', machineId: 'database-worker' };
        let relationProjections = 0;
        let statsProjections = 0;
        const resolve = async () => {
            // The driver boundary supplies a real SQLite connection in place of the deployment connection.
            const { descriptor, connection } = await native.resolve();
            return { descriptor: { ...descriptor, target: selected, placement: { ...descriptor.placement, ...sourceScope } },
                connection: { ...connection, async execute(...args: Parameters<typeof connection.execute>) {
                    const result = await connection.execute(...args);
                    if (!result.ok || result.operation !== 'stats.read' || result.observation.status !== 'available'
                        || result.observation.group !== 'tables') return result;
                    const stats = result.observation;
                    return { ...result, observation: { ...stats, data: stats.data.map(row => ({ ...row,
                        get relation() { relationProjections++; return row.relation; },
                    })) } };
                } } };
        };
        const admit = async () => ({ access: { canRead: true, canWrite: true } });
        const runtime = createDatabaseRuntime({ resolve, admit });
        const plugin = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, actions: createDatabaseActions({
            ...runtime,
            async executeOperation(...args) {
                const result = await runtime.executeOperation(...args);
                statsProjections = relationProjections; // Count before Action result serialization reads its fields.
                return structuredClone(result);
            },
            ...createDatabaseInsightProducers({ executeResolvedOperation: runtime.executeResolvedOperation, admit }),
        }) });
        const context = createTestResourceInvocationContext({
            requesterAccount: { accountId: 'alice' },
            secrets: { async readSavedSecret() { throw new Error('The deployment target supplies its own connection'); } },
            context: { kind: 'surface', mountInstanceKey: 'environment', launchInput: { operation: 'describe', target: selected } },
        });
        const producer = held ? await createDatabaseConnectionResourceRuntime({ resolve }).createProducer!(context) : undefined;
        const emptyCatalog = { async execute(actionId: string) {
            if (actionId !== 'automation.event.sources.list') throw new Error('Unexpected host Action ' + actionId);
            return { kind: 'page', nextCursor: null, revision: '1', definitions: [] };
        } } as unknown as NonNullable<PluginTestServicesFixture['actions']>;
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: {
                logger, actions: emptyCatalog,
                storage: createDismissalStorageFixture().storage,
                resources: { ...context.resources, async invokeDemand(request, options) {
                    return producer!.invoke!(request.input, { signal: options?.signal ?? context.signal });
                } },
            } });
        try {
            const request = { target: selected, ...(held ? { subscriptionId: 'selected' } : {}),
                request: { kind: 'stats.read', group: 'tables', selection: { schema: 'main', page: { rows: 20 } } } };
            const requester = { requesterAccount: { accountId: 'alice' } };
            expect(await kit.invokeAction(databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1),
                { operation: 'stats.read', ...request }, invocation)).toMatchObject({ ok: true, observation: { status: 'available' } });
            expect(statsProjections).toBe(0);
            relationProjections = 0;
            const result = await kit.invokeAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1), request, requester);
            expect(result).toMatchObject({ ok: true, observation: { sourceScope, summary: { records: 2 } } });
            expect(native.sqlReads()).toBe(2); // One SQL read per Action.
            // Each table's relation supplies its identity and displayed object in one projection.
            expect(relationProjections).toBe(4);
        } finally { await producer?.dispose(); await kit.dispose(); await native.dispose(); }
    });

    it('reads one dismissal snapshot for 50 findings and keeps dismissals scoped to the requester and target', async () => {
        const native = await createNativeFindingFixture(50);
        const { entries, snapshots, storage } = createDismissalStorageFixture();
        const admit = async () => ({ access: { canRead: true, canWrite: true } });
        let changedSize: string | undefined;
        const runtime = createDatabaseRuntime({ admit, async resolve() {
            const { descriptor, connection } = await native.resolve();
            return { descriptor, connection: { ...connection, async execute(...args: Parameters<typeof connection.execute>) {
                const result = await connection.execute(...args);
                if (!changedSize || !result.ok || result.operation !== 'stats.read'
                    || result.observation.status !== 'available' || result.observation.group !== 'tables') return result;
                const size = { bytes: changedSize, measurement: 'page_allocation' as const };
                return { ...result, observation: { ...result.observation, data: result.observation.data.map(row =>
                    row.relation.name === 'first' ? { ...row, size } : row) } };
            } } };
        } });
        const producers = createDatabaseInsightProducers({ executeResolvedOperation: runtime.executeResolvedOperation, admit });
        const plugin = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, actions: createDatabaseActions(producers) });
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { logger, storage } });
        const alice = { ...invocation, requesterAccount: { accountId: 'alice' }, authority: 'present_user' as const };
        const bob = { ...alice, requesterAccount: { accountId: 'bob' } };
        const input = { target, request: { kind: 'stats.read', group: 'tables', selection: { schema: 'main', page: { rows: 50 } } } };
        const listId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1);
        const dismissId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1);
        async function list(caller: typeof alice, selectedTarget = target) {
            const result = DatabaseFindingsListResultV1Schema.parse(await kit.invokeAction(listId, { ...input, target: selectedTarget }, caller));
            if (!result.ok) throw new Error(result.code);
            return result.findings;
        }
        try {
            const first = await list(alice);
            expect(first).toHaveLength(50);
            expect(snapshots()).toBe(1);
            expect(entries.size).toBe(0);
            expect(first[0]).toMatchObject({ dismissalKey: expect.any(String) });
            await expect(kit.invokeAction(dismissId, { target, dismissalKey: first[0]!.dismissalKey! }, alice))
                .resolves.toEqual({ ok: true });
            expect(await list(alice)).toEqual(first.slice(1));
            expect(await list(bob)).toMatchObject(first.map(({ recordKey }) => ({ recordKey })));
            expect(await list(alice, { ...target, connectionId: 'other-target' })).toEqual(first);
            changedSize = '2048';
            // Counters move on every look; what the person dismissed is this table's problem, not its numbers.
            expect((await list(alice)).map(({ recordKey }) => recordKey)).toEqual(first.slice(1).map(({ recordKey }) => recordKey));
            expect(snapshots()).toBe(5);
            expect([...entries.values()]).toEqual([true]);
        } finally { await kit.dispose(); await native.dispose(); }
    });

    it.each(['tables', 'indexes'] as const)('retains selected %s identity through Action results and brief evidence', async group => {
        const native = await createNativeFindingFixture();
        const admit = async () => ({ access: { canRead: true, canWrite: true } });
        const runtime = createDatabaseRuntime({ resolve: native.resolve, admit });
        const producers = createDatabaseInsightProducers({ executeResolvedOperation: runtime.executeResolvedOperation, admit });
        const plugin = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, actions: createDatabaseActions(producers) });
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { logger } });
        try {
            const input = { target, request: { kind: 'stats.read' as const, group, selection: { schema: 'main', page: { rows: 20 } } } };
            const list = DatabaseFindingsListResultV1Schema.parse(await kit.invokeAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1), input, invocation));
            if (!list.ok) throw new Error(`Finding read failed: ${list.code}`);
            const identities = group === 'tables' ? [
                { kind: 'table', relation: { schema: 'main', name: 'first' } },
                { kind: 'table', relation: { schema: 'main', name: 'second' } },
            ] : [
                { kind: 'index', relation: { schema: 'main', name: 'first' }, name: 'first_a' },
                { kind: 'index', relation: { schema: 'main', name: 'first' }, name: 'first_b' },
            ];
            expect(list.findings).toMatchObject(identities.map(object => ({ object })));
            for (const [index, selected] of list.findings.entries()) {
                const detailInput = { target, request: { kind: 'stats.read' as const, group,
                    selection: { relation: identities[index]!.relation } }, recordKey: selected.recordKey };
                const detail = DatabaseFindingReadResultV1Schema.parse(await kit.invokeAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1), detailInput, invocation));
                if (!detail.ok) throw new Error(`Finding detail failed: ${detail.code}`);
                expect(detail.finding).toMatchObject({ object: identities[index], verification: { read: { group, selection: { relation: identities[index]!.relation } } } });
                const brief = DatabaseFindingBriefBuildResultV1Schema.parse(await kit.invokeAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1),
                    { ...detailInput, baseline: { ...list.observation, basis: detail.finding.verification.basis } }, invocation));
                if (!brief.ok) throw new Error(`Brief failed: ${brief.code}`);
                expect(JSON.parse(brief.brief.evidence.items[0]!.text)).toMatchObject({ currentDetail: { object: identities[index] } });
                const freshBrief = DatabaseFindingBriefBuildResultV1Schema.parse(await kit.invokeAction(
                    databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1), detailInput, invocation));
                if (!freshBrief.ok) throw new Error(`Brief failed: ${freshBrief.code}`);
                const { baseline, currentDetail } = JSON.parse(freshBrief.brief.evidence.items[0]!.text);
                expect(baseline).toMatchObject({
                    evidenceIdentity: currentDetail.evidenceIdentity,
                    summary: currentDetail.summary,
                    observedWindow: currentDetail.observedWindow,
                    basis: currentDetail.verification.basis,
                });
            }
        } finally { await kit.dispose(); await native.dispose(); }
    });

    it.each([
        ['statements', [
            { key: 'slow', database: 'shop', calls: '10', totalTimeMs: 2000, rows: '1', nativeTimeUnit: 'milliseconds' },
            { key: 'high-total', database: 'shop', calls: '500000', totalTimeMs: 25_000_000, rows: '1', nativeTimeUnit: 'milliseconds' },
            { key: 'fast', database: 'shop', calls: '100000', totalTimeMs: 5000, rows: '1', nativeTimeUnit: 'milliseconds' },
            { key: 'old', database: 'shop', calls: '1200000', totalTimeMs: 6_000_000, rows: '1', nativeTimeUnit: 'milliseconds' },
            { key: 'once', database: 'shop', calls: '1', totalTimeMs: 9000, rows: '1', nativeTimeUnit: 'milliseconds' },
        ], ['slow', 'high_total_time']],
        ['tables', [
            { relation: { schema: 'public', name: 'vacuumed' }, liveRows: '1000', deadRows: '250' },
            { relation: { schema: 'public', name: 'behind' }, liveRows: '1000', deadRows: '251' },
            { relation: { schema: 'public', name: 'small' }, sequentialScans: '90', indexScans: '1', size: { bytes: '8192', measurement: 'table_bytes_estimate' } },
            { relation: { schema: 'public', name: 'scanned' }, sequentialScans: '90', indexScans: '1', size: { bytes: '8388608', measurement: 'table_bytes_estimate' } },
            { relation: { schema: 'public', name: 'indexed' }, sequentialScans: '1', indexScans: '90', size: { bytes: '8388608', measurement: 'table_bytes_estimate' } },
        ], ['dead_rows', 'full_scans']],
        ['indexes', [
            { relation: { schema: 'public', name: 'orders' }, name: 'orders_email', columns: ['email'], unique: true, primary: false, constraint: false, scans: '0' },
            { relation: { schema: 'public', name: 'orders' }, name: 'orders_number', columns: ['number'], unique: true, primary: false, constraint: true, scans: '0' },
            { relation: { schema: 'public', name: 'orders' }, name: 'orders_pkey', columns: ['id'], unique: true, primary: true, constraint: true, scans: '0' },
            { relation: { schema: 'public', name: 'orders' }, name: 'orders_note', columns: ['note'], unique: false, primary: false, constraint: false, scans: '0' },
            { relation: { schema: 'public', name: 'orders' }, name: 'orders_day', columns: ['day'], unique: false, primary: false, constraint: false, scans: '4' },
            { relation: { schema: 'public', name: 'orders' }, name: 'orders_unknown', columns: ['x'], unique: false, primary: false, constraint: false },
        ], ['unused_index']],
        ['activity', [{ key: 'waiting', blockingKeys: ['holder'] }, { key: 'holder', blockingKeys: [] }], ['blocked']],
    ] as const)('lists only the %s with something wrong or worth changing', async (group, data, reasons) => {
        const native = await createNativeFindingFixture();
        const admit = async () => ({ access: { canRead: true, canWrite: true } });
        const runtime = createDatabaseRuntime({ admit, async resolve() {
            const { descriptor, connection } = await native.resolve();
            return { descriptor, connection: { ...connection, execute: async () => ({ ok: true, operation: 'stats.read', observation: {
                v: 1, status: 'available', group, observedAtMs: 1, engineId: 'postgresql', scope: { database: 'shop' },
                intervalBasis: { bindingKey: 'b', databaseIdentity: 'd', selectionKey: 's' },
                coverage: { status: 'complete' }, completeness: { complete: true }, data,
            } }) as never } };
        } });
        const producers = createDatabaseInsightProducers({ executeResolvedOperation: runtime.executeResolvedOperation, admit });
        const plugin = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, actions: createDatabaseActions(producers) });
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { logger } });
        const page = { rows: 20, offset: 0 };
        const selection: JsonValue = group === 'statements' ? { page, order: 'totalTime' } : group === 'activity' ? { page } : { schema: 'public', page };
        try {
            const list = DatabaseFindingsListResultV1Schema.parse(await kit.invokeAction(
                databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1),
                { target, request: { kind: 'stats.read', group, selection } }, invocation));
            if (!list.ok) throw new Error(`Finding read failed: ${list.code}`);
            expect(list.findings.map(({ reason }) => reason)).toEqual(reasons);
            if (group === 'statements') {
                expect(list.findings.map(({ summary }) => summary.totalTimeMs)).toEqual([2000, 25_000_000]);
            }
        } finally { await kit.dispose(); await native.dispose(); }
    });
});
