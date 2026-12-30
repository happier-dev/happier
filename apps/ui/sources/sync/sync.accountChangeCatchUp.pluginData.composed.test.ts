// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, type SyncAccountChangeCatchUpHarness, type SyncAccountChangeWakeSchedulingHarness, accountChangeWake, changesResponse, domainHttp, jsonResponse, prepareAccountChangeWakeSchedulingHarness, profileResponseGate, restoreTestAccount, sockets, syncRuntime, AVAILABILITY_PLUGIN_ID, availabilityMaterializationsResponse, availabilityIntentDiscoveryResponse, availabilityIntentValue, currentAccountStoredContentCompatibilityFeaturesResponse } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { type NormalizedPluginCollectionUiQueryDescriptorV1, type PluginCollectionUiQueryRequestV1 } from '@happier-dev/protocol/plugins/data/collectionUiQueryWireV1';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema, normalizePluginReleaseFactsV1 } from '@happier-dev/protocol/plugins/availability';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

const DATA_PLUGIN_ID = 'example.tasks';

const SETTINGS_PLUGIN_ID = 'example.settings';

const descriptor: NormalizedPluginCollectionUiQueryDescriptorV1 = {
    collection: { pluginId: DATA_PLUGIN_ID, collectionId: 'tasks' },
    id: 'open',
    indexId: 'by-status',
    parameters: {
        status: { kind: 'string', maxUtf8Bytes: 16, enum: ['open'] },
    },
    prefix: [{ kind: 'parameter', parameterId: 'status' }],
    order: 'asc',
    pageSize: 50,
    projectedFields: [
        { field: 'status', kind: 'string' },
        { field: 'title', kind: 'string' },
    ],
};

const queryRequest: PluginCollectionUiQueryRequestV1 = {
    pluginId: DATA_PLUGIN_ID,
    collectionId: 'tasks',
    readerContext: {
        pluginId: DATA_PLUGIN_ID,
        collectionId: 'tasks',
        schemaVersion: 1,
        contractDigest: 'a'.repeat(43),
    },
    uiQueryId: 'open',
    parameters: { status: 'open' },
};

function collectionResponse(title: string, changeCursor: number): Response {
    return jsonResponse({
        rows: [{
            context: {
                collection: { pluginId: DATA_PLUGIN_ID, collectionId: 'tasks' },
                rowId: 'task-1',
                revision: changeCursor,
            },
            fields: { status: 'open', title },
        }],
        changeCursor,
    });
}

