import { readIndexedBundledDeclarationManifest } from '../../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { createDeferred, renderHook } from '@/dev/testkit';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as availability from '@happier-dev/protocol/plugins/availability';
import * as canonicalJson from '@happier-dev/protocol/crypto/canonicalJson';
import * as uiProjection from '@/sync/domains/plugins/ui/projection';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { createPluginEventAutomationSetupResultV1JsonSchema } from '@happier-dev/protocol/automations/event-setup-result';

import {
    createPackageAssetArchiveV1,
    PluginAccountAvailabilityIntentReadResponseV1Schema,
    PluginMachineMaterializationV1Schema,
    PluginPortableReleaseManifestV1Schema,
} from '@happier-dev/protocol/plugins/availability';

import {
    createPluginAccountAvailabilityReader,
    createPluginAccountAvailabilityReaderStore,
    type PluginAccountAvailabilitySnapshot,
} from './reader';
import { acquirePluginSelectedArtifactLease } from './artifactLease';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, normalizePluginUiDestinationBindingV1, PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { admitDeclarativeStaticModel } from '@/components/plugins/surfaces/declarativeStaticModel';
import { resolveProjectedPluginUiClientExecutables } from '@/components/plugins/reactNative/clientExecutableProjection';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { PluginSourceCustodyV1Schema } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import { selectWidgetCandidates } from '@/components/widgets/widgetCatalog';
import { createPluginUiProjectPolicyEvaluationContext } from '@/sync/domains/plugins/ui/policy/projectContext';
import { PluginJsonSchemaV2Schema } from '@happier-dev/protocol/plugins/contributions/public-types';
import { pluginMediaSourcePresentationId } from '@happier-dev/protocol/plugins/contributions/media-source';
import { createAppShellPluginUiProjectionPublication } from '@/components/appShell/plugins/appShellPluginUiProjectionPublication';
import { resolvePluginMediaSources } from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import * as projectionUnion from '@/sync/domains/plugins/ui/projectionUnion';
import { rehydratePluginContributionPointSemanticsV1 } from '@happier-dev/protocol/plugins/contributions/targeted';
import { log } from '@/log';

const scope = { serverId: 'srv-local-a', accountId: 'account-a' } as const;

const hostedSlot = {
    contributionId: 'hosted',
    tier: 'hostedWeb' as const,
    platform: 'web' as const,
};
const artifactDigest = `sha256:${'b'.repeat(64)}`;

function intentRead() {
    return PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
        availabilityCursor: 42,
        hostingCapability: {
            enabled: true,
            maxArtifactBytes: 1024,
            maxAccountBytes: 2048,
        },
        intent: {
            pluginId: 'com.acme.fixture',
            desiredVersion: '1.2.3',
            enabled: true,
            offlineUiHosting: 'enabled',
            writableCollections: [],
            revision: 'intent-1',
        },
        release: {
            ref: { pluginId: 'com.acme.fixture', version: '1.2.3' },
            archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
            normalizedManifest: {
                schemaVersion: 2,
                id: 'com.acme.fixture',
                version: '1.2.3',
                displayName: 'Fixture',
                engines: { happier: '^1.0.0' },
                runtime: { apiVersion: 1 },
                contributes: {},
            },
            collectionContracts: [],
            uiSlots: [{
                ...hostedSlot,
                artifactId: 'hosted',
                artifactDigest,
                hostUiApiRange: '^1.0.0',
            }],
            packageAssetArchive: {
                archiveDigestSha256: `sha256:${'c'.repeat(64)}`,
                resources: [],
            },
        },
        packageAssets: [],
        uiArtifacts: [{
            release: { pluginId: 'com.acme.fixture', version: '1.2.3' },
            ...hostedSlot,
            artifactId: 'hosted',
            accountArtifactId: '00000000-0000-4000-8000-000000000001',
            artifactDigest,
            hostUiApiRange: '^1.0.0',
        }],
    });
}

function snapshot(overrides: Partial<PluginAccountAvailabilitySnapshot> = {}): PluginAccountAvailabilitySnapshot {
    const materialization = PluginMachineMaterializationV1Schema.parse({
        serverIdentityId: 'srv_fixture',
        machineId: 'machine-1',
        materializationId: 'install-1',
        pluginId: 'com.acme.fixture',
        version: '1.2.3',
        sourceClass: 'registryPackage',
        portableRelease: true,
        uiArtifacts: [{
            contributionId: 'hosted',
            artifactId: 'hosted',
            tier: 'hostedWeb',
            platform: 'web',
            artifactDigest: `sha256:${'a'.repeat(64)}`,
            hostUiApiRange: '^1.0.0',
        }],
        enabled: false,
        trustState: 'revoked',
        observedAt: 1_700_000_000_000,
    });
    return {
        availabilityCursor: 42,
        intentReads: [],
        materializations: [materialization],
        snapshots: [{
            serverIdentityId: materialization.serverIdentityId,
            machineId: materialization.machineId,
            materializations: [materialization],
        }],
        ...overrides,
    };
}

