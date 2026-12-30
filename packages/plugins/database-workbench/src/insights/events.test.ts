import { describe, expect, it, vi } from 'vitest';
import { PluginEventAutomationDeclarationV1Schema, readAutomationEventSubjectKindsV1 } from '@happier-dev/protocol/automations/automationEventDeclarationV1';
import { definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import { decideDatabaseAccessV1 } from '@happier-dev/databases';
import { createPluginTestkit, createTestResourceInvocationContext, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1, DATABASE_STATS_READ_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { createDatabaseActions } from '../actions.js';
import { savedQueryInputTypes, savedQueryOptionResources } from '../savedCatalogue.js';
import { createDatabaseRuntime, type DatabaseOperationAdmission } from '../runtime.js';
import { createDatabaseConnectionResourceRuntime } from '../resources.js';
import { plugin as nativePlugin } from '../manifest.js';
import { createDatabaseInsightProducers } from './findings.js';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SETUP_LOCAL_ID, DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
    databaseFindingEventSourceInstanceId } from './events.js';
import { DatabaseFindingEventSourceV1Schema } from './findingEventSource.js';
import { createNativeFindingFixture, target, invocation } from './nativeFixture.testkit.js';

// Measure validation at the registered Action while running the real schema.
vi.mock(import('./findingEventSource.js'), async importOriginal => {
    const original = await importOriginal();
    const schema = original.DatabaseFindingEventSourceV1Schema;
    return { ...original, DatabaseFindingEventSourceV1Schema: {
        ...schema, parse: vi.fn(schema.parse), safeParse: vi.fn(schema.safeParse),
    } };
});

async function fixture(native: Awaited<ReturnType<typeof createNativeFindingFixture>>, services: PluginTestServicesFixture, held: boolean) {
    const { resolve } = native;
    const unusedSecret = async (): Promise<never> => { throw new Error('The SQLite fixture already owns its selected path'); };
    const resourceContext = createTestResourceInvocationContext({ ...invocation, requesterAccount: { accountId: 'alice' },
        secrets: { readSavedSecret: unusedSecret },
        context: { kind: 'surface', mountInstanceKey: 'fixture', launchInput: { operation: 'describe', target } } });
    const producer = held ? await createDatabaseConnectionResourceRuntime({ resolve }).createProducer!(resourceContext) : undefined;
    const admit: DatabaseOperationAdmission = async ({ access }) => {
        const decision = decideDatabaseAccessV1({ operation: access, requester: 'person', agentAccess: 'none',
            person: { mayWrite: true, editingOff: false } });
        if (!decision.ok) throw new PluginError({ code: decision.refusal });
        return { access: { canRead: true, canWrite: true } };
    };
    const runtime = createDatabaseRuntime({ resolve, admit });
    const plugin = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, actions: createDatabaseActions({
        ...runtime, ...createDatabaseInsightProducers({ executeResolvedOperation: runtime.executeResolvedOperation, admit }),
    }) });
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { ...services,
        ...(producer ? { resources: { ...resourceContext.resources, async invokeDemand(input, options) {
            return producer.invoke!(input.input, { signal: options?.signal ?? resourceContext.signal });
        } } } : {}),
    } });
    return { ...kit, async dispose() { await kit.dispose(); await producer?.dispose(); } };
}