describe('sync AccountChange catch-up projection · Plugin data and Availability', () => {
    it('keeps acquired Collection reads quiet through initial connect and catches one missed change', async () => {
        await restoreTestAccount();
        const { watchActivePluginCollectionUiQuery, queryActivePluginCollectionUiQuery } = await import('@/sync/api/plugins/data/queryPluginCollectionUiQuery');
        const { buildPluginDomainAccountChangeEntityId } = await import('@happier-dev/protocol/changes');
        let readCursor = 42;
        let reads = 0;
        const readStarted = createDeferred<void>();
        const readRelease = createDeferred<void>();
        domainHttp.mockImplementation(async ({ url, init }) => {
            const path = new URL(url).pathname;
            if (path === '/v1/plugins/data/ui-query') {
                reads++;
                const snapshotCursor = readCursor;
                readStarted.resolve();
                await readRelease.promise;
                return collectionResponse('current', snapshotCursor);
            }
            return createEmptyAccountBootstrapHttpResponse(path, init) ?? jsonResponse({});
        });
        const hint = { pluginDomain: 'dataCollection' as const, pluginId: DATA_PLUGIN_ID, collectionId: 'tasks',
            contractDigest: 'a'.repeat(43), revision: 1, full: true as const };
        const change = (cursor: number) => ({ cursor, kind: 'pluginDomain' as const,
            entityId: buildPluginDomainAccountChangeEntityId(hint), changedAt: cursor, hint });
        let page = [change(40)];
        changesResponse.mockImplementation(async ({ url }) => {
            const after = Number(new URL(url).searchParams.get('after'));
            return { changes: page.filter(entry => entry.cursor > after), nextCursor: Math.max(after, ...page.map(entry => entry.cursor)) };
        });
        const pending: Promise<unknown>[] = [];
        const invalidated = vi.fn(() => { pending.push(queryActivePluginCollectionUiQuery({ descriptor, request: queryRequest })); });
        const watch = watchActivePluginCollectionUiQuery({ descriptor, request: queryRequest, onInvalidated: invalidated });
        const initialRead = queryActivePluginCollectionUiQuery({ descriptor, request: queryRequest });
        try {
            await readStarted.promise;
            expect(reads).toBe(1);
            const socket = sockets.findLast(candidate => candidate.listeners('connect').length > 0);
            if (!socket) throw new Error('Expected Account socket');
            socket.connected = true;
            for (const listener of socket.listeners('connect')) listener();
            const runtime = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness;
            await runtime.resumeInFlight;
            await syncRuntime!.resumeSync('manual');
            expect(changesResponse).toHaveBeenCalled();
            expect(invalidated).not.toHaveBeenCalled();
            expect(reads).toBe(1);
            readRelease.resolve();
            await initialRead;
            expect(invalidated).not.toHaveBeenCalled();
            socket.connected = false;
            for (const listener of socket.listeners('disconnect')) listener('transport close');
            readCursor = 43;
            page = [change(43)];
            socket.connected = true;
            for (const listener of socket.listeners('connect')) listener();
            await runtime.resumeInFlight;
            await Promise.all(pending.splice(0));
            expect(invalidated).toHaveBeenCalledTimes(1);
            expect(reads).toBe(2);
            await syncRuntime!.resumeSync('manual');
            expect(invalidated).toHaveBeenCalledTimes(1);
            expect(reads).toBe(2);
        } finally { readRelease.resolve(); watch.dispose(); await Promise.allSettled([initialRead, ...pending]); }
    });

    it.each(['ready', 'failed', 'disposed'] as const)('retains a genuine Collection change during first-read acquisition (%s)', async outcome => {
        await restoreTestAccount();
        const { watchActivePluginCollectionUiQuery, queryActivePluginCollectionUiQuery } = await import('@/sync/api/plugins/data/queryPluginCollectionUiQuery');
        const { buildPluginDomainAccountChangeEntityId } = await import('@happier-dev/protocol/changes');
        const started = createDeferred<void>();
        const release = createDeferred<void>();
        domainHttp.mockImplementation(async ({ url, init }) => {
            const path = new URL(url).pathname;
            if (path === '/v1/plugins/data/ui-query') {
                started.resolve(); await release.promise;
                return outcome === 'failed' ? jsonResponse({ error: 'collection_unavailable' }) : collectionResponse('current', 42);
            }
            return createEmptyAccountBootstrapHttpResponse(path, init) ?? jsonResponse({});
        });
        const invalidated = vi.fn();
        const watch = watchActivePluginCollectionUiQuery({ descriptor, request: queryRequest, onInvalidated: invalidated });
        const read = queryActivePluginCollectionUiQuery({ descriptor, request: queryRequest });
        const settled = read.catch(() => undefined);
        try {
            await started.promise;
            const hint = { pluginDomain: 'dataCollection' as const, pluginId: DATA_PLUGIN_ID, collectionId: 'tasks',
                contractDigest: 'a'.repeat(43), revision: 1, full: true as const };
            changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 43, kind: 'pluginDomain',
                entityId: buildPluginDomainAccountChangeEntityId(hint), changedAt: 43, hint }], nextCursor: 43 });
            await syncRuntime!.resumeSync('manual');
            expect(invalidated).not.toHaveBeenCalled();
            if (outcome === 'disposed') watch.dispose();
            release.resolve(); await settled;
            expect(invalidated).toHaveBeenCalledTimes(outcome === 'disposed' ? 0 : 1);
        } finally { release.resolve(); watch.dispose(); await settled; }
    });

    it('does not assign another query acquisition basis to an unread Collection observer', async () => {
        await restoreTestAccount();
        const { watchActivePluginCollectionUiQuery, queryActivePluginCollectionUiQuery } = await import('@/sync/api/plugins/data/queryPluginCollectionUiQuery');
        const { buildPluginDomainAccountChangeEntityId } = await import('@happier-dev/protocol/changes');
        domainHttp.mockImplementation(async ({ url, init }) => new URL(url).pathname === '/v1/plugins/data/ui-query'
            ? collectionResponse('current', 42) : createEmptyAccountBootstrapHttpResponse(new URL(url).pathname, init) ?? jsonResponse({}));
        const invalidated = vi.fn();
        const watch = watchActivePluginCollectionUiQuery({ descriptor: { ...descriptor, id: 'other' },
            request: { ...queryRequest, uiQueryId: 'other' }, onInvalidated: invalidated });
        try {
            await queryActivePluginCollectionUiQuery({ descriptor, request: queryRequest });
            const hint = { pluginDomain: 'dataCollection' as const, pluginId: DATA_PLUGIN_ID, collectionId: 'tasks',
                contractDigest: 'a'.repeat(43), revision: 1, full: true as const };
            changesResponse.mockResolvedValueOnce({ changes: [{ cursor: 40, kind: 'pluginDomain',
                entityId: buildPluginDomainAccountChangeEntityId(hint), changedAt: 40, hint }], nextCursor: 40 });
            await syncRuntime!.resumeSync('manual');
            expect(invalidated).toHaveBeenCalledTimes(1);
        } finally { watch.dispose(); }
    });

    it('repairs pre-snapshot collection observations without invalidating fresh observations acquired during repair', async () => {
        let forceRepair = false;
        domainHttp.mockImplementation(async ({ url, init }) =>
            createEmptyAccountBootstrapHttpResponse(new URL(url).pathname, init) ?? jsonResponse({}));
        await restoreTestAccount({ physicalRequest(url) {
            if (!forceRepair || new URL(url).pathname !== '/v2/changes') return undefined;
            forceRepair = false;
            return Promise.resolve(new Response(JSON.stringify({ error: 'cursor_gone', currentCursor: 0 }), { status: 410 }));
        } });
        const { watchActivePluginCollectionUiQuery, publishActivePluginCollectionUiQueryChanges } = await import('@/sync/api/plugins/data/queryPluginCollectionUiQuery');
        const { buildPluginDomainAccountChangeEntityId } = await import('@happier-dev/protocol/changes');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { watchActiveScopedPluginSettingsChanges, publishActiveScopedPluginSettingsChanges } = await import('@/sync/domains/plugins/settings/scopedPluginSettingsChangeWatch');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the restored Account lifetime');
        const incumbent = vi.fn();
        const fresh = vi.fn();
        const incumbentSettings = vi.fn();
        const freshSettings = vi.fn();
        const oldWatch = watchActivePluginCollectionUiQuery({ descriptor, request: queryRequest, onInvalidated: incumbent });
        const settingsInput = { pluginId: SETTINGS_PLUGIN_ID, lifetime,
            target: { kind: 'account' as const, serverIdentityId: lifetime.scope.serverId } };
        const oldSettingsWatch = watchActiveScopedPluginSettingsChanges({ ...settingsInput, onInvalidated: incumbentSettings });
        const snapshotStarted = createDeferred<void>();
        const snapshotRelease = createDeferred<void>();
        profileResponseGate.mockImplementation(async () => { snapshotStarted.resolve(); await snapshotRelease.promise; });
        forceRepair = true;
        const repair = syncRuntime!.resumeSync('manual');
        let newWatch: ReturnType<typeof watchActivePluginCollectionUiQuery> = null;
        let newSettingsWatch: ReturnType<typeof watchActiveScopedPluginSettingsChanges> | undefined;
        try {
            await snapshotStarted.promise;
            // The base cursor precedes this watch and its first read. Replay
            // above that cursor covers changes; completing the old snapshot
            // is not a change to this newly acquired observation.
            newWatch = watchActivePluginCollectionUiQuery({ descriptor, request: queryRequest, onInvalidated: fresh });
            newSettingsWatch = watchActiveScopedPluginSettingsChanges({ ...settingsInput, onInvalidated: freshSettings });
            snapshotRelease.resolve();
            await repair;
            expect(incumbent).toHaveBeenCalledTimes(1);
            expect(fresh).not.toHaveBeenCalled();
            expect(incumbentSettings).toHaveBeenCalledTimes(1);
            expect(freshSettings).not.toHaveBeenCalled();
            const change = { cursor: 1, kind: 'pluginDomain' as const,
                entityId: `pluginDomain/${DATA_PLUGIN_ID}/data-collection/tasks`, changedAt: 1,
                hint: { pluginDomain: 'dataCollection' as const, pluginId: DATA_PLUGIN_ID, collectionId: 'tasks',
                    contractDigest: 'a'.repeat(43), revision: 1, full: true as const } };
            const foreignHint = { ...change.hint, collectionId: 'other' };
            publishActivePluginCollectionUiQueryChanges([{ ...change,
                entityId: buildPluginDomainAccountChangeEntityId(foreignHint), hint: foreignHint }]);
            expect(fresh).not.toHaveBeenCalled();
            publishActivePluginCollectionUiQueryChanges([change]);
            expect(incumbent).toHaveBeenCalledTimes(2);
            expect(fresh).toHaveBeenCalledTimes(1);
            const settingsHint = { pluginDomain: 'settings' as const, pluginId: SETTINGS_PLUGIN_ID, scope: 'account' as const, revision: 1 };
            publishActiveScopedPluginSettingsChanges([{ cursor: 2, kind: 'pluginDomain',
                entityId: buildPluginDomainAccountChangeEntityId(settingsHint), changedAt: 2, hint: settingsHint }]);
            expect(incumbentSettings).toHaveBeenCalledTimes(2);
            expect(freshSettings).toHaveBeenCalledTimes(1);
        } finally {
            snapshotRelease.resolve();
            await repair;
            oldWatch?.dispose();
            newWatch?.dispose();
            oldSettingsWatch.dispose();
            newSettingsWatch?.dispose();
        }
    });

    it('projects one V3 AccountChange catch-up page through the existing Data, Settings, and Availability owners', async () => {
        const availabilityRefresh = createDeferred<void>();
        let dataReadCount = 0;
        let holdAvailability = false;
        domainHttp.mockImplementation(async ({ url }: { url: string }) => {
            const path = new URL(url).pathname;
            if (path === '/v1/features') {
                return currentAccountStoredContentCompatibilityFeaturesResponse();
            }
            if (path === '/v1/account/saved-secrets/resources/materials') {
                return jsonResponse({ resources: [] });
            }
            if (path === '/v2/sessions/metadata-upgrades') {
                // This Account's empty Session inventory has no metadata tuples to upgrade.
                return jsonResponse({ sessionIds: [] });
            }
            if (path === '/v1/plugins/data/ui-query') {
                dataReadCount += 1;
                return collectionResponse(
                    dataReadCount === 1 ? 'before AccountChange' : 'after AccountChange',
                    dataReadCount,
                );
            }
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
                if (!holdAvailability) return jsonResponse({ availabilityCursor: 0, inventoryComplete: true, snapshots: [] });
                await availabilityRefresh.promise;
                return availabilityMaterializationsResponse();
            }
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
                if (!holdAvailability) return jsonResponse({ availabilityCursor: 0, pluginIds: [], intentReads: [], failedPluginIds: [] });
                // A named Availability change reads only that plugin's intent (an exact named read).
                return availabilityIntentDiscoveryResponse();
            }
            return jsonResponse({});
        });
        changesResponse.mockResolvedValue({
            status: 'ok',
            changes: [
                {
                    cursor: 5,
                    kind: 'account',
                    entityId: 'self',
                    changedAt: 5,
                    hint: null,
                },
                {
                    cursor: 6,
                    kind: 'pluginDomain',
                    entityId: `pluginDomain/${SETTINGS_PLUGIN_ID}/settings`,
                    changedAt: 6,
                    hint: {
                        pluginDomain: 'settings',
                        pluginId: SETTINGS_PLUGIN_ID,
                        scope: 'account',
                        revision: 1,
                    },
                },
                {
                    cursor: 8,
                    kind: 'pluginDomain',
                    entityId: `pluginDomain/${DATA_PLUGIN_ID}/data-collection/tasks`,
                    changedAt: 8,
                    hint: {
                        pluginDomain: 'dataCollection',
                        pluginId: DATA_PLUGIN_ID,
                        collectionId: 'tasks',
                        contractDigest: 'a'.repeat(43),
                        revision: 1,
                        full: true,
                    },
                },
                {
                    cursor: 9,
                    kind: 'pluginDomain',
                    entityId: `pluginDomain/${AVAILABILITY_PLUGIN_ID}/availability`,
                    changedAt: 9,
                    hint: {
                        pluginDomain: 'availability',
                        pluginId: AVAILABILITY_PLUGIN_ID,
                    },
                },
            ],
            nextCursor: '9',
        });

        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { storage } = await import('./domains/state/storage');
        const { loadChangesCursor } = await import('./domains/state/persistence');
        const { recordAccountStoredContentServerRequirements } = await import(
            './http/accountStoredContentCompatibility'
        );
        const { captureActiveServerAccountScopeLifetime } = await import(
            '@/sync/domains/scope/activeServerAccountScope'
        );
        const {
            createActivePluginCollectionUiQueryPager,
        } = await import('./api/plugins/data/queryPluginCollectionUiQuery');
        const {
            watchActiveScopedPluginSettingsChanges,
        } = await import('./domains/plugins/settings/scopedPluginSettingsChangeWatch');
        const {
            subscribeAccountEncryptionModeCacheInvalidation,
        } = await import('./api/account/apiAccountEncryptionMode');
        await restoreTestAccount({ mountAuth: true });
        const { sync } = await import('./sync');
        await sync.ensurePluginAccountAvailability();
        const callsAfterAvailabilityCensus = domainHttp.mock.calls.length;
        holdAvailability = true;
        const syncHarness = sync as unknown as SyncAccountChangeCatchUpHarness;
        const serverId = String(getActiveServerSnapshot().serverId ?? '').trim();
        const cursorScope = syncHarness.getChangesCursorScope();
        expect(cursorScope).not.toBeNull();

        const {
            replacePluginAccountAvailabilityProjection,
            useActivePluginAccountAvailabilityReader,
        } = await import('./domains/plugins/availability/projection');
        const unaffectedPluginId = 'example.unaffected';
        replacePluginAccountAvailabilityProjection({
            scope: { serverId, accountId: ACCOUNT_ID },
            snapshot: {
                availabilityCursor: 8,
                intentReads: await Promise.all([AVAILABILITY_PLUGIN_ID, unaffectedPluginId].map(async (pluginId) => ({
                    pluginId,
                    response: PluginAvailabilityIntentReadActionOutputV1Schema.parse({
                        ...availabilityIntentValue(pluginId),
                        availabilityCursor: 8,
                    }),
                }))),
                materializations: [],
                snapshots: [],
            },
        });
        const availabilityHook = await renderHook(useActivePluginAccountAvailabilityReader);
        const availabilityReader = availabilityHook.getCurrent();
        expect(availabilityReader?.readMaterializations()).toMatchObject({
            kind: 'available',
            intentReads: [{ pluginId: AVAILABILITY_PLUGIN_ID }, { pluginId: unaffectedPluginId }],
        });

        const pager = createActivePluginCollectionUiQueryPager({ descriptor, request: queryRequest });
        await pager.refresh();
        expect(pager.getSnapshot()).toMatchObject({
            status: 'ready',
            rows: [{ fields: { title: 'before AccountChange' } }],
        });

        const lifetime = captureActiveServerAccountScopeLifetime();
        expect(lifetime?.isCurrent()).toBe(true);
        const onSettingsInvalidated = vi.fn();
        const onAccountEncryptionModeInvalidated = vi.fn();
        const accountEncryptionModeInvalidation = subscribeAccountEncryptionModeCacheInvalidation(
            onAccountEncryptionModeInvalidated,
        );
        const settingsWatch = watchActiveScopedPluginSettingsChanges({
            pluginId: SETTINGS_PLUGIN_ID,
            target: { kind: 'account', serverIdentityId: 'server-identity-a' },
            lifetime: lifetime!,
            onInvalidated: onSettingsInvalidated,
        });
        const pagerRefreshed = new Promise<void>((resolve) => {
            const subscription = pager.subscribe(() => {
                if (pager.getSnapshot().status !== 'ready') return;
                if (pager.getSnapshot().rows[0]?.fields.title !== 'after AccountChange') return;
                subscription();
                resolve();
            });
        });

        try {
            await act(async () => {
                await expect(syncHarness.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })).resolves.toMatchObject({
                    status: 'ok',
                });
            });
            // A freshness hint has no replacement fact: retain confirmed reads
            // while the named plugin's authoritative refresh is held.
            expect(availabilityReader?.readMaterializations()).toMatchObject({
                kind: 'available',
                availabilityCursor: 8,
                intentReads: [{ pluginId: AVAILABILITY_PLUGIN_ID }, { pluginId: unaffectedPluginId }],
            });
        } finally {
            availabilityRefresh.resolve();
        }
        await act(async () => {
            await pagerRefreshed;
            await waitForHomeGovernance(() => {
                expect(availabilityReader?.readMaterializations()).toMatchObject({
                    kind: 'available',
                    availabilityCursor: 9,
                });
            });
        });
        // A named X refresh replaces X, not the unaffected Y read.
        expect(availabilityReader?.readMaterializations()).toMatchObject({
            intentReads: [
                { pluginId: AVAILABILITY_PLUGIN_ID, response: { availabilityCursor: 9 } },
                { pluginId: unaffectedPluginId, response: { availabilityCursor: 8 } },
            ],
        });
        await availabilityHook.unmount();

        expect(syncHarness.changesCursor).toBe('9');
        expect(loadChangesCursor(cursorScope)).toBe('9');
        expect(onSettingsInvalidated).toHaveBeenCalledOnce();
        expect(onAccountEncryptionModeInvalidated).toHaveBeenCalledOnce();
        expect(dataReadCount).toBe(2);
        expect(pager.getSnapshot()).toMatchObject({
            status: 'ready',
            rows: [{ fields: { title: 'after AccountChange' } }],
        });
        // The named change is read row-level: X's materializations and exact intent only, no census.
        const intentReadBodies = domainHttp.mock.calls.slice(callsAfterAvailabilityCensus).flatMap(([params]) => new URL(params.url).pathname
            === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'] ? [JSON.parse(String(params.init?.body))] : []);
        expect(domainHttp.mock.calls.map(([params]) => new URL(params.url).pathname)).toContain(
            PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']);
        expect(intentReadBodies).toEqual([{ pluginIds: [AVAILABILITY_PLUGIN_ID], omitDeclarations: true }]);

        accountEncryptionModeInvalidation();
        settingsWatch.dispose();
        pager.dispose();
        syncHarness.disconnectServer();
    });

    it.each(['disable', 'release'] as const)('refreshes an open external plugin after an Account intent change supersedes an in-flight Availability read (%s)', async (change) => {
        const harness = await prepareAccountChangeWakeSchedulingHarness();
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const { ensureBundledPluginUiDeclarationsLoaded, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } = await import('./domains/plugins/availability/projection');
        await ensureBundledPluginUiDeclarationsLoaded();
        const scope = getActiveServerAccountScope()!;
        const slot = { pluginId: AVAILABILITY_PLUGIN_ID, contributionId: 'page', tier: 'hostedWeb' as const, platform: 'web' as const };
        const intentResponse = (version: string, enabled: boolean, cursor: number) => PluginAvailabilityIntentReadActionOutputV1Schema.parse({
            ...availabilityIntentValue(AVAILABILITY_PLUGIN_ID), availabilityCursor: cursor,
            intent: { ...availabilityIntentValue(AVAILABILITY_PLUGIN_ID).intent, desiredVersion: version, enabled, revision: String(cursor) },
            release: normalizePluginReleaseFactsV1({
                ref: { pluginId: AVAILABILITY_PLUGIN_ID, version }, archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                normalizedManifest: { schemaVersion: 2, id: AVAILABILITY_PLUGIN_ID, version, displayName: 'External plugin',
                    runtime: { apiVersion: 1 }, contributes: {} },
                collectionContracts: [], uiSlots: [{ contributionId: slot.contributionId, tier: slot.tier, platform: slot.platform,
                    artifactId: 'page', artifactDigest: `sha256:${(cursor === 0 ? 'a' : 'b').repeat(64)}`, hostUiApiRange: '^1.0.0' }],
                packageAssetArchive: { archiveDigestSha256: `sha256:${'c'.repeat(64)}`, resources: [] },
            }),
        });
        const successor = intentResponse(change === 'release' ? '2.0.0' : '1.2.3', change !== 'disable', 2);
        replacePluginAccountAvailabilityProjection({ scope, snapshot: {
            availabilityCursor: 0, materializations: [], snapshots: [],
            intentReads: [{ pluginId: AVAILABILITY_PLUGIN_ID, response: intentResponse('1.2.3', true, 0) }],
        } });
        const reader = readPluginAccountAvailability(scope);
        expect(reader.readCurrentArtifact(slot)).toMatchObject({ kind: 'available', artifact: { releaseVersion: '1.2.3' } });
        const firstReadStarted = createDeferred<void>();
        const releaseFirstRead = createDeferred<void>();
        let readCount = 0;
        domainHttp.mockImplementation(async ({ url }) => {
            const path = new URL(url).pathname;
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
                readCount += 1;
                if (readCount === 1) {
                    firstReadStarted.resolve();
                    await releaseFirstRead.promise;
                }
                return jsonResponse({ availabilityCursor: 2, snapshots: [] });
            }
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
                return jsonResponse({ availabilityCursor: 2, pluginIds: [AVAILABILITY_PLUGIN_ID], failedPluginIds: [],
                    intentReads: [{ pluginId: AVAILABILITY_PLUGIN_ID, response: successor }],
                });
            }
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read']) {
                return jsonResponse(successor);
            }
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.set']) {
                return jsonResponse({ intent: successor.intent });
            }
            return jsonResponse({});
        });
        const changePage = (cursor: number) => ({ changes: [{ cursor, kind: 'pluginDomain',
            entityId: `pluginDomain/${AVAILABILITY_PLUGIN_ID}/availability`, changedAt: cursor,
            hint: { pluginDomain: 'availability', pluginId: AVAILABILITY_PLUGIN_ID } }], nextCursor: String(cursor) });
        changesResponse.mockResolvedValueOnce(changePage(1)).mockResolvedValueOnce(changePage(2));
        const { useActivePluginAccountAvailabilityReader } = await import('./domains/plugins/availability/projection');
        const mounted = await renderHook(() => useActivePluginAccountAvailabilityReader(AVAILABILITY_PLUGIN_ID));
        try {
            await harness.handleUpdate(accountChangeWake('availability-first'));
            await firstReadStarted.promise;
            await waitForHomeGovernance(() => expect(harness.resumeInFlight).toBeNull());
            if (change === 'release') {
                const { setActivePluginAccountAvailabilityIntent } = await import('./api/plugins/availability/setActivePluginAccountAvailabilityIntent');
                const { revision: _revision, ...intent } = successor.intent!;
                await expect(setActivePluginAccountAvailabilityIntent({ ...intent, expectedRevision: '0' }))
                    .resolves.toMatchObject({ kind: 'updated', intent: { desiredVersion: '2.0.0' } });
            }
            await harness.handleUpdate(accountChangeWake('availability-disabled'));
            await waitForHomeGovernance(() => expect(harness.changesCursor).toBe('2'));
            releaseFirstRead.resolve();
            const queue = harness as typeof harness & { pluginAvailabilitySync: { awaitQueue(): Promise<unknown> } };
            await queue.pluginAvailabilitySync.awaitQueue();
            expect(reader.readMaterializations()).toMatchObject({ kind: 'available', availabilityCursor: 2,
                intentReads: [{ pluginId: AVAILABILITY_PLUGIN_ID, response: { intent: successor.intent } }],
            });
            expect(reader.readCurrentArtifact(slot)).toMatchObject(change === 'disable'
                ? { kind: 'unavailable', code: 'artifact_not_current' }
                : { kind: 'available', artifact: { releaseVersion: '2.0.0', digest: `sha256:${'b'.repeat(64)}` } });
        } finally {
            releaseFirstRead.resolve();
            await mounted.unmount();
            harness.disconnectServer();
        }
    });
});