describe('Plugin Account Availability reader', () => {
    it('keeps bundled Growth and Social renderers available when Machine declarations omit app artifact graphs', () => {
        const bundles = ['seo', 'social'].map(packageId => {
            const manifest = PluginPortableReleaseManifestV1Schema.parse(readIndexedBundledDeclarationManifest(
                resolve('../../apps/cli/assets/bundled-plugin-manifests', `${packageId}.json`)));
            const artifactIds = new Set(manifest.contributes.ui.renderers.flatMap(renderer =>
                renderer.kind === 'reactNative' ? [renderer.artifact] : []));
            const artifactGraphs = Array.from(artifactIds, artifactId =>
                PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative',
                    entry: `react-native/${artifactId}/entry.cjs.bundle`, digest: artifactDigest,
                    files: [{ relativePath: `react-native/${artifactId}/entry.cjs.bundle`, digest: artifactDigest, byteSize: 1 }],
                    builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['renderSurface'] },
                    hostUiApiRange: '^1.0.0' }));
            return { pluginId: manifest.id, pluginVersion: manifest.version, packageName: `@happier-dev/plugins-${packageId}`,
                displayName: packageId, normalizedManifest: manifest, artifactGraphs,
                entriesById: projectPluginPortableUiDeclarationsV1(manifest, artifactGraphs) };
        });
        const materializations = bundles.map((bundle, index) => PluginMachineMaterializationV1Schema.parse({
            serverIdentityId: 'srv_fixture', machineId: 'machine-1', materializationId: `install-${index}`,
            pluginId: bundle.pluginId, version: bundle.pluginVersion, sourceClass: 'bundledFirstParty',
            portableRelease: false, enabled: true, trustState: 'trusted', observedAt: 1,
            uiArtifacts: [], declaredUiEntries: projectPluginPortableUiDeclarationsV1(bundle.normalizedManifest),
        }));
        const reader = createPluginAccountAvailabilityReader({ scope, hostBundledUi: bundles,
            snapshot: snapshot({ intentReads: [], materializations, snapshots: [{ serverIdentityId: 'srv_fixture',
                machineId: 'machine-1', materializations }] }) });
        for (const bundle of bundles) {
            const model = reader.readUiProjectionInputs()?.installedPlugins?.find(row => row.pluginId === bundle.pluginId)
                ?.installations[0]?.uiModel;
            const placement = Object.values(model?.surfacePlacementsById ?? {})[0];
            expect(placement?.availability).toMatchObject({ state: 'available' });
            for (const renderer of bundle.normalizedManifest.contributes.ui.renderers) {
                expect(model?.reactNativeBundlesById[`reactNativeBundle:${bundle.pluginId}:${renderer.id}`])
                    .toMatchObject({ contributionId: renderer.id, runtime: { decision: { state: 'load' } } });
            }
        }
    });
    it('orders cold and changed Account census rows with linear identity serialization', () => {
        const machineIds = Array.from({ length: 370 }, (_, index) => `machine-${String(index).padStart(3, '0')}`);
        const pluginIds = ['com.acme.fixture', 'com.acme.peer'];
        const base = snapshot().materializations[0]!;
        const census = (availabilityCursor: number, disabledMachine: string | undefined) => {
            const snapshots = machineIds.map(machineId => ({
                machineId,
                serverIdentityId: base.serverIdentityId,
                materializations: pluginIds.map(pluginId => ({
                    ...base, machineId, pluginId, sourceClass: 'bundledFirstParty' as const, portableRelease: false,
                    enabled: pluginId !== pluginIds[0] || machineId !== disabledMachine, trustState: 'trusted' as const,
                })),
            }));
            return snapshot({ availabilityCursor, snapshots, materializations: snapshots.flatMap(entry => entry.materializations) });
        };
        const store = createPluginAccountAvailabilityReaderStore();
        const reader = store.bind(scope);
        const originalStringify = JSON.stringify;
        let identityKeys = 0;
        const stringify = vi.spyOn(JSON, 'stringify').mockImplementation((...args) => {
            const value: unknown = args[0];
            if (Array.isArray(value) && value.length === 4 && pluginIds.includes(value[0])
                && value[1] === base.serverIdentityId && value[3] === base.materializationId) identityKeys++;
            return originalStringify(...args);
        });
        onTestFinished(() => stringify.mockRestore());
        const initial = census(42, undefined);
        store.replace({ scope, snapshot: initial });
        const coldKeys = identityKeys;
        const before = reader.readUiProjectionInputs()!;
        expect(before.materializations.map(row => [row.pluginId, row.machineId])).toEqual(
            pluginIds.flatMap(pluginId => machineIds.map(machineId => [pluginId, machineId])));
        expect(before.installedPlugins?.[0]?.installations.map(row => row.materialization.machineId)).toEqual(machineIds);
        identityKeys = 0;
        const disabledMachine = machineIds[185]!;
        store.replace({ scope, snapshot: census(43, disabledMachine) });
        const changedKeys = identityKeys;
        stringify.mockRestore();
        const after = reader.readUiProjectionInputs()!;
        expect(after.materializations.find(row => row.pluginId === pluginIds[0] && row.machineId === disabledMachine)?.enabled).toBe(false);
        expect(after.installedPlugins?.[0]?.installations[185]?.materialization.enabled).toBe(false);
        expect(after.installedPlugins?.[1]).toBe(before.installedPlugins?.[1]);
        if (process.env.PLUGIN_UI_COLD_COUNTS) console.info('Availability census sort', {
            rows: initial.materializations.length, coldKeys, changedKeys,
        });
        // A cold row can be keyed at ingress, in the identity index, in installed
        // admission, and in each of the two ordered UI projections. A refresh
        // can also key the held rows to retain their identities.
        expect.soft(coldKeys).toBeLessThanOrEqual(5 * initial.materializations.length);
        expect(changedKeys).toBeLessThanOrEqual(9 * initial.materializations.length);
    });

    it('diffs a rebuilt census before projecting unchanged plugin installations', () => {
        const focus = 'com.acme.fixture';
        const peer = 'com.acme.peer';
        const release = intentRead().release!;
        const releases = [release, { ...release, ref: { ...release.ref, pluginId: peer },
            normalizedManifest: { ...release.normalizedManifest, id: peer } }];
        const source = snapshot().materializations[0]!;
        const machines = Array.from({ length: 483 }, (_, index) => ({
            ...source, machineId: `machine-${index}`, pluginId: index === 0 ? focus : peer,
        }));
        const census = (availabilityCursor: number, edited: boolean) => {
            const materializations = machines.map((row, index) => ({ ...row, enabled: edited && index === 0 }));
            return snapshot({ availabilityCursor, materializations, releases, snapshots: materializations.map(row => ({
                serverIdentityId: row.serverIdentityId, machineId: row.machineId, materializations: [row],
            })) });
        };
        const store = createPluginAccountAvailabilityReaderStore();
        const reader = store.bind(scope);
        store.replace({ scope, snapshot: census(42, false) });
        const before = reader.readUiProjectionInputs()!;
        const peerObservation = reader.getObservationSnapshot(peer);
        const focusObservation = reader.getObservationSnapshot(focus);
        const matchRelease = vi.spyOn(availability, 'isExactPluginMachineMaterializationReleaseCorrespondenceV1');
        onTestFinished(() => matchRelease.mockRestore());
        for (let cursor = 43; cursor < 46; cursor++) store.replace({ scope, snapshot: census(cursor, false) });
        const unchangedChecks = matchRelease.mock.calls.length;
        expect.soft(unchangedChecks).toBe(0);
        expect(reader.readUiProjectionInputs()).toBe(before);
        matchRelease.mockClear();
        store.replace({ scope, snapshot: census(46, true) });
        const editedChecks = matchRelease.mock.calls.map(([row]) => row.pluginId);
        const unrelatedChecks = editedChecks.filter(id => id === peer).length;
        if (process.env.PLUGIN_UI_COLD_COUNTS) console.info({ unchangedChecks, editedChecks: editedChecks.length, unrelatedChecks });
        expect.soft(unrelatedChecks).toBe(0);
        expect(editedChecks).toContain(focus);
        expect(reader.readUiProjectionInputs()?.installedPlugins?.find(row => row.pluginId === peer))
            .toBe(before.installedPlugins?.find(row => row.pluginId === peer));
        expect(reader.readUiProjectionInputs()?.installedPlugins?.find(row => row.pluginId === focus)
            ?.installations[0]?.materialization.enabled).toBe(true);
        expect(reader.getObservationSnapshot(peer)).toBe(peerObservation);
        expect(reader.getObservationSnapshot(focus)).not.toBe(focusObservation);
    });

    it.each([false, true])('keeps Machine Event declarations current across claims when the census omits identities: %s', async omitDeclarations => {
        const base = intentRead();
        const sourceConfigSchema = { type: 'object', properties: {}, additionalProperties: false } as const;
        const full = PluginPortableReleaseManifestV1Schema.parse({ ...base.release!.normalizedManifest,
            contributes: { actions: [{ id: 'setup', title: 'Configure source', scopes: ['global'],
                surfaces: ['plugin'], dangerLevel: 'safe', execution: { target: 'daemon' },
                inputSchema: sourceConfigSchema,
                resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema) }],
                events: [{ kind: 'event', id: 'changed', title: 'Changed',
                payloadSchema: { type: 'object', properties: {}, additionalProperties: false },
                automation: { v: 1, eligible: true, source: { sourceContractVersion: 1,
                    supportedObservationTransports: ['checkpointedPull'],
                    sourceConfigSchema,
                    setupActionRef: { pluginId: 'com.acme.fixture', localId: 'setup' } } } }] } });
        const smaller = PluginPortableReleaseManifestV1Schema.parse({ ...full, contributes: {} });
        const digestOf = (manifest: typeof full): `sha256:${string}` => `sha256:${(manifest === full ? 'c' : 'd').repeat(64)}`;
        const entry = (machineId: string, manifest = full) => ({ machineId,
            machineInstallationId: `${machineId}-installation`, declaration: { declarationDigestSha256: digestOf(manifest) } });
        const response = (machineDeclarations: readonly ReturnType<typeof entry>[]) =>
            PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...base, intent: { ...base.intent, desiredVersion: null }, release: null,
                currentDeclaration: null, machineDeclarations });
        // This fixture isolates Machine currentness. The actual server census,
        // exact read and body producer feed this reader in the cross-package
        // pluginAvailability.hydration.composed.test.ts keeper.
        const bodyReads: string[][] = [];
        const identityReads: string[] = [];
        let exact = response([]);
        const store = createPluginAccountAvailabilityReaderStore({
            loadEventDeclarationIntent: async (_scope, pluginId) => { identityReads.push(pluginId); return exact; },
            loadDeclarationBodies: async (_scope, _pluginId, digests) => {
                bodyReads.push([...digests]);
                return [full, smaller].filter(manifest => digests.includes(digestOf(manifest)))
                    .map(manifest => ({ declarationDigestSha256: digestOf(manifest), manifest }));
            },
        });
        const publish = (machineDeclarations: readonly ReturnType<typeof entry>[]) => {
            exact = { ...response(machineDeclarations), availabilityCursor: exact.availabilityCursor + 1 };
            const { currentDeclaration: _current, machineDeclarations: _machines, ...facts } = exact;
            store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: full.id, response: omitDeclarations ? facts : exact }] }) });
        };
        publish([entry('machine-a')]);
        const reader = store.bind(scope);
        const request = { pluginId: full.id, version: full.version, eventLocalId: 'changed', sourceContractVersion: 1,
            machineId: 'machine-a', machineInstallationId: 'machine-a-installation' };
        expect(reader.readCurrentAutomationEventContribution(request)).toBeNull();
        expect(identityReads).toEqual([]);
        await Promise.all([
            reader.ensureAutomationEventDeclarations({ pluginId: full.id, machineId: 'machine-a' }),
            reader.ensureAutomationEventDeclarations({ pluginId: full.id, machineId: 'machine-a' }),
        ]);
        expect(reader.readCurrentAutomationEventContribution(request)).not.toBeNull();
        publish([entry('machine-a'), entry('machine-b', smaller)]);
        await reader.ensureAutomationEventDeclarations({ pluginId: full.id, machineId: 'machine-b' });
        expect(reader.readCurrentAutomationEventContribution(request)).not.toBeNull();
        expect(reader.readCurrentAutomationEventContribution({ ...request,
            machineId: 'machine-b', machineInstallationId: 'machine-b-installation' })).toBeNull();
        expect(reader.readCurrentAutomationEventContribution({ ...request,
            machineInstallationId: 'replaced-installation' })).toBeNull();
        expect(reader.readCurrentAutomationEventContribution({ ...request, machineId: 'absent-machine' })).toBeNull();
        publish([entry('machine-a', smaller), entry('machine-b')]);
        expect(reader.readCurrentAutomationEventContribution(request)).toBeNull();
        await reader.ensureAutomationEventDeclarations({ pluginId: full.id, machineId: 'machine-b' });
        expect(reader.readCurrentAutomationEventContribution({ ...request,
            machineId: 'machine-b', machineInstallationId: 'machine-b-installation' })).not.toBeNull();
        const legacy = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...base,
            intent: { ...base.intent, desiredVersion: null }, release: null, currentDeclaration: entry('machine-a').declaration });
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: full.id, response: legacy }] }) });
        expect(reader.readCurrentAutomationEventContribution(request)).not.toBeNull();
        // Each digest was read once, however many Machines and publications named it.
        expect(bodyReads).toEqual([[digestOf(full)], [digestOf(smaller)]]);
        expect(identityReads).toEqual(omitDeclarations ? [full.id, full.id, full.id] : []);
    });

    it('publishes a plugin lifecycle only when its observed facts change', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const response = intentRead();
        const initial = snapshot({ intentReads: [{ pluginId: 'com.acme.fixture', response }] });
        store.replace({ scope, snapshot: initial });
        const reader = store.bind(scope);
        const changed = vi.fn();
        const stop = reader.subscribe(changed, 'com.acme.fixture');
        onTestFinished(stop);
        for (let arrival = 1; arrival <= 24; arrival++) {
            store.replace({ scope, snapshot: { ...initial, availabilityCursor: 42 + arrival,
                intentReads: [{ pluginId: 'com.acme.fixture', response: { ...response, availabilityCursor: 42 + arrival } }] } });
        }
        expect(changed).toHaveBeenCalledTimes(0);
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 67,
            intentReads: [{ pluginId: 'com.acme.fixture', response: { ...response,
                availabilityCursor: 67, intent: { ...response.intent!, enabled: false } } }] } });
        expect(changed).toHaveBeenCalledTimes(1);
        store.clear();
        expect(changed).toHaveBeenCalledTimes(2);
        store.replace({ scope: { ...scope, accountId: 'account-other' }, snapshot: initial });
        expect(changed).toHaveBeenCalledTimes(2);
        store.replace({ scope, snapshot: initial });
        expect(changed).toHaveBeenCalledTimes(3);
        stop();
        store.clear();
        expect(changed).toHaveBeenCalledTimes(3);
    });

    it('reads desired Account enablement without requiring a release, declaration or Machine materialization', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const reader = store.bind(scope);
        const pluginId = 'com.acme.fixture';
        expect(reader.readCurrentAccountEnablement(pluginId)).toBeNull();
        store.replace({ scope, snapshot: snapshot({ intentReads: [] }), intentCensusIncomplete: true });
        expect(reader.readCurrentAccountEnablement(pluginId)).toBeNull();
        const incompleteObservation = reader.getObservationSnapshot();
        store.replace({ scope, snapshot: snapshot({ intentReads: [] }) });
        expect(reader.readCurrentAccountEnablement(pluginId)).toBe(true);
        expect(reader.getObservationSnapshot()).not.toBe(incompleteObservation);
        const disabled = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...intentRead(), availabilityCursor: 44,
            intent: { ...intentRead().intent!, desiredVersion: null, enabled: false }, release: null, uiArtifacts: [], packageAssets: [] });
        store.replace({ scope, snapshot: snapshot({ availabilityCursor: 44, intentReads: [{ pluginId, response: disabled }],
            materializations: [], snapshots: [] }) });
        expect(reader.readCurrentAccountEnablement(pluginId)).toBe(false);
        expect(store.bind({ ...scope, accountId: 'another-account' }).readCurrentAccountEnablement(pluginId)).toBeNull();
    });

    it.each([false, true])('publishes targeted contributor changes only to the affected plugin observation (thin=%s)', (thin) => {
        const base = snapshot();
        const source = { ...base.materializations[0]!, enabled: true, trustState: 'trusted' as const,
            declaredManifest: PluginPortableReleaseManifestV1Schema.parse({
                ...intentRead().release!.normalizedManifest, contributes: {
                    actions: [{ id: 'read', title: 'Read', scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe',
                        execution: { target: 'daemon' } }],
                    targetedPluginContributions: [{ id: 'source', target: { pluginId: 'acme.target', pointId: 'sources' },
                        protocol: { id: 'sources', version: 1 }, operations: { read: 'read' } }],
                },
            }) };
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [{ pluginId: source.pluginId,
            pluginVersion: source.version, displayName: 'Source', packageName: '@acme/source',
            normalizedManifest: source.declaredManifest, entriesById: {} }] });
        const reader = store.bind(scope);
        const publish = (input: typeof source) => {
            const row = thin ? { ...input, sourceClass: 'bundledFirstParty' as const, portableRelease: false,
                declaredManifest: undefined } : input;
            return store.replace({ scope, snapshot: { ...base,
                materializations: [row], snapshots: [{ serverIdentityId: row.serverIdentityId,
                    machineId: row.machineId, materializations: [row] }] } });
        };
        publish(source);
        const target = reader.getObservationSnapshot('acme.target');
        const unrelated = reader.getObservationSnapshot('acme.unrelated');
        expect(target).not.toBeNull();
        for (let index = 1; index <= 5; index += 1) {
            publish({ ...source, observedAt: source.observedAt + index });
            expect(reader.getObservationSnapshot('acme.target')).toBe(target);
            expect(reader.getObservationSnapshot('acme.unrelated')).toBe(unrelated);
        }
        publish({ ...source, enabled: false });
        expect(reader.getObservationSnapshot('acme.target')).not.toBe(target);
        expect(reader.getObservationSnapshot('acme.unrelated')).toBe(unrelated);
        publish({ ...source, declaredManifest: { ...source.declaredManifest,
            contributes: { ...source.declaredManifest.contributes, targetedPluginContributions: [] } } });
        expect(reader.getObservationSnapshot('acme.target')).not.toBe(target);
    });
    it('notifies a targeted reader when an Account contributor is withdrawn', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const response = intentRead();
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...response.release!.normalizedManifest, contributes: {
                actions: [{ id: 'read', title: 'Read', scopes: ['global'], surfaces: ['ui'], placementBindings: [], dangerLevel: 'safe',
                    execution: { target: 'daemon' } }],
                targetedPluginContributions: [{ id: 'source', target: { pluginId: 'acme.target', pointId: 'sources' },
                    protocol: { id: 'sources', version: 1 }, operations: { read: 'read' } }],
            },
        });
        const publish = (enabled: boolean) => store.replace({ scope, snapshot: snapshot({ materializations: [], snapshots: [],
            intentReads: [{ pluginId: manifest.id, response: { ...response, intent: { ...response.intent!, enabled },
                release: { ...response.release!, normalizedManifest: manifest } } }] }) });
        publish(true);
        expect(store.bind(scope).readCurrentAccountExecutionDeclarations().some(row => row.manifest.id === manifest.id)).toBe(true);
        const changed = vi.fn();
        onTestFinished(store.bind(scope).subscribe(changed, 'acme.target'));
        publish(false);
        expect(changed).toHaveBeenCalledTimes(1);
    });
    it('retains inline translation bundles while reference-based Resources are introduced', () => {
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...intentRead(), release: { ...intentRead().release!, normalizedManifest: {
                ...intentRead().release!.normalizedManifest,
                contributes: { ui: { translations: [
                    { locale: 'en', messages: { label: 'Hello', fallback: 'English fallback' } },
                    { locale: 'fr', messages: { label: 'Bonjour' } },
                ] } },
            } }, uiArtifacts: [],
        });
        const reader = createPluginAccountAvailabilityReader({ scope,
            snapshot: snapshot({ intentReads: [{ pluginId: 'com.acme.fixture', response }], materializations: [], snapshots: [] }),
        });
        expect(reader.readAccountUiProjection()?.translationsByPluginId['com.acme.fixture']).toMatchObject({
            locales: ['en', 'fr'], bundles: { en: { label: 'Hello', fallback: 'English fallback' }, fr: { label: 'Bonjour' } },
        });
    });

    it.each([false, true])('projects packaged JSON Resources and their selected custody without requiring executable Account contributions (Machine Resource: %s)', (machineResource) => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...intentRead().release!.normalizedManifest,
            contributes: {
                resources: [{ id: 'locale-en', kind: 'asset', path: 'assets/i18n/en.json', contentType: 'application/json' },
                    ...(machineResource ? [{ id: 'live-status', source: 'dynamic', kind: 'config', scope: 'global', contentType: 'application/json' }] : [])],
                ui: { translations: [{ locale: 'en', resourceId: 'locale-en' }] },
            },
        });
        const archive = createPackageAssetArchiveV1({ manifest, files: [{ path: 'assets/i18n/en.json', bytes: new TextEncoder().encode('{"label":"Hello"}') }] });
        if (!archive) throw new Error('Missing fixture archive');
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...intentRead(), release: { ...intentRead().release!, normalizedManifest: manifest, packageAssetArchive: archive.descriptor }, uiArtifacts: [],
        });
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: manifest.id, response }], materializations: [], snapshots: [] }) });
        const reader = store.bind(scope);
        const selected = reader.readCurrentAccountExecution(manifest.id);
        if (selected.kind !== 'available') throw new Error('Missing selected Account declaration');
        const model = reader.readAccountUiProjection();
        expect(model?.resourcesById[`${manifest.id}/locale-en`]).toMatchObject({
            id: 'locale-en', pluginId: manifest.id, occurrenceId: selected.custodyId,
            resourceKind: 'asset', path: 'assets/i18n/en.json', contentType: 'application/json',
            hostAccountOrigin: { ...scope, custodyId: selected.custodyId },
        });
        expect(model?.installedPackagesById[manifest.id]).toMatchObject({ enabled: true, occurrenceId: selected.custodyId });
        expect(model?.installedPackagesById[manifest.id]?.resourceDeclarationsComplete).toBe(machineResource ? undefined : true);
        expect(model?.translationsByPluginId[manifest.id]).toMatchObject({ resourceIdsByLocale: { en: 'locale-en' } });
        store.retire([manifest.id]);
        expect(reader.readAccountUiProjection()?.resourcesById[`${manifest.id}/locale-en`]).toBeUndefined();
    });

    it('publishes stable semantic UI inputs while observations advance and real declaration/lifecycle changes remain visible', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const reader = store.bind(scope);
        expect(reader.readUiProjectionInputs).toEqual(expect.any(Function));
        expect(reader.readUiProjectionInputs()).toBeNull();
        const base = snapshot();
        const materialization = PluginMachineMaterializationV1Schema.parse({
            ...base.materializations[0], portableRelease: false, sourceClass: 'localPath',
            enabled: true, trustState: 'trusted',
            declaredManifest: intentRead().release!.normalizedManifest, declaredUiEntries: {},
        });
        const value = snapshot({ materializations: [materialization],
            snapshots: [{ ...base.snapshots[0]!, materializations: [materialization] }],
        });
        store.replace({ scope, snapshot: value });
        const first = reader.readUiProjectionInputs();
        expect(first?.installedPlugins?.[0]?.installations[0]?.declaration?.id).toBe('com.acme.fixture');
        const notification = vi.fn();
        const unsubscribe = store.subscribe(notification);
        let observation = reader.getObservationSnapshot();
        const pluginObservation = reader.getObservationSnapshot(materialization.pluginId);
        for (let index = 1; index <= 20; index += 1) {
            const row = { ...materialization, observedAt: materialization.observedAt + index };
            store.replace({ scope, snapshot: { ...value, availabilityCursor: 42 + index,
                materializations: [row], snapshots: [{ ...value.snapshots[0]!, materializations: [row] }],
            } });
            expect(reader.readUiProjectionInputs()).toBe(first);
            expect(reader.getObservationSnapshot()).not.toBe(observation);
            observation = reader.getObservationSnapshot();
            // Observation time is a clock: the plugin's own observation keeps identity.
            expect(reader.getObservationSnapshot(materialization.pluginId)).toBe(pluginObservation);
            expect(reader.readMaterializations()).toMatchObject({ availabilityCursor: 42 + index,
                materializations: [{ observedAt: materialization.observedAt + index }],
            });
        }
        expect(notification).toHaveBeenCalledTimes(20);
        const changed = { ...materialization, declaredManifest: { ...materialization.declaredManifest!, displayName: 'Changed external declaration' } };
        store.replace({ scope, snapshot: { ...value, materializations: [changed] } });
        const declared = reader.readUiProjectionInputs();
        expect(declared).not.toBe(first);
        expect(declared?.installedPlugins?.[0]?.installations[0]?.declaration?.displayName).toBe('Changed external declaration');
        store.replace({ scope, snapshot: { ...value, materializations: [{ ...changed, trustState: 'revoked' }] } });
        const revoked = reader.readUiProjectionInputs();
        expect(revoked).not.toBe(declared);
        expect(revoked?.materializations[0]?.trustState).toBe('revoked');
        store.retire([materialization.pluginId]);
        expect(reader.readUiProjectionInputs()).not.toBe(revoked);
        store.replace({ scope: { ...scope, accountId: 'account-b' }, snapshot: value });
        expect(reader.readUiProjectionInputs()).toBeNull();
        store.clear();
        expect(store.bind({ ...scope, accountId: 'account-b' }).readUiProjectionInputs()).toBeNull();
        unsubscribe();
    });

    it('keeps equal replacement publications quiet while publishing cursor, refresh-status and scope changes', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const createSnapshot = () => snapshot({ intentReads: [{ pluginId: 'com.acme.fixture', response: intentRead() }] });
        store.replace({ scope, snapshot: createSnapshot() });
        const reader = store.bind(scope);
        const previous = store.getSnapshot();
        const observation = reader.getObservationSnapshot();
        const notify = vi.fn();
        const unsubscribe = store.subscribe(notify);

        store.replace({ scope: { ...scope }, snapshot: createSnapshot() });
        expect(notify).not.toHaveBeenCalled();
        expect(store.getSnapshot()).toBe(previous);
        expect(reader.getObservationSnapshot()).toBe(observation);

        store.replace({ scope, snapshot: createSnapshot(), failedPluginIds: ['com.acme.fixture'] });
        expect(notify).toHaveBeenCalledTimes(1);
        expect(store.getSnapshot()?.stalePluginIds).toEqual(['com.acme.fixture']);
        const failed = store.getSnapshot();
        store.replace({ scope, snapshot: createSnapshot(), failedPluginIds: ['com.acme.fixture'] });
        expect(notify).toHaveBeenCalledTimes(1);
        expect(store.getSnapshot()).toBe(failed);

        store.replace({ scope, snapshot: createSnapshot() });
        expect(notify).toHaveBeenCalledTimes(2);
        store.replace({ scope, snapshot: { ...createSnapshot(), availabilityCursor: 43 } });
        expect(notify).toHaveBeenCalledTimes(3);
        expect(reader.getObservationSnapshot()).not.toBe(observation);
        store.replace({ scope: { ...scope, accountId: 'account-b' }, snapshot: createSnapshot() });
        expect(notify).toHaveBeenCalledTimes(4);
        expect(reader.readMaterializations()).toEqual({ kind: 'unavailable', code: 'account_availability_scope_mismatch' });
        unsubscribe();
    });

    it('publishes empty inventory census transitions without manufacturing a loaded projection before admission', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const reader = store.bind(scope);
        expect(reader.readUiProjectionInputs).toEqual(expect.any(Function));
        const empty = snapshot({ materializations: [], snapshots: [], inventoryComplete: false });
        store.replace({ scope, snapshot: empty });
        const incomplete = reader.readUiProjectionInputs();
        expect(incomplete).toMatchObject({ materializations: [], installedPlugins: [], accountUiProjection: null });
        store.replace({ scope, snapshot: { ...empty, inventoryComplete: true } });
        expect(reader.readUiProjectionInputs()).not.toBe(incomplete);
        const complete = reader.readUiProjectionInputs();
        store.replace({ scope, snapshot: { ...empty, inventoryComplete: true, availabilityCursor: 43 } });
        expect(reader.readUiProjectionInputs()).toBe(complete);
        let cursor = 43;
        for (const inventoryComplete of [undefined, true, undefined]) {
            store.replace({ scope, snapshot: snapshot({ materializations: [], snapshots: [],
                availabilityCursor: ++cursor,
                ...(inventoryComplete === undefined ? {} : { inventoryComplete }),
            }) });
            expect(reader.readUiProjectionInputs()).toBe(complete);
        }
        store.replace({ scope, snapshot: { ...empty, availabilityCursor: ++cursor } });
        const incompleteAgain = reader.readUiProjectionInputs();
        expect(incompleteAgain).not.toBe(complete);
        store.replace({ scope, snapshot: snapshot({ materializations: [], snapshots: [], availabilityCursor: ++cursor }) });
        expect(reader.readUiProjectionInputs()).not.toBe(incompleteAgain);
        store.clear();
        expect(reader.readUiProjectionInputs()).toBeNull();
    });

    it('publishes retirement and clearing once per real transition and restores retired authority on replacement', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const notify = vi.fn();
        const unsubscribe = store.subscribe(notify);
        store.clear();
        expect(notify).not.toHaveBeenCalled();
        const value = snapshot({ intentReads: [{ pluginId: 'com.acme.fixture', response: intentRead() }] });
        store.replace({ scope, snapshot: value });
        const reader = store.bind(scope);
        store.retire(['com.acme.fixture']);
        const retired = store.getSnapshot();
        expect(notify).toHaveBeenCalledTimes(2);
        expect(reader.readCurrentSettingsDeclaration({ pluginId: 'com.acme.fixture' }).kind).toBe('unavailable');
        store.retire(['com.acme.fixture']);
        expect(notify).toHaveBeenCalledTimes(2);
        expect(store.getSnapshot()).toBe(retired);
        store.replace({ scope, snapshot: value });
        expect(notify).toHaveBeenCalledTimes(3);
        expect(reader.readCurrentSettingsDeclaration({ pluginId: 'com.acme.fixture' }).kind).toBe('available');
        store.clear();
        expect(notify).toHaveBeenCalledTimes(4);
        expect(reader.getObservationSnapshot()).toBeNull();
        store.clear();
        expect(notify).toHaveBeenCalledTimes(4);
        unsubscribe();
    });

    it('carries admitted materialization declarations through 24 observation arrivals without parsing them again', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const rows = Array.from({ length: 66 }, (_, index) => PluginMachineMaterializationV1Schema.parse({
            ...snapshot().materializations[0]!, pluginId: `acme.admission-${index}`, materializationId: `install-${index}`,
            declaredManifest: { ...intentRead().release!.normalizedManifest, id: `acme.admission-${index}` }, declaredUiEntries: {},
        }));
        const publish = (materializations: typeof rows, availabilityCursor: number) => store.replace({ scope, snapshot: {
            availabilityCursor, intentReads: [], materializations,
            snapshots: [{ serverIdentityId: 'srv_fixture', machineId: 'machine-1', materializations }],
        } });
        publish(rows, 1);
        const admitted = store.bind(scope).readMaterializations();
        if (admitted.kind !== 'available') throw new Error('Expected admitted materializations');
        const parse = vi.spyOn(PluginManifestV2LoadSchema, 'parse');
        onTestFinished(() => parse.mockRestore());
        for (let arrival = 1; arrival <= 24; arrival++) {
            publish(admitted.materializations.map(row => ({ ...row, observedAt: row.observedAt + arrival })), arrival + 1);
        }
        expect(parse).toHaveBeenCalledTimes(0);
        const fresh = admitted.materializations.map((row, index) => index === 17
            ? { ...row, declaredManifest: { ...row.declaredManifest!, displayName: 'New declaration' } } : row);
        publish(fresh, 26);
        expect(parse).toHaveBeenCalledTimes(0);
        expect(store.bind(scope).readInstalledPlugins()).toMatchObject({ kind: 'available', plugins: expect.arrayContaining([
            expect.objectContaining({ pluginId: fresh[17]!.pluginId, installations: [expect.objectContaining({
                declaration: expect.objectContaining({ displayName: 'New declaration' }),
            })] }),
        ]) });
    });

    it('publishes admitted declarations across 66 plugins and 148 Machines without parsing them again', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const base = snapshot().materializations[0]!;
        const manifests = Array.from({ length: 66 }, (_, index) => ({
            ...intentRead().release!.normalizedManifest, id: `acme.fleet-${index}`,
        }));
        const machineSnapshots = Array.from({ length: 148 }, (_, machine) => ({
            serverIdentityId: 'srv_fixture', machineId: `machine-${machine}`,
            materializations: manifests.map(manifest => ({ ...base, machineId: `machine-${machine}`,
                pluginId: manifest.id, materializationId: `${machine}:${manifest.id}`,
                declaredManifest: manifest,
            })),
        }));
        const parse = vi.spyOn(PluginManifestV2LoadSchema, 'parse');
        const projectDeclarations = vi.spyOn(uiProjection, 'normalizePluginInstalledUiDeclarations');
        onTestFinished(() => { parse.mockRestore(); projectDeclarations.mockRestore(); });
        store.replace({ scope, snapshot: { availabilityCursor: 1, intentReads: [],
            materializations: machineSnapshots.flatMap(machine => machine.materializations), snapshots: machineSnapshots } });
        expect.soft(parse).toHaveBeenCalledTimes(0);
        expect.soft(projectDeclarations.mock.calls.filter(([, , , registrySources]) => registrySources !== undefined),
            'normalized declaration bodies across identical Machine replicas').toHaveLength(manifests.length);
        const installed = store.bind(scope).readInstalledPlugins();
        if (installed.kind !== 'available') throw new Error('Expected the entire installed fleet');
        const replicas = installed.plugins.find(plugin => plugin.pluginId === manifests[0]!.id)!.installations;
        expect(replicas).toHaveLength(machineSnapshots.length);
        expect(replicas.map(row => row.uiModel.installedPackagesById[manifests[0]!.id]?.source.locator))
            .toEqual(machineSnapshots.map(machine => machine.materializations[0]!.materializationId));
        parse.mockClear();
        const admitted = store.bind(scope).readMaterializations();
        if (admitted.kind !== 'available') throw new Error('Expected admitted fleet');
        // The new Machine carries already-admitted declarations.
        const added = admitted.materializations.filter(row => row.machineId === 'machine-0').map(row => ({
            ...row, machineId: 'machine-added', materializationId: `added:${row.pluginId}`,
        }));
        const publish = (rows: typeof added, availabilityCursor: number) => store.replace({ scope, snapshot: {
            availabilityCursor, intentReads: [], materializations: [...admitted.materializations, ...rows], snapshots: [],
        } });
        publish(added, 2);
        expect.soft(parse).toHaveBeenCalledTimes(0);
        for (let render = 0; render < 157; render++) {
            store.bind(scope).readUiProjectionInputs();
            store.bind(scope).readMaterializations();
        }
        expect.soft(parse).toHaveBeenCalledTimes(0);
        publish(added.map((row, index) => index === 17 ? { ...row,
            declaredManifest: { ...row.declaredManifest!, displayName: 'Changed declaration' },
        } : row), 3);
        expect(parse).toHaveBeenCalledTimes(0);
    });

    it('bounds cold-to-settled publication at 66 bundled plugins without eagerly compiling unopened contribution points', () => {
        const uiPackage: { dependencies: Record<string, string> } = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
        const packages = Object.keys(uiPackage.dependencies).filter(name => name.startsWith('@happier-dev/plugins-'));
        const corpus = packages.map(packageName => {
            // The package filesystem is the boundary; use the real bundled manifest corpus.
            const packageId = packageName.slice('@happier-dev/plugins-'.length);
            const path = resolve('../../apps/cli/assets/bundled-plugin-manifests', `${packageId}.json`);
            const parsed = PluginManifestV2LoadSchema.safeParse(readIndexedBundledDeclarationManifest(path));
            if (!parsed.success) throw new Error(`Bundled manifest ${packageName} rejected`, { cause: parsed.error });
            const manifest = parsed.data;
            return { pluginId: manifest.id, pluginVersion: manifest.version, packageName,
                displayName: typeof manifest.displayName === 'string' ? manifest.displayName : manifest.displayName.fallback,
                normalizedManifest: manifest, entriesById: projectPluginPortableUiDeclarationsV1(manifest) };
        });
        expect(corpus.length).toBe(packages.length);
        expect(corpus.length).toBeGreaterThan(0);
        // Match the reported 66-row inventory with real bundled declaration
        // shapes, retaining the full current corpus before repeating peers.
        const bundles = Array.from({ length: 66 }, (_, index) => {
            const source = corpus[index % corpus.length]!;
            const pluginId = index < corpus.length ? source.pluginId : `acme.cold-${index}`;
            // Namespace repeated package fixtures completely, including their
            // qualified Resource references, then admit them through the schema.
            const manifest = index < corpus.length ? source.normalizedManifest
                : PluginPortableReleaseManifestV1Schema.parse(JSON.parse(
                    JSON.stringify(source.normalizedManifest).replaceAll(source.pluginId, pluginId)));
            return { ...source, pluginId, normalizedManifest: manifest,
                entriesById: projectPluginPortableUiDeclarationsV1(manifest) };
        });
        const parse = vi.spyOn(PluginJsonSchemaV2Schema, 'safeParse');
        const unionWork: Array<{ mock: { calls: readonly unknown[] }; mockRestore(): void }> = [];
        const createUnion = projectionUnion.createPluginUiProjectionUnionPublication;
        // Instrument each actual owner's method before its first publication.
        // The real factory and every union/domain decision still execute.
        const unionFactory = vi.spyOn(projectionUnion, 'createPluginUiProjectionUnionPublication').mockImplementation(() => {
            const union = createUnion();
            unionWork.push(vi.spyOn(union, 'publish'));
            return union;
        });
        const shell = createAppShellPluginUiProjectionPublication();
        let publications = 0;
        const stop = shell.subscribe(() => { publications++; });
        onTestFinished(() => { stop(); shell.dispose(); unionFactory.mockRestore();
            for (const work of unionWork) work.mockRestore(); parse.mockRestore(); });
        let acquisitions = 0;
        const store = createPluginAccountAvailabilityReaderStore({ loadHostBundledUi: () => { acquisitions++; return bundles; } });
        const empty = { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] };
        store.replace({ scope, snapshot: empty });
        const coldSchemaPasses = parse.mock.calls.length;
        expect.soft(coldSchemaPasses).toBe(0);
        expect(acquisitions).toBe(1);
        const reader = store.bind(scope);
        const inputs = reader.readUiProjectionInputs();
        const sources = { accountLifetime: null, availabilityInputs: inputs, hostBundledUiEnabled: true,
            activeServerId: scope.serverId, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: [], selectableMachineIds: [] };
        shell.publishSources(sources);
        const unions = () => unionWork.reduce((count, work) => count + work.mock.calls.length, 0);
        expect(publications).toBe(1);
        expect(unions()).toBe(1);
        for (let arrival = 0; arrival < 24; arrival++) {
            store.replace({ scope, snapshot: empty });
            reader.readCurrentAccountExecutionDeclarations();
            expect(reader.readUiProjectionInputs()).toBe(inputs);
            shell.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
        }
        expect(publications).toBe(1);
        expect(unions()).toBe(1);
        expect(parse).toHaveBeenCalledTimes(coldSchemaPasses);
        const otherScope = { ...scope, accountId: 'bundled-account-b' };
        store.replace({ scope: otherScope, snapshot: empty });
        const otherReader = store.bind(otherScope);
        expect(otherReader.readCurrentAccountExecutionDeclarations()).toHaveLength(bundles.length);
        shell.publishSources({ ...sources, availabilityInputs: otherReader.readUiProjectionInputs() });
        expect(publications).toBe(2);
        expect(unions()).toBe(2);
        expect(reader.readUiProjectionInputs()).toBeNull();
        expect(acquisitions).toBe(1);
        expect(parse).toHaveBeenCalledTimes(coldSchemaPasses);
        const disabledId = bundles[0]!.pluginId;
        const disabled = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...intentRead(), release: null,
            uiArtifacts: [], packageAssets: [], intent: { ...intentRead().intent!, pluginId: disabledId, enabled: false } });
        store.replace({ scope: otherScope, snapshot: { ...empty, availabilityCursor: 2,
            intentReads: [{ pluginId: disabledId, response: disabled }] } });
        shell.publishSources({ ...sources, availabilityInputs: otherReader.readUiProjectionInputs() });
        expect(publications).toBe(3);
        expect(unions()).toBe(3);
        expect(otherReader.readCurrentAccountExecution(disabledId).kind).toBe('unavailable');
        expect(acquisitions).toBe(1);
        expect(parse).toHaveBeenCalledTimes(coldSchemaPasses);
        const point = otherReader.readCurrentAccountExecutionDeclarations()
            .flatMap(selected => selected.manifest.contributes.pluginContributionPoints).flatMap(point => point.protocols)[0];
        if (!point) throw new Error('Bundled corpus must contain a real contribution point');
        const semantics = rehydratePluginContributionPointSemanticsV1(point);
        expect(semantics).not.toBeNull();
        const demandedSchemaPasses = parse.mock.calls.length;
        expect(demandedSchemaPasses).toBeGreaterThan(coldSchemaPasses);
        expect(rehydratePluginContributionPointSemanticsV1(point)).not.toBeNull();
        expect(parse).toHaveBeenCalledTimes(demandedSchemaPasses);
        console.info('PLUGPROJPERF bundled cost contract', { plugins: bundles.length, arrivals: 24,
            initialAcquisitions: acquisitions, laterAcquisitions: acquisitions - 1, coldSchemaPasses,
            publications, unions: unions(), demandedSchemaPasses });
    });

    it('reads each demanded declaration once across overlapping opens and fences Account replacement', async () => {
        const loaded: string[] = [];
        const target = 'com.acme.first';
        const sources = Array.from({ length: 9 }, (_, index) => `com.acme.source-${index}`);
        const demanded = [target, ...sources];
        const unrelated = 'com.acme.second';
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'account-actions', tier: 'reactNative',
            entry: 'react-native/account-actions/entry.cjs.bundle', digest: artifactDigest,
            files: [{ relativePath: 'react-native/account-actions/entry.cjs.bundle', digest: artifactDigest, byteSize: 1 }],
            builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
        const bundles = [...demanded, unrelated].map(pluginId => {
            const contributesToTarget = sources.includes(pluginId);
            const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId,
                version: '1.0.0', displayName: pluginId, runtime: { apiVersion: 1 }, contributes: {
                    actions: [{ id: 'read', title: 'Read', surfaces: ['ui'], scopes: ['global'], placementBindings: [], dangerLevel: 'safe',
                        execution: { target: 'account', account: { artifactId: graph.artifactId, exportName: 'activate' } },
                        inputSchema: { type: 'object', additionalProperties: false } }],
                    ...(contributesToTarget ? { targetedPluginContributions: [{ id: 'source',
                        target: { pluginId: target, pointId: 'sources' }, protocol: { id: 'sources', version: 1 },
                        operations: { read: 'read' } }] } : {}),
                    ui: { renderers: [{ id: 'body', kind: 'reactNative', artifact: 'body' }],
                        views: [{ id: 'page', container: 'appPage', target: { kind: 'app' }, renderer: 'body', title: pluginId }] },
                } });
            const declaration = { pluginId, pluginVersion: manifest.version, packageName: `@acme/${pluginId}`,
                displayName: pluginId, normalizedManifest: manifest, artifactGraphs: [graph], entriesById: projectPluginPortableUiDeclarationsV1(manifest) };
            return { pluginId, pluginVersion: manifest.version, packageName: declaration.packageName,
                displayName: pluginId, entriesById: declaration.entriesById, artifactGraphs: [graph],
                ...(contributesToTarget ? { targetedPluginIds: [target] } : {}),
                presentationManifest: { ...manifest, contributes: { ...manifest.contributes,
                    actions: manifest.contributes.actions.map(({ inputSchema: _schema, ...action }) => action) } },
                loadDeclaration: async () => { loaded.push(pluginId); return declaration; } };
        });
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: bundles });
        const empty = snapshot({ intentReads: [], materializations: [], snapshots: [] });
        store.replace({ scope, snapshot: empty });
        const reader = store.bind(scope);
        expect(Object.keys(reader.readAccountUiProjection()?.surfacePlacementsById ?? {})).toHaveLength(bundles.length);
        expect(loaded).toEqual([]);
        expect(reader.readCurrentArtifact({ pluginId: 'com.acme.first', contributionId: 'read', tier: 'reactNative', platform: 'web' }))
            .toMatchObject({ kind: 'available', artifact: { digest: artifactDigest } });
        expect(loaded).toEqual([]);
        await Promise.all([reader.ensureCurrentAccountExecution(target), reader.ensureAccountTargetDeclarations(target),
            reader.ensureAccountTargetDeclarations(target)]);
        expect([...loaded].sort()).toEqual([...demanded].sort());
        expect(reader.readCurrentAccountExecutionDeclarations().map(row => row.manifest.id)).toEqual([...demanded].sort());
        expect(reader.readCurrentAccountExecution(unrelated).kind).toBe('unavailable');
        store.replace({ scope: { ...scope, accountId: 'other' }, snapshot: empty });
        expect((await reader.ensureCurrentAccountExecution(unrelated)).kind).toBe('unavailable');
        expect(loaded).toHaveLength(demanded.length);
    });

    it.each([true, false])('fulfills one bundled declaration without revisiting unrelated Machine census rows (presentation schemas: %s)', async (presentationIncludesSchemas) => {
        const pluginIds = Array.from({ length: 100 }, (_, index) => `com.acme.census-${String(index).padStart(3, '0')}`);
        const demandedPluginId = pluginIds[0]!;
        const targetPluginId = pluginIds[1]!;
        const loaded: string[] = [];
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'account-actions', tier: 'reactNative',
            entry: 'react-native/account-actions/entry.cjs.bundle', digest: artifactDigest,
            files: [{ relativePath: 'react-native/account-actions/entry.cjs.bundle', digest: artifactDigest, byteSize: 1 }],
            builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
        const bundles = pluginIds.map(pluginId => {
            const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId,
                version: '1.0.0', displayName: pluginId, runtime: { apiVersion: 1 }, contributes: {
                    actions: [{ id: 'read', title: 'Read', surfaces: ['ui'], scopes: ['global'], placementBindings: [], dangerLevel: 'safe',
                        execution: { target: 'account', account: { artifactId: graph.artifactId, exportName: 'activate' } },
                        inputSchema: { type: 'object', additionalProperties: false } }],
                    ...(pluginId === demandedPluginId ? { targetedPluginContributions: [{ id: 'source',
                        target: { pluginId: targetPluginId, pointId: 'sources' }, protocol: { id: 'sources', version: 1 },
                        operations: { read: 'read' } }] } : {}),
                    ui: { renderers: [{ id: 'body', kind: 'reactNative', artifact: 'body' }],
                        views: [{ id: 'page', container: 'appPage', target: { kind: 'app' }, renderer: 'body', title: pluginId }] },
                } });
            const declaration = { pluginId, pluginVersion: manifest.version, packageName: `@acme/census-${pluginId.slice(-3)}`,
                displayName: pluginId, normalizedManifest: manifest, artifactGraphs: [graph],
                entriesById: projectPluginPortableUiDeclarationsV1(manifest) };
            // Equal semantics isolate target readiness; the stripped variant also requires installed-schema publication.
            const presentationManifest = presentationIncludesSchemas ? manifest : { ...manifest, contributes: { ...manifest.contributes,
                actions: manifest.contributes.actions.map(({ inputSchema: _schema, ...action }) => action) } };
            return { ...declaration, normalizedManifest: undefined, presentationManifest,
                loadDeclaration: async () => { loaded.push(pluginId); return declaration; } };
        });
        const machineIds = Array.from({ length: 199 }, (_, index) => `machine-${index}`);
        const machineIdSet = new Set(machineIds);
        const materializations = Array.from({ length: 4_747 }, (_, index) => PluginMachineMaterializationV1Schema.parse({
            serverIdentityId: 'srv_fixture', machineId: machineIds[index % machineIds.length], materializationId: `install-${index}`,
            pluginId: pluginIds[index % pluginIds.length], version: '1.0.0', sourceClass: 'bundledFirstParty',
            portableRelease: false, enabled: true, trustState: 'trusted', observedAt: 1_700_000_000_000, uiArtifacts: [],
        }));
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: bundles });
        store.replace({ scope, snapshot: snapshot({ intentReads: [], materializations,
            snapshots: machineIds.map(machineId => ({ serverIdentityId: 'srv_fixture', machineId,
                materializations: materializations.filter(row => row.machineId === machineId) })) }) });
        const reader = store.bind(scope);
        if (!presentationIncludesSchemas) {
            // Clock-only replacement retains UI rows while the current admission owns newer census objects.
            const initialUi = reader.readUiProjectionInputs();
            const clocked = materializations.map(row => ({ ...row, observedAt: row.observedAt + 1 }));
            store.replace({ scope, snapshot: snapshot({ intentReads: [], materializations: clocked,
                snapshots: machineIds.map(machineId => ({ serverIdentityId: 'srv_fixture', machineId,
                    materializations: clocked.filter(row => row.machineId === machineId) })) }) });
            expect(reader.readUiProjectionInputs()).toBe(initialUi);
        }
        const before = reader.readUiProjectionInputs()!;
        const observations = new Map(pluginIds.map(pluginId => [pluginId, reader.getObservationSnapshot(pluginId)]));
        const notifications = new Map(pluginIds.map(pluginId => [pluginId, 0]));
        for (const pluginId of pluginIds) {
            onTestFinished(reader.subscribe(() => notifications.set(pluginId, notifications.get(pluginId)! + 1), pluginId));
        }
        expect(reader.readCurrentAccountExecution(demandedPluginId).kind).toBe('unavailable');
        if (!presentationIncludesSchemas) {
            expect(before.installedPlugins?.find(plugin => plugin.pluginId === demandedPluginId)?.installations[0]
                ?.declaration?.contributes.actions[0]?.inputSchema).toBeUndefined();
        }
        const affectedInstallations = materializations.filter(row => row.pluginId === demandedPluginId).length;
        const keyBuilds = new Map(pluginIds.map(pluginId => [pluginId, 0]));
        const originalStringify = JSON.stringify;
        // Observe native key serialization while preserving the real admission, projection, and comparison logic.
        const serialization = vi.spyOn(JSON, 'stringify').mockImplementation((...args) => {
            const value: unknown = args[0];
            if (Array.isArray(value) && value.length === 4 && value.every(item => typeof item === 'string')
                && keyBuilds.has(value[0]) && value[1] === 'srv_fixture' && machineIdSet.has(value[2])) {
                keyBuilds.set(value[0], keyBuilds.get(value[0])! + 1);
            }
            return originalStringify(...args);
        });
        onTestFinished(() => serialization.mockRestore());
        const startedAt = performance.now();
        const result = await reader.ensureCurrentAccountExecution(demandedPluginId);
        const elapsedMs = performance.now() - startedAt;
        const totalKeys = [...keyBuilds.values()].reduce((sum, count) => sum + count, 0);
        const unrelatedKeys = totalKeys - keyBuilds.get(demandedPluginId)!;
        const firstNotifications = [...notifications.values()].reduce((sum, count) => sum + count, 0);
        const repeatedResults = await Promise.all(Array.from({ length: 24 }, () => reader.ensureCurrentAccountExecution(demandedPluginId)));
        const repeatedKeys = [...keyBuilds.values()].reduce((sum, count) => sum + count, 0) - totalKeys;
        const repeatedNotifications = [...notifications.values()].reduce((sum, count) => sum + count, 0) - firstNotifications;
        serialization.mockRestore();
        const unrelatedNotifications = [...notifications].filter(([pluginId]) => pluginId !== demandedPluginId && pluginId !== targetPluginId)
            .reduce((sum, [, count]) => sum + count, 0);
        console.info('UNION-CHURN declaration census cost', { presentationIncludesSchemas, clockOnlyReplacement: !presentationIncludesSchemas,
            machines: machineIds.length, plugins: pluginIds.length,
            materializations: materializations.length, affectedInstallations, totalKeys, unrelatedKeys, elapsedMs,
            sourceNotifications: notifications.get(demandedPluginId), targetNotifications: notifications.get(targetPluginId), unrelatedNotifications,
            repeatedDemands: repeatedResults.length, repeatedKeys, repeatedNotifications });
        expect(result.kind).toBe('available');
        expect(repeatedResults.every(result => result.kind === 'available')).toBe(true);
        expect(repeatedKeys).toBe(0);
        expect(repeatedNotifications).toBe(0);
        expect(loaded).toEqual([demandedPluginId]);
        const after = reader.readUiProjectionInputs()!;
        expect(after.materializations).toBe(before.materializations);
        const fulfilled = after.installedPlugins?.find(plugin => plugin.pluginId === demandedPluginId);
        expect(fulfilled?.installations).toHaveLength(affectedInstallations);
        for (const installation of fulfilled?.installations ?? []) {
            expect(installation).toBeDefined();
            expect(installation.declaration?.contributes.actions[0]?.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
        }
        for (const plugin of before.installedPlugins ?? []) {
            if (plugin.pluginId !== demandedPluginId) {
                expect(after.installedPlugins?.find(row => row.pluginId === plugin.pluginId)).toBe(plugin);
            }
        }
        for (const pluginId of pluginIds) {
            if (pluginId === demandedPluginId || pluginId === targetPluginId) {
                expect(reader.getObservationSnapshot(pluginId)).not.toBe(observations.get(pluginId));
                expect(notifications.get(pluginId)).toBe(1);
            } else {
                expect(reader.getObservationSnapshot(pluginId)).toBe(observations.get(pluginId));
                expect(notifications.get(pluginId)).toBe(0);
            }
        }
        expect.soft(unrelatedKeys).toBe(0);
        // Match previous/current admission and UI order by canonical installation identity, only for affected rows.
        expect.soft(totalKeys).toBeLessThanOrEqual(4 * affectedInstallations);
    });

    it.each([1, 4])('derives only K Account declaration slices for K=%s demands across 100 plugins', async (demandCount) => {
        const pluginIds = Array.from({ length: 100 }, (_, index) => `com.acme.demand-${index}`);
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'account-actions', tier: 'reactNative',
            entry: 'react-native/account-actions/entry.cjs.bundle', digest: artifactDigest, files: [{ relativePath: 'react-native/account-actions/entry.cjs.bundle', digest: artifactDigest, byteSize: 1 }],
            builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
        const bundles = pluginIds.map(pluginId => {
            const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId, version: '1.0.0',
                displayName: pluginId, runtime: { apiVersion: 1 }, contributes: {
                    actions: [{ id: 'read', title: 'Read', surfaces: ['ui'], scopes: ['global'], placementBindings: [], dangerLevel: 'safe',
                        execution: { target: 'account', account: { artifactId: graph.artifactId, exportName: 'activate' } },
                        inputSchema: { type: 'object', additionalProperties: false } }],
                } });
            const declaration = { pluginId, pluginVersion: manifest.version, packageName: `@acme/demand-${pluginId.split('-').at(-1)}`,
                displayName: pluginId, normalizedManifest: manifest, artifactGraphs: [graph], entriesById: {} };
            return { ...declaration, normalizedManifest: undefined,
                presentationManifest: { ...manifest, contributes: { ...manifest.contributes,
                    actions: manifest.contributes.actions.map(({ inputSchema: _schema, ...action }) => action) } },
                loadDeclaration: async () => declaration };
        });
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: bundles });
        store.replace({ scope, snapshot: snapshot({ intentReads: [], snapshots: [], materializations: [] }) });
        const reader = store.bind(scope);
        const before = reader.readAccountUiProjection()!;
        let projectedEntries = 0;
        let censusSorts = 0;
        const normalize = uiProjection.normalizePluginInstalledUiDeclarations;
        // Instrument cost while running the real normalization and native sort unchanged.
        const derivations = vi.spyOn(uiProjection, 'normalizePluginInstalledUiDeclarations').mockImplementation(entries => {
            projectedEntries += Object.keys(entries).length;
            return normalize(entries);
        });
        const nativeSort = Array.prototype.sort;
        const sorts = vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: unknown[], compare) {
            if (this.length === pluginIds.length && this.every(value => typeof value === 'string' && pluginIds.includes(value))) censusSorts++;
            return nativeSort.call(this, compare);
        });
        onTestFinished(() => { derivations.mockRestore(); sorts.mockRestore(); });
        const publications = new Map(pluginIds.map(pluginId => [pluginId, 0]));
        for (const pluginId of pluginIds) onTestFinished(reader.subscribe(() => publications.set(pluginId, publications.get(pluginId)! + 1), pluginId));
        for (const pluginId of pluginIds.slice(0, demandCount)) {
            expect((await reader.ensureCurrentAccountExecution(pluginId)).kind).toBe('available');
            const key = `${pluginId}/read`;
            expect(reader.readAccountUiProjection()!.actionsById[key]?.accountActionDeclaration?.inputSchema).toMatchObject({ type: 'object' });
        }
        derivations.mockRestore(); sorts.mockRestore();
        console.info('AVAIL-CENSUS demand cost', { plugins: pluginIds.length, demandCount, projectedEntries, censusSorts,
            publications: [...publications.values()].reduce((sum, value) => sum + value, 0) });
        expect.soft(projectedEntries).toBe(demandCount);
        expect.soft(censusSorts).toBe(0);
        const after = reader.readAccountUiProjection()!;
        for (const [index, pluginId] of pluginIds.entries()) {
            expect(publications.get(pluginId)).toBe(index < demandCount ? 1 : 0);
            if (index >= demandCount) expect(after.actionsById[`${pluginId}/read`]).toBe(before.actionsById[`${pluginId}/read`]);
        }
    });

    it.each([1, 4, 20])('publishes one catalog render for %s separately arriving declarations', async (count) => {
        const source = PluginPortableReleaseManifestV1Schema.parse(readIndexedBundledDeclarationManifest(resolve('../../apps/cli/assets/bundled-plugin-manifests/machine-vercel.json')));
        const arrivals = Array.from({ length: count }, () => createDeferred<void>());
        const bundles = arrivals.map((arrival, index) => {
            const manifest = { ...source, id: `com.acme.catalog-${index}` };
            const declaration = { pluginId: manifest.id, pluginVersion: manifest.version,
                packageName: `@acme/catalog-${index}`, displayName: manifest.id,
                normalizedManifest: manifest, entriesById: projectPluginPortableUiDeclarationsV1(manifest) };
            return { ...declaration, normalizedManifest: undefined, hasMachineProvisioners: true,
                presentationManifest: { ...manifest, contributes: { ...manifest.contributes, machineProvisioners: [] } },
                loadDeclaration: async () => { await arrival.promise; return declaration; } };
        });
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: bundles });
        store.replace({ scope, snapshot: snapshot({ intentReads: [], snapshots: [], materializations: [] }) });
        const reader = store.bind(scope);
        let renders = 0;
        const hook = await renderHook(() => {
            renders++;
            return React.useSyncExternalStore(reader.subscribe, reader.readUiProjectionInputs);
        });
        onTestFinished(() => hook.unmount());
        const initialRenders = renders;
        let publications = 0;
        onTestFinished(reader.subscribe(() => { publications++; }));
        const demand = reader.ensureCurrentAccountExecutionDeclarations({ family: 'machineProvisioners' });
        const overlappingDemand = reader.ensureCurrentAccountExecutionDeclarations({ family: 'machineProvisioners' });
        // Separate real arrival turns, so React batching cannot hide per-declaration publications.
        for (const arrival of arrivals) await act(async () => { arrival.resolve(); await arrival.promise; });
        await act(async () => { expect(await demand).toMatchObject({ kind: 'available', declarations: expect.any(Array) }); });
        expect(await overlappingDemand).toEqual(await demand);
        expect(reader.readCurrentAccountExecutionDeclarations()).toHaveLength(count);
        expect.soft(publications).toBe(1);
        expect.soft(renders - initialRenders).toBe(1);
        await act(async () => { await reader.ensureCurrentAccountExecutionDeclarations({ family: 'machineProvisioners' }); });
        expect.soft(publications).toBe(1);
        expect.soft(renders - initialRenders).toBe(1);
    });

    it('retains successful catalog declarations when a sibling asset fails and retries only the failed asset', async () => {
        const source = PluginPortableReleaseManifestV1Schema.parse(readIndexedBundledDeclarationManifest(resolve('../../apps/cli/assets/bundled-plugin-manifests/machine-vercel.json')));
        const failure = Object.assign(new TypeError('private-bundle-location unavailable'), { code: 'EIO' });
        const logOffset = log.getCount();
        let fail = true;
        const loads = [0, 0];
        const bundles = loads.map((_, index) => {
            const manifest = { ...source, id: `com.acme.retry-${index}` };
            const declaration = { pluginId: manifest.id, pluginVersion: manifest.version,
                packageName: `@acme/retry-${index}`, displayName: manifest.id,
                normalizedManifest: manifest, entriesById: projectPluginPortableUiDeclarationsV1(manifest) };
            return { ...declaration, normalizedManifest: undefined, hasMachineProvisioners: true,
                presentationManifest: { ...manifest, contributes: { ...manifest.contributes, machineProvisioners: [] } },
                loadDeclaration: async () => { loads[index]++; if (index === 1 && fail) throw failure; return declaration; } };
        });
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: bundles });
        store.replace({ scope, snapshot: snapshot({ intentReads: [], snapshots: [], materializations: [] }) });
        const reader = store.bind(scope);
        let publications = 0;
        onTestFinished(reader.subscribe(() => { publications++; }));
        await expect(reader.ensureCurrentAccountExecutionDeclarations({ family: 'machineProvisioners' })).rejects.toBe(failure);
        expect(reader.readCurrentAccountExecutionDeclarations().map(selection => selection.manifest.id)).toEqual(['com.acme.retry-0']);
        expect(publications).toBe(1);
        const diagnostics = log.getLogs().slice(logOffset).filter(entry => entry.startsWith('[plugin-ui-host-api] '))
            .map(entry => JSON.parse(entry.slice('[plugin-ui-host-api] '.length)));
        expect(diagnostics).toContainEqual({ pluginId: 'com.acme.retry-1', contributionId: null, surfaceId: null,
            diagnostic: { kind: 'bundled_declaration_unavailable', failureDiagnostic: {
                source: 'plugin_ui.bundled_declaration', phase: 'plugin_ui.bundled_declaration', issues: [],
                failureCause: { phase: 'plugin_ui.bundled_declaration', errorClass: 'TypeError', errorCode: 'EIO', httpStatus: null },
            } } });
        expect(JSON.stringify(diagnostics)).not.toContain('private-bundle-location');
        fail = false;
        await reader.ensureCurrentAccountExecutionDeclarations({ family: 'machineProvisioners' });
        expect(reader.readCurrentAccountExecutionDeclarations()).toHaveLength(2);
        expect(loads).toEqual([1, 2]);
        expect(publications).toBe(2);
    });

    it.each(['machineProvisioners', 'machineRecipes', 'deploymentTargets'] as const)(
        'settles failed initial %s discovery with its Account failure and recovers on publication', async (family) => {
            const store = createPluginAccountAvailabilityReaderStore();
            const reader = store.bind(scope);
            expect(await reader.ensureCurrentAccountExecutionDeclarations({ family }))
                .toEqual({ kind: 'unavailable', code: 'account_availability_not_loaded' });
            store.fail({ scope, code: 'plugin_availability_unavailable' });
            expect(await reader.ensureCurrentAccountExecutionDeclarations({ family }))
                .toEqual({ kind: 'unavailable', code: 'plugin_availability_unavailable' });
            expect(await store.bind({ ...scope, accountId: 'another-account' })
                .ensureCurrentAccountExecutionDeclarations({ family }))
                .toEqual({ kind: 'unavailable', code: 'account_availability_not_loaded' });
            store.replace({ scope, snapshot: snapshot({ intentReads: [], materializations: [], snapshots: [] }) });
            expect(await reader.ensureCurrentAccountExecutionDeclarations({ family }))
                .toEqual({ kind: 'available', declarations: [] });
        });

    it('discovers lazy browser-unreachable provisioners for fresh Accounts and honors disabled selections', async () => {
        const loaded: string[] = [];
        const { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } = await import(
            '../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
        const { PLUGIN_MANIFEST: agent37 } = await import('../../../../../../../packages/plugins/machine-agent37/src/manifest');
        const { PLUGIN_MANIFEST: maritime } = await import('../../../../../../../packages/plugins/machine-maritime/src/manifest');
        const manifests = [
            ...['machine-vercel', 'vercel-ai-gateway'].map(name => ({ name, manifest: readIndexedBundledDeclarationManifest(resolve('../../apps/cli/assets/bundled-plugin-manifests', `${name}.json`)) })),
            { name: 'machine-agent37', manifest: agent37 },
            { name: 'machine-maritime', manifest: maritime },
        ];
        const bundles = await Promise.all(manifests.map(async ({ name, manifest: source }) => {
            const manifest = PluginPortableReleaseManifestV1Schema.parse(source);
            const declaration = await projectBundledPluginUiDeclaration({ packageName: `@happier-dev/plugins-${name}`,
                packageVersion: manifest.version, manifest, artifactGraphs: [] });
            if (!declaration) throw new Error(`Invalid bundled declaration: ${name}`);
            // The live inventory has no provisioner bodies before demand; its index must retain discovery.
            return { ...await projectBundledPluginUiFirstPaintDeclaration(declaration),
                loadDeclaration: async () => { loaded.push(manifest.id); return declaration; } };
        }));
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: bundles });
        expect(await store.bind(scope).ensureCurrentAccountExecutionDeclarations({ family: 'machineProvisioners' }))
            .toEqual({ kind: 'unavailable', code: 'account_availability_not_loaded' });
        store.replace({ scope, snapshot: snapshot({ intentReads: [], materializations: [], snapshots: [] }) });
        const selected = await store.bind(scope).ensureCurrentAccountExecutionDeclarations({ family: 'machineProvisioners' });
        expect(selected.kind === 'available' ? selected.declarations.map(selection => selection.manifest.id) : selected)
            .toEqual(['happier.machine.agent37', 'happier.machine.maritime', 'happier.machine.vercel']);
        expect(loaded).toEqual(['happier.machine.agent37', 'happier.machine.maritime', 'happier.machine.vercel']);
        store.replace({ scope, snapshot: snapshot({ materializations: [], snapshots: [], intentReads: [{
            pluginId: 'happier.machine.vercel', response: { ...intentRead(), release: null, uiArtifacts: [], packageAssets: [],
                intent: { ...intentRead().intent!, pluginId: 'happier.machine.vercel', enabled: false } },
        }] }) });
        expect(await store.bind(scope).ensureCurrentAccountExecutionDeclarations({ family: 'machineProvisioners' }))
            .toMatchObject({ kind: 'available', declarations: [
                { manifest: { id: 'happier.machine.agent37' } }, { manifest: { id: 'happier.machine.maritime' } },
            ] });
        expect(loaded).toEqual(['happier.machine.agent37', 'happier.machine.maritime', 'happier.machine.vercel']);
    });

    it('loads inert Software recipes once without a Machine and preserves disabled Account intent', async () => {
        const loaded: string[] = [];
        const { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } = await import(
            '../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
        const { PLUGIN_MANIFEST } = await import('../../../../../../../packages/plugins/machine-recipes/src/manifest');
        const declaration = await projectBundledPluginUiDeclaration({ packageName: '@happier-dev/plugins-machine-recipes',
            packageVersion: PLUGIN_MANIFEST.version, manifest: PLUGIN_MANIFEST, artifactGraphs: [] });
        if (!declaration) throw new Error('expected the machine-recipes manifest to project a bundled UI declaration');
        const firstPaint = await projectBundledPluginUiFirstPaintDeclaration(declaration);
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [{ ...firstPaint,
            loadDeclaration: async () => { loaded.push(declaration.pluginId); return declaration; } }] });
        store.replace({ scope, snapshot: snapshot({ intentReads: [], materializations: [], snapshots: [] }) });
        const reader = store.bind(scope);
        const result = await reader.ensureCurrentAccountExecutionDeclarations({ family: 'machineRecipes' });
        expect(result).toMatchObject({ kind: 'available', declarations: [{ manifest: { contributes: { machineRecipes:
            expect.arrayContaining([expect.objectContaining({ id: 'google-chrome', title: 'Google Chrome', software: true })]),
        } } }] });
        await reader.ensureCurrentAccountExecutionDeclarations({ family: 'machineRecipes' });
        expect(loaded).toEqual([declaration.pluginId]);
        store.replace({ scope, snapshot: snapshot({ materializations: [], snapshots: [], intentReads: [{
            pluginId: declaration.pluginId, response: { ...intentRead(), release: null, uiArtifacts: [], packageAssets: [],
                intent: { ...intentRead().intent!, pluginId: declaration.pluginId, enabled: false } },
        }] }) });
        expect(await reader.ensureCurrentAccountExecutionDeclarations({ family: 'machineRecipes' }))
            .toEqual({ kind: 'available', declarations: [] });
    });

    it('loads only deployment target declarations for the opened platform sheet', async () => {
        const loaded: string[] = [];
        const bundles = ['deploy-vercel', 'machine-vercel'].map(name => {
            const manifest = PluginPortableReleaseManifestV1Schema.parse(readIndexedBundledDeclarationManifest(resolve('../../apps/cli/assets/bundled-plugin-manifests', `${name}.json`)));
            const declaration = { pluginId: manifest.id, pluginVersion: manifest.version,
                packageName: `@happier-dev/plugins-${name}`, displayName: manifest.id,
                normalizedManifest: manifest, entriesById: projectPluginPortableUiDeclarationsV1(manifest) };
            // First paint empties every contribution family; the demand index says which families exist.
            const presentationManifest = { ...manifest, contributes: { ...manifest.contributes,
                deploymentTargets: [], machineProvisioners: [] } };
            return { ...declaration, normalizedManifest: undefined, presentationManifest,
                hasMachineProvisioners: name === 'machine-vercel', hasDeploymentTargets: name === 'deploy-vercel',
                loadDeclaration: async () => { loaded.push(manifest.id); return declaration; } };
        });
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: bundles });
        store.replace({ scope, snapshot: snapshot({ intentReads: [], materializations: [], snapshots: [] }) });
        const selected = await store.bind(scope).ensureCurrentAccountExecutionDeclarations({ family: 'deploymentTargets' });
        expect(selected.kind === 'available' ? selected.declarations.map(selection => selection.manifest.id) : selected)
            .toEqual(['happier.deploy.vercel']);
        expect(loaded).toEqual(['happier.deploy.vercel']);
    });

    it('acquires app-owned bundled declarations only on first publication and updates pre-bound readers', () => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse(intentRead().release!.normalizedManifest);
        const bundle = {
            pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Fixture',
            packageName: '@happier-dev/plugins-fixture', normalizedManifest: manifest, entriesById: {}, artifactGraphs: [],
        };
        let acquisitions = 0;
        const input = {
            hostBundledUi: undefined,
            loadHostBundledUi: () => { acquisitions += 1; return [bundle]; },
        };
        const store = createPluginAccountAvailabilityReaderStore(input);
        const reader = store.bind(scope);
        expect(reader.readCurrentAccountExecutionDeclarations()).toEqual([]);
        expect(reader.readCurrentArtifact({ pluginId: manifest.id, ...hostedSlot, platform: 'web' }).kind).toBe('unavailable');
        store.clear();
        store.retire([manifest.id]);
        expect(acquisitions).toBe(0);

        const published: string[] = [];
        const unsubscribe = reader.subscribe(() => published.push(reader.readCurrentAccountExecution(manifest.id).kind));
        const empty = snapshot({ intentReads: [], materializations: [], snapshots: [] });
        store.replace({ scope, snapshot: empty });
        expect(reader.readCurrentAccountExecution(manifest.id)).toMatchObject({ kind: 'available', manifest });
        expect(reader.readCurrentAccountExecutionDeclarations()).toHaveLength(1);
        expect(published).toEqual(['available']);
        expect(acquisitions).toBe(1);

        store.clear();
        expect(reader.readCurrentAccountExecution(manifest.id).kind).toBe('unavailable');
        store.replace({ scope, snapshot: empty });
        expect(reader.readCurrentAccountExecution(manifest.id)).toMatchObject({ kind: 'available', manifest: { displayName: 'Fixture' } });
        expect(reader.readCurrentAccountExecutionDeclarations()[0]?.manifest.displayName).toBe('Fixture');
        expect(acquisitions).toBe(1);
        store.retire([manifest.id]);
        expect(reader.readCurrentAccountExecution(manifest.id).kind).toBe('unavailable');
        expect(store.bind({ ...scope, accountId: 'other' }).readCurrentAccountExecutionDeclarations()).toEqual([]);
        unsubscribe();
    });
    it('keeps deferred acquisition failures unpublished and permits the publisher to retry', () => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse(intentRead().release!.normalizedManifest);
        let ready = false;
        const input = {
            hostBundledUi: undefined,
            loadHostBundledUi: () => {
                if (!ready) throw new Error('Bundled inventory unavailable');
                return [{ pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Fixture',
                    packageName: '@happier-dev/plugins-fixture', normalizedManifest: manifest, entriesById: {} }];
            },
        };
        const store = createPluginAccountAvailabilityReaderStore(input);
        const reader = store.bind(scope);
        const published: string[] = [];
        const unsubscribe = reader.subscribe(() => published.push(reader.readCurrentAccountExecution(manifest.id).kind));
        const empty = snapshot({ intentReads: [], materializations: [], snapshots: [] });
        expect(() => store.replace({ scope, snapshot: empty })).toThrow('Bundled inventory unavailable');
        expect(store.getSnapshot()).toBeNull();
        expect(reader.readCurrentAccountExecution(manifest.id).kind).toBe('unavailable');
        expect(published).toEqual([]);
        ready = true;
        store.replace({ scope, snapshot: empty });
        expect(reader.readCurrentAccountExecution(manifest.id).kind).toBe('available');
        expect(published).toEqual(['available']);
        unsubscribe();
    });
    it('selects trusted host declarations by package and version without using artifact bytes as authority', () => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse(intentRead().release!.normalizedManifest);
        const packageName = '@acme/fixture';
        const parseManifest = vi.spyOn(PluginPortableReleaseManifestV1Schema, 'safeParse');
        onTestFinished(() => parseManifest.mockRestore());
        const reader = createPluginAccountAvailabilityReader({
            scope,
            snapshot: snapshot({ intentReads: [], materializations: [], snapshots: [] }),
            hostBundledUi: [{ pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Fixture',
                packageName, normalizedManifest: manifest, entriesById: {}, artifactGraphs: [] }],
        });
        const selected = reader.readCurrentAccountExecution(manifest.id);
        expect(selected).toMatchObject({
            kind: 'available', manifest,
            custodyId: JSON.stringify([packageName, manifest.id, manifest.version]),
            sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName } },
        });
        expect(selected.kind === 'available' ? selected.manifest : null).toBe(manifest);
        expect(reader.readCurrentSettingsDeclaration({ pluginId: manifest.id })).toEqual({
            kind: 'available', availabilityCursor: 42, declaration: manifest,
        });
        expect(parseManifest).not.toHaveBeenCalled();
    });
    it.each(['equal', 'different'] as const)('prepares %s bundled Account Action graphs once, without repeating graph traversal during currentness checks', (duplicate) => {
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'account-actions', tier: 'reactNative', entry: 'react-native/account-actions/entry.cjs.bundle',
            digest: artifactDigest,
            files: [{ relativePath: 'react-native/account-actions/entry.cjs.bundle', digest: artifactDigest, byteSize: 1 }],
            builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0',
        });
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...intentRead().release!.normalizedManifest,
            contributes: { actions: [{ id: 'read', title: 'Read', scopes: ['global'], surfaces: ['ui'],
                placementBindings: [], dangerLevel: 'safe', execution: {
                    target: 'account', account: { artifactId: graph.artifactId, exportName: 'activate' },
                }, inputSchema: { type: 'object' }, resultSchema: { type: 'object' } }] },
        });
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [{
            pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Fixture',
            packageName: '@happier-dev/plugins-fixture', normalizedManifest: manifest, entriesById: {},
            artifactGraphs: [graph, duplicate === 'equal' ? structuredClone(graph) : { ...graph, hostUiApiRange: '^2.0.0' }],
        }] });
        const empty = snapshot({ intentReads: [], materializations: [], snapshots: [] });
        store.replace({ scope, snapshot: empty });
        const reader = store.bind(scope);
        const slot = { pluginId: manifest.id, contributionId: 'read', tier: 'reactNative' as const, platform: 'web' as const };
        const expected = duplicate === 'equal' ? { kind: 'available', artifact: { digest: artifactDigest } }
            : { kind: 'unavailable', code: 'artifact_slot_ambiguous' };
        expect(reader.readCurrentArtifact(slot)).toMatchObject(expected);
        // Observe the real encoder, without replacing validation or admission.
        // The measured live regression walks multi-megabyte graphs on every predicate.
        const encode = vi.spyOn(canonicalJson, 'createCanonicalJsonSigningInput');
        onTestFinished(() => encode.mockRestore());
        for (let index = 0; index < 50; index += 1) {
            expect(reader.readCurrentArtifact(slot)).toMatchObject(expected);
        }
        expect(encode.mock.calls.filter(([value]) => value !== null && typeof value === 'object'
            && 'artifactId' in value && 'files' in value)).toHaveLength(0);
        expect(store.bind({ ...scope, accountId: 'other' }).readCurrentArtifact(slot).kind).toBe('unavailable');
        const disabled = { ...intentRead(), intent: { ...intentRead().intent!, desiredVersion: null, enabled: false }, release: null, uiArtifacts: [] };
        store.replace({ scope, snapshot: { ...empty, intentReads: [{ pluginId: manifest.id, response: disabled }] } });
        expect(reader.readCurrentArtifact(slot).kind).toBe('unavailable');
        store.replace({ scope, snapshot: { ...empty, intentReads: [{ pluginId: manifest.id,
            response: { ...disabled, intent: { ...disabled.intent, enabled: true } } }] } });
        expect(reader.readCurrentArtifact(slot)).toMatchObject(expected);
        store.retire([manifest.id]);
        expect(reader.readCurrentArtifact(slot).kind).toBe('unavailable');
    });
    it.each(['compact', 'full'] as const)('names a bundled Agent that needs its own login from the %s bundled declaration', (form) => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...intentRead().release!.normalizedManifest, id: 'happier.agent.devin',
            contributes: { agents: form === 'compact' ? [] : [{ id: 'devin', title: 'Devin CLI', runtime: { kind: 'custom' }, primary: 'sessions',
                capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                connectedAccounts: [{ purpose: 'login', service: 'devin-account', materializationKinds: ['environment'] }] }],
                connectedAccountDescriptors: [{ id: 'devin-account', title: 'Devin', authentication: {
                    account: { artifactId: 'account-authentication', exportName: 'activate' },
                    defaultModeId: 'device', modes: [{ id: 'device', kind: 'oauthDeviceCode', outcomeReconciliation: 'none' }],
                } }] },
        });
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [{
            pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Devin',
            packageName: '@happier-dev/plugins-devin', entriesById: {}, artifactGraphs: [],
            ...(form === 'compact' ? { presentationManifest: manifest } : { normalizedManifest: manifest }),
        }] });
        store.replace({ scope, snapshot: snapshot({ intentReads: [], materializations: [], snapshots: [] }) });
        expect(store.bind(scope).readAccountUiProjection()?.connectedAccountDescriptorsById?.['happier.agent.devin/devin-account']
            ?.nativeLoginRequiredBy).toEqual([{ identity: { pluginId: 'happier.agent.devin', localId: 'devin' }, title: 'Devin CLI' }]);
    });
    it('projects descriptor-only Account authentication and retains unchanged rows across availability updates', async () => {
        const file = { relativePath: 'react-native/account-authentication/entry.cjs.bundle',
            bytes: new TextEncoder().encode('exports.authenticate = () => {};') };
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'account-authentication', tier: 'reactNative', entry: file.relativePath,
            digest: computePluginUiArtifactFileSetSha256DigestV1([file]),
            files: [{ relativePath: file.relativePath, digest: computePluginUiArtifactSha256DigestV1(file.bytes), byteSize: file.bytes.byteLength }],
            builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['authenticate'] }, hostUiApiRange: '^1.0.0',
        });
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...intentRead().release!.normalizedManifest,
            contributes: { agents: [{ id: 'native', title: 'Acme Native', runtime: { kind: 'custom' }, primary: 'sessions',
                capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
                connectedAccounts: [{ purpose: 'login', service: 'subscription', materializationKinds: ['environment'] }] }],
                connectedAccountDescriptors: [{ id: 'subscription', title: 'Subscription', authentication: {
                account: { artifactId: graph.artifactId, exportName: 'authenticate' },
                defaultModeId: 'device', modes: [{ id: 'device', kind: 'oauthDeviceCode', outcomeReconciliation: 'none' }],
            } }] },
        });
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [{
            pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Fixture',
            packageName: '@happier-dev/plugins-fixture', normalizedManifest: manifest, entriesById: {}, artifactGraphs: [graph],
        }] });
        const empty = snapshot({ intentReads: [], materializations: [], snapshots: [] });
        store.replace({ scope, snapshot: empty });
        const reader = store.bind(scope);
        const selected = reader.readCurrentAccountExecution(manifest.id);
        if (selected.kind !== 'available') throw new Error('Missing selected Account declaration');
        const first = reader.readAccountUiProjection();
        const key = `${manifest.id}/subscription`;
        const descriptor = first?.connectedAccountDescriptorsById?.[key];
        expect(descriptor).toMatchObject({ id: 'subscription', pluginId: manifest.id,
            occurrenceId: selected.custodyId, definition: manifest.contributes.connectedAccountDescriptors![0],
            nativeLoginRequiredBy: [{ identity: { pluginId: manifest.id, localId: 'native' }, title: 'Acme Native' }],
            hostAccountOrigin: { ...scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody } });
        expect(first?.installedPackagesById[manifest.id]).toMatchObject({ enabled: true, occurrenceId: selected.custodyId });
        expect(first?.reactNativeBundlesById[`reactNativeBundle:${manifest.id}:connectedAccountDescriptors/subscription`])
            .toMatchObject({ artifactGraph: graph, contributionId: 'connectedAccountDescriptors/subscription',
                generatedOwnerKind: 'clientContribution', occurrenceId: selected.custodyId,
                runtime: { decision: { state: 'load' } } });
        const slot = { pluginId: manifest.id, contributionId: 'connectedAccountDescriptors/subscription',
            tier: 'reactNative' as const, platform: 'web' as const };
        expect(reader.readCurrentArtifact(slot)).toMatchObject({ kind: 'available',
            artifact: { artifactId: graph.artifactId, digest: graph.digest } });
        const acquired = await acquirePluginSelectedArtifactLease({ reader, slot, artifactGraph: graph,
            accountLifetime: { isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            sources: [{ kind: 'appExact', fetch: async () => new Map([[file.relativePath, file.bytes]]) }] });
        expect(acquired.kind).toBe('available');
        if (acquired.kind !== 'available') throw new Error('Missing selected authentication Artifact lease');
        try {
            expect(await acquired.lease.readFile(file.relativePath)).toMatchObject({ kind: 'available', bytes: file.bytes });
            store.replace({ scope, snapshot: { ...empty, availabilityCursor: empty.availabilityCursor + 1 } });
            expect(reader.readAccountUiProjection()?.connectedAccountDescriptorsById).toBe(first?.connectedAccountDescriptorsById);
            expect(acquired.lease.isCurrent()).toBe(true);
            const replacementFile = { ...file, bytes: new TextEncoder().encode('exports.authenticate = () => "updated";') };
            const replacementGraph = { ...graph, digest: computePluginUiArtifactFileSetSha256DigestV1([replacementFile]),
                files: [{ relativePath: file.relativePath, digest: computePluginUiArtifactSha256DigestV1(replacementFile.bytes),
                    byteSize: replacementFile.bytes.byteLength }] };
            const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...intentRead(),
                intent: { ...intentRead().intent!, desiredVersion: '2.0.0', revision: 'intent-authentication-2' },
                release: { ...intentRead().release!, ref: { pluginId: manifest.id, version: '2.0.0' },
                    normalizedManifest: { ...manifest, version: '2.0.0' },
                    uiSlots: [{ contributionId: slot.contributionId, tier: slot.tier, platform: slot.platform,
                        artifactId: replacementGraph.artifactId, artifactDigest: replacementGraph.digest,
                        hostUiApiRange: replacementGraph.hostUiApiRange, artifactGraph: replacementGraph }] }, uiArtifacts: [] });
            store.replace({ scope, snapshot: { ...empty, availabilityCursor: empty.availabilityCursor + 2,
                intentReads: [{ pluginId: manifest.id, response }] } });
            expect(acquired.lease.isCurrent()).toBe(false);
            expect(reader.readCurrentArtifact(slot)).toMatchObject({ kind: 'available',
                artifact: { digest: replacementGraph.digest, releaseVersion: '2.0.0' } });
            expect(reader.readAccountUiProjection()?.connectedAccountDescriptorsById?.[key]?.occurrenceId).not.toBe(selected.custodyId);
            store.retire([manifest.id]);
            expect(reader.readAccountUiProjection()?.connectedAccountDescriptorsById?.[key]).toBeUndefined();
            expect(reader.readCurrentArtifact(slot).kind).toBe('unavailable');
        } finally { acquired.lease.dispose(); }
    });

    it.each(['bundled', 'release'] as const)('publishes %s client entities and media sources in Account custody without a Machine', (custody) => {
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'entities', tier: 'reactNative',
            entry: 'react-native/entities/entry.cjs.bundle', digest: artifactDigest,
            files: [{ relativePath: 'react-native/entities/entry.cjs.bundle', digest: artifactDigest, byteSize: 1 }],
            builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
        const client = { artifactId: graph.artifactId, exportName: 'activate' };
        const mediaActions = ['search', 'acquire'].map(id => ({ id, title: id, scopes: ['global'], surfaces: ['ui'],
            placementBindings: [], dangerLevel: 'safe', execution: { target: 'account', account: client },
        }));
        const manifests = ['com.acme.first', 'com.acme.second'].map(id => PluginPortableReleaseManifestV1Schema.parse({
            ...intentRead().release!.normalizedManifest, id, contributes: {
                workItems: [{ id: 'work-items', client, platforms: ['web'] }],
                dragSources: [{ id: 'issue', title: 'Issue', referenceSchema: { type: 'object' }, client, platforms: ['web'] }],
                dropTargets: [{ id: 'board', title: 'Board', acceptedKinds: ['session'],
                    actions: [{ kind: 'host', actionId: 'session.open' }], client, platforms: ['web'] }],
                actions: mediaActions,
                mediaSource: [{ id: 'gif', kinds: ['gif'], search: mediaActions[0]!.id, acquire: mediaActions[1]!.id }],
            },
        }));
        const responses = manifests.map(manifest => PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...intentRead(), intent: { ...intentRead().intent!, pluginId: manifest.id },
            release: { ...intentRead().release!, ref: { pluginId: manifest.id, version: manifest.version },
                normalizedManifest: manifest, uiSlots: ['workItems/work-items', ...mediaActions.map(action => action.id)]
                    .map(contributionId => ({ contributionId, artifactId: graph.artifactId,
                        tier: graph.tier, platform: 'web', artifactDigest, hostUiApiRange: graph.hostUiApiRange, artifactGraph: graph })) }, uiArtifacts: [],
        }));
        const hostBundledUi = custody === 'bundled' ? manifests.map(manifest => ({ pluginId: manifest.id,
            pluginVersion: manifest.version, packageName: `@acme/${manifest.id}`, displayName: manifest.id,
            normalizedManifest: manifest, artifactGraphs: [graph], entriesById: projectPluginPortableUiDeclarationsV1(manifest) })) : [];
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi });
        const initial = snapshot({ materializations: [], snapshots: [], intentReads: custody === 'release'
            ? responses.map((response, index) => ({ pluginId: manifests[index]!.id, response })) : [] });
        store.replace({ scope, snapshot: initial });
        const reader = store.bind(scope);
        const projection = reader.readAccountUiProjection();
        const shell = createAppShellPluginUiProjectionPublication();
        onTestFinished(() => shell.dispose());
        shell.publishSources({ accountLifetime: null, availabilityInputs: reader.readUiProjectionInputs(), hostBundledUiEnabled: true,
            activeServerId: scope.serverId, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: [], selectableMachineIds: [] });
        const published = shell.getSnapshot().pluginUiProjection;
        for (const manifest of manifests) {
            const selected = reader.readCurrentAccountExecution(manifest.id);
            if (selected.kind !== 'available') throw new Error('Missing Account fixture selection');
            const origin = { ...scope, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody };
            expect(projection?.workItemsById[`${manifest.id}/work-items`]).toMatchObject({
                id: `${manifest.id}/work-items`, pluginId: manifest.id, definition: manifest.contributes.workItems![0],
                occurrenceId: selected.custodyId, hostAccountOrigin: origin });
            expect(projection?.dragSourcesById[`${manifest.id}/issue`]).toMatchObject({
                definition: manifest.contributes.dragSources![0], occurrenceId: selected.custodyId, hostAccountOrigin: origin });
            expect(projection?.dropTargetsById[`${manifest.id}/board`]).toMatchObject({
                definition: manifest.contributes.dropTargets![0], occurrenceId: selected.custodyId, hostAccountOrigin: origin });
            expect(published?.workItemsById[`${manifest.id}/work-items`]).toMatchObject({ hostAccountOrigin: origin });
            expect(published?.dragSourcesById[`${manifest.id}/issue`]).toMatchObject({ hostAccountOrigin: origin });
            expect(published?.dropTargetsById[`${manifest.id}/board`]).toMatchObject({ hostAccountOrigin: origin });
            expect(published?.mediaSourcesById[pluginMediaSourcePresentationId(manifest.id, 'gif')]).toMatchObject({
                mediaSource: manifest.contributes.mediaSource?.[0], hostAccountOrigin: origin,
            });
            expect(projection?.reactNativeBundlesById[`reactNativeBundle:${manifest.id}:workItems/work-items`])
                .toMatchObject({ artifactGraph: graph, occurrenceId: selected.custodyId, hostAccountOrigin: origin,
                    generatedOwnerKind: 'clientContribution' });
            expect(reader.readCurrentArtifact({ pluginId: manifest.id, contributionId: 'workItems/work-items', tier: 'reactNative', platform: 'web' }))
                .toMatchObject({ kind: 'available', artifact: { digest: artifactDigest } });
        }
        if (!published) throw new Error('Missing published Account projection');
        const [first] = manifests;
        const merged = projectionUnion.mergeInstalledPluginUiProjections([published], {
            ...uiProjection.EMPTY_PLUGIN_UI_PROJECTION,
            installedPackagesById: { [first!.id]: { ...published.installedPackagesById[first!.id]!,
                source: { kind: 'localPath', locator: '/other-machine/fixture' } } },
        });
        const providerId = pluginMediaSourcePresentationId(first!.id, 'gif');
        expect(resolvePluginMediaSources({ kind: 'gif', providerId, readProjection: () => merged })
            .map(source => source.id)).toEqual(custody === 'bundled' ? [] : [providerId]);
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: initial.availabilityCursor + 1 } });
        expect(reader.readAccountUiProjection()).toBe(projection);
        store.retire([manifests[0]!.id]);
        expect(reader.readAccountUiProjection()?.workItemsById[`${manifests[0]!.id}/work-items`]).toBeUndefined();
        expect(reader.readAccountUiProjection()?.dragSourcesById[`${manifests[0]!.id}/issue`]).toBeUndefined();
        expect(reader.readAccountUiProjection()?.dropTargetsById[`${manifests[0]!.id}/board`]).toBeUndefined();
        expect(reader.readAccountUiProjection()?.mediaSourcesById[pluginMediaSourcePresentationId(manifests[0]!.id, 'gif')]).toBeUndefined();
        expect(reader.readAccountUiProjection()?.workItemsById[`${manifests[1]!.id}/work-items`])
            .toBe(projection?.workItemsById[`${manifests[1]!.id}/work-items`]);
    });

    it('completes a released Account Action form from its input schema and keeps the author\'s localized fields', () => {
        const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'account-actions', tier: 'reactNative', entry: 'react-native/account-actions/entry.cjs.bundle',
            digest: artifactDigest,
            files: [{ relativePath: 'react-native/account-actions/entry.cjs.bundle', digest: artifactDigest, byteSize: 1 }],
            builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0',
        });
        const toneTitle = { key: 'fields.tone', fallback: 'Tone' };
        const leaveVerb = { key: 'actions.leave', fallback: 'Leave it' };
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...intentRead().release!.normalizedManifest,
            contributes: { actions: [{ id: 'note', title: 'Leave a note', scopes: ['global'], surfaces: ['ui'],
                placementBindings: ['commandPalette'], dangerLevel: 'safe', confirmVerb: leaveVerb, irreversible: true,
                execution: { target: 'account', account: { artifactId: artifactGraph.artifactId, exportName: 'activate' } },
                inputHints: { fields: [{ path: 'tone', title: toneTitle, widget: 'text' }] }, secretInputPaths: ['tone'],
                inputSchema: { type: 'object', properties: {
                    note: { type: 'string', minLength: 1, title: 'Note', description: 'What the note says.' },
                    tone: { type: 'string' },
                }, required: ['note'], additionalProperties: false }, resultSchema: { type: 'object' } }] },
        });
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...intentRead(), release: { ...intentRead().release!, normalizedManifest: manifest,
                uiSlots: [{ contributionId: 'note', artifactId: artifactGraph.artifactId, tier: artifactGraph.tier,
                    platform: 'web', artifactDigest, hostUiApiRange: artifactGraph.hostUiApiRange, artifactGraph }] },
            uiArtifacts: [],
        });
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: manifest.id, response }], materializations: [], snapshots: [] }) });
        const action = store.bind(scope).readAccountUiProjection()?.actionsById[`${manifest.id}/note`];
        // The same completed fields the daemon projects: the schema's required note is a field, and the
        // author's own field keeps its translation descriptor for the presenting host.
        expect(action?.inputHints?.fields).toEqual([
            { path: 'tone', title: toneTitle, widget: 'text' },
            { path: 'note', title: 'Note', description: 'What the note says.', widget: 'text', required: true },
        ]);
        // The App's own confirmation hides these.
        expect(action?.secretInputPaths).toEqual(['tone']);
        // And names its button as the author did, red when nothing brings the thing back.
        expect(action).toMatchObject({ confirmVerb: leaveVerb, irreversible: true });
    });

    it('resolves Account Action and Resource slots with the same contribution ID on different artifacts', () => {
        const actionId = 'resources/status';
        const resourceId = 'status';
        const makeGraph = (artifactId: string, digest: string) => {
            const entry = `react-native/${artifactId}/entry.cjs.bundle`;
            return PluginUiArtifactsManifestEntryV2Schema.parse({
                artifactId, tier: 'reactNative', entry, digest,
                files: [{ relativePath: entry, digest, byteSize: 1 }],
                builtWith: { bundler: 'esbuild', version: '1.0.0' },
                executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0',
            });
        };
        const actionGraph = makeGraph('account-actions', artifactDigest);
        const resourceGraph = makeGraph('account-resources', `sha256:${'d'.repeat(64)}`);
        const current = intentRead();
        const release = current.release!;
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...release.normalizedManifest,
            contributes: {
                actions: [{
                    id: actionId, title: 'Read', scopes: ['global'], surfaces: ['ui'],
                    placementBindings: [], dangerLevel: 'safe',
                    execution: { target: 'account', account: { artifactId: actionGraph.artifactId, exportName: 'activate' } },
                    inputSchema: { type: 'object' }, resultSchema: { type: 'object' },
                }],
                resources: [{
                    id: resourceId, source: 'dynamic', scope: 'session', kind: 'config', contentType: 'application/json',
                    execution: { target: 'account', account: { artifactId: resourceGraph.artifactId, exportName: 'activate' } },
                }],
            },
        });
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...current,
            release: {
                ...release,
                normalizedManifest: manifest,
                uiSlots: [actionGraph, resourceGraph].map(artifactGraph => ({
                    contributionId: actionId, artifactId: artifactGraph.artifactId, tier: artifactGraph.tier,
                    platform: 'web', artifactDigest: artifactGraph.digest,
                    hostUiApiRange: artifactGraph.hostUiApiRange, artifactGraph,
                })),
            },
            uiArtifacts: [],
        });
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: manifest.id, response }], materializations: [], snapshots: [] }) });
        const projection = store.bind(scope).readAccountUiProjection();
        if (!projection) throw new Error('Missing published Account UI');
        const targets = resolveProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web' });
        expect(targets.find(entry => entry.artifactGraph.artifactId === actionGraph.artifactId)?.actions)
            .toEqual([expect.objectContaining({ id: actionId })]);
        expect(targets.find(entry => entry.artifactGraph.artifactId === resourceGraph.artifactId)?.contributes.resources)
            .toEqual([expect.objectContaining({ id: resourceId })]);
    });

    it('keeps what an Account Resource offers the Inbox', () => {
        const execution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } };
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...intentRead().release!.normalizedManifest,
            contributes: { resources: [
                { id: 'status', source: 'dynamic', scope: 'session', kind: 'config', contentType: 'application/json', execution },
                { id: 'inbox', source: 'dynamic', scope: 'surface', kind: 'config', contentType: 'application/json', execution,
                    sessionInbox: { detailResourceId: 'status' } },
            ] },
        });
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...intentRead(), release: { ...intentRead().release!, normalizedManifest: manifest, uiSlots: [] }, uiArtifacts: [],
        });
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: manifest.id, response }], materializations: [], snapshots: [] }) });
        const resources = store.bind(scope).readAccountUiProjection()?.resourcesById;
        expect(resources?.[`${manifest.id}/inbox`]).toMatchObject({ scope: 'surface', sessionInbox: { detailResourceId: 'status' } });
        expect(resources?.[`${manifest.id}/status`]?.sessionInbox).toBeUndefined();
    });

    it.each([
        { target: 'account', actionId: 'read', resourceSlot: 'resources/status' },
        { target: 'client', actionId: 'read', resourceSlot: 'resources/status' },
        { target: 'account', actionId: 'resources/status', resourceSlot: 'resources:status' },
        { target: 'client', actionId: 'resources/status', resourceSlot: 'resources:status' },
    ] as const)('projects current $target Action $actionId and Resource without a Machine, retiring disabled and replaced custody', ({ target, actionId, resourceSlot }) => {
        const hostedFile = { relativePath: 'hosted-web/account-hosted/index.html', bytes: new TextEncoder().encode('<main>Account hosted page</main>') };
        const hostedGraph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'account-hosted', tier: 'hostedWeb', entry: hostedFile.relativePath,
            digest: computePluginUiArtifactFileSetSha256DigestV1([hostedFile]),
            files: [{ relativePath: hostedFile.relativePath, digest: computePluginUiArtifactSha256DigestV1(hostedFile.bytes), byteSize: hostedFile.bytes.byteLength }],
            builtWith: { staging: 'staticDirectory' }, hostUiApiRange: '^1.0.0',
        });
        const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'account-actions', tier: 'reactNative', entry: 'react-native/account-actions/entry.cjs.bundle',
            digest: artifactDigest,
            files: [{ relativePath: 'react-native/account-actions/entry.cjs.bundle', digest: artifactDigest, byteSize: 1 }],
            builtWith: { bundler: 'esbuild', version: '1.0.0' }, executable: { exports: ['activate', 'renderSurface'] }, hostUiApiRange: '^1.0.0',
        });
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...intentRead().release!.normalizedManifest,
            contributes: { actions: [{ id: actionId, title: 'Read', scopes: ['global'], surfaces: ['ui', 'cli'],
                sessionTarget: { field: 'sessionId', cardinality: 'one' },
                inputHints: { fields: [{ path: 'sessionId', title: 'Session', widget: 'text', defaultValue: 'selected-session' }] },
                placementBindings: [], dangerLevel: 'safe', execution: target === 'account' ? {
                    target: 'account', account: { artifactId: artifactGraph.artifactId, exportName: 'activate' },
                } : { target: 'client', client: { artifactId: artifactGraph.artifactId, exportName: 'activate' }, platforms: ['web'] },
                inputSchema: { type: 'object', properties: { sessionId: { type: 'string', minLength: 1 } },
                    required: ['sessionId'], additionalProperties: false }, resultSchema: { type: 'object' } }],
                resources: [{ id: 'status', source: 'dynamic', scope: 'session', kind: 'config',
                    contentType: 'application/json', execution: { target: 'account',
                        account: { artifactId: artifactGraph.artifactId, exportName: 'activate' } } }],
                ui: { renderers: [{ id: 'account-page-renderer', kind: 'reactNative', artifact: artifactGraph.artifactId,
                    requiredHostMethods: ['executeAction'] }, { id: 'account-hosted-renderer', kind: 'hostedWeb',
                    source: { kind: 'artifact', artifact: hostedGraph.artifactId } }], views: [{ id: 'account-page', container: 'appPage',
                    title: 'Account page', target: { kind: 'app' }, renderer: 'account-page-renderer' }, {
                    id: 'account-hosted-page', container: 'appPage', title: 'Account hosted page', target: { kind: 'app' }, renderer: 'account-hosted-renderer',
                }] } },
        });
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...intentRead(), release: { ...intentRead().release!, normalizedManifest: manifest,
                uiSlots: [{ contributionId: actionId, artifactId: artifactGraph.artifactId, tier: artifactGraph.tier,
                    platform: 'web', artifactDigest, hostUiApiRange: artifactGraph.hostUiApiRange, artifactGraph }, {
                    contributionId: resourceSlot, artifactId: artifactGraph.artifactId, tier: artifactGraph.tier,
                    platform: 'web', artifactDigest, hostUiApiRange: artifactGraph.hostUiApiRange, artifactGraph,
                }, {
                    contributionId: 'account-hosted-renderer', artifactId: hostedGraph.artifactId, tier: hostedGraph.tier,
                    platform: 'web', artifactDigest: hostedGraph.digest, hostUiApiRange: hostedGraph.hostUiApiRange, artifactGraph: hostedGraph,
                }] },
            uiArtifacts: [],
        });
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: manifest.id, response }], materializations: [], snapshots: [] }) });
        const reader = store.bind(scope);
        const first = reader.readAccountUiProjection();
        const action = first?.actionsById[`${manifest.id}/${actionId}`];
        const selected = reader.readCurrentAccountExecution(manifest.id);
        if (selected.kind !== 'available') throw new Error('Missing selected Account declaration');
        expect(action?.accountActionDeclaration).toBe(selected.manifest.contributes.actions![0]);
        expect(action?.inputHints).toEqual(selected.manifest.contributes.actions![0]!.inputHints);
        expect(action).toMatchObject({ pluginId: manifest.id, id: actionId, execution: manifest.contributes.actions![0]!.execution,
            sessionTarget: { field: 'sessionId', cardinality: 'one' },
            accountActionDeclaration: selected.manifest.contributes.actions![0], hostAccountOrigin: { ...scope, sourceCustody: { kind: 'account_release' } },
            authorization: { generation: { appliedGeneration: null } } });
        const custodyId = action?.occurrenceId;
        expect(custodyId).toBeTypeOf('string');
        expect(first?.surfacePlacementsById[`surfacePlacement:${manifest.id}:account-page`])
            .toMatchObject({ occurrenceId: custodyId, hostAccountOrigin: action?.hostAccountOrigin });
        const hostedId = `hostedWeb:${manifest.id}:account-hosted-renderer`;
        const firstHosted = first?.hostedWebById[hostedId];
        expect(firstHosted).toMatchObject({ artifactGraph: hostedGraph, occurrenceId: custodyId,
            runtime: { state: 'fallback', decision: { reason: 'hosted_web_frame_adapter_unknown' },
                artifactReadIdentity: { artifactDigest: hostedGraph.digest } } });
        expect(first?.surfacePlacementsById[`surfacePlacement:${manifest.id}:account-hosted-page`])
            .toMatchObject({ occurrenceId: custodyId, hostAccountOrigin: action?.hostAccountOrigin, availability: { state: 'available' } });
        expect(first?.reactNativeBundlesById[`reactNativeBundle:${manifest.id}:${actionId}`])
            .toMatchObject({ artifactGraph, generatedOwnerKind: 'clientContribution', contributionId: actionId,
                occurrenceId: custodyId, runtime: { decision: { state: 'load' }, loadPolicy: { source: 'installedArtifact' } } });
        const resourceDeclaration = manifest.contributes.resources![0]!;
        if (resourceDeclaration.source !== 'dynamic' || !('execution' in resourceDeclaration)) {
            throw new Error('The status fixture must declare an executable dynamic Resource');
        }
        expect(first?.resourcesById[`${manifest.id}/status`]).toMatchObject({ id: 'status', scope: 'session',
            execution: resourceDeclaration.execution, occurrenceId: custodyId,
            hostAccountOrigin: action?.hostAccountOrigin });
        expect(first?.reactNativeBundlesById[`reactNativeBundle:${manifest.id}:${resourceSlot}`])
            .toMatchObject({ artifactGraph, generatedOwnerKind: 'clientContribution', contributionId: resourceSlot,
                occurrenceId: custodyId, runtime: { decision: { state: 'load' } } });
        expect(reader.readCurrentAccountExecution(manifest.id)).toMatchObject({ kind: 'available', manifest, custodyId });
        if (!action) throw new Error('Missing published Account Action');
        const slot = { pluginId: manifest.id, contributionId: actionId, tier: 'reactNative' as const, platform: 'web' as const };
        expect(reader.readCurrentArtifact(slot).kind).toBe('available');
        expect(reader.readCurrentArtifact({ ...slot, contributionId: resourceSlot }).kind).toBe('available');
        if (!first) throw new Error('Missing published Account UI');
        const targets = resolveProjectedPluginUiClientExecutables({ actionProjection: { projection: first }, platform: 'web' });
        expect(targets.flatMap(entry => entry.actions.map(action => action.id))).toEqual([actionId]);
        expect(targets.flatMap(entry => entry.contributes.resources ?? [])).toEqual([expect.objectContaining({ id: 'status' })]);
        expect(Object.isFrozen(action.accountActionDeclaration)).toBe(true);
        expect(Object.isFrozen(action.accountActionDeclaration?.inputSchema)).toBe(true);
        // Count the real decoder after the canonical Account publication, not a
        // synthetic frozen input or a replacement for its validation logic.
        const decodeCustody = vi.spyOn(PluginSourceCustodyV1Schema, 'safeParse');
        onTestFinished(() => decodeCustody.mockRestore());
        const placement = first?.surfacePlacementsById[`surfacePlacement:${manifest.id}:account-page`];
        const origins = Array.from({ length: 100 }, () => readPluginUiAccountExecutableOrigin(placement));
        expect(decodeCustody).toHaveBeenCalledTimes(0);
        const ownedOrigin = origins[0];
        expect(ownedOrigin).not.toBeNull();
        expect(origins.every(origin => origin === ownedOrigin)).toBe(true);
        expect(Object.isFrozen(ownedOrigin)).toBe(true);
        expect(Object.isFrozen(ownedOrigin?.sourceCustody)).toBe(true);
        if (!ownedOrigin || ownedOrigin.sourceCustody.kind !== 'account_release') throw new Error('Missing Account release origin');
        const raw = { pluginId: manifest.id, hostAccountOrigin: { ...ownedOrigin,
            sourceCustody: { ...ownedOrigin.sourceCustody } } };
        // A frozen wrapper is not a decoder-owned immutable publication.
        Object.freeze(raw);
        Object.freeze(raw.hostAccountOrigin);
        const decodedRaw = readPluginUiAccountExecutableOrigin(raw);
        expect(decodedRaw).toEqual(ownedOrigin);
        expect(decodeCustody).toHaveBeenCalledTimes(1);
        expect(readPluginUiAccountExecutableOrigin(structuredClone(raw))).toEqual(ownedOrigin);
        expect(decodeCustody).toHaveBeenCalledTimes(2);
        raw.hostAccountOrigin.sourceCustody.version = '2.0.0';
        expect(readPluginUiAccountExecutableOrigin(raw)?.sourceCustody).toMatchObject({ version: '2.0.0' });
        expect(decodedRaw?.sourceCustody).toMatchObject({ version: manifest.version });
        expect(decodeCustody).toHaveBeenCalledTimes(3);
        raw.hostAccountOrigin.sourceCustody.archiveDigestSha256 = 'invalid';
        expect(readPluginUiAccountExecutableOrigin(raw)).toBeNull();
        expect(decodeCustody).toHaveBeenCalledTimes(4);
        const changed = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...response,
            intent: { ...response.intent!, desiredVersion: '2.0.0', revision: 'intent-2' },
            release: { ...response.release!, ref: { ...response.release!.ref, version: '2.0.0' },
                normalizedManifest: { ...manifest, version: '2.0.0' } },
        });
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: manifest.id, response: changed }], materializations: [], snapshots: [] }) });
        const changedAction = reader.readAccountUiProjection()?.actionsById[`${manifest.id}/${actionId}`];
        expect(changedAction?.occurrenceId).not.toBe(custodyId);
        expect(reader.readAccountUiProjection()?.hostedWebById[hostedId])
            .toMatchObject({ artifactGraph: hostedGraph, occurrenceId: changedAction?.occurrenceId });
        expect(firstHosted?.occurrenceId).toBe(custodyId);
        if (!changedAction) throw new Error('Missing replaced Account Action');
        const changedDeclaration = changedAction.accountActionDeclaration;
        expect(changedDeclaration).not.toBe(action.accountActionDeclaration);
        expect(changedDeclaration?.inputSchema).toEqual(manifest.contributes.actions![0]!.inputSchema);
        expect(readPluginUiAccountExecutableOrigin(changedAction)?.sourceCustody).toMatchObject({ version: '2.0.0' });
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: manifest.id,
            response: { ...changed, intent: { ...changed.intent!, enabled: false } } }], materializations: [], snapshots: [] }) });
        expect(reader.readAccountUiProjection()).toBeNull();
        expect(reader.readCurrentAccountExecution(manifest.id)).toMatchObject({ kind: 'unavailable' });
    });
    it('admits a current daemon-selected source only after Account hydration and without portable intent', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const reader = store.bind(scope);
        const response = intentRead();
        const slot = { pluginId: 'com.acme.fixture', ...hostedSlot };
        let sourceCurrent = true;
        const selected = {
            occurrenceId: 'development-a',
            artifact: { ...slot, artifactId: 'development', digest: `sha256:${'e'.repeat(64)}` as const,
                hostUiApiRange: '^1.0.0', releaseVersion: '1.0.0' },
            isCurrent: () => sourceCurrent,
        };
        expect(reader.readCurrentArtifact(slot, undefined, selected))
            .toEqual({ kind: 'unavailable', code: 'account_availability_not_loaded' });
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: slot.pluginId,
            response: { ...response, intent: { ...response.intent!, desiredVersion: null }, release: null, uiArtifacts: [] },
        }] }) });
        expect(reader.readCurrentArtifact(slot, undefined, selected))
            .toMatchObject({ kind: 'available', artifact: selected.artifact });
        sourceCurrent = false;
        expect(reader.readCurrentArtifact(slot, undefined, selected))
            .toEqual({ kind: 'unavailable', code: 'artifact_not_current' });
        sourceCurrent = true;
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: slot.pluginId,
            response: { ...response, intent: { ...response.intent!, desiredVersion: null, enabled: false }, release: null, uiArtifacts: [] },
        }] }) });
        expect(reader.readCurrentArtifact(slot, undefined, selected))
            .toEqual({ kind: 'unavailable', code: 'artifact_not_current' });
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: slot.pluginId, response }] }) });
        expect(reader.readCurrentArtifact(slot, undefined, selected))
            .toMatchObject({ kind: 'available', artifact: { digest: artifactDigest, releaseVersion: '1.2.3' } });
    });

    it('classifies a fleet census with linear rather than quadratic read cost', () => {
        const absent = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...intentRead(), intent: null, release: null, uiArtifacts: [] });
        const createCensus = (count: number) => {
            const base = snapshot().materializations[0]!;
            const rows = Array.from({ length: count }, (_, index) => ({ ...base,
                machineId: `machine-${index}`, materializationId: `install-${index}`,
            }));
            const reader = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot({
                intentReads: [{ pluginId: base.pluginId, response: absent }], materializations: rows, snapshots: [],
            }) });
            return () => {
                let unexpected = 0;
                for (let pass = 0; pass < 4; pass += 1) for (const row of rows) {
                    if (reader.classifyRelease(row).releaseContent !== 'unknown') unexpected += 1;
                }
                return unexpected;
            };
        };
        const smallCensus = createCensus(500);
        const largeCensus = createCensus(2_000);
        // Warm both census sizes before comparing read cost, after projection construction.
        expect(smallCensus()).toBe(0);
        expect(largeCensus()).toBe(0);
        const measure = (classify: () => number) => {
            const start = performance.now();
            const unexpected = classify();
            const elapsed = performance.now() - start;
            expect(unexpected).toBe(0);
            return elapsed;
        };
        // The live QA Account has 1,889 installations. Compare scaling at that
        // order of magnitude instead of imposing a machine-specific time limit.
        const samples = Array.from({ length: 3 }, () => ({ small: measure(smallCensus), large: measure(largeCensus) }));
        const small = Math.min(...samples.map(sample => sample.small));
        const large = Math.min(...samples.map(sample => sample.large));
        expect(large / small).toBeLessThan(8);
    });

    it('admits an approved external archive only through its exact installed origin without selecting an Account release', () => {
        const release = intentRead().release!;
        const materialization = PluginMachineMaterializationV1Schema.parse({ ...snapshot().materializations[0]!,
            sourceClass: 'versionedArchive', enabled: true, trustState: 'trusted',
            archiveDigestSha256: release.archiveDigestSha256, uiArtifacts: release.uiSlots,
        });
        const origin = { serverIdentityId: materialization.serverIdentityId, materializationRef: {
            machineId: materialization.machineId, materializationId: materialization.materializationId,
            pluginId: materialization.pluginId,
        } };
        const absent = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...intentRead(), intent: null, release: null, uiArtifacts: [] });
        const installed = snapshot({ releases: [release], intentReads: [{ pluginId: materialization.pluginId, response: absent }],
            materializations: [materialization], snapshots: [{ serverIdentityId: materialization.serverIdentityId,
                machineId: materialization.machineId, materializations: [materialization] }],
        });
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: installed });
        const reader = store.bind(scope);
        const slot = { pluginId: materialization.pluginId, ...hostedSlot };
        expect(reader.classifyRelease(materialization)).toMatchObject({ releaseContent: 'matched', validation: { kind: 'admitted' } });
        expect(reader.readCurrentArtifact(slot, origin)).toMatchObject({ kind: 'available', artifact: {
            digest: artifactDigest, releaseVersion: release.ref.version,
        } });
        expect(reader.readCurrentArtifact(slot)).toMatchObject({ kind: 'unavailable' });
        expect(reader.readCurrentReleaseSelection({ pluginId: materialization.pluginId })).toMatchObject({ kind: 'unavailable' });
        expect(reader.readCurrentHostedPublicationTarget(slot)).toMatchObject({ kind: 'unavailable' });
        expect(reader.readCurrentArtifact(slot, { ...origin, materializationRef: { ...origin.materializationRef, materializationId: 'replaced' } }))
            .toMatchObject({ kind: 'unavailable' });
        expect(reader.readCurrentArtifact({ ...slot, platform: 'android' }, origin)).toMatchObject({ kind: 'unavailable' });
        store.replace({ scope, snapshot: { ...installed, materializations: [materialization, materialization] } });
        expect(reader.readCurrentArtifact(slot, origin)).toMatchObject({ kind: 'unavailable' });
        // Same local installation id on another Home or Machine is a distinct
        // origin. It cannot make this exact origin ambiguous or grant its trust.
        store.replace({ scope, snapshot: { ...installed, materializations: [materialization,
            { ...materialization, serverIdentityId: 'another-home', enabled: false },
            { ...materialization, machineId: 'another-machine', enabled: false },
        ] } });
        expect(reader.readCurrentArtifact(slot, origin)).toMatchObject({ kind: 'available' });
        for (const changed of [
            { ...materialization, enabled: false },
            { ...materialization, trustState: 'revoked' as const },
            { ...materialization, archiveDigestSha256: `sha256:${'e'.repeat(64)}` },
            { ...materialization, uiArtifacts: [{ ...materialization.uiArtifacts[0]!, artifactDigest: `sha256:${'e'.repeat(64)}` }] },
        ] satisfies PluginAccountAvailabilitySnapshot['materializations']) {
            store.replace({ scope, snapshot: { ...installed, materializations: [changed], snapshots: [{
                ...installed.snapshots[0]!, materializations: [changed],
            }] } });
            expect(reader.readCurrentArtifact(slot, origin)).toMatchObject({ kind: 'unavailable' });
        }
        const disabled = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...absent,
            intent: { ...intentRead().intent!, enabled: false, desiredVersion: null },
        });
        store.replace({ scope, snapshot: { ...installed, intentReads: [{ pluginId: materialization.pluginId, response: disabled }] } });
        expect(reader.classifyRelease(materialization).validation).toMatchObject({ kind: 'rejected' });
        expect(reader.readCurrentArtifact(slot, origin)).toMatchObject({ kind: 'unavailable' });
        store.replace({ scope, snapshot: installed });
        store.retire([materialization.pluginId]);
        expect(reader.readCurrentArtifact(slot, origin)).toMatchObject({ kind: 'unavailable' });
        store.replace({ scope, snapshot: installed });
        store.replace({ scope: { ...scope, accountId: 'successor' }, snapshot: installed });
        expect(reader.readCurrentArtifact(slot, origin)).toMatchObject({ kind: 'unavailable', code: 'account_availability_scope_mismatch' });
    });
    it.each(['daemon', 'account'] as const)('carries the same manifest execution need for portable Account and installed projections (%s)', target => {
        const base = intentRead();
        const release = base.release!;
        const manifest = PluginPortableReleaseManifestV1Schema.parse({ ...release.normalizedManifest,
            contributes: { actions: [{ id: 'read', title: 'Read', scopes: ['global'], surfaces: ['ui'], placementBindings: [],
                dangerLevel: 'safe', execution: target === 'daemon' ? { target }
                    : { target, account: { artifactId: 'fixture', exportName: 'read' } } }],
                ui: { renderers: [{ id: 'fixture', kind: 'hostedHtml', source: artifactHtmlBundleFromBodyV1('<p>Fixture</p>'),
                    requiredHostMethods: ['executeAction'] }], views: [{ id: 'project', container: 'appPage',
                    title: 'Project', target: { kind: 'project' }, renderer: 'fixture' }] } } });
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...base,
            release: { ...release, normalizedManifest: manifest } });
        const materialization = PluginMachineMaterializationV1Schema.parse({ ...snapshot().materializations[0]!,
            sourceClass: 'versionedArchive', enabled: true, trustState: 'trusted',
            archiveDigestSha256: release.archiveDigestSha256, uiArtifacts: release.uiSlots });
        const reader = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot({
            intentReads: [{ pluginId: manifest.id, response }], materializations: [materialization] }) });
        const installations = reader.readUiProjectionInputs()?.installedPlugins;
        expect(installations?.[0]?.installations[0]?.uiModel.installedPackagesById[manifest.id]?.declaredExecution)
            .toEqual({ daemonActions: target === 'daemon', contributionPoints: false });
        expect(reader.readAccountUiProjection()?.installedPackagesById[manifest.id]?.declaredExecution)
            .toEqual({ daemonActions: target === 'daemon', contributionPoints: false });
    });

    it('selects the host bundled Account renderer without a machine or claimed release, and respects Account disablement', () => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2, id: 'com.acme.fixture', version: '1.0.0', displayName: 'Fixture',
            runtime: { apiVersion: 1 }, contributes: {
                actions: [{ id: 'read', title: 'Read', scopes: ['global'], surfaces: ['ui'], placementBindings: [],
                    dangerLevel: 'safe', execution: { target: 'daemon' } }], ui: { renderers: [{
                id: 'fixture', kind: 'reactNative', artifact: 'fixture', requiredHostMethods: [],
            }], views: [{ id: 'fixture-page', container: 'appPage', title: 'Fixture', target: { kind: 'app' },
                renderer: 'fixture' }, { id: 'project-status', container: 'widget', title: 'Project status',
                target: { kind: 'project' }, renderer: 'fixture',
                sizeDeclaration: { sizes: ['medium', 'wide'], defaultSize: 'medium' },
                availability: { when: { fact: 'project.repository.kind', operator: 'equals', value: 'github' } },
            }] } },
        });
        const artifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId: 'fixture', tier: 'reactNative',
            entry: 'react-native/fixture/entry.cjs.bundle', digest: artifactDigest,
            files: [{ relativePath: 'react-native/fixture/entry.cjs.bundle', digest: artifactDigest, byteSize: 1 }],
            builtWith: { bundler: 'esbuild' as const, version: '1.0.0' },
            executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' });
        const input = { scope, snapshot: snapshot({ intentReads: [], materializations: [], snapshots: [] }),
            hostBundledUi: [{ pluginId: manifest.id, pluginVersion: manifest.version, displayName: 'Fixture', packageName: '@acme/plugins-fixture',
                entriesById: projectPluginPortableUiDeclarationsV1(manifest, [artifact]),
                declaredExecution: { daemonActions: true, contributionPoints: false } }] };
        const reader = createPluginAccountAvailabilityReader(input);
        const slot = { pluginId: manifest.id, contributionId: 'fixture', tier: 'reactNative' as const, platform: 'web' as const };
        expect(reader.readCurrentArtifact(slot)).toMatchObject({ kind: 'available', artifact: {
            pluginId: manifest.id, digest: artifactDigest, releaseVersion: manifest.version,
        } });
        const graphParses = vi.spyOn(PluginUiArtifactsManifestEntryV2Schema, 'safeParse');
        onTestFinished(() => graphParses.mockRestore());
        for (let index = 0; index < 100; index += 1) {
            expect(reader.readCurrentArtifact(slot).kind).toBe('available');
        }
        expect(graphParses).not.toHaveBeenCalled();
        graphParses.mockRestore();
        expect(reader.readAccountUiProjection()?.surfacePlacementsById[`surfacePlacement:${manifest.id}:fixture-page`])
            .toMatchObject({ availability: { state: 'available' }, renderer: { kind: 'reactNative' } });
        const projectPolicy = createPluginUiProjectPolicyEvaluationContext({ platform: 'web' }, {
            projectKey: 'project-a',
            repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/project' },
        });
        const projectWidgets = selectWidgetCandidates(reader.readAccountUiProjection(), projectPolicy, {})
            .filter(candidate => candidate.surface?.pluginId === manifest.id);
        expect(projectWidgets).toMatchObject([{ surface: { pluginId: manifest.id, localId: 'project-status' },
            target: 'project', sizeDeclaration: { sizes: ['medium', 'wide'], defaultSize: 'medium' } }]);
        expect(reader.readAccountUiProjection()?.surfacePlacementsById[`surfacePlacement:${manifest.id}:project-status`])
            .toMatchObject({ binding: { kind: 'inline', role: 'widget', targetKind: 'project', surfaceContextPlacement: 'projectSurface' },
                availability: { when: { fact: 'project.repository.kind', operator: 'equals', value: 'github' } } });
        expect(selectWidgetCandidates(reader.readAccountUiProjection(),
            createPluginUiProjectPolicyEvaluationContext({ platform: 'web' }, { projectKey: 'project-a' }), {})
            .some(candidate => candidate.surface?.pluginId === manifest.id)).toBe(false);
        expect(reader.readAccountUiProjection()?.reactNativeBundlesById[`reactNativeBundle:${manifest.id}:fixture`])
            .toMatchObject({ artifactGraph: artifact, runtime: { decision: { state: 'load' } } });
        expect(reader.readAccountUiProjection()?.installedPackagesById[manifest.id]?.source)
            .toEqual({ kind: 'bundled', locator: '@acme/plugins-fixture' });
        expect(reader.readAccountUiProjection()?.installedPackagesById[manifest.id]?.declaredExecution)
            .toEqual({ daemonActions: true, contributionPoints: false });
        const disabled = intentRead();
        disabled.intent = { ...disabled.intent!, pluginId: manifest.id, desiredVersion: null, enabled: false };
        disabled.release = null;
        const disabledInput = { ...input, snapshot: snapshot({ intentReads: [{ pluginId: manifest.id, response: disabled }],
            materializations: [], snapshots: [] }) };
        expect(createPluginAccountAvailabilityReader(disabledInput).readCurrentArtifact(slot))
            .toEqual({ kind: 'unavailable', code: 'artifact_not_current' });
        expect(createPluginAccountAvailabilityReader(disabledInput).readAccountUiProjection()).toBeNull();
        const portableDigest = `sha256:${'c'.repeat(64)}`;
        const portable = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ ...intentRead(),
            intent: { ...disabled.intent!, enabled: true, desiredVersion: '2.0.0' },
            release: { ...intentRead().release!, ref: { pluginId: manifest.id, version: '2.0.0' },
                normalizedManifest: { ...manifest, version: '2.0.0' }, uiSlots: [{ contributionId: slot.contributionId, tier: slot.tier, platform: slot.platform,
                    artifactId: 'fixture', artifactDigest: portableDigest, hostUiApiRange: '^1.0.0' }] },
            uiArtifacts: [],
        });
        const portableInput = { ...input, snapshot: snapshot({ intentReads: [{ pluginId: manifest.id, response: portable }],
            materializations: [], snapshots: [] }) };
        expect(createPluginAccountAvailabilityReader(portableInput).readCurrentArtifact(slot))
            .toMatchObject({ kind: 'available', artifact: { digest: portableDigest, releaseVersion: '2.0.0' } });
        const portableUi = createPluginAccountAvailabilityReader(portableInput).readAccountUiProjection();
        expect(portableUi?.surfacePlacementsById[`surfacePlacement:${manifest.id}:fixture-page`])
            .toMatchObject({ binding: { container: 'appPage', targetKind: 'app' },
                hostAccountOrigin: { sourceCustody: { kind: 'account_release', version: '2.0.0' } } });
        // A declaration without an admitted graph remains descriptive; it grants no renderer bytes.
        expect(portableUi?.reactNativeBundlesById).toEqual({});
        expect(portableUi?.actionsById).toEqual({});
        expect(portableUi?.unknownEntriesById[`uiRenderer:${manifest.id}:fixture`])
            .toMatchObject({ contributionKind: 'uiRenderer', contributionId: 'fixture' });
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: input.hostBundledUi });
        store.replace({ scope, snapshot: input.snapshot });
        const bound = store.bind(scope);
        const accountUi = bound.readAccountUiProjection();
        const uiInputs = bound.readUiProjectionInputs();
        expect(uiInputs?.accountUiProjection).toBe(accountUi);
        store.replace({ scope, snapshot: { ...input.snapshot, availabilityCursor: 43 } });
        expect(store.bind(scope).readAccountUiProjection()).toBe(accountUi);
        expect(bound.readUiProjectionInputs()).toBe(uiInputs);
        store.retire([manifest.id]);
        expect(bound.readCurrentArtifact(slot)).toEqual({ kind: 'unavailable', code: 'artifact_not_current' });
        expect(bound.readAccountUiProjection()).toBeNull();
        expect(bound.readUiProjectionInputs()?.accountUiProjection).toBeNull();
    });
    it('projects admitted registry and skill declarations on a cold Account and retires their installation census', () => {
        const base = snapshot();
        const declaration = PluginPortableReleaseManifestV1Schema.parse({ ...intentRead().release!.normalizedManifest,
            contributes: { actions: [{ id: 'read', title: 'Read', scopes: ['global'], surfaces: ['ui'], placementBindings: [],
                dangerLevel: 'safe', execution: { target: 'daemon' } }],
                registrySources: [{ id: 'skills', title: 'Team skills', format: 'git', kinds: ['skill'], url: 'https://github.com/acme/skills' }],
                skills: [{ id: 'check', directory: './resources/skills/check' }] },
        });
        const materialization = { ...base.materializations[0]!, enabled: true, trustState: 'trusted' as const, declaredManifest: declaration };
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: { ...base, materializations: [materialization], snapshots: [
            { serverIdentityId: materialization.serverIdentityId, machineId: materialization.machineId, materializations: [materialization] },
        ] } });
        const reader = store.bind(scope);
        const installed = reader.readInstalledPlugins();
        if (installed.kind !== 'available') throw new Error('Fixture must be admitted');
        const projection = installed.plugins[0]!.installations[0]!.uiModel;
        expect(projection.installedPackagesById[materialization.pluginId]?.declaredExecution)
            .toEqual({ daemonActions: true, contributionPoints: false });
        expect(projection.registrySourcesById['com.acme.fixture/skills']).toMatchObject({ pluginId: 'com.acme.fixture',
            pluginVersion: '1.2.3', definition: { id: 'skills', kinds: ['skill'] } });
        expect(projection.registrySourcesById['com.acme.fixture/skills']).not.toHaveProperty('occurrenceId');
        expect(projection.skillsById['com.acme.fixture/check']).toMatchObject({ pluginId: 'com.acme.fixture',
            pluginVersion: '1.2.3', definition: { id: 'check', directory: './resources/skills/check' } });
        expect(projection.skillsById['com.acme.fixture/check']).not.toHaveProperty('occurrenceId');
        store.replace({ scope, snapshot: { ...base, availabilityCursor: 43, materializations: [], snapshots: [
            { serverIdentityId: materialization.serverIdentityId, machineId: materialization.machineId, materializations: [] },
        ] } });
        expect(reader.readInstalledPlugins()).toMatchObject({ kind: 'available', plugins: [] });
        expect(store.bind({ ...scope, accountId: 'another-account' }).readInstalledPlugins()).toMatchObject({ kind: 'unavailable' });
    });
    it('retains one derived catalog per snapshot without retaining authority after clear', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const reader = store.bind(scope);
        store.replace({ scope, snapshot: snapshot({ intentReads: [{ pluginId: 'com.acme.fixture', response: intentRead() }] }) });
        const observation = reader.getObservationSnapshot('com.acme.fixture');
        expect(store.bind({ ...scope })).toBe(reader);
        expect(store.bind({ ...scope }).classifyRelease).toBe(reader.classifyRelease);
        expect(store.bind({ ...scope }).getObservationSnapshot('com.acme.fixture')).toBe(observation);
        expect(observation).toEqual({});
        const normalizations = vi.spyOn(uiProjection, 'normalizePluginInstalledUiDeclarations');
        const releaseNormalizations = vi.spyOn(availability, 'normalizePluginReleaseFactsV1');
        const selections = vi.spyOn(availability, 'resolvePluginAccountExecutionSelectionV1');
        onTestFinished(() => { normalizations.mockRestore(); releaseNormalizations.mockRestore(); selections.mockRestore(); });
        const installed = reader.readInstalledPlugins();
        const materializations = reader.readMaterializations();
        const catalogs = new Set(Array.from({ length: 100 }, () => reader.readInstalledPlugins()));
        expect(catalogs.size).toBe(1);
        expect(reader.readInstalledPlugins()).toBe(installed);
        expect(reader.readMaterializations()).toBe(materializations);
        for (let index = 0; index < 100; index += 1) {
            expect(store.bind(scope).readCurrentAccountExecution('com.acme.fixture').kind).toBe('available');
            store.bind(scope).readAccountUiProjection();
        }
        expect(selections.mock.calls.length).toBeGreaterThanOrEqual(100);
        expect(normalizations).not.toHaveBeenCalled();
        expect(releaseNormalizations).not.toHaveBeenCalled();
        store.retire(['com.acme.fixture']);
        expect(reader.getObservationSnapshot('com.acme.fixture')).not.toBe(observation);
        expect(reader.readCurrentAccountExecution('com.acme.fixture').kind).toBe('unavailable');
        store.clear();
        expect(reader.getObservationSnapshot()).toBeNull();
        expect(reader.readInstalledPlugins()).toMatchObject({ kind: 'unavailable' });
        expect(reader.readMaterializations()).toMatchObject({ kind: 'unavailable' });
        store.replace({ scope, snapshot: snapshot({ availabilityCursor: 43 }) });
        expect(reader.readInstalledPlugins()).not.toBe(installed);
        expect(reader.readMaterializations()).toMatchObject({ kind: 'available', availabilityCursor: 43 });
    });
    it('reuses the Account UI projection when only the census cursor advances', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const reader = store.bind(scope);
        const pluginId = 'com.acme.fixture';
        const intent = intentRead();
        const release = intent.release!;
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...release.normalizedManifest,
            contributes: { actions: [{ id: 'read', title: 'Read', scopes: ['global'], surfaces: ['ui'],
                placementBindings: [], dangerLevel: 'safe', execution: { target: 'account',
                    account: { artifactId: 'account-actions', exportName: 'activate' } },
                inputSchema: { type: 'object', additionalProperties: false } }] },
        });
        const response = { ...intent, release: { ...release, normalizedManifest: manifest } };
        const initial = snapshot({ intentReads: [{ pluginId, response }], materializations: [], snapshots: [] });
        store.replace({ scope, snapshot: initial });
        const projection = reader.readAccountUiProjection();
        expect(projection?.actionsById[`${pluginId}/read`]).toBeDefined();
        const select = vi.spyOn(availability, 'resolvePluginAccountExecutionSelectionV1');
        onTestFinished(() => select.mockRestore());

        for (const availabilityCursor of [43, 44, 45, 46]) {
            store.replace({ scope, snapshot: { ...initial, availabilityCursor } });
            expect(reader.readAccountUiProjection()).toBe(projection);
            expect(reader.readMaterializations()).toMatchObject({ kind: 'available', availabilityCursor });
        }
        expect(select).toHaveBeenCalledTimes(0);

        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 47, intentReads: [{ pluginId,
            response: { ...response, intent: { ...response.intent!, enabled: false } },
        }] } });
        expect(select).toHaveBeenCalledTimes(1);
        expect(reader.readAccountUiProjection()?.actionsById[`${pluginId}/read`]).toBeUndefined();
    });

    it('retains identical all-plugin observations while publishing changed cursors, facts, and lifecycle', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const reader = store.bind(scope);
        const pluginId = 'com.acme.fixture';
        const response = intentRead();
        const initial = snapshot({ intentReads: [{ pluginId, response }] });
        expect(reader.getObservationSnapshot()).toBeNull();
        store.replace({ scope, snapshot: initial });
        const all = reader.getObservationSnapshot();
        const plugin = reader.getObservationSnapshot(pluginId);
        expect(all).not.toBeNull();
        store.replace({ scope, snapshot: initial });
        expect(reader.getObservationSnapshot()).toBe(all);
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 43 } });
        expect(reader.getObservationSnapshot(pluginId)).toBe(plugin);
        const cursorOnly = reader.getObservationSnapshot();
        expect(cursorOnly).not.toBe(all);
        expect(reader.readMaterializations()).toMatchObject({ kind: 'available', availabilityCursor: 43 });
        expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'available' });
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 43 } });
        expect(reader.getObservationSnapshot()).toBe(cursorOnly);
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 44 } });
        const cursorChanged = reader.getObservationSnapshot();
        expect(cursorChanged).not.toBe(cursorOnly);
        // Each intent read is stamped with the Account-wide cursor it was read at. That stamp
        // advances for every plugin whenever anything in the Account changes; it is not a fact
        // this plugin presents, so a peer's change must not wake it.
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 45, intentReads: [{ pluginId,
            response: { ...response, availabilityCursor: 45 },
        }] } });
        expect(reader.getObservationSnapshot(pluginId)).toBe(plugin);
        expect(reader.getObservationSnapshot()).not.toBe(cursorChanged);
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 44 } });
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 44, intentReads: [{ pluginId,
            response: { ...response, intent: { ...response.intent!, enabled: false } },
        }] } });
        const disabled = reader.getObservationSnapshot();
        expect(disabled).not.toBe(cursorChanged);
        expect(reader.getObservationSnapshot(pluginId)).not.toBe(plugin);
        expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'unavailable' });
        store.retire([pluginId]);
        expect(reader.getObservationSnapshot()).not.toBe(disabled);
        expect(reader.readCurrentAccountExecution(pluginId)).toMatchObject({ kind: 'unavailable' });
        store.clear();
        expect(reader.getObservationSnapshot()).toBeNull();
        store.replace({ scope, snapshot: initial });
        const restored = reader.getObservationSnapshot();
        expect(restored).not.toBe(all);
        const machineOnlyPluginId = 'com.acme.machine-only';
        store.replace({ scope, snapshot: { ...initial, materializations: [...initial.materializations,
            { ...initial.materializations[0]!, pluginId: machineOnlyPluginId },
        ] } });
        const added = reader.getObservationSnapshot();
        expect(added).not.toBe(restored);
        store.replace({ scope, snapshot: initial });
        expect(reader.getObservationSnapshot()).not.toBe(added);
        expect(reader.getObservationSnapshot(machineOnlyPluginId)).toBe(reader.getObservationSnapshot('com.acme.absent'));
        store.replace({ scope, snapshot: snapshot({ materializations: [], snapshots: [] }) });
        expect(reader.getObservationSnapshot()).not.toBe(restored);
        expect(reader.getObservationSnapshot(pluginId)).not.toBe(plugin);
        expect(reader.readMaterializations()).toMatchObject({ kind: 'available', materializations: [] });
        store.replace({ scope: { ...scope, accountId: 'another-account' }, snapshot: initial });
        expect(reader.getObservationSnapshot()).toBeNull();
    });
    it('keeps installation UI models when a manifest arrives with equal UI facts and replaces only real changes', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const response = intentRead();
        const base = snapshot({ intentReads: [{ pluginId: 'com.acme.fixture', response }] });
        const manifest = response.release!.normalizedManifest;
        const fleet = (declaredManifest: typeof manifest) => {
            const materializations = Array.from({ length: 20 }, (_, index) => ({ ...base.materializations[0]!, declaredManifest,
                declaredUiEntries: {}, machineId: `machine-${index + 1}`, materializationId: `install-${index + 1}` }));
            return { ...base, materializations, snapshots: materializations.map(row => ({ ...base.snapshots[0]!,
                machineId: row.machineId, materializations: [row] })) };
        };
        const read = () => {
            const installed = store.bind(scope).readInstalledPlugins();
            if (installed.kind !== 'available') throw new Error('Fixture installations must be available');
            return installed.plugins[0]!.installations.map(row => row.uiModel);
        };
        store.replace({ scope, snapshot: fleet(manifest) });
        const before = read();
        // A full manifest replaces the summary declaration: new identity, same UI facts.
        store.replace({ scope, snapshot: { ...fleet({ ...manifest, description: 'Full manifest' }), availabilityCursor: 43 } });
        const equal = read();
        expect(equal.filter((model, index) => model !== before[index]).length).toBe(0);
        // A real UI fact change still publishes, once per installation.
        store.replace({ scope, snapshot: { ...fleet({ ...manifest, displayName: 'Renamed fixture' }), availabilityCursor: 44 } });
        const renamed = read();
        expect(renamed.filter((model, index) => model !== equal[index]).length).toBe(20);
        expect(renamed[0]!.installedPackagesById['com.acme.fixture']?.displayName).toBe('Renamed fixture');
    });

    it('retains unchanged installation models across fresh readers while publishing current admission facts', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const response = intentRead();
        const base = snapshot({ intentReads: [{ pluginId: 'com.acme.fixture', response }] });
        const materialization = { ...base.materializations[0]!,
            declaredManifest: response.release!.normalizedManifest, declaredUiEntries: {} };
        const materializations = Array.from({ length: 100 }, (_, index) => index === 0 ? materialization : {
            ...materialization, machineId: `machine-${index + 1}`, materializationId: `install-${index + 1}`,
        });
        const initial = { ...base, materializations, snapshots: materializations.map(row => ({
            ...base.snapshots[0]!, machineId: row.machineId, materializations: [row],
        })) };
        store.replace({ scope, snapshot: initial });
        const before = store.bind(scope).readInstalledPlugins();
        if (before.kind !== 'available') throw new Error('Fixture installation must be available');
        const normalizations = vi.spyOn(uiProjection, 'normalizePluginInstalledUiDeclarations');
        onTestFinished(() => normalizations.mockRestore());
        const retainedModels = new Set<unknown>(before.plugins[0]!.installations.map(row => row.uiModel));
        const entries = vi.spyOn(Object, 'entries');
        onTestFinished(() => entries.mockRestore());
        const retainedModelWalks = () => entries.mock.calls.filter(([value]) => retainedModels.has(value)).length;
        for (let index = 0; index < 20; index += 1) {
            store.replace({ scope, snapshot: { ...initial, availabilityCursor: 43 + index, intentReads: [{
                pluginId: 'com.acme.fixture', response: { ...response, availabilityCursor: 43 + index,
                    intent: { ...response.intent!, revision: 'intent-2' } },
            }] } });
        }
        const reader = store.bind(scope);
        const after = reader.readInstalledPlugins();
        if (after.kind !== 'available') throw new Error('Fixture installation must remain available');
        expect(after.availabilityCursor).toBe(62);
        expect(reader.readCurrentReleaseSelection({ pluginId: 'com.acme.fixture' }))
            .toMatchObject({ kind: 'available', availabilityCursor: 62, intent: { revision: 'intent-2' } });
        expect(after.plugins[0]!.installations[0]!.uiModel).toBe(before.plugins[0]!.installations[0]!.uiModel);
        expect(after.plugins[0]).toBe(before.plugins[0]);
        expect(normalizations).not.toHaveBeenCalled();
        const observed = { ...materialization, observedAt: materialization.observedAt + 1 };
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 63, materializations: [observed, ...materializations.slice(1)] } });
        const observation = reader.readInstalledPlugins();
        if (observation.kind !== 'available') throw new Error('Observed installation must remain available');
        expect(observation.plugins[0]!.installations[0]!.materialization.observedAt).toBe(observed.observedAt);
        expect(normalizations).not.toHaveBeenCalled();
        expect(observation.plugins[0]!.installations[0]!.uiModel).toBe(after.plugins[0]!.installations[0]!.uiModel);
        expect(retainedModelWalks()).toBe(0);
        entries.mockClear();
        const changed = { ...initial.materializations[0]!, enabled: true };
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 64, materializations: [changed, ...materializations.slice(1)], snapshots: [{
            ...initial.snapshots[0]!, materializations: [changed],
        }, ...initial.snapshots.slice(1)] } });
        const updated = store.bind(scope).readInstalledPlugins();
        if (updated.kind !== 'available') throw new Error('Updated installation must remain available');
        expect(updated.plugins[0]!.installations[0]!.uiModel).not.toBe(after.plugins[0]!.installations[0]!.uiModel);
        expect(updated.plugins[0]!.installations[0]!.uiModel.installedPackagesById['com.acme.fixture']?.enabled).toBe(true);
        for (let index = 1; index < materializations.length; index += 1) {
            expect(updated.plugins[0]!.installations[index]!.uiModel).toBe(after.plugins[0]!.installations[index]!.uiModel);
        }
        expect(retainedModelWalks()).toBe(0);
        expect(before.plugins[0]!.installations[0]!.uiModel.installedPackagesById['com.acme.fixture']?.enabled).toBe(false);
        expect(normalizations).toHaveBeenCalledTimes(1);
        entries.mockClear();
        normalizations.mockClear();
        const replacement = { ...changed, materializationId: 'install-replacement' };
        store.replace({ scope, snapshot: { ...initial, availabilityCursor: 65,
            materializations: [replacement, ...materializations.slice(1)],
            snapshots: [{ ...initial.snapshots[0]!, materializations: [replacement] }, ...initial.snapshots.slice(1)],
        } });
        const replaced = store.bind(scope).readInstalledPlugins();
        if (replaced.kind !== 'available') throw new Error('Replacement installation must be available');
        const replacedModel = replaced.plugins[0]!.installations[0]!.uiModel;
        expect(replacedModel).not.toBe(updated.plugins[0]!.installations[0]!.uiModel);
        expect(replacedModel.installedPackagesById['com.acme.fixture']?.source?.locator).toBe('install-replacement');
        expect(entries.mock.calls.filter(([value]) => value === replacedModel).length).toBe(0);
        expect(retainedModelWalks()).toBe(0);
        expect(normalizations).toHaveBeenCalledTimes(1);
    });
    it('projects cold portable app and settings destinations from the exact release without reported descriptors or execution authority', () => {
        const release = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...intentRead(),
            release: {
                ...intentRead().release!,
                normalizedManifest: {
                    ...intentRead().release!.normalizedManifest,
                    contributes: { settings: [{
                        id: 'preferences', title: 'Preferences', scope: 'account', target: { kind: 'plugin' },
                        fields: [{ id: 'enabled', title: 'Enabled', schema: { type: 'boolean' }, default: true }],
                    }], ui: {
                        renderers: [
                            { id: 'page-renderer', kind: 'declarative', root: { kind: 'stack', children: [
                                { kind: 'text', text: 'Portable page' },
                                { kind: 'field', label: 'Enabled', control: { kind: 'toggle', settingId: 'enabled' } },
                            ] } },
                            { id: 'inline', kind: 'hostedHtml', source: artifactHtmlBundleFromBodyV1('<p>Portable settings</p>') },
                        ],
                        views: [{ id: 'page', container: 'appPage', target: { kind: 'app' }, renderer: 'page-renderer', title: 'Page' }],
                        settingsPages: [{ id: 'settings', group: { kind: 'host', id: 'general' }, renderer: 'inline', title: 'Settings' }],
                    } },
                },
            },
        }).release!;
        const base = snapshot();
        // This is the descriptor-free shape reconstructed by Availability on the server.
        const materialization = PluginMachineMaterializationV1Schema.parse({
            ...base.materializations[0]!, archiveDigestSha256: release.archiveDigestSha256, uiArtifacts: release.uiSlots,
        });
        const reader = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot({
            releases: [release], materializations: [materialization],
            snapshots: [{ ...base.snapshots[0]!, materializations: [materialization] }],
        }) });
        const installed = reader.readInstalledPlugins();
        if (installed.kind !== 'available') throw new Error('Expected installed inventory');
        const installation = installed.plugins[0]!.installations[0]!;
        const page = installation.uiModel.surfacePlacementsById['surfacePlacement:com.acme.fixture:page'];
        const settings = installation.uiModel.settingsPagesById['settingsPage:com.acme.fixture:settings'];
        expect(installation.uiDeclarationState).toBe('known');
        expect(page).toMatchObject({ descriptorId: 'page', availability: { state: 'available' } });
        expect(settings).toMatchObject({ descriptorId: 'settings', renderer: { kind: 'hostedHtml' } });
        expect(admitDeclarativeStaticModel({ model: page?.renderer.kind === 'declarative' ? page.renderer.model : null,
            expectedPluginId: materialization.pluginId })?.root).toMatchObject({ kind: 'stack', children: [
                { kind: 'text', text: 'Portable page' },
                { kind: 'field', setting: { id: 'enabled', descriptor: { scope: 'account', default: true } } },
            ] });
        for (const destination of [page, settings]) {
            expect(destination).not.toHaveProperty('occurrenceId');
            expect(destination).not.toHaveProperty('materializationRef');
            expect(destination).not.toHaveProperty('hostOrigin');
        }
        expect(installation.uiModel.generation).toBeNull();
        expect(installation.execution.validation.kind).toBe('rejected');
    });
    it('uses installed immutable release facts descriptively without enabling Account execution', () => {
        const release = intentRead().release!;
        const base = snapshot();
        const materialization = { ...base.materializations[0]!, archiveDigestSha256: release.archiveDigestSha256, uiArtifacts: release.uiSlots };
        const reader = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot({
            releases: [release], materializations: [materialization],
            snapshots: [{ ...base.snapshots[0]!, materializations: [materialization] }],
        }) });
        expect(reader.readInstalledPlugins()).toMatchObject({ plugins: [{ installations: [{ release, declaration: release.normalizedManifest }] }] });
        expect(reader.classifyRelease(materialization).validation.kind).toBe('rejected');
    });
    it('projects reported offline page declarations without inventing a process occurrence', () => {
        const base = snapshot();
        const id = 'surfacePlacement:com.acme.fixture:page';
        const materialization = PluginMachineMaterializationV1Schema.parse({ ...base.materializations[0],
            declaredManifest: intentRead().release!.normalizedManifest,
            declaredUiEntries: { [id]: {
                id, pluginId: 'com.acme.fixture', contributionKind: 'surfacePlacement', descriptorId: 'page',
                binding: normalizePluginUiDestinationBindingV1({ pluginId: 'com.acme.fixture', destinationId: 'page', rendererId: 'renderer', container: 'appPage', target: { kind: 'app' } }),
                target: { kind: 'app' }, renderer: { kind: 'declarative', contributionId: 'renderer' },
                display: { title: 'Page' }, availability: { state: 'available', reason: 'available', diagnostics: [] },
            } },
        });
        const reader = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot({
            materializations: [materialization], snapshots: [{ ...base.snapshots[0]!, materializations: [materialization] }],
        }) });
        const installed = reader.readInstalledPlugins();
        expect(installed.kind).toBe('available');
        if (installed.kind !== 'available') throw new Error('Expected descriptive inventory');
        const page = installed.plugins[0]!.installations[0]!.uiModel.surfacePlacementsById[id];
        expect(page).toMatchObject({ descriptorId: 'page' });
        expect(page).not.toHaveProperty('occurrenceId');
        expect(page).not.toHaveProperty('materializationRef');
        expect(installed.plugins[0]!.installations[0]!.uiModel.generation).toBeNull();
        expect(installed.plugins[0]!.installations[0]!.uiModel.installedPackagesById[materialization.pluginId]).toMatchObject({
            id: materialization.pluginId, version: materialization.version, enabled: false,
        });
    });
    it.each(['bundledFirstParty', 'localPath'] as const)('settles a %s declaration as unavailable after the production report projection', (sourceClass) => {
        // FIX-DECL-BRIEF item 2 permits a settled failure. The census intentionally
        // omits source-bound content (docs/plugin-platform.md, installation reporting).
        const declaration = intentRead().release!.normalizedManifest;
        const published = availability.projectPluginMachineMaterializationReportFactsV1({
            ...snapshot().materializations[0]!, sourceClass, portableRelease: false,
            enabled: true, trustState: 'trusted', declaredManifest: declaration, uiArtifacts: [],
        });
        const reader = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot({
            materializations: [published], snapshots: [{
                serverIdentityId: published.serverIdentityId, machineId: published.machineId,
                materializations: [published],
            }],
        }) });
        const installed = reader.readInstalledPlugins();
        expect(installed).toMatchObject({ kind: 'available', completeness: 'complete', plugins: [{ installations: [{
            declarationState: 'unavailable', declaration: null, uiDeclarationState: 'unavailable', release: null,
        }] }] });
        // Descriptor-bearing historical inputs remain readable without claiming
        // an immutable release or selecting an Account execution source.
        const described = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot({
            materializations: [{ ...published, declaredManifest: declaration, declaredUiEntries: {} }],
            snapshots: [],
        }) }).readInstalledPlugins();
        expect(described).toMatchObject({ plugins: [{ installations: [{
            declarationState: 'known', declaration, uiDeclarationState: 'known', release: null,
        }] }] });
    });

    it('describes an installed release without an enabled Account intent and retains unknown declarations as preparing', () => {
        const base = snapshot();
        const declaration = intentRead().release!.normalizedManifest;
        const known = { ...base.materializations[0]!, declaredManifest: declaration };
        const unknown = { ...base.materializations[0]!, materializationId: 'install-2', machineId: 'machine-2' };
        const reader = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot({
            materializations: [known, unknown],
            snapshots: [
                { serverIdentityId: known.serverIdentityId, machineId: known.machineId, materializations: [known] },
                { serverIdentityId: unknown.serverIdentityId, machineId: unknown.machineId, materializations: [unknown] },
            ],
        }) });
        expect(reader.readInstalledPlugins()).toMatchObject({
            kind: 'available', completeness: 'complete',
            plugins: [{ pluginId: known.pluginId, installations: [
                { declaration, declarationState: 'known', execution: { validation: { kind: 'rejected' } } },
                { declaration: null, declarationState: 'preparing' },
            ] }],
        });
        expect(reader.readCurrentArtifact({ pluginId: known.pluginId, ...hostedSlot }).kind).toBe('unavailable');
        expect(reader.readInstalledPlugins()).toMatchObject({ plugins: [{ installations: [
            { uiDeclarationState: 'preparing' }, { uiDeclarationState: 'preparing' },
        ] }] });
    });

    it('retains omitted installations on incomplete inventory and removes only a machine with an exact empty report', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const base = snapshot();
        const first = base.materializations[0]!;
        const second = { ...first, machineId: 'machine-2', materializationId: 'install-2' };
        store.replace({ scope, snapshot: snapshot({ materializations: [first, second], snapshots: [
            base.snapshots[0]!, { serverIdentityId: second.serverIdentityId, machineId: second.machineId, materializations: [second] },
        ] }) });
        store.replace({ scope, snapshot: snapshot({ materializations: [], snapshots: [{
            serverIdentityId: first.serverIdentityId, machineId: first.machineId, materializations: [],
        }], inventoryComplete: false }) });
        expect(store.bind(scope).readInstalledPlugins()).toMatchObject({
            completeness: 'incomplete', plugins: [{ installations: [{ materialization: second }] }],
        });
        store.replace({ scope, snapshot: snapshot({ materializations: [], snapshots: [], inventoryComplete: false }) });
        expect(store.bind(scope).readMaterializations()).toMatchObject({ materializations: [second] });
    });

    const machineBoundSlot = {
        pluginId: 'happier.fixture',
        contributionId: 'fixture-list-page-native',
        tier: 'reactNative' as const,
        platform: 'web' as const,
    };

    function machineBoundMaterialization(digest = `sha256:${'d'.repeat(64)}`) {
        return PluginMachineMaterializationV1Schema.parse({
            serverIdentityId: 'srv_fixture',
            machineId: 'machine-1',
            materializationId: 'bundled-fixture',
            pluginId: 'happier.fixture',
            version: '0.0.0',
            sourceClass: 'localPath',
            portableRelease: false,
            uiArtifacts: [{
                contributionId: 'fixture-list-page-native',
                artifactId: 'fixture-list-page-native',
                tier: 'reactNative',
                platform: 'web',
                artifactDigest: digest,
                hostUiApiRange: '^1.0.0',
            }],
            enabled: true,
            trustState: 'trusted',
            observedAt: 1_700_000_000_000,
        });
    }

    it('does not admit a slot from machine materialization alone without an Account release', () => {
        const reader = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot() });

        expect(reader.readCurrentArtifact(machineBoundSlot)).toEqual({
            kind: 'unavailable',
            code: 'artifact_not_current',
        });
    });

    it('retires only named plugin authority without rewriting the separately owned machine snapshot', () => {
        const retiredPluginId = 'com.acme.retired';
        const retiredResponse = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...intentRead(),
            intent: { ...intentRead().intent!, pluginId: retiredPluginId },
            release: {
                ...intentRead().release!,
                ref: { pluginId: retiredPluginId, version: '1.2.3' },
                normalizedManifest: { ...intentRead().release!.normalizedManifest, id: retiredPluginId },
            },
            uiArtifacts: [],
        });
        const materializations = [machineBoundMaterialization()];
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({
            scope,
            snapshot: snapshot({
                intentReads: [
                    { pluginId: 'com.acme.fixture', response: intentRead() },
                    { pluginId: retiredPluginId, response: retiredResponse },
                ],
                materializations,
                snapshots: [{
                    serverIdentityId: materializations[0]!.serverIdentityId,
                    machineId: materializations[0]!.machineId,
                    materializations,
                }],
            }),
        });
        const reader = store.bind(scope);
        let notifications = 0;
        reader.subscribe(() => { notifications += 1; });

        store.retire([retiredPluginId]);

        expect(notifications).toBe(1);
        expect(reader.readCurrentSettingsDeclaration({ pluginId: retiredPluginId }))
            .toEqual({ kind: 'unavailable', code: 'artifact_not_current' });
        expect(reader.readCurrentArtifact({ pluginId: 'com.acme.fixture', ...hostedSlot }))
            .toMatchObject({ kind: 'available' });
        expect(reader.readMaterializations()).toMatchObject({
            kind: 'available',
            intentReads: [{ pluginId: 'com.acme.fixture' }],
            materializations,
            snapshots: [{ materializations }],
        });
    });

    it('projects only Account currentness/materialization facts and never a byte-source or renderer URL selector', () => {
        const reader = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot() });

        expect(reader).not.toHaveProperty('readHostedWebArtifact');
        expect(reader.readMaterializations()).toMatchObject({
            kind: 'available',
            availabilityCursor: 42,
            materializations: [expect.objectContaining({
                materializationId: 'install-1',
                enabled: false,
                trustState: 'revoked',
            })],
        });
    });

    it('derives the current Artifact coordinate from the canonical intent-read response without granting a byte source', () => {
        const reader = createPluginAccountAvailabilityReader({
            scope,
            snapshot: {
                ...snapshot(),
                intentReads: [{
                    pluginId: 'com.acme.fixture',
                    response: intentRead(),
                }],
            },
        });

        expect(reader.readCurrentArtifact({
            pluginId: 'com.acme.fixture',
            ...hostedSlot,
        })).toEqual({
            kind: 'available',
            availabilityCursor: 42,
            artifact: expect.objectContaining({
                pluginId: 'com.acme.fixture',
                contributionId: 'hosted',
                tier: 'hostedWeb',
                platform: 'web',
                accountArtifactId: '00000000-0000-4000-8000-000000000001',
                artifactId: 'hosted',
                digest: artifactDigest,
                releaseVersion: '1.2.3',
            }),
        });
        expect(reader.readCurrentArtifact({
            pluginId: 'com.acme.fixture',
            ...hostedSlot,
        })).not.toHaveProperty('artifact.entryPath');
    });

    it('withholds Account-hosted provenance when hosting is unavailable or the intent opts out while preserving Artifact admission', () => {
        const response = intentRead();
        const intent = response.intent;
        if (!intent) throw new Error('Fixture requires a current intent.');
        for (const input of [
            { hostingCapability: { enabled: false as const }, offlineUiHosting: 'enabled' as const },
            { hostingCapability: response.hostingCapability, offlineUiHosting: 'disabled' as const },
        ]) {
            const reader = createPluginAccountAvailabilityReader({
                scope,
                snapshot: {
                    ...snapshot(),
                    intentReads: [{
                        pluginId: 'com.acme.fixture',
                        response: {
                            ...response,
                            hostingCapability: input.hostingCapability,
                            intent: { ...intent, offlineUiHosting: input.offlineUiHosting },
                        },
                    }],
                },
            });

            expect(reader.readCurrentArtifact({
                pluginId: 'com.acme.fixture',
                ...hostedSlot,
            })).toEqual({
                kind: 'available',
                availabilityCursor: 42,
                artifact: {
                    pluginId: 'com.acme.fixture',
                    contributionId: 'hosted',
                    artifactId: 'hosted',
                    tier: 'hostedWeb',
                    platform: 'web',
                    digest: artifactDigest,
                    hostUiApiRange: '^1.0.0',
                    releaseVersion: '1.2.3',
                },
            });
        }
    });

    it('admits only the current enabled release Package Asset descriptor without exposing its Artifact transport', () => {
        const response = intentRead();
        if (!response.release) throw new Error('Fixture requires a current release.');
        const reader = createPluginAccountAvailabilityReader({
            scope,
            snapshot: {
                ...snapshot(),
                intentReads: [{
                    pluginId: 'com.acme.fixture',
                    response,
                }],
            },
        });

        expect(reader.readCurrentPackageAsset({ pluginId: 'com.acme.fixture' })).toEqual({
            kind: 'available',
            availabilityCursor: 42,
            packageAsset: {
                pluginId: 'com.acme.fixture',
                releaseVersion: '1.2.3',
                descriptor: response.release.packageAssetArchive,
            },
        });
        expect(reader.readCurrentPackageAsset({ pluginId: 'com.acme.fixture' }))
            .not.toHaveProperty('packageAsset.artifactId');
    });

    it('projects the selected package archive into hosting administration without requiring a UI slot', () => {
        const response = intentRead();
        if (!response.release) throw new Error('Fixture requires a release.');
        const reader = createPluginAccountAvailabilityReader({
            scope,
            snapshot: snapshot({
                intentReads: [{
                    pluginId: 'com.acme.fixture',
                    response: { ...response, release: { ...response.release, uiSlots: [] }, uiArtifacts: [] },
                }],
            }),
        });
        expect(reader.readCurrentHostedArtifactAdministration({ pluginId: 'com.acme.fixture' }))
            .toMatchObject({
                kind: 'available',
                release: { packageAssetArchive: response.release.packageAssetArchive },
            });
    });

    it('admits package publication only for an enabled opted-in release with server hosting and no exact hosted archive', () => {
        const response = intentRead();
        if (!response.release || !response.intent) throw new Error('Fixture requires a selected release.');
        const manifest = {
            ...response.release.normalizedManifest,
            contributes: {
                resources: [{ id: 'mark', kind: 'asset', path: 'assets/mark.png', contentType: 'image/png' }],
            },
        };
        const archive = createPackageAssetArchiveV1({
            manifest,
            files: [{ path: 'assets/mark.png', bytes: new Uint8Array([1, 2, 3]) }],
        });
        if (!archive) throw new Error('Fixture requires a package archive.');
        const release = { ...response.release, normalizedManifest: manifest, packageAssetArchive: archive.descriptor, uiSlots: [] };
        const read = (overrides: Readonly<Record<string, unknown>> = {}) => createPluginAccountAvailabilityReader({
            scope,
            snapshot: snapshot({ intentReads: [{ pluginId: release.ref.pluginId, response:
                PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
                    ...response, release, uiArtifacts: [], packageAssets: [], ...overrides,
                }),
            }] }),
        }).readCurrentHostedPackageAssetPublicationTarget({ pluginId: release.ref.pluginId });

        expect(read()).toMatchObject({ kind: 'available', target: { release: release.ref, descriptor: archive.descriptor } });
        expect(read({ hostingCapability: { enabled: false } })).toMatchObject({ kind: 'unavailable' });
        expect(read({ intent: { ...response.intent, offlineUiHosting: 'disabled' } })).toMatchObject({ kind: 'unavailable' });
        expect(read({ intent: { ...response.intent, enabled: false } })).toMatchObject({ kind: 'unavailable' });
        expect(read({ packageAssets: [{
            release: release.ref,
            descriptor: archive.descriptor,
            artifactId: '00000000-0000-4000-8000-000000000002',
        }] })).toMatchObject({ kind: 'unavailable', code: 'artifact_already_hosted' });
    });

    it('admits the current normalized declaration for Account Settings even when activation is disabled', () => {
        const response = intentRead();
        if (!response.intent || !response.release) throw new Error('Fixture requires a current release.');
        const reader = createPluginAccountAvailabilityReader({
            scope,
            snapshot: {
                ...snapshot(),
                intentReads: [{
                    pluginId: 'com.acme.fixture',
                    response: {
                        ...response,
                        intent: { ...response.intent, enabled: false },
                    },
                }],
            },
        });

        expect(reader.readCurrentSettingsDeclaration({ pluginId: 'com.acme.fixture' })).toEqual({
            kind: 'available',
            availabilityCursor: 42,
            declaration: response.release.normalizedManifest,
        });
        expect(reader.readCurrentAccountExecution('com.acme.fixture')).toMatchObject({
            kind: 'unavailable',
            code: 'plugin_disabled',
        });
    });

    it('admits the current Account release selection with its CAS revision even while the release is disabled', () => {
        const response = intentRead();
        if (!response.intent || !response.release) throw new Error('Fixture requires a current release.');
        const disabledIntent = { ...response.intent, enabled: false };
        const reader = createPluginAccountAvailabilityReader({
            scope,
            snapshot: {
                ...snapshot(),
                intentReads: [{
                    pluginId: 'com.acme.fixture',
                    response: {
                        ...response,
                        intent: disabledIntent,
                    },
                }],
            },
        });

        expect(reader.readCurrentReleaseSelection({ pluginId: 'com.acme.fixture' })).toEqual({
            kind: 'available',
            availabilityCursor: 42,
            intent: disabledIntent,
            release: {
                ref: response.release.ref,
                normalizedManifest: response.release.normalizedManifest,
            },
        });
        expect(reader.readCurrentAccountDataCapability({ pluginId: 'com.acme.fixture' })).toEqual({
            kind: 'unavailable',
            code: 'account_data_not_current',
        });
    });

    it('projects an exact Collection ref and its declared destination without deciding digest compatibility', () => {
        const ref = {
            pluginId: 'com.acme.fixture',
            collectionId: 'tasks',
            schemaVersion: 2,
            contractDigest: 'A'.repeat(43),
        };
        const response = intentRead();
        if (!response.release) throw new Error('expected a portable release');
        const manifest = response.release.normalizedManifest;
        const reader = createPluginAccountAvailabilityReader({
            scope,
            snapshot: {
                ...snapshot(),
                intentReads: [{
                    pluginId: 'com.acme.fixture',
                    response: {
                        ...response,
                        release: {
                            ...response.release,
                            collectionContracts: [ref],
                            normalizedManifest: {
                                ...manifest,
                                contributes: {
                                    ...manifest.contributes,
                                    accountCollections: [{
                                        id: ref.collectionId, schemaVersion: ref.schemaVersion, sharedRowDestination: 'task-reader',
                                        schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
                                        rowIdField: 'id', serverReadable: ['title'], indexes: [], uiQueries: [], relations: [],
                                        migrations: [], identityFields: [],
                                    }],
                                },
                            },
                        },
                    },
                }],
            },
        });

        expect(reader.readCurrentCollectionContract({
            pluginId: 'com.acme.fixture',
            collectionId: 'tasks',
        })).toEqual({
            kind: 'available',
            availabilityCursor: 42,
            ref,
            sharedRowDestination: 'task-reader',
        });
        expect(reader.readCurrentCollectionContract({
            pluginId: 'com.acme.fixture',
            collectionId: 'tasks',
        })).not.toHaveProperty('contract');
        const retained = { ...ref, contractDigest: `${'B'.repeat(42)}A` };
        expect(reader.readCurrentCollectionContract({
            pluginId: ref.pluginId, collectionId: ref.collectionId, ref: retained,
        })).toEqual({ kind: 'available', availabilityCursor: 42, ref: retained, sharedRowDestination: 'task-reader' });
        expect(reader.readCurrentCollectionContract({
            pluginId: 'com.acme.fixture',
            collectionId: 'projects',
        })).toEqual({
            kind: 'unavailable',
            code: 'collection_not_current',
        });
    });

    it('admits the writer ref of a release-less daemon claim without selecting release UI', () => {
        const ref = {
            pluginId: 'com.acme.fixture',
            collectionId: 'tasks',
            schemaVersion: 2,
            contractDigest: 'A'.repeat(43),
        };
        const response = intentRead();
        if (!response.intent) throw new Error('Fixture requires an intent.');
        const readerFor = (enabled: boolean) => createPluginAccountAvailabilityReader({
            scope,
            snapshot: {
                ...snapshot(),
                intentReads: [{
                    pluginId: 'com.acme.fixture',
                    response: {
                        ...response,
                        intent: {
                            ...response.intent!,
                            desiredVersion: null,
                            enabled,
                            writableCollections: [ref],
                        },
                        release: null,
                        uiArtifacts: [],
                        packageAssets: [],
                    },
                }],
            },
        });

        expect(readerFor(true).readCurrentCollectionContract({
            pluginId: 'com.acme.fixture',
            collectionId: 'tasks',
        })).toEqual({ kind: 'available', availabilityCursor: 42, ref });
        const compiledRef = { ...ref, schemaVersion: 1, contractDigest: 'B'.repeat(43) };
        const bundledReader = createPluginAccountAvailabilityReader({
            scope,
            snapshot: snapshot({ intentReads: [{ pluginId: ref.pluginId, response: {
                ...response, intent: { ...response.intent!, desiredVersion: null, writableCollections: [ref] }, release: null,
            } }] }),
            hostBundledUi: [{ pluginId: ref.pluginId, pluginVersion: '1.0.0', packageName: '@happier-dev/plugins-fixture',
                displayName: 'Fixture', entriesById: {}, collectionContracts: [compiledRef] }],
        });
        // The older app's compiled reader must reach Data unchanged. Availability
        // cannot silently replace it with the newer daemon's writer contract.
        expect(bundledReader.readCurrentCollectionContract({ pluginId: ref.pluginId, collectionId: ref.collectionId }))
            .toEqual({ kind: 'available', availabilityCursor: 42, ref: compiledRef });
        expect(readerFor(true).readCurrentAccountDataCapability({
            pluginId: 'com.acme.fixture',
        })).toEqual({ kind: 'available', availabilityCursor: 42 });
        // The claim is the daemon-admitted plugin's Data authority, so its own
        // Account KV is admitted without a release declaration.
        expect(readerFor(true).readCurrentAccountKvCapability({
            pluginId: 'com.acme.fixture',
        })).toEqual({ kind: 'available', availabilityCursor: 42 });
        expect(readerFor(false).readCurrentAccountKvCapability({
            pluginId: 'com.acme.fixture',
        })).toEqual({ kind: 'unavailable', code: 'account_kv_not_current' });
        // A claim is Data authority only; release-selected UI stays unselected.
        expect(readerFor(true).readCurrentPackageAsset({
            pluginId: 'com.acme.fixture',
        })).toEqual({ kind: 'unavailable', code: 'artifact_not_current' });
        expect(readerFor(false).readCurrentCollectionContract({
            pluginId: 'com.acme.fixture',
            collectionId: 'tasks',
        })).toEqual({ kind: 'unavailable', code: 'collection_not_current' });
    });

    it('admits bundled Account Data without a daemon claim and respects disablement', () => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            ...intentRead().release!.normalizedManifest,
            hostAccess: {
                required: [{
                    id: 'account-storage',
                    capability: 'storage.account',
                    reason: 'Read durable Session relations.',
                    scope: { enabled: true },
                }],
                optional: [],
            },
        });
        const readerFor = (disabled: boolean, declaredManifest = manifest) => createPluginAccountAvailabilityReader({
            scope,
            snapshot: snapshot({
                intentReads: disabled ? [{
                    pluginId: manifest.id,
                    response: { ...intentRead(), intent: { ...intentRead().intent!, enabled: false } },
                }] : [],
                materializations: [],
                snapshots: [],
            }),
            hostBundledUi: [{
                pluginId: manifest.id,
                pluginVersion: manifest.version,
                displayName: typeof manifest.displayName === 'string' ? manifest.displayName : manifest.displayName.fallback,
                packageName: '@happier-dev/plugins-fixture',
                normalizedManifest: declaredManifest,
                entriesById: {},
            }],
        });
        expect(readerFor(false).readCurrentAccountExecution(manifest.id).kind).toBe('available');
        expect(readerFor(false).readCurrentAccountKvCapability({ pluginId: manifest.id }).kind).toBe('available');
        expect(readerFor(false).readCurrentAccountDataCapability({ pluginId: manifest.id })).toEqual({
            kind: 'available', availabilityCursor: 42,
        });
        expect(readerFor(true).readCurrentAccountDataCapability({ pluginId: manifest.id }).kind).toBe('unavailable');
        const optionalStorage = PluginPortableReleaseManifestV1Schema.parse({
            ...manifest,
            hostAccess: { required: [], optional: manifest.hostAccess.required },
        });
        expect(readerFor(false, optionalStorage).readCurrentAccountDataCapability({ pluginId: manifest.id }).kind).toBe('unavailable');
    });

    it('admits Account Data rendering for either a Collection contract or declared Account KV', () => {
        const ref = {
            pluginId: 'com.acme.fixture',
            collectionId: 'tasks',
            schemaVersion: 2,
            contractDigest: 'A'.repeat(43),
        };
        const response = intentRead();
        const readerFor = (input: Readonly<{
            contracts: readonly typeof ref[];
            enabled?: boolean;
            accountStorage?: 'required' | 'optional';
        }>) => createPluginAccountAvailabilityReader({
            scope,
            snapshot: {
                ...snapshot(),
                intentReads: [{
                    pluginId: 'com.acme.fixture',
                    response: {
                        ...response,
                        intent: response.intent
                            ? { ...response.intent, enabled: input.enabled ?? true }
                            : null,
                        release: response.release
                            ? {
                                ...response.release,
                                collectionContracts: input.contracts,
                                normalizedManifest: {
                                    ...response.release.normalizedManifest,
                                    hostAccess: {
                                        required: input.accountStorage === 'required'
                                            ? [{
                                                id: 'account-storage',
                                                capability: 'storage.account' as const,
                                                reason: 'Persist Account-scoped plugin state.',
                                                scope: { enabled: true as const },
                                            }]
                                            : [],
                                        optional: input.accountStorage === 'optional'
                                            ? [{
                                                id: 'optional-account-storage',
                                                capability: 'storage.account' as const,
                                                reason: 'Persist optional Account-scoped plugin state.',
                                                scope: { enabled: true as const },
                                            }]
                                            : [],
                                    },
                                },
                            }
                            : null,
                    },
                }],
            },
        });

        expect(readerFor({ contracts: [] }).readCurrentAccountDataCapability({
            pluginId: 'com.acme.fixture',
        })).toEqual({
            kind: 'unavailable',
            code: 'account_data_not_current',
        });
        expect(readerFor({ contracts: [ref] }).readCurrentAccountKvCapability({
            pluginId: 'com.acme.fixture',
        })).toEqual({
            kind: 'unavailable',
            code: 'account_kv_not_current',
        });
        expect(readerFor({ contracts: [], accountStorage: 'required' }).readCurrentAccountDataCapability({
            pluginId: 'com.acme.fixture',
        })).toEqual({
            kind: 'available',
            availabilityCursor: 42,
        });
        expect(readerFor({ contracts: [], accountStorage: 'required' }).readCurrentAccountKvCapability({
            pluginId: 'com.acme.fixture',
        })).toEqual({
            kind: 'available',
            availabilityCursor: 42,
        });
        expect(readerFor({ contracts: [], accountStorage: 'optional' }).readCurrentAccountDataCapability({
            pluginId: 'com.acme.fixture',
        })).toEqual({
            kind: 'unavailable',
            code: 'account_data_not_current',
        });
        // Read capability is release-declared, not inferred from the mutable
        // intent list. CAS remains Data-owned and can require a writable grant.
        expect(readerFor({ contracts: [ref] }).readCurrentAccountDataCapability({
            pluginId: 'com.acme.fixture',
        })).toEqual({
            kind: 'available',
            availabilityCursor: 42,
        });
        expect(readerFor({ contracts: [ref], enabled: false }).readCurrentAccountDataCapability({
            pluginId: 'com.acme.fixture',
        })).toEqual({
            kind: 'unavailable',
            code: 'account_data_not_current',
        });
    });

    it('derives exact Account-release correspondence from a strict materialization without electing a machine', () => {
        const response = intentRead();
        const currentRelease = response.release;
        if (!currentRelease) throw new Error('Fixture requires a current release.');
        const reader = createPluginAccountAvailabilityReader({
            scope,
            snapshot: {
                ...snapshot(),
                intentReads: [{
                    pluginId: 'com.acme.fixture',
                    response,
                }],
            },
        });
        const classifyRelease = reader.classifyRelease;
        const exact = {
            ...snapshot().materializations[0]!,
            enabled: true,
            trustState: 'trusted' as const,
            archiveDigestSha256: currentRelease.archiveDigestSha256,
            uiArtifacts: currentRelease.uiSlots.map((slot) => ({
                contributionId: slot.contributionId,
                artifactId: slot.artifactId,
                tier: slot.tier,
                platform: slot.platform,
                artifactDigest: slot.artifactDigest,
                hostUiApiRange: slot.hostUiApiRange,
            })),
        };
        const identity = {
            serverIdentityId: exact.serverIdentityId,
            materializationRef: {
                machineId: exact.machineId,
                materializationId: exact.materializationId,
                pluginId: exact.pluginId,
            },
        };

        expect(classifyRelease(exact)).toEqual({
            ...identity,
            releaseContent: 'matched',
            validation: { kind: 'admitted' },
        });
        for (const correspondenceMismatch of [
            PluginMachineMaterializationV1Schema.parse({
                ...exact,
                version: '1.2.4',
            }),
            PluginMachineMaterializationV1Schema.parse({
                ...exact,
                uiArtifacts: [{
                    ...exact.uiArtifacts[0]!,
                    artifactDigest: `sha256:${'c'.repeat(64)}`,
                }],
            }),
        ]) {
            expect(classifyRelease(correspondenceMismatch)).toEqual({
                ...identity,
                releaseContent: 'conflict',
                validation: { kind: 'admitted' },
            });
        }
        expect(classifyRelease({ ...exact, portableRelease: false })).toEqual({
            ...identity,
            releaseContent: 'unknown',
            validation: { kind: 'rejected', reason: 'non_portable' },
        });
        const noRelease = createPluginAccountAvailabilityReader({ scope, snapshot: {
            ...snapshot(), intentReads: [{ pluginId: exact.pluginId, response: { ...response, intent: null, release: null } }],
        } });
        expect(noRelease.classifyRelease(exact).validation).toEqual({ kind: 'rejected', reason: 'release_unavailable' });
        expect(noRelease.classifyRelease({ ...exact, portableRelease: false }).validation)
            .toEqual({ kind: 'rejected', reason: 'non_portable' });
    });

    it('offers an explicit Account choice for a new Reading List archive without treating it as executable', () => {
        const pluginId = 'local.reading-list';
        const response = intentRead();
        const releaseAt = (version: string, digest: string): availability.PluginReleaseFactsV1 => ({
            ...response.release!,
            ref: { pluginId, version },
            normalizedManifest: { ...response.release!.normalizedManifest, id: pluginId, version },
            archiveDigestSha256: `sha256:${digest.repeat(64)}`,
        });
        const selected = releaseAt('0.1.0', 'a');
        const update = releaseAt('0.2.0', 'b');
        const archiveAt = (release: typeof selected) => PluginMachineMaterializationV1Schema.parse({
            ...snapshot().materializations[0]!, pluginId, sourceClass: 'versionedArchive',
            enabled: true, trustState: 'trusted', version: release.ref.version,
            archiveDigestSha256: release.archiveDigestSha256, uiArtifacts: release.uiSlots,
        });
        const updatedArchive = archiveAt(update);
        const conflictingArchive = archiveAt(releaseAt('0.1.0', 'c'));
        const readerFor = (materialization: typeof updatedArchive, hasChoice: boolean) => createPluginAccountAvailabilityReader({
            scope,
            snapshot: snapshot({
                materializations: [materialization], releases: [selected, update],
                snapshots: [{ serverIdentityId: materialization.serverIdentityId, machineId: materialization.machineId,
                    materializations: [materialization] }],
                intentReads: [{ pluginId, response: { ...response, uiArtifacts: [],
                    intent: hasChoice ? { ...response.intent!, pluginId, desiredVersion: selected.ref.version } : null,
                    release: hasChoice ? selected : null,
                } }],
            }),
        });

        const updating = readerFor(updatedArchive, true);
        expect(updating.classifyRelease(updatedArchive)).toMatchObject({
            releaseContent: 'conflict', accountReleaseChoice: 'newer',
        });
        expect(updating.readCurrentReleaseSelection({ pluginId })).toMatchObject({
            kind: 'available', release: { ref: { version: '0.1.0' } },
        });
        expect(readerFor(conflictingArchive, true).classifyRelease(conflictingArchive)).toMatchObject({ releaseContent: 'conflict' });
        expect(readerFor(conflictingArchive, true).classifyRelease(conflictingArchive)).not.toHaveProperty('accountReleaseChoice');
        const unselected = readerFor(updatedArchive, false);
        expect(unselected.classifyRelease(updatedArchive)).toMatchObject({
            releaseContent: 'matched', accountReleaseChoice: 'initial',
        });
        expect(unselected.readCurrentSettingsDeclaration({ pluginId })).toMatchObject({
            kind: 'unavailable', code: 'artifact_not_current',
        });
    });

    it('keeps a source-runtime bundled Channels census descriptive until its daemon source is admitted', () => {
        const materialization = PluginMachineMaterializationV1Schema.parse({
            ...machineBoundMaterialization(),
            pluginId: 'happier.channels',
            materializationId: 'daemon-selected:happier.channels',
            sourceClass: 'bundledFirstParty',
        });
        const reader = createPluginAccountAvailabilityReader({ scope, snapshot: snapshot({
            materializations: [materialization],
            snapshots: [{ serverIdentityId: materialization.serverIdentityId,
                machineId: materialization.machineId, materializations: [materialization] }],
        }) });

        expect(reader.readMaterializations()).toMatchObject({ kind: 'available', materializations: [materialization] });
        expect(reader.classifyRelease(materialization)).toEqual({
            serverIdentityId: materialization.serverIdentityId,
            materializationRef: { machineId: materialization.machineId,
                materializationId: materialization.materializationId, pluginId: materialization.pluginId },
            releaseContent: 'unknown',
            validation: { kind: 'rejected', reason: 'non_portable' },
        });
    });

    it('fails closed after the store moves to a different Account scope', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: snapshot() });
        const reader = store.bind({ serverId: 'srv-local-a', accountId: 'account-b' });

        expect(reader.readMaterializations())
            .toEqual({ kind: 'unavailable', code: 'account_availability_scope_mismatch' });
    });

    it('reuses immutable materialization facts until replacement without leaking caller mutations or another Account', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        const base = snapshot();
        const parsed = PluginMachineMaterializationV1Schema.parse({
            ...base.materializations[0],
            declaredManifest: intentRead().release!.normalizedManifest,
            declaredUiEntries: {},
        });
        const materialization = {
            ...parsed,
            uiArtifacts: parsed.uiArtifacts.map((artifact) => ({ ...artifact })),
            declaredUiEntries: { ...parsed.declaredUiEntries },
        };
        store.replace({ scope, snapshot: snapshot({
            materializations: [materialization],
            snapshots: [{ ...base.snapshots[0]!, materializations: [materialization] }],
        }) });
        const reader = store.bind(scope);
        const first = reader.readMaterializations();
        if (first.kind !== 'available') throw new Error('Expected materialization inventory');

        materialization.enabled = true;
        const declaredManifest = materialization.declaredManifest;
        if (!declaredManifest?.engines) throw new Error('Fixture requires declared manifest engines');
        declaredManifest.displayName = 'Mutated input';
        declaredManifest.engines.happier = '^9.0.0';
        materialization.uiArtifacts.splice(0, 1);
        Object.assign(materialization.declaredUiEntries!, { mutated: {} });

        const repeated = reader.readMaterializations();
        if (repeated.kind !== 'available') throw new Error('Expected materialization inventory');
        expect(repeated.materializations).toBe(first.materializations);
        expect(repeated.snapshots).toBe(first.snapshots);
        expect(repeated.materializations[0]).toMatchObject({
            enabled: false,
            declaredManifest: { displayName: 'Fixture', engines: { happier: '^1.0.0' } },
            declaredUiEntries: {},
            uiArtifacts: [{ contributionId: 'hosted' }],
        });
        const owned = repeated.materializations[0]!;
        expect(owned.declaredUiEntries).toEqual({});
        for (const value of [repeated.materializations, repeated.snapshots, owned,
            owned.declaredManifest, owned.declaredManifest!.engines, owned.declaredUiEntries,
            owned.uiArtifacts, owned.uiArtifacts[0], repeated.snapshots[0],
            repeated.snapshots[0]!.materializations]) {
            expect(Object.isFrozen(value)).toBe(true);
        }
        const installed = reader.readInstalledPlugins();
        if (installed.kind !== 'available') throw new Error('Expected descriptive inventory');
        expect(installed.plugins[0]!.installations[0]!.materialization).toBe(owned);
        expect(installed.plugins[0]!.installations[0]!.declaration).toBe(owned.declaredManifest);

        store.replace({ scope, snapshot: snapshot({
            availabilityCursor: 43,
            materializations: [],
            snapshots: [],
        }) });
        expect(reader.readMaterializations()).toMatchObject({
            availabilityCursor: 43, materializations: [], snapshots: [],
        });
        expect(first.materializations).toHaveLength(1);
        expect(reader.readInstalledPlugins()).toMatchObject({ availabilityCursor: 43, plugins: [] });

        store.replace({ scope: { ...scope, accountId: 'account-b' }, snapshot: snapshot() });
        expect(reader.readMaterializations()).toEqual({ kind: 'unavailable', code: 'account_availability_scope_mismatch' });
        expect(reader.readInstalledPlugins()).toEqual({ kind: 'unavailable', code: 'account_availability_scope_mismatch' });
    });

    it('replaces one complete materialization projection atomically', () => {
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: snapshot() });
        const reader = store.bind(scope);

        expect(reader.readMaterializations()).toMatchObject({
            kind: 'available',
            availabilityCursor: 42,
        });
        store.replace({ scope, snapshot: snapshot({
            availabilityCursor: 43,
            materializations: [],
            snapshots: [],
        }) });
        expect(reader.readMaterializations()).toEqual({
            kind: 'available',
            availabilityCursor: 43,
            intentReads: [],
            materializations: [],
            snapshots: [],
        });
    });

    it.each(['named failure', 'incomplete census'] as const)('replaces successful plugin reads while a %s keeps prior sibling content readable and flagged stale (AVD-07)', (failure) => {
        const failedPluginId = 'com.acme.failed';
        const failedResponse = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
            ...intentRead(),
            intent: { ...intentRead().intent!, pluginId: failedPluginId },
            release: {
                ...intentRead().release!,
                ref: { pluginId: failedPluginId, version: '1.2.3' },
                normalizedManifest: { ...intentRead().release!.normalizedManifest, id: failedPluginId },
            },
            uiArtifacts: [],
        });
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({
            scope,
            snapshot: snapshot({
                intentReads: [
                    { pluginId: 'com.acme.fixture', response: intentRead() },
                    { pluginId: failedPluginId, response: failedResponse },
                ],
            }),
        });
        const reader = store.bind(scope);
        const failedPluginObservation = reader.getObservationSnapshot(failedPluginId);

        store.replace({
            scope,
            snapshot: snapshot({
                availabilityCursor: 43,
                intentReads: [{
                    pluginId: 'com.acme.fixture',
                    response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
                        ...intentRead(),
                        availabilityCursor: 43,
                    }),
                }],
            }),
            ...(failure === 'named failure' ? { failedPluginIds: [failedPluginId] } : { intentCensusIncomplete: true }),
        });

        expect(reader.readCurrentArtifact({ pluginId: 'com.acme.fixture', ...hostedSlot }))
            .toMatchObject({ kind: 'available', availabilityCursor: 43 });
        // A transport/timeout/parse failure is not a withdrawal: the prior
        // confirmed selection stays usable and mounted UI is not revoked.
        expect(reader.readCurrentSettingsDeclaration({ pluginId: failedPluginId }))
            .toMatchObject({ kind: 'available' });
        expect(reader.readMaterializations()).toMatchObject({
            kind: 'available',
            intentReads: [{ pluginId: failedPluginId }, { pluginId: 'com.acme.fixture' }],
        });
        expect(store.getSnapshot()).toMatchObject({
            stalePluginIds: [failedPluginId],
            snapshot: { intentReads: [{ pluginId: failedPluginId }, { pluginId: 'com.acme.fixture' }] },
        });
        // Refresh diagnostics do not change the failed plugin's last-confirmed
        // descriptive facts or the current admission read through this owner.
        expect(reader.getObservationSnapshot(failedPluginId)).toBe(failedPluginObservation);

        store.replace({
            scope,
            snapshot: snapshot({ availabilityCursor: 44, intentReads: [{ pluginId: failedPluginId, response: failedResponse }] }),
            failedPluginIds: [],
        });
        expect(reader.readCurrentSettingsDeclaration({ pluginId: failedPluginId }))
            .toMatchObject({ kind: 'available' });
        expect(store.getSnapshot()).toMatchObject({ stalePluginIds: [] });
        expect(reader.getObservationSnapshot(failedPluginId)).toBe(failedPluginObservation);
    });

    it('snapshots caller-owned nested release, intent, and materialization facts at reader ingestion', () => {
        const response = intentRead();
        const intent = response.intent;
        const release = response.release;
        if (!intent || !release) throw new Error('Fixture requires a current intent and release.');
        const mutableResponse = {
            ...response,
            intent: {
                ...intent,
                writableCollections: [...intent.writableCollections],
            },
            release: {
                ...release,
                normalizedManifest: {
                    ...release.normalizedManifest,
                    engines: { ...release.normalizedManifest.engines },
                },
                collectionContracts: [...release.collectionContracts],
                uiSlots: release.uiSlots.map((slot) => ({
                    ...slot,
                })),
                packageAssetArchive: {
                    ...release.packageAssetArchive,
                    resources: [...release.packageAssetArchive.resources],
                },
            },
            uiArtifacts: response.uiArtifacts.map((artifact) => ({
                ...artifact,
                release: { ...artifact.release },
            })),
        };
        const mutableMaterializations = snapshot().materializations.map((materialization) => ({
            ...materialization,
            uiArtifacts: materialization.uiArtifacts.map((artifact) => ({ ...artifact })),
        }));
        const mutableSnapshot = {
            availabilityCursor: 42,
            intentReads: [{
                pluginId: 'com.acme.fixture',
                response: mutableResponse,
            }],
            materializations: mutableMaterializations,
            snapshots: [{
                serverIdentityId: 'srv_fixture',
                machineId: 'machine-1',
                materializations: mutableMaterializations,
            }],
        };
        const directReader = createPluginAccountAvailabilityReader({
            scope,
            snapshot: mutableSnapshot,
        });
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: mutableSnapshot });
        const liveReader = store.bind(scope);

        // These mutations model the transport/projection owner reusing its
        // input graph after ingestion. Neither reader may silently adopt them
        // without a new Account Availability replacement/cursor notification.
        mutableResponse.intent.enabled = false;
        mutableResponse.intent.writableCollections.push({
            pluginId: 'com.acme.fixture',
            collectionId: 'mutated',
            schemaVersion: 1,
            contractDigest: 'm'.repeat(43),
        });
        mutableResponse.release.normalizedManifest.displayName = 'Mutated fixture';
        mutableResponse.release.uiSlots.splice(0, 1);
        mutableMaterializations[0]!.enabled = true;
        mutableMaterializations[0]!.uiArtifacts.splice(0, 1);

        for (const reader of [directReader, liveReader]) {
            expect(reader.readCurrentArtifact({
                pluginId: 'com.acme.fixture',
                ...hostedSlot,
            })).toMatchObject({
                kind: 'available',
                artifact: {
                    digest: artifactDigest,
                    releaseVersion: '1.2.3',
                },
            });
            expect(reader.readCurrentSettingsDeclaration({ pluginId: 'com.acme.fixture' }))
                .toMatchObject({
                    kind: 'available',
                    declaration: { displayName: 'Fixture' },
                });
            expect(reader.readMaterializations()).toMatchObject({
                kind: 'available',
                materializations: [{
                    enabled: false,
                    uiArtifacts: [{ contributionId: 'hosted' }],
                }],
                snapshots: [{
                    materializations: [{
                        enabled: false,
                        uiArtifacts: [{ contributionId: 'hosted' }],
                    }],
                }],
            });
        }
    });
});
