import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE,
    PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY,
    PLUGIN_AVAILABILITY_INCLUDE_INTENT_CENSUS_QUERY,
    PLUGIN_AVAILABILITY_OMIT_INTENT_DECLARATIONS_QUERY,
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityIntentReadActionOutputV1Schema,
    digestPluginMachineUiArtifactSetV1,
    encodePluginAccountAvailabilityMaterializationsReadV1,
    type PluginMachineMaterializationV1,
    type PluginMachineUiArtifactV1,
    type PluginReleaseFactsV1,
} from '@happier-dev/protocol/plugins/availability';
import { createPluginAccountAvailabilityReaderStore } from '@/sync/domains/plugins/availability/reader';
import {
    applyPluginAccountAvailabilityProjectionRefresh,
    clearPluginAccountAvailabilityProjection,
    readPluginAccountAvailability,
} from '@/sync/domains/plugins/availability/projection';
import { InvalidateSync } from '@/utils/sessions/sync';
import { refreshPluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/refreshProjection';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { ServerFetchAbortedForServerSwitchError, ServerFetchReadSupersededError } from '@/sync/http/client';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { createPluginEventAutomationSetupResultV1JsonSchema } from '@happier-dev/protocol/automations/event-setup-result';
import { readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { acquirePluginSelectedArtifactLease } from '@/sync/domains/plugins/availability/artifactLease';
import { createPluginReactNativeArtifactAvailabilityProducer } from '@/sync/domains/plugins/availability/reactNativeArtifactAvailability';
import { createPluginReactNativeBundleCache } from '@/components/plugins/reactNative/bundleCache';
import { log } from '@/log';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

import { createActivePluginAccountAvailabilityProjectionHydrator } from './pluginAvailabilityProjection';

const scope = { serverId: 'srv-manifest-compat', accountId: 'account-manifest-compat' } as const;
const pluginId = 'com.acme.manifest-compat';
const materializationsPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
const intentsPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];

function isMaterializationsRequest(path: string): boolean {
    return path.split('?', 1)[0] === materializationsPath;
}

function intentRead() {
    return PluginAvailabilityIntentReadActionOutputV1Schema.parse({
        availabilityCursor: 1,
        hostingCapability: { enabled: false },
        intent: { pluginId, desiredVersion: '1.0.0', enabled: true,
            offlineUiHosting: 'disabled', writableCollections: [], revision: '1' },
        release: {
            ref: { pluginId, version: '1.0.0' },
            archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
            normalizedManifest: {
                schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Stored plugin',
                engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
                contributes: { actions: [{ id: 'healthy', title: 'Healthy Action', scopes: ['global'],
                    surfaces: ['ui'], placementBindings: ['commandPalette'],
                    execution: { target: 'daemon' }, dangerLevel: 'safe' }] },
            },
            collectionContracts: [], uiSlots: [],
            packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] },
        },
        packageAssets: [], uiArtifacts: [],
    });
}

