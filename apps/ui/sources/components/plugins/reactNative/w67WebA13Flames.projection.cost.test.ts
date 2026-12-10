import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';
import { prepareProjectionPluginIndex } from '@/sync/domains/plugins/ui/projectionUnionIndex';
import {
    isProjectedPluginUiClientActionTarget,
    resolveProjectedPluginUiClientExecutables,
    type PluginUiClientExecutableProjectionSource,
} from './clientExecutableProjection';

const DIGEST = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const FILE_DIGEST = 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const ARTIFACT_GRAPH = Object.freeze(PluginUiArtifactsManifestEntryV2Schema.parse({
    artifactId: 'main',
    tier: 'reactNative',
    entry: 'react-native/main/entry.cjs.bundle',
    files: [{
        relativePath: 'react-native/main/entry.cjs.bundle',
        digest: FILE_DIGEST,
        byteSize: 128,
    }],
    digest: DIGEST,
    builtWith: { bundler: 'esbuild', version: '0.27.2' },
    executable: { exports: ['activate'] },
    hostUiApiRange: '^1.0.0',
}));

function buildClientExecutableProjection(pluginCount: number, prefix = 'acme'): PluginUiProjectionModel {
    const installedPackagesById: Record<string, any> = {};
    const actionsById: Record<string, any> = {};
    const reactNativeBundlesById: Record<string, any> = {};
    const dragSourcesById: Record<string, any> = {};
    const dropTargetsById: Record<string, any> = {};

    for (let i = 0; i < pluginCount; i += 1) {
        const pluginId = `${prefix}.p${i}`;
        const occ = `occ:${pluginId}:1.0.0`;
        const hostOrigin = Object.freeze({
            phase: 'current' as const,
            interactionEnabled: true,
            serverId: 'srv-1',
            machineId: 'm-1',
            executionOrigin: null,
        });
        installedPackagesById[pluginId] = Object.freeze({
            id: pluginId,
            displayName: pluginId,
            version: '1.0.0',
            enabled: true,
            immutableGenerationId: `gen:${i}`,
        });
        const actionId = 'run';
        actionsById[`${pluginId}/${actionId}`] = Object.freeze({
            id: actionId,
            pluginId,
            pluginVersion: '1.0.0',
            occurrenceId: occ,
            title: `Run ${pluginId}`,
            scopes: Object.freeze(['global']),
            surfaces: Object.freeze(['ui']),
            execution: Object.freeze({
                target: 'client',
                platforms: Object.freeze(['web']),
                client: Object.freeze({ artifactId: 'main', exportName: 'activate' }),
            }),
            placementBindings: Object.freeze([]),
            dangerLevel: 'safe',
            available: true,
            [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: hostOrigin,
        });
        reactNativeBundlesById[`reactNativeBundle:${pluginId}:${actionId}`] = Object.freeze({
            id: `reactNativeBundle:${pluginId}:${actionId}`,
            pluginId,
            pluginVersion: '1.0.0',
            contributionKind: 'reactNativeBundle' as const,
            contributionId: actionId,
            generatedOwnerKind: 'clientContribution' as const,
            artifactSelectionOwner: 'daemonProjection' as const,
            artifactGraph: ARTIFACT_GRAPH,
            runtime: Object.freeze({
                decision: Object.freeze({ state: 'load' as const }),
                loadPolicy: Object.freeze({ source: 'installedArtifact' as const }),
                cacheIdentity: Object.freeze({ artifactDigest: DIGEST }),
            }),
            [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: hostOrigin,
        });
        dragSourcesById[`${pluginId}/drag`] = Object.freeze({
            id: `${pluginId}/drag`,
            pluginId,
            occurrenceId: occ,
            definition: Object.freeze({
                id: 'drag',
                platforms: Object.freeze(['web']),
                client: Object.freeze({ artifactId: 'main', exportName: 'activate' }),
            }),
            [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: hostOrigin,
        });
        dropTargetsById[`${pluginId}/drop`] = Object.freeze({
            id: `${pluginId}/drop`,
            pluginId,
            occurrenceId: occ,
            definition: Object.freeze({
                id: 'drop',
                platforms: Object.freeze(['web']),
                client: Object.freeze({ artifactId: 'main', exportName: 'activate' }),
            }),
            [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: hostOrigin,
        });
    }

    return Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        generation: 1,
        installedPackagesById: Object.freeze(installedPackagesById),
        actionsById: Object.freeze(actionsById),
        reactNativeBundlesById: Object.freeze(reactNativeBundlesById),
        dragSourcesById: Object.freeze(dragSourcesById),
        dropTargetsById: Object.freeze(dropTargetsById),
    }) as PluginUiProjectionModel;
}

describe('W67-WEB-A13-FLAMES P0-W66-2 clientExecutableProjection & projectionUnionIndex cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('T3: isProjectedPluginUiClientActionTarget and repeated resolveProjectedPluginUiClientExecutables reuse frozen source extractions in O(1) while preserving mutable-fixture safety', () => {
        const projection = buildClientExecutableProjection(30);
        const source: PluginUiClientExecutableProjectionSource = { projection };
        const actions = Object.values(projection.actionsById);

        // Warm 1st lookup
        expect(isProjectedPluginUiClientActionTarget({ action: actions[0]!, source, platform: 'web' })).toBe(true);

        const freezeSpy = vi.spyOn(Object, 'freeze');
        const valuesSpy = vi.spyOn(Object, 'values');
        let matched = 0;
        for (const action of actions) {
            if (isProjectedPluginUiClientActionTarget({ action, source, platform: 'web' })) matched += 1;
        }
        const freezeAfterChecks = freezeSpy.mock.calls.length;
        const valuesAfterChecks = valuesSpy.mock.calls.length;
        freezeSpy.mockRestore();
        valuesSpy.mockRestore();

        expect(matched).toBe(30);
        // Before fix: 30 * 30 * 9 = ~8,100+ Object.freeze calls and 30 * 7 = 210 Object.values calls!
        expect(freezeAfterChecks).toBeLessThanOrEqual(5);
        expect(valuesAfterChecks).toBe(0);

        // Session-switch pattern: same 30-plugin actionProjection + changing 1-plugin mountedActionProjections
        const mountedA: PluginUiClientExecutableProjectionSource = { projection: buildClientExecutableProjection(1, 'sessA') };
        const mountedB: PluginUiClientExecutableProjectionSource = { projection: buildClientExecutableProjection(1, 'sessB') };
        const resA = resolveProjectedPluginUiClientExecutables({
            actionProjection: source,
            mountedActionProjections: [mountedA],
            platform: 'web',
        });
        expect(resA.length).toBe(31);

        const valuesSwitchSpy = vi.spyOn(Object, 'values');
        const resB = resolveProjectedPluginUiClientExecutables({
            actionProjection: source,
            mountedActionProjections: [mountedB],
            platform: 'web',
        });
        const valuesOnSwitch = valuesSwitchSpy.mock.calls.length;
        valuesSwitchSpy.mockRestore();

        expect(resB.length).toBe(31);
        expect(valuesOnSwitch).toBe(0);

        // Correctness control: unfrozen mutable test fixtures must NEVER return stale cached results.
        const mutableModel = {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            generation: 1,
            installedPackagesById: { ...projection.installedPackagesById },
            actionsById: { 'acme.p0/run': projection.actionsById['acme.p0/run']! },
            reactNativeBundlesById: { 'reactNativeBundle:acme.p0:run': projection.reactNativeBundlesById['reactNativeBundle:acme.p0:run']! },
        } as unknown as PluginUiProjectionModel;
        const mutableSource: PluginUiClientExecutableProjectionSource = { projection: mutableModel };
        expect(resolveProjectedPluginUiClientExecutables({ actionProjection: mutableSource, platform: 'web' }).length).toBe(1);
        delete (mutableModel.reactNativeBundlesById as Record<string, unknown>)['reactNativeBundle:acme.p0:run'];
        expect(resolveProjectedPluginUiClientExecutables({ actionProjection: mutableSource, platform: 'web' }).length).toBe(0);
    });

    it('T4: cold prepareProjectionPluginIndex eliminates per-plugin DECLARATION_MAP_KEYS.filter and per-family Object.keys allocations', () => {
        const projection = buildClientExecutableProjection(60, 'cold');
        const filterSpy = vi.spyOn(Array.prototype, 'filter');
        const keysSpy = vi.spyOn(Object, 'keys');

        const index = prepareProjectionPluginIndex(projection);
        const filterCalls = filterSpy.mock.calls.length;
        const keysCalls = keysSpy.mock.calls.length;
        filterSpy.mockRestore();
        keysSpy.mockRestore();

        expect(Object.keys(index.slices).length).toBe(60);
        expect(index.slices['cold.p0']!.entries.length).toBe(4);
        expect(index.slices['cold.p59']!.model.installedPackagesById['cold.p59']!.version).toBe('1.0.0');
        // Before fix: 60 Array.prototype.filter calls and ~360 Object.keys calls on cold build!
        expect(filterCalls).toBe(0);
        expect(keysCalls).toBeLessThanOrEqual(5);
    });
});
