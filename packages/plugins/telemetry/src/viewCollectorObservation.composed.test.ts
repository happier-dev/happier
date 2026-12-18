import { expect, it, vi } from 'vitest';
import { encodeAnalyticsViewArtifact, type AnalyticsViewDefinitionInputV1 } from '@happier-dev/database-protocol/v1';
import type { JsonValue, PluginContributionRef, PluginServices } from '@happier-dev/plugin-sdk';
import { type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';

import { localCaptureBackground } from './background.js';
import { DATABASE_CAPTURE_PLUGIN } from './manifest.js';
import { createCaptureSqliteFixture } from './testing/sqlite.js';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_DETAIL_RESOURCE_ID, ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEW_OPEN_ACTION_ID } from '../../analytics-views/src/actionIds.js';
import { plugin } from '../../analytics-views/src/manifest.js';

const artifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
const serverId = 'home';
const environmentId = 'shop';
const machineId = 'collector-machine';
const otherMachineId = 'board-machine';
const requesterAccountId = 'agent-requester';
const custodianAccountId = 'collector-custodian';
const bucketMs = 60_000;
const address = { serverId, environmentId };
const period = { since: 0, until: bucketMs };

const queries = [
    { operation: 'trend', input: { ...address, ...period, bucketMs } },
    { operation: 'breakdown', input: { ...address, ...period, dimension: { kind: 'device' }, limit: 6 } },
] as const satisfies readonly Extract<AnalyticsViewDefinitionInputV1['source'], { kind: 'product-analytics' }>['query'][];

async function collectorViewFixture(query: (typeof queries)[number]) {
    const sqlite = createCaptureSqliteFixture();
    const definition = { title: 'Visits',
        source: { kind: 'product-analytics', query, collectorMachineId: machineId },
        presentation: { kind: 'chart', measure: 'events' },
    } satisfies AnalyticsViewDefinitionInputV1;
    const artifact = { ...encodeAnalyticsViewArtifact(definition), artifactId, ownerAccountId: custodianAccountId,
        revision: { headerVersion: 1, bodyVersion: 1 }, access: 'view', publicAudience: 'none',
        seq: 1, createdAt: 1, updatedAt: 1 };
    const storage = { daemon: { async database(name: string) {
        expect(name).toBe('analytics');
        return sqlite.db;
    } } };
    const capture = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN });
    const view = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    function resource(id: string) {
        const registered = view.registration('resources', id);
        if (!registered) throw new Error('The saved-view Resource is unavailable');
        return registered;
    }
    const artifactAccess = vi.fn();
    const nativeRead = vi.fn();
    const lifetime = new AbortController();
    const partition = 'environment:shop';
    const store = localCaptureBackground.analyticsStore({ signal: lifetime.signal, services: { storage } });

    // These are the transport boundaries between the signed View, the Artifact service and the named Machine.
    function bindRequester(accountId: string, hostMachineId: string, target: 'daemon' | 'account') {
        const requester = { requesterAccount: { accountId }, agentCaller: true, sessionId: 'reader-session' };
        const chosenMachine = { machineId, installationId: 'collector-installation' };
        const deploymentDatabases = { async admitTelemetryRead(input: typeof address) {
            if (accountId !== requesterAccountId || input.serverId !== serverId || input.environmentId !== environmentId) {
                throw new PluginError({ code: 'source_access_denied' });
            }
            return { environment: { ...input, revision: 1 }, collectorMachineId: machineId, capabilities: { events: true } };
        } } as PluginServices['deploymentDatabases'];
        const unavailable = () => { throw new Error('Unexpected Action service boundary'); };
        const nativeInvocation = (signal?: AbortSignal) => ({
            ...requester, chosenMachine, signal, services: { storage: storage as PluginServices['storage'], deploymentDatabases },
        });
        function localId(action: string | PluginContributionRef) {
            if (typeof action === 'string') return unavailable();
            expect(action.pluginId).toBe(DATABASE_CAPTURE_PLUGIN.manifest.id);
            return action.localId;
        }
        const execute = async (action: string | PluginContributionRef, input: JsonValue,
            options?: { signal?: AbortSignal; machineId?: string }) => {
            if (action === 'artifact.get') {
                artifactAccess(input);
                expect(input).toEqual({ artifactId });
                return { artifact };
            }
            // The daemon executor refuses exact Machine routing. This boundary serves the already selected Collector.
            if (target === 'daemon' && (options?.machineId !== undefined || hostMachineId !== machineId)) {
                throw new PluginError({ code: 'plugin_action_execution_placement_unavailable' });
            }
            if (target === 'account') expect(options?.machineId).toBe(machineId);
            nativeRead();
            return capture.invokeAction(localId(action), input, nativeInvocation(options?.signal));
        };
        const observe: ActionsService['observe'] = async (action, input, invalidate, options) => {
            if (action === 'artifact.get') return { dispose() {} };
            // The daemon can observe an admitted local contributor. Explicit remote observation is an Account transport.
            if (target === 'daemon' && (options?.machineId !== undefined || hostMachineId !== machineId)) {
                throw new PluginError({ code: 'plugin_action_execution_placement_unavailable' });
            }
            if (target === 'account') expect(options?.machineId).toBe(machineId);
            return capture.observeAction(localId(action), input, invalidate, nativeInvocation(options?.signal));
        };
        return { ...requester, chosenMachine: { machineId: hostMachineId, installationId: 'view-installation' }, services: { actions: {
            execute: execute as ActionsService['execute'],
            observe,
            executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
            executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
        } } };
    }

    function bindResource(accountId: string, hostMachineId = machineId, resourceId = ANALYTICS_VIEW_DETAIL_RESOURCE_ID) {
        const invocation = {
            ...bindRequester(accountId, hostMachineId, 'daemon'),
            caller: {
                kind: 'plugin', pluginId: plugin.manifest.id, occurrenceId: 'saved-collector-chart',
                sourceCustody: { kind: 'managed', immutableGenerationId: 'view-generation', installSource: 'archive' },
                contribution: { id: resourceId, qualifiedId: `${plugin.manifest.id}/resources/${resourceId}` },
            },
        } as const;
        return createTestResourceInvocationContext({
            context: { kind: 'surface', mountInstanceKey: 'saved-collector-chart', launchInput: { artifactId } },
            async readAction(ref, input) {
                try {
                    return { ok: true, result: await view.invokeAction(ref.localId, input, invocation) };
                } catch (error) {
                    if (error instanceof PluginError) return { ok: false, errorCode: error.code, error: error.message };
                    throw error;
                }
            },
            observeAction: (ref, input, invalidate) => view.observeAction(ref.localId, input,
                Object.assign(() => invalidate(), { retire: invalidate }), invocation),
        });
    }

    async function dispose() {
        lifetime.abort();
        await view.dispose();
        await capture.dispose();
        await store.close();
        sqlite.close();
    }

    try {
        for (const migration of localCaptureBackground.analyticsDatabaseDefinition.migrations) await migration.up(sqlite.db);
        await store.ingest(partition, [{ id: 'existing', at: 1, name: 'visit', device: 'mobile' }]);
        return { sqlite, resource, bindResource, bindRequester, artifactAccess, nativeRead, store, partition, view, dispose };
    } catch (error) {
        await dispose();
        throw error;
    }
}