function jsonResponse(body: unknown): Response {
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function materializationsResponse<T extends Readonly<{
    availabilityCursor: number;
    inventoryComplete?: boolean;
    releases?: readonly PluginReleaseFactsV1[];
    snapshots: readonly Readonly<{ serverIdentityId: string; machineId: string; materializations: readonly PluginMachineMaterializationV1[] }>[];
}>>(response: T): Response {
    return jsonResponse(encodePluginAccountAvailabilityMaterializationsReadV1(response, {
        compactCensus: true,
        groupReportTime: true,
    }));
}

function countFullManifestParses() {
    // Every full manifest shape validates this required field, including the Home answer projection.
    return vi.spyOn(PluginManifestV2Schema.shape.version._zod, 'run');
}

function availabilityChange() {
    return { cursor: 2, kind: 'pluginDomain', entityId: `pluginDomain/${pluginId}/availability`,
        changedAt: 2, hint: { pluginDomain: 'availability', pluginId } };
}

afterEach(() => {
    clearPluginAccountAvailabilityProjection();
    vi.useRealTimers();
});

describe('stored manifest Account Availability read', () => {
    it('waits for Collection admission when the claim publication supersedes its explicit refresh', async () => {
        const activeScope = await activateStorageAccountScope(scope);
        const writer = { pluginId, collectionId: 'tasks', schemaVersion: 1, contractDigest: 'a'.repeat(43) };
        const firstNamedRead = createDeferred<void>();
        const releaseFirstNamedRead = createDeferred<void>();
        const replacementStarted = createDeferred<void>();
        const releaseReplacement = createDeferred<void>();
        let namedReads = 0;
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: captureActiveServerAccountScopeLifetime,
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority: async () => ({ request: async (path, init) => {
                if (isMaterializationsRequest(path)) return materializationsResponse({ availabilityCursor: 2, snapshots: [] });
                expect(path).toBe(intentsPath);
                const { pluginIds } = JSON.parse(String(init?.body)) as { pluginIds?: string[] };
                if (pluginIds?.includes(pluginId)) {
                    if (++namedReads === 1) {
                        firstNamedRead.resolve();
                        await releaseFirstNamedRead.promise;
                    } else {
                        replacementStarted.resolve();
                        await releaseReplacement.promise;
                    }
                    const response = { ...intentRead(), availabilityCursor: 2, release: null,
                        intent: { ...intentRead().intent!, desiredVersion: null, writableCollections: [writer] } };
                    return jsonResponse({ availabilityCursor: 2, pluginIds, failedPluginIds: [],
                        intentReads: [{ pluginId, response }] });
                }
                return jsonResponse({ availabilityCursor: 1, pluginIds: [], failedPluginIds: [], intentReads: [] });
            } }),
        });
        const queue = new InvalidateSync(() => refreshPluginAccountAvailabilityProjection(hydrator));
        const reader = readPluginAccountAvailability(scope);
        const read = () => reader.readCurrentCollectionContract({ pluginId, collectionId: writer.collectionId });
        try {
            await queue.invalidateAndAwait({ settleOnFirstAttempt: true });
            expect(read()).toMatchObject({ kind: 'unavailable', code: 'artifact_not_current' });
            hydrator.requestPlugins([pluginId]);
            const refresh = queue.invalidateAndAwait({ settleOnFirstAttempt: true }).then(read);
            await firstNamedRead.promise;
            hydrator.invalidate([availabilityChange()]);
            queue.invalidate();
            releaseFirstNamedRead.resolve();
            await replacementStarted.promise;
            releaseReplacement.resolve();
            expect(await refresh).toMatchObject({ kind: 'available', ref: writer });
            await queue.awaitQueue();
            expect(namedReads).toBe(2);
        } finally {
            releaseFirstNamedRead.resolve();
            releaseReplacement.resolve();
            await queue.awaitQueue();
            queue.stop();
            activeScope.dispose();
        }
    });

    it.each([
        { inventoryComplete: true },
        { inventoryComplete: false },
    ])('acquires a guided Event declaration body once per digest for every Machine that shares it (complete $inventoryComplete)', async ({ inventoryComplete }) => {
        const base = intentRead();
        const sourceConfigSchema = { type: 'object', properties: {}, additionalProperties: false } as const;
        const manifest = { ...base.release!.normalizedManifest, contributes: {
            actions: [{ id: 'setup', title: 'Configure source', scopes: ['global'], surfaces: ['plugin'],
                dangerLevel: 'safe', execution: { target: 'daemon' }, inputSchema: sourceConfigSchema,
                resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema) }],
            events: [{ kind: 'event', id: 'changed', title: 'Changed', payloadSchema: sourceConfigSchema,
                automation: { v: 1, eligible: true, source: { sourceContractVersion: 1,
                    supportedObservationTransports: ['checkpointedPull'], sourceConfigSchema,
                    setupActionRef: { pluginId, localId: 'setup' } } } }],
        } };
        const digest = `sha256:${'c'.repeat(64)}`;
        const machineIds = ['machine-a', 'machine-b', 'machine-c'];
        // Intent reads carry identities only; bodies answer named digests.
        const identities = { ...base, intent: { ...base.intent!, desiredVersion: null }, release: null,
            currentDeclaration: { declarationDigestSha256: digest },
            machineDeclarations: machineIds.map(machineId => ({ machineId,
                machineInstallationId: `${machineId}-installed`, declaration: { declarationDigestSha256: digest } })) };
        const requested: unknown[] = [];
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority: async () => ({ request: async (path, init) => {
                const intentCensus = { availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [],
                    intentReads: [{ pluginId, response: identities }] };
                if (isMaterializationsRequest(path)) return materializationsResponse({ availabilityCursor: 1, snapshots: [], inventoryComplete,
                    ...(new URLSearchParams(path.split('?')[1]).get(PLUGIN_AVAILABILITY_INCLUDE_INTENT_CENSUS_QUERY) === '1' ? { intentCensus } : {}),
                });
                if (path === intentsPath) return jsonResponse(intentCensus);
                expect(path).toBe(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read']);
                const body = JSON.parse(String(init?.body)) as { declarationDigests?: string[] };
                requested.push(body.declarationDigests);
                return jsonResponse({ ...identities, ...(body.declarationDigests ? {
                    declarationBodies: [{ declarationDigestSha256: digest, manifest }] } : {}) });
            } }),
        });
        const store = createPluginAccountAvailabilityReaderStore({
            loadDeclarationBodies: async (_scope, id, digests) => hydrator.readDeclarationBodies(id, digests),
        });
        const fullParses = countFullManifestParses();
        try {
            const first = await hydrator.refresh();
            if (!first) throw new Error('Availability did not publish');
            store.replace(first);
            // The census admits no declaration body.
            expect(fullParses).toHaveBeenCalledTimes(0);
            const reader = store.bind(scope);
            const event = (machineId: string) => ({ pluginId, machineId, machineInstallationId: `${machineId}-installed`,
                version: '1.0.0', eventLocalId: 'changed', sourceContractVersion: 1 });
            expect(reader.readCurrentAutomationEventContribution(event('machine-a'))).toBeNull();
            // A missing or replaced Machine has no declaration to acquire.
            await reader.ensureAutomationEventDeclarations({ pluginId, machineId: 'absent-machine' });
            expect(requested).toEqual([]);
            const notified = vi.fn();
            const unsubscribe = store.subscribe(notified);
            await Promise.all(machineIds.map(machineId => reader.ensureAutomationEventDeclarations({ pluginId, machineId })));
            unsubscribe();
            expect(notified).toHaveBeenCalled();
            for (let round = 0; round < 3; round += 1) {
                for (const machineId of machineIds) {
                    expect(reader.readCurrentAutomationEventContribution(event(machineId))).toMatchObject({ id: 'changed' });
                }
            }
            expect(reader.readCurrentAutomationEventContribution({ ...event('machine-a'), machineInstallationId: 'replaced' })).toBeNull();
            await reader.ensureAutomationEventDeclarations({ pluginId, machineId: 'machine-b' });
            // One body request and one admission for the digest the three Machines share.
            expect({ bodyReads: requested, admissions: fullParses.mock.calls.length })
                .toEqual({ bodyReads: [[digest]], admissions: 1 });
            // A complete republication with unchanged identities keeps the held body.
            const again = await hydrator.refresh();
            if (!again) throw new Error('Availability did not republish');
            store.replace(again);
            expect(reader.readCurrentAutomationEventContribution(event('machine-c'))).toMatchObject({ id: 'changed' });
            expect({ bodyReads: requested.length, admissions: fullParses.mock.calls.length }).toEqual({ bodyReads: 1, admissions: 1 });
        } finally { fullParses.mockRestore(); }
    });

    it.each([
        { reason: 'malformed semver', invalidBodyFields: { version: 'invalid-semver' } },
        { reason: 'unknown schema version', invalidBodyFields: { schemaVersion: 3 } },
    ])('admits no body on a 91-intent first load and refuses $reason without dropping the census', async ({ invalidBodyFields }) => {
        const base = intentRead().release!.normalizedManifest;
        // #97 census: 91 intents, 32 current declarations, 28 rows with two
        // Machine declarations each. The guided Automation editor is their
        // only body consumer; Changes/AppShell do not consume those bodies.
        const digestOf = (index: number) => `sha256:${index.toString(16).padStart(64, '0')}`;
        const intentReads = Array.from({ length: 91 }, (_, index) => {
            const id = `com.acme.list-${String(index).padStart(2, '0')}`;
            const declaration = { declarationDigestSha256: digestOf(index) };
            return { pluginId: id, response: { availabilityCursor: 1, hostingCapability: { enabled: false },
                intent: { pluginId: id, desiredVersion: null, enabled: true, offlineUiHosting: 'disabled',
                    writableCollections: [], revision: '1' }, release: null, uiArtifacts: [], packageAssets: [],
                currentDeclaration: index < 32 ? declaration : null,
                ...(index < 28 ? { machineDeclarations: ['machine-a', 'machine-b'].map(machineId => ({
                    machineId, machineInstallationId: `${machineId}-installation`, declaration,
                })) } : {}),
            } };
        });
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority: async () => ({ request: async (path, init) => {
                if (isMaterializationsRequest(path)) {
                    const query = new URLSearchParams(path.split('?')[1]);
                    expect(query.get(PLUGIN_AVAILABILITY_INCLUDE_INTENT_CENSUS_QUERY)).toBe('1');
                    expect(query.get(PLUGIN_AVAILABILITY_OMIT_INTENT_DECLARATIONS_QUERY)).toBe('1');
                    return materializationsResponse({ availabilityCursor: 1, snapshots: [], releases: [], intentCensus: {
                        availabilityCursor: 1, pluginIds: intentReads.map(row => row.pluginId), failedPluginIds: [], intentReads,
                    } });
                }
                expect(path).toBe(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read']);
                const body = JSON.parse(String(init?.body)) as { pluginId: string; declarationDigests: string[] };
                const entry = intentReads.find(row => row.pluginId === body.pluginId)!;
                return jsonResponse({ ...entry.response, declarationBodies: [{ declarationDigestSha256: body.declarationDigests[0],
                    manifest: { ...base, id: body.pluginId, ...invalidBodyFields } }] });
            } }),
        });
        const fullParses = countFullManifestParses();
        try {
            const first = await hydrator.refresh();
            if (!first) throw new Error('Availability did not publish');
            const store = createPluginAccountAvailabilityReaderStore({
                loadDeclarationBodies: async (_scope, id, digests) => hydrator.readDeclarationBodies(id, digests),
            });
            store.replace(first);
            const reader = store.bind(scope);
            reader.readInstalledPlugins();
            reader.readUiProjectionInputs();
            reader.readCurrentAccountExecutionDeclarations();
            expect(fullParses).toHaveBeenCalledTimes(0);
            const selected = { pluginId: intentReads[0]!.pluginId, version: base.version,
                machineId: 'machine-a', machineInstallationId: 'machine-a-installation',
                eventLocalId: 'absent', sourceContractVersion: 1 };
            // Selecting an invalid body fails at full manifest admission.
            await expect(reader.ensureAutomationEventDeclarations({ pluginId: selected.pluginId, machineId: 'machine-a' }))
                .rejects.toMatchObject({ code: 'plugin_availability_invalid_response' });
            expect(reader.readCurrentAutomationEventContribution(selected)).toBeNull();
            // A refused answer is read once more, without the fields this release doesn't know.
            expect(fullParses).toHaveBeenCalledTimes(2);
            expect(reader.readInstalledPlugins()).toMatchObject({ kind: 'available' });
        } finally { fullParses.mockRestore(); }
    });

    it('publishes one shared UI-artifact list for every Machine that reports it', async () => {
        const uiArtifacts = Array.from({ length: 4 }, (_, index): PluginMachineUiArtifactV1 => ({ contributionId: `panel-${index}`, artifactId: `panel-${index}`,
            tier: 'reactNative', platform: 'web', artifactDigest: `sha256:${String(index).repeat(64)}`, hostUiApiRange: '^1.0.0' }));
        const machineIds = ['machine-a', 'machine-b', 'machine-c'];
        const canonical = { availabilityCursor: 1, inventoryComplete: true, releases: [], snapshots: machineIds.map(machineId => ({
            serverIdentityId: 'srv_identity', machineId, materializations: [{ serverIdentityId: 'srv_identity', machineId,
                materializationId: `bundled-${machineId}`, pluginId, version: '1.0.0', sourceClass: 'bundledFirstParty',
                portableRelease: false, uiArtifacts, enabled: true, trustState: 'trusted', observedAt: 1 } satisfies PluginMachineMaterializationV1],
        })) };
        const setDigest = digestPluginMachineUiArtifactSetV1(uiArtifacts);
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority: async () => ({ request: async (path, init) => {
                if (!isMaterializationsRequest(path)) return jsonResponse({ availabilityCursor: 1,
                    pluginIds: [], failedPluginIds: [], intentReads: [] });
                const compactCensus = new Headers(init?.headers).get('accept') === PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE;
                const query = new URLSearchParams(path.split('?')[1]);
                const wire = encodePluginAccountAvailabilityMaterializationsReadV1(canonical, {
                    compactCensus, groupReportTime: query.get(PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY) === '1',
                });
                const encoded = JSON.stringify(wire);
                if (compactCensus) {
                    expect(encoded.split(setDigest).length - 1).toBe(1);
                    expect(encoded).not.toContain(uiArtifacts[0]!.artifactDigest);
                } else {
                    expect(JSON.parse(String(init?.body))).toEqual({ pluginIds: [pluginId] });
                    expect(encoded.split(uiArtifacts[0]!.artifactDigest).length - 1).toBe(1);
                }
                return jsonResponse(wire);
            } }),
        });
        const first = await hydrator.refresh();
        if (!first) throw new Error('Availability did not publish');
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace(first);
        const rows = store.getSnapshot()!.snapshot.materializations;
        expect(rows.map(row => [row.uiArtifactSetDigest, row.uiArtifacts])).toEqual(machineIds.map(() => [setDigest, []]));
        const exact = await hydrator.readExactMaterializations(scope, pluginId, new AbortController().signal);
        expect(exact?.rows.map(row => row.uiArtifacts)).toEqual(machineIds.map(() => uiArtifacts));
        expect(new Set(exact?.rows.map(row => row.uiArtifacts)).size).toBe(1);
    });

    it('admits a manifest revision once at ingress and zero times across availability publications and view reads', async () => {
        const response = intentRead();
        if (!response.release) throw new Error('Missing fixture release');
        let manifest = response.release.normalizedManifest;
        let revision = 1;
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority: async () => ({ request: async path => isMaterializationsRequest(path)
                ? materializationsResponse({ availabilityCursor: revision, snapshots: [{ serverIdentityId: 'srv_identity', machineId: 'machine-a',
                    materializations: [{ serverIdentityId: 'srv_identity', machineId: 'machine-a',
                        materializationId: 'installed-a', pluginId, version: '1.0.0', sourceClass: 'registryPackage',
                        portableRelease: true, enabled: true, trustState: 'trusted', observedAt: revision,
                        uiArtifacts: [], declaredManifest: manifest }] }] })
                : jsonResponse({ availabilityCursor: revision, pluginIds: [], failedPluginIds: [], intentReads: [] }) }),
        });
        const store = createPluginAccountAvailabilityReaderStore();
        const fullParses = countFullManifestParses();
        try {
            const first = await hydrator.refresh();
            if (!first) throw new Error('Availability did not publish');
            expect(fullParses).toHaveBeenCalledTimes(1);
            // New observation/cursor carriers exercise real publications while the
            // admitted manifest revision stays unchanged. Rebinding/reading is the
            // consumer path used when a retained view becomes presented again.
            for (let publication = 0; publication < 12; publication += 1) {
                store.replace({ scope, snapshot: { ...first.snapshot, availabilityCursor: publication + 1,
                    materializations: first.snapshot.materializations.map(row => ({ ...row, observedAt: publication + 1 })),
                    snapshots: first.snapshot.snapshots.map(snapshot => ({ ...snapshot,
                        materializations: snapshot.materializations.map(row => ({ ...row, observedAt: publication + 1 })),
                    })),
                } });
                const reader = store.bind(scope);
                expect(reader.readInstalledPlugins()).toMatchObject({ kind: 'available', plugins: [{ pluginId,
                    installations: [{ declaration: { displayName: 'Stored plugin' } }],
                }] });
                reader.readUiProjectionInputs();
                reader.readAccountUiProjection();
                reader.readCurrentAccountExecutionDeclarations();
                expect(fullParses).toHaveBeenCalledTimes(1);
            }
            // A real new declaration reaches the same ingress and the consumer;
            // avoiding admission must never swallow changed plugin facts.
            const updated = { ...manifest, displayName: 'Updated plugin', presentationHint: 'New field' };
            manifest = updated;
            revision += 1;
            const changed = await hydrator.refresh();
            if (!changed) throw new Error('Changed availability did not publish');
            expect(fullParses).toHaveBeenCalledTimes(2);
            store.replace(changed);
            expect(store.bind(scope).readInstalledPlugins()).toMatchObject({ kind: 'available', plugins: [{ pluginId,
                installations: [{ declaration: { displayName: 'Updated plugin' } }],
            }] });
            expect(fullParses).toHaveBeenCalledTimes(2);
            manifest = { ...manifest, version: 'invalid-semver' };
            revision += 1;
            await expect(hydrator.refresh()).rejects.toMatchObject({ code: 'plugin_availability_invalid_response' });
            // A refused answer is read once more, without the fields this release doesn't know.
            expect(fullParses).toHaveBeenCalledTimes(4);
        } finally { fullParses.mockRestore(); }
    });

    it('validates each consumed wire manifest once and carries admitted declarations through publication without another full parse', async () => {
        const response = intentRead();
        const { release } = response;
        if (!release) throw new Error('Missing fixture release');
        const declaration = { declarationDigestSha256: `sha256:${'c'.repeat(64)}` };
        const materialization: PluginMachineMaterializationV1 = { serverIdentityId: 'srv_identity', machineId: 'machine-a',
            materializationId: 'installed-a', pluginId, version: '1.0.0', sourceClass: 'registryPackage',
            portableRelease: true, enabled: true, trustState: 'trusted', observedAt: 1,
            uiArtifacts: [], archiveDigestSha256: release.archiveDigestSha256,
            declaredManifest: release.normalizedManifest };
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority: async () => ({ request: async path => isMaterializationsRequest(path)
                ? materializationsResponse({ availabilityCursor: 1, releases: [release], snapshots: [{
                    serverIdentityId: 'srv_identity', machineId: 'machine-a', materializations: [materialization],
                }] })
                : jsonResponse({ availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [],
                    intentReads: [{ pluginId, response: { ...response, currentDeclaration: declaration,
                        machineDeclarations: [{ machineId: 'machine-a', machineInstallationId: 'installed-a', declaration }] } }] }) }),
        });
        const fullParses = countFullManifestParses();
        try {
            const refreshed = await hydrator.refresh();
            if (!refreshed) throw new Error('Availability did not publish');
            expect(fullParses).toHaveBeenCalledTimes(3);
            const store = createPluginAccountAvailabilityReaderStore();
            store.replace(refreshed);
            expect(fullParses).toHaveBeenCalledTimes(3);
            expect(store.bind(scope).readInstalledPlugins()).toMatchObject({ kind: 'available', plugins: [{
                pluginId, installations: [{ declaration: { displayName: 'Stored plugin' } }],
            }] });
            Reflect.set(refreshed.snapshot.materializations[0]!.declaredManifest!, 'displayName', 'Changed upstream');
            expect(store.bind(scope).readInstalledPlugins()).toMatchObject({ kind: 'available', plugins: [{
                pluginId, installations: [{ declaration: { displayName: 'Stored plugin' } }],
            }] });
            expect(fullParses).toHaveBeenCalledTimes(3);
        } finally { fullParses.mockRestore(); }
    });

    it('publishes a stored release with empty retired families and retains its healthy Action', async () => {
        const response = intentRead();
        if (!response.release) throw new Error('Missing fixture release');
        const storedRelease = { ...response.release, normalizedManifest: {
            ...response.release.normalizedManifest,
            contributes: { ...response.release.normalizedManifest.contributes, tools: [], commands: [] },
        } };
        const materialization: PluginMachineMaterializationV1 = { serverIdentityId: 'srv_identity', machineId: 'machine-a',
            materializationId: 'installed-a', pluginId, version: '1.0.0', sourceClass: 'registryPackage',
            portableRelease: true, enabled: true, trustState: 'trusted', observedAt: 1,
            uiArtifacts: [], archiveDigestSha256: storedRelease.archiveDigestSha256,
            declaredManifest: storedRelease.normalizedManifest };
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority: async () => ({ request: async path => isMaterializationsRequest(path)
                ? materializationsResponse({ availabilityCursor: 1, releases: [storedRelease], snapshots: [{
                    serverIdentityId: 'srv_identity', machineId: 'machine-a', materializations: [materialization],
                }] })
                : jsonResponse({ availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [],
                    intentReads: [{ pluginId, response: { ...response, release: storedRelease } }] }) }),
        });
        const store = createPluginAccountAvailabilityReaderStore();
        const reader = store.bind(scope);
        const refreshed = await hydrator.refresh();
        expect(refreshed).not.toBeNull();
        if (!refreshed) throw new Error('Availability did not publish');
        applyPluginAccountAvailabilityProjectionRefresh(refreshed);
        store.replace(refreshed);
        expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'available' });
        const installed = reader.readInstalledPlugins();
        expect(installed).toMatchObject({ kind: 'available', plugins: [{ pluginId, installations: [{
            declaration: { contributes: { actions: [{ id: 'healthy' }] } },
        }] }] });
        if (installed.kind !== 'available') throw new Error('Installation was not admitted');
        const declaration = installed.plugins[0]?.installations[0]?.declaration;
        expect(declaration?.contributes).not.toHaveProperty('tools');
        expect(declaration?.contributes).not.toHaveProperty('commands');
    });

    it.each(['materializations', 'intent_census'] as const)(
        'settles a deterministic %s parse failure without automatic reads and recovers on a real change',
        async phase => {
            vi.useFakeTimers();
            const activeScope = await activateStorageAccountScope(scope);
            let malformed = true;
            const response = intentRead();
            const request = vi.fn(async (path: string) => {
                if (isMaterializationsRequest(path)) return malformed && phase === 'materializations'
                    ? jsonResponse({ availabilityCursor: 'invalid', snapshots: [] })
                    : materializationsResponse({ availabilityCursor: 2, snapshots: [] });
                if (path === intentsPath) return jsonResponse(malformed && phase === 'intent_census'
                    ? { availabilityCursor: 1, pluginIds: [pluginId], intentReads: 'invalid', failedPluginIds: [] }
                    : { availabilityCursor: 2, pluginIds: [pluginId], failedPluginIds: [],
                        intentReads: [{ pluginId, response }] });
                if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read']) return jsonResponse(response);
                throw new Error('Unexpected Availability request');
            });
            const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
                captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
                getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
                captureRequestAuthority: async () => ({ request }),
            });
            const reader = readPluginAccountAvailability(scope);
            const cancellation = new AbortController();
            const slot = { pluginId, contributionId: 'hosted', tier: 'hostedWeb', platform: 'web' } as const;
            const acquisition = acquirePluginSelectedArtifactLease({ reader, slot, signal: cancellation.signal,
                artifactGraph: null, sources: [] });
            const failures: unknown[] = [];
            const queue = new InvalidateSync(() => refreshPluginAccountAvailabilityProjection(hydrator),
                { onError: error => failures.push(error) });
            try {
                queue.invalidate();
                await vi.advanceTimersByTimeAsync(0);
                const readsAfterFailure = request.mock.calls.length;
                expect(readsAfterFailure).toBe(phase === 'materializations' ? 1 : 2);
                await vi.advanceTimersByTimeAsync(60_000);
                expect(request).toHaveBeenCalledTimes(readsAfterFailure);
                expect(failures).toEqual([expect.objectContaining({
                    code: 'plugin_availability_invalid_response', phase, retryable: false, scope,
                })]);
                const acquired = await acquisition;
                expect(acquired).toEqual({ kind: 'unavailable', code: 'plugin_availability_invalid_response' });
                const diagnostic = { source: `plugin_availability.${phase}`, issues: [
                    { code: 'invalid_type', path: [] },
                ] };
                expect(readActionOutputDiagnostic(failures[0])).toEqual(diagnostic);
                expect(readActionOutputDiagnostic(reader.readCurrentArtifact(slot))).toEqual(diagnostic);
                expect(readActionOutputDiagnostic(acquired)).toEqual(diagnostic);
                expect(JSON.stringify(acquired)).not.toContain('issues');
                const producer = createPluginReactNativeArtifactAvailabilityProducer({
                    getCache: () => createPluginReactNativeBundleCache(),
                    appExact: { kind: 'appExact', fetch: async () => null },
                    fetchDaemonArtifactBytes: async () => { throw new Error('Failed Availability cannot admit byte reads'); },
                });
                const accountLifetime = captureActiveServerAccountScopeLifetime();
                if (!accountLifetime) throw new Error('Expected active fixture Account');
                const nativeRefusal = await producer.acquire({ reader, artifactGraph: null,
                    cacheIdentity: { pluginId, contributionId: 'native', artifactId: 'native',
                        artifactDigest: `sha256:${'a'.repeat(64)}`, platform: 'ios' },
                    accountLifetime, isCurrent: () => true });
                expect(nativeRefusal).toMatchObject({ kind: 'unavailable', code: 'plugin_availability_invalid_response', retryable: false });
                expect(readActionOutputDiagnostic(nativeRefusal)).toEqual(diagnostic);
                const logged = log.getLogs().at(-1);
                expect(logged).toContain('[plugin-ui-host-api] ');
                const entry = JSON.parse(logged!.slice('[plugin-ui-host-api] '.length)) as { diagnostic: unknown };
                expect(entry.diagnostic).toMatchObject({ failureDiagnostic: diagnostic });
                expect(vi.getTimerCount()).toBe(0);

                malformed = false;
                expect(hydrator.invalidate([availabilityChange()])).toEqual([pluginId]);
                await queue.invalidateAndAwait();
                expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'available' });
                const recoveryPaths = request.mock.calls.slice(readsAfterFailure).map(([path]) => path.split('?', 1)[0]);
                expect(recoveryPaths).toEqual([materializationsPath, intentsPath]);
            } finally {
                cancellation.abort();
                await acquisition;
                queue.stop();
                activeScope.dispose();
            }
        },
    );

    it('publishes successful census pages before settling a later deterministic page failure', async () => {
        const response = intentRead();
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority: async () => ({ request: async (path, init) => {
                if (isMaterializationsRequest(path)) return materializationsResponse({ availabilityCursor: 1, snapshots: [] });
                const body = JSON.parse(String(init?.body)) as { cursor?: string };
                return jsonResponse(body.cursor
                    ? { availabilityCursor: 1, intentReads: 'invalid' }
                    : { availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [], nextCursor: pluginId,
                        intentReads: [{ pluginId, response }] });
            } }),
        });
        const refreshed = await hydrator.refresh();
        if (!refreshed) throw new Error('Missing partial refresh');
        expect(() => applyPluginAccountAvailabilityProjectionRefresh(refreshed)).toThrowError(
            expect.objectContaining({ code: 'plugin_availability_invalid_response', phase: 'intent_census', scope }),
        );
        expect(readPluginAccountAvailability(scope).readCurrentAccountExecution(pluginId))
            .toMatchObject({ kind: 'available' });
    });

    it.each(['pending', 'manual_retry', 'server_switch', 'retirement', 'invalidation'] as const)(
        'does not publish an outage for an initial read under %s control, and permits its successor', async control => {
            vi.useFakeTimers();
            const activeScope = await activateStorageAccountScope(scope);
            const heldResponse = createDeferred<Response>();
            const response = intentRead();
            let current = true;
            let retire = () => {};
            let reads = 0;
            const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
                captureLifetime: () => ({ scope, isCurrent: () => current,
                    onRetire: callback => { retire = callback; return { dispose: () => {} }; } }),
                getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
                captureRequestAuthority: async () => ({ request: async path => {
                    reads += 1;
                    if (reads === 1) return heldResponse.promise;
                    if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read']) return jsonResponse(response);
                    return isMaterializationsRequest(path)
                        ? materializationsResponse({ availabilityCursor: 1, snapshots: [] })
                        : jsonResponse({ availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [],
                            intentReads: [{ pluginId, response }] });
                } }),
            });
            const reader = readPluginAccountAvailability(scope);
            const initial = reader.readCurrentAccountExecution(pluginId);
            const observations: unknown[] = [];
            const unsubscribe = reader.subscribe(() => observations.push(reader.readCurrentAccountExecution(pluginId)));
            let settled = false;
            const pending = refreshPluginAccountAvailabilityProjection(hydrator)
                .catch((error: unknown) => error).finally(() => { settled = true; });
            try {
                await vi.advanceTimersByTimeAsync(60_000);
                expect(settled).toBe(false);
                expect(reads).toBe(1);
                expect(reader.readCurrentAccountExecution(pluginId)).toEqual(initial);
                if (control === 'pending') {
                    heldResponse.resolve(materializationsResponse({ availabilityCursor: 1, snapshots: [] }));
                } else if (control === 'manual_retry' || control === 'server_switch') {
                    const error = control === 'manual_retry' ? new ServerFetchReadSupersededError()
                        : new ServerFetchAbortedForServerSwitchError();
                    heldResponse.reject(error);
                    expect(await pending).toBe(error);
                } else {
                    if (control === 'retirement') { current = false; retire(); }
                    else hydrator.invalidate([availabilityChange()]);
                    heldResponse.reject(new TypeError('Network request failed'));
                    if (control === 'invalidation') expect(await pending).toBeInstanceOf(ServerFetchReadSupersededError);
                    else expect(await pending).toBeUndefined();
                }
                await pending;
                expect(observations).not.toContainEqual({ kind: 'unavailable', code: 'plugin_availability_unavailable' });
                if (control !== 'pending') {
                    expect(reader.readCurrentAccountExecution(pluginId)).toEqual(initial);
                    current = true;
                    await refreshPluginAccountAvailabilityProjection(hydrator);
                }
                expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'available' });
                expect(reads).toBe(control === 'pending' ? 2 : 3);
                expect(vi.getTimerCount()).toBe(0);
            } finally {
                heldResponse.resolve(materializationsResponse({ availabilityCursor: 1, snapshots: [] }));
                await pending;
                unsubscribe();
                activeScope.dispose();
            }
        },
    );

    it.each([
        ['materializations', 'http'], ['intent_census', 'http'],
        ['materializations', 'transport'], ['intent_census', 'transport'],
        ['materializations', 'body'], ['intent_census', 'body'],
    ] as const)(
        'publishes transient %s %s failure to subscribed readers, keeps automatic retry and clears failure on recovery', async (phase, failure) => {
        vi.useFakeTimers();
        const activeScope = await activateStorageAccountScope(scope);
        let failedPhaseReads = 0;
        const response = intentRead();
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority: async () => ({ request: async path => {
                if (phase === 'materializations' ? isMaterializationsRequest(path) : path === intentsPath) {
                    failedPhaseReads += 1;
                    if (failedPhaseReads === 1) {
                        if (failure === 'transport') throw new TypeError('Network request failed');
                        if (failure === 'body') return new Response(new ReadableStream({
                            start(controller) { controller.error(new TypeError('Network request failed')); },
                        }));
                        return new Response(null, { status: 503 });
                    }
                }
                if (isMaterializationsRequest(path)) return materializationsResponse({ availabilityCursor: 1, snapshots: [] });
                return jsonResponse({ availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [],
                    intentReads: [{ pluginId, response }] });
            } }),
        });
        const reader = readPluginAccountAvailability(scope);
        const observations: unknown[] = [];
        const unsubscribe = reader.subscribe(() => observations.push(reader.readCurrentAccountExecution(pluginId)));
        const failures: unknown[] = [];
        const queue = new InvalidateSync(() => refreshPluginAccountAvailabilityProjection(hydrator),
            { onRetryFailure: error => failures.push(error) });
        try {
            queue.invalidate();
            await vi.advanceTimersByTimeAsync(0);
            expect(failedPhaseReads).toBe(1);
            expect(reader.readCurrentAccountExecution(pluginId)).toEqual({
                kind: 'unavailable', code: 'plugin_availability_unavailable',
            });
            expect(observations).toContainEqual({ kind: 'unavailable', code: 'plugin_availability_unavailable' });
            expect(failures).toEqual([expect.objectContaining({
                code: 'plugin_availability_unavailable', phase, scope, retryable: true,
                ...(failure === 'http' ? { status: 503 } : {}),
            })]);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(failedPhaseReads).toBe(2);
            expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'available' });
            expect(observations.at(-1)).toMatchObject({ kind: 'available' });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            queue.stop();
            unsubscribe();
            activeScope.dispose();
        }
    });
});