describe('native completed observation admission', () => {
    it('registers a usable Event source setup without acquiring a database', async () => {
        const kit = await createPluginTestkit({ manifest: nativePlugin.manifest, module: nativePlugin });
        try {
            const source = { v: 1, subject: projectAutomationDatabaseFindingSubjectV1('server', target),
                sourceScope: { serverId: 'server', machineId: 'machine' } } as const;
            vi.mocked(DatabaseFindingEventSourceV1Schema.parse).mockClear();
            vi.mocked(DatabaseFindingEventSourceV1Schema.safeParse).mockClear();
            expect(await kit.invokeAction(DATABASE_FINDING_SETUP_LOCAL_ID, source, invocation)).toMatchObject({
                sourceInstanceId: databaseFindingEventSourceInstanceId(source),
                sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION, sourceConfig: source,
            });
            expect(DatabaseFindingEventSourceV1Schema.safeParse).toHaveBeenCalledTimes(1);
            expect(DatabaseFindingEventSourceV1Schema.parse).not.toHaveBeenCalled();
            expect(nativePlugin.manifest.contributes.events).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: DATABASE_FINDING_EVENT_REF.localId, automation: expect.objectContaining({ eligible: true }) }),
            ]));
            const event = nativePlugin.manifest.contributes.events?.find(row => row.id === DATABASE_FINDING_EVENT_REF.localId);
            // Resource trigger authoring consumes this owner result, not the payload's subject field.
            expect(readAutomationEventSubjectKindsV1(PluginEventAutomationDeclarationV1Schema.parse(event?.automation))).toEqual(['database']);
        } finally { await kit.dispose(); }
    });

    it.each([false, true])('admits a completed native stats read through AE (held demand: %s) without database content', async held => {
        const admissions: unknown[] = [];
        const selections: string[][] = [];
        const managedTarget = { kind: 'managed_deployment', environment: { serverId: 'server', environmentId: 'environment',
            projectSourceId: 'source' }, targetLinkId: 'link', contribution: { pluginId: 'happier.deployment.neon', contributionId: 'database' },
            platformProjectId: 'provider-project', branchId: 'provider-branch', database: 'private_database_name' } as const;
        const selected = held ? target : managedTarget;
        const other = held ? { ...target, savedSecretId: 'other-database' } : { ...managedTarget, targetLinkId: 'other-link' };
        const source = { v: 1, subject: projectAutomationDatabaseFindingSubjectV1('server', selected),
            sourceScope: { serverId: 'server', machineId: 'machine' } } as const;
        const setup = await createPluginTestkit({ manifest: nativePlugin.manifest, module: nativePlugin });
        const definitions = await (async () => {
            try {
                const neighbor = { ...source, subject: projectAutomationDatabaseFindingSubjectV1('server', other) };
                const sources = [
                    ['exact', source, '22222222-2222-4222-8222-222222222222'],
                    ['other-exact', neighbor, '33333333-3333-4333-8333-333333333333'],
                    ['any', { v: 1, sourceScope: source.sourceScope }, '44444444-4444-4444-8444-444444444444'],
                ] as const;
                return await Promise.all(sources.map(async ([triggerId, setupInput, sourceSelectorId]) => {
                    const { sourceInstanceId, sourceContractVersion, sourceConfig } = await setup.invokeAction(
                        DATABASE_FINDING_SETUP_LOCAL_ID, setupInput, invocation,
                    ) as { sourceInstanceId: string; sourceContractVersion: number; sourceConfig: unknown };
                    expect(sourceConfig).toEqual(setupInput);
                    return {
                        sourceInstanceId, sourceContractVersion, sourceConfig,
                        automationId: '11111111-1111-4111-8111-111111111111', triggerId, triggerRevision: 1,
                        eventRef: DATABASE_FINDING_EVENT_REF, sourceSelectorId,
                        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: { pluginId: 'happier.database', machineId: 'machine', materializationId: 'fixture' } },
                        filter: null, maximumObservationAgeMs: null,
                    };
                }));
            } finally {
                await setup.dispose();
            }
        })();
        // Host Action transport is the system boundary; native SQL, projections and AE admission remain real.
        const actions = { async execute(actionId: string, input: unknown) {
            if (actionId === 'automation.event.sources.list') {
                const { source } = input as { source: { sourceInstanceId?: string; sourceInstanceIds?: string[] } };
                const selectedIds = source.sourceInstanceIds ?? (source.sourceInstanceId ? [source.sourceInstanceId] : []);
                selections.push(selectedIds);
                return { kind: 'page', revision: '1', nextCursor: null,
                    definitions: definitions.filter(definition => selectedIds.includes(definition.sourceInstanceId)) };
            }
            if (actionId === 'automation.event.admit') {
                admissions.push(input);
                const { definitions } = input as { definitions: unknown[] };
                return { results: definitions.map(() => ({ kind: 'admitted', checkpointSafe: true, runId: 'run-1' })) };
            }
            if (actionId === 'automation.event.source.status.report') return {};
            throw new Error(`Unexpected host Action ${actionId}`);
        } } as unknown as NonNullable<PluginTestServicesFixture['actions']>;
        const native = await createNativeFindingFixture();
        let armed = false;
        const unavailable = (): never => { throw new Error('The fixture has no Event broker'); };
        const events = {
            plugin: { emit: unavailable, subscribe: unavailable },
            host: { subscribe: unavailable },
            readCheckpointedSourceAutomation: () => armed,
        };
        const kit = await fixture(native, { actions, events }, held);
        const read = () => kit.invokeAction(databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1),
            { operation: 'stats.read', target: selected, ...(held ? { subscriptionId: 'fixture' } : {}),
                request: { kind: 'stats.read', group: 'tables', selection: { schema: 'main', page: { rows: 20 } } } }, invocation);
        try {
            await expect(read()).resolves.toMatchObject({ ok: true, observation: { status: 'available', group: 'tables' } });
            expect(selections, 'An unarmed read bypasses source-list Action admission').toEqual([]);
            expect(admissions).toEqual([]);

            armed = true;
            expect(await read())
                .toMatchObject({ ok: true, observation: { status: 'available', group: 'tables' } });
            const expectedSourceIds = definitions.filter(definition => definition.triggerId !== 'other-exact')
                .map(definition => definition.sourceInstanceId);
            expect(selections).toEqual([expect.arrayContaining(expectedSourceIds)]);
            expect(selections[0]).toHaveLength(2);
            expect(admissions).toHaveLength(1);
            expect(admissions[0]).toMatchObject({ definitions: [
                { triggerId: 'exact' }, { triggerId: 'any' },
            ] });
            expect(native.sqlReads()).toBe(2); // Emission consumes completed evidence; it performs no second SQL read.
            expect(JSON.stringify(admissions)).not.toContain('first');
            expect(JSON.stringify(admissions)).not.toContain('CREATE');
            expect(JSON.stringify(admissions)).not.toContain(managedTarget.database);
            expect(admissions[0]).toMatchObject({ subjectContexts: [{ role: 'operand', subject: source.subject }],
                payload: { subject: source.subject,
                    observation: { sourceScope: source.sourceScope, kind: 'tables', summary: { records: 2 } } } });
            const admission = admissions[0] as { payload: { subject: unknown }; subjectContexts: [{ subject: unknown }] };
            expect(new Set([admission.payload.subject, admission.subjectContexts[0].subject]).size).toBe(1);
            expect(await kit.invokeAction(databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1),
                { operation: 'stats.read', target: selected, ...(held ? { subscriptionId: 'fixture' } : {}),
                    request: { kind: 'stats.read', group: 'statements', selection: { page: { rows: 20 }, order: 'calls' } } }, invocation))
                .toMatchObject({ ok: true, observation: { status: 'unavailable' } });
            expect(selections).toHaveLength(1);
            expect(admissions).toHaveLength(1);
            expect(native.sqlReads()).toBe(2);

            expect(await kit.invokeAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1),
                { target: selected, ...(held ? { subscriptionId: 'fixture' } : {}),
                    request: { kind: 'stats.read', group: 'tables', selection: { schema: 'main', page: { rows: 20, offset: 2 } } } }, invocation))
                .toMatchObject({ ok: true, findings: [], observation: { kind: 'tables', summary: { records: 0 } } });
            expect(admissions, 'An available empty page supplies no Event evidence').toHaveLength(1);
            expect(selections).toHaveLength(1);
            expect(native.sqlReads()).toBe(3);
        } finally { await kit.dispose(); await native.dispose(); }
    });
});