it.each(queries)('refreshes a mounted Collector $operation View only after commits in its admitted partition', async (query) => {
    const { sqlite, resource, bindResource, artifactAccess, nativeRead, store, partition, dispose } = await collectorViewFixture(query);
    const onChanged = vi.fn();
    const refusedRefresh = vi.fn();
    try {
        const detail = resource(ANALYTICS_VIEW_DETAIL_RESOURCE_ID);
        const demand = bindResource(requesterAccountId);
        const readDetail = async () => JSON.parse(String(await detail.read(demand)));
        const expectedChart = (events: number) => ({
            document: { root: { children: expect.arrayContaining([expect.objectContaining({
                kind: 'chart', data: { kind: 'value', value: { rows: [
                    { key: query.operation === 'trend' ? new Date(0).toISOString() : 'mobile', value: events, partial: false },
                ] } },
            })]) } },
        });
        const watching = await detail.observe(onChanged, demand);
        try {
            await expect(readDetail()).resolves.toMatchObject(expectedChart(1));
            const previousArtifactReads = artifactAccess.mock.calls.length;
            await store.ingest('environment:neighbor', [{ id: 'neighbor', at: 2, name: 'visit', device: 'mobile' }]);
            expect(onChanged).not.toHaveBeenCalled();
            const commit = sqlite.holdNextCommit();
            const writing = store.ingest(partition, [{ id: 'next', at: 2, name: 'visit', device: 'mobile' }]);
            await Promise.race([commit.entered, writing]);
            try {
                expect(onChanged).not.toHaveBeenCalled();
            } finally {
                commit.release();
                await writing;
            }
            expect(onChanged).toHaveBeenCalledTimes(1);
            expect(artifactAccess).toHaveBeenCalledTimes(previousArtifactReads);
            expect(nativeRead).toHaveBeenCalledTimes(1);
            await expect(readDetail()).resolves.toMatchObject(expectedChart(2));
            await expect(detail.observe(refusedRefresh, bindResource('other-account')))
                .rejects.toMatchObject({ code: 'source_access_denied' });
            expect(refusedRefresh).not.toHaveBeenCalled();
        } finally {
            await watching.dispose();
        }
        await store.ingest(partition, [{ id: 'after-close', at: 3, name: 'visit', device: 'mobile' }]);
        expect(onChanged).toHaveBeenCalledTimes(1);
        expect(refusedRefresh).not.toHaveBeenCalled();
    } finally {
        await dispose();
    }
});

it('renders a cold Board View from the Collector on its mounted Machine', async () => {
    const { resource, bindResource, dispose } = await collectorViewFixture(queries[0]);
    try {
        const board = resource(ANALYTICS_VIEW_DOCUMENT_ID);
        const demand = bindResource(requesterAccountId, machineId, ANALYTICS_VIEW_DOCUMENT_ID);
        const children = async () => JSON.parse(String(await board.read(demand))).root.children;
        await expect(children()).resolves.toEqual(expect.arrayContaining([
            { kind: 'text', text: 'Source: Product Analytics' },
            expect.objectContaining({ kind: 'action', action: ANALYTICS_VIEW_OPEN_ACTION_ID }),
            expect.objectContaining({ kind: 'chart', data: { kind: 'value', value: { rows: [
                { key: new Date(0).toISOString(), value: 1, partial: false },
            ] } } }),
        ]));
    } finally { await dispose(); }
});

it('reads the Collector on the Machine already admitted by the signed View Action', async () => {
    const { bindRequester, view, nativeRead, dispose } = await collectorViewFixture(queries[0]);
    try {
        const input = { artifactId, range: { from: 0, to: bucketMs } };
        const invocation = { ...bindRequester(requesterAccountId, machineId, 'daemon'), surface: 'cli' as const };
        await expect(view.invokeAction(ANALYTICS_VIEW_ACTION_IDS.read, input, invocation)).resolves.toMatchObject({
            chart: { rows: [{ key: new Date(0).toISOString(), value: 1, partial: false }] },
        });
        expect(nativeRead).toHaveBeenCalledTimes(1);

        const refused = { ...bindRequester('other-account', machineId, 'daemon'), surface: 'cli' as const };
        await expect(view.invokeAction(ANALYTICS_VIEW_ACTION_IDS.read, input, refused))
            .rejects.toMatchObject({ code: 'source_access_denied' });

        const accountRoute = { ...bindRequester(requesterAccountId, otherMachineId, 'account'), surface: 'cli' as const };
        await expect(view.invokeAction(ANALYTICS_VIEW_ACTION_IDS.read, input, accountRoute))
            .resolves.toMatchObject({ chart: { rows: [{ value: 1 }] } });
    } finally { await dispose(); }
});

it('shows why a mounted Board View on another Machine is unavailable without opening a remote watch', async () => {
    const { resource, bindResource, nativeRead, store, partition, dispose } = await collectorViewFixture(queries[0]);
    const invalidate = vi.fn();
    try {
        const board = resource(ANALYTICS_VIEW_DOCUMENT_ID);
        const demand = bindResource(requesterAccountId, otherMachineId, ANALYTICS_VIEW_DOCUMENT_ID);
        const subscription = await board.observe(invalidate, demand);
        try {
            const document = JSON.parse(String(await board.read(demand)));
            expect(document.root.children).toContainEqual(expect.objectContaining({
                kind: 'status', label: 'Unavailable', value: 'The Collector is on another Machine.',
            }));
            expect(document.root.children).not.toContainEqual(expect.objectContaining({ kind: 'chart' }));
            expect(nativeRead).not.toHaveBeenCalled();
            await store.ingest(partition, [{ id: 'elsewhere', at: 2, name: 'visit' }]);
            expect(invalidate).not.toHaveBeenCalled();
        } finally {
            await subscription.dispose();
        }
    } finally {
        await dispose();
    }
});

it('refreshes a revision-pinned Account series across Machines with the invoking Session’s authority', async () => {
    const { bindRequester, nativeRead, store, partition, view, dispose } = await collectorViewFixture(queries[0]);
    const input = { viewRef: { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } }, range: { from: 0, to: bucketMs } };
    const invocation = bindRequester(requesterAccountId, otherMachineId, 'account');
    const read = () => view.invokeAction(ANALYTICS_VIEW_ACTION_IDS.readSeries, input, invocation);
    const changed = Object.assign(vi.fn(), { retire: vi.fn() });
    try {
        const subscription = await view.observeAction(ANALYTICS_VIEW_ACTION_IDS.readSeries, input, changed, invocation);
        try {
            expect(nativeRead).not.toHaveBeenCalled();
            await expect(read()).resolves.toMatchObject({ periods: [{ period: input.range, value: 1 }] });
            await store.ingest('environment:neighbor', [{ id: 'neighbor', at: 2, name: 'visit' }]);
            expect(changed).not.toHaveBeenCalled();
            await store.ingest(partition, [{ id: 'second', at: 2, name: 'visit' }]);
            expect(changed).toHaveBeenCalledTimes(1);
            await expect(read()).resolves.toMatchObject({ periods: [{ period: input.range, value: 2 }] });
            const refused = bindRequester('other-account', otherMachineId, 'account');
            await expect(view.observeAction(ANALYTICS_VIEW_ACTION_IDS.readSeries, input, changed, refused))
                .rejects.toMatchObject({ code: 'source_access_denied' });
        } finally {
            await subscription.dispose();
        }
        await store.ingest(partition, [{ id: 'after-close', at: 3, name: 'visit' }]);
        expect(changed).toHaveBeenCalledTimes(1);
    } finally {
        await dispose();
    }
});
