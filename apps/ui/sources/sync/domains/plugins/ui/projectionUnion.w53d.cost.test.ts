import { describe, expect, it, vi } from 'vitest';
import { PluginMachineExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from './projection';
import * as projectionUnionIndex from './projectionUnionIndex';
import {
    createPluginUiProjectionUnionPublication,
    preparePluginUiProjectionOrigins,
    unionPluginUiProjections,
    type PluginUiProjectionUnionMember,
} from './projectionUnion';
import * as accountUiDeclarationSlice from '../availability/accountUiDeclarationSlice';
import { createPluginAccountAvailabilityReaderStore } from '../availability/reader';

function makeExecutionOrigin(machineId: string, pluginId: string) {
    return PluginMachineExecutionOriginV1Schema.parse({
        serverIdentityId: 'srv_1',
        sourceRef: {
            machineId,
            pluginId,
            sourceCustody: { kind: 'development', registeredRootId: 'source-root' },
        },
    });
}

function buildMachineProjection(params: Readonly<{
    machineId: string;
    pluginCount: number;
    mutatePluginIndex?: number;
    titleSuffix?: string;
    generation?: number;
}>): PluginUiProjectionModel {
    const surfacePlacementsById: Record<string, any> = {};
    const installedPackagesById: Record<string, any> = {};
    for (let i = 0; i < params.pluginCount; i += 1) {
        const pluginId = `happier.perf${String(i).padStart(3, '0')}`;
        const origin = makeExecutionOrigin(params.machineId, pluginId);
        const title = params.mutatePluginIndex === i && params.titleSuffix
            ? `Plugin ${i} ${params.titleSuffix}`
            : `Plugin ${i}`;
        const placementId = `${pluginId}/page`;
        surfacePlacementsById[placementId] = Object.freeze({
            id: placementId,
            pluginId,
            pluginVersion: '1.0.0',
            contributionKind: 'surfacePlacement',
            contributionId: 'page',
            occurrenceId: `${params.machineId}:${pluginId}:occ`,
            executionOrigin: origin,
            placement: Object.freeze({ container: 'appPage', title }),
            renderer: Object.freeze({ kind: 'declarative' }),
        });
        installedPackagesById[pluginId] = Object.freeze({
            id: pluginId,
            displayName: title,
            version: '1.0.0',
            enabled: true,
            occurrenceId: `${params.machineId}:${pluginId}:occ`,
            executionOrigin: origin,
            source: Object.freeze({ kind: 'bundled', locator: `@happier-dev/${pluginId}` }),
        });
    }
    return Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        generation: params.generation ?? 1,
        surfacePlacementsById: Object.freeze(surfacePlacementsById),
        installedPackagesById: Object.freeze(installedPackagesById),
    });
}

function makeMember(machineId: string, projection: PluginUiProjectionModel): PluginUiProjectionUnionMember {
    return Object.freeze({
        machineId,
        serverId: 'srv_1',
        serverIdentityId: 'srv_1',
        projection,
        phase: 'current',
        interactionEnabled: true,
    });
}

describe('W53-D projectionUnion & availability reader cost contracts', () => {
    it('1A: avoids O(M * P^2) comparison-map scans and empty-family freezes across 12 machines x 40 plugins', () => {
        const pluginCount = 40;
        const machineCount = 12;
        const uniquePerMachine = 5;
        const members = Array.from({ length: machineCount }, (_, m) => {
            const base = buildMachineProjection({ machineId: `machine-${m}`, pluginCount });
            const extraPlacements: Record<string, any> = { ...base.surfacePlacementsById };
            for (let u = 0; u < uniquePerMachine; u += 1) {
                const uniquePluginId = `happier.unique.m${m}.p${u}`;
                const origin = makeExecutionOrigin(`machine-${m}`, uniquePluginId);
                const placementId = `${uniquePluginId}/page`;
                extraPlacements[placementId] = Object.freeze({
                    id: placementId,
                    pluginId: uniquePluginId,
                    pluginVersion: '1.0.0',
                    contributionKind: 'surfacePlacement',
                    contributionId: 'page',
                    occurrenceId: `machine-${m}:${uniquePluginId}:occ`,
                    executionOrigin: origin,
                    placement: Object.freeze({ container: 'appPage', title: `Unique ${m}-${u}` }),
                    renderer: Object.freeze({ kind: 'declarative' }),
                });
            }
            const withUnique: PluginUiProjectionModel = preparePluginUiProjectionOrigins(Object.freeze({
                ...base,
                surfacePlacementsById: Object.freeze(extraPlacements),
            }));
            return makeMember(`machine-${m}`, withUnique);
        });

        const publication = createPluginUiProjectionUnionPublication();

        let mapGetCalls = 0;
        const origMapGet = Map.prototype.get;
        const mapGetSpy = vi.spyOn(Map.prototype, 'get').mockImplementation(function (this: Map<unknown, unknown>, key: unknown) {
            mapGetCalls += 1;
            return origMapGet.call(this, key);
        });
        let freezeCalls = 0;
        const origFreeze = Object.freeze;
        const freezeSpy = vi.spyOn(Object, 'freeze').mockImplementation(((value: unknown) => {
            freezeCalls += 1;
            return origFreeze(value);
        }) as typeof Object.freeze);

        let result;
        try {
            result = publication.publish(members);
        } finally {
            mapGetSpy.mockRestore();
            freezeSpy.mockRestore();
        }

        console.info(`W53D_1A_METRICS mapGetCalls=${mapGetCalls} freezeCalls=${freezeCalls}`);
        expect(Object.keys(result.pluginUiProjection?.surfacePlacementsById ?? {}).length).toBe(pluginCount + machineCount * uniquePerMachine);
        // Before fix: comparisons.projections stores 12*(40+1)=492 entries and readProjectionDeclarationComparison
        // scans all of them per plugin (~120k+ Map.get calls) plus ~19k empty-family Object.freeze calls.
        expect(mapGetCalls).toBeLessThan(28_000);
        expect(freezeCalls).toBeLessThan(24_000);

        // Behavior parity: a genuine declaration conflict on 1 selectable plugin across machines is detected identically to cold union.
        const conflictingMembers = members.map((member, index) => {
            if (index === 0) {
                return Object.freeze({
                    ...member,
                    selectableExecutionOrigins: Object.freeze([makeExecutionOrigin(member.machineId, 'happier.perf000')]),
                });
            }
            if (index === 1) {
                return Object.freeze({
                    ...makeMember(member.machineId, preparePluginUiProjectionOrigins(buildMachineProjection({
                        machineId: member.machineId,
                        pluginCount,
                        mutatePluginIndex: 0,
                        titleSuffix: 'DIVERGED',
                    }))),
                    selectableExecutionOrigins: Object.freeze([makeExecutionOrigin(member.machineId, 'happier.perf000')]),
                });
            }
            return member;
        });
        const conflicted = publication.publish(conflictingMembers);
        const coldConflicted = unionPluginUiProjections(conflictingMembers);
        expect(conflicted.pluginUiProjection?.surfacePlacementsById).toEqual(coldConflicted.pluginUiProjection?.surfacePlacementsById);
        expect((conflicted.pluginUiProjection?.surfacePlacementsById['happier.perf000/page'] as any)?.hostCompatibility).toBe('conflict');
        expect((conflicted.pluginUiProjection?.surfacePlacementsById['happier.perf001/page'] as any)?.hostCompatibility).toBe('compatible');
    });

    it('1B: updates K=10 changed plugins incrementally without calling prepareProjectionPluginIndex per changed plugin', () => {
        const pluginCount = 60;
        const baseM0 = buildMachineProjection({ machineId: 'm0', pluginCount, generation: 1 });
        const baseM1 = buildMachineProjection({ machineId: 'm1', pluginCount, generation: 1 });
        const publication = createPluginUiProjectionUnionPublication();
        const initial = publication.publish([makeMember('m0', baseM0), makeMember('m1', baseM1)]);
        expect(Object.keys(initial.pluginUiProjection?.surfacePlacementsById ?? {}).length).toBe(pluginCount);

        // Mutate 10 plugins on both machines (identical updated title so union updates cleanly).
        const mutate10 = (base: PluginUiProjectionModel, machineId: string): PluginUiProjectionModel => {
            const nextPlacements = { ...base.surfacePlacementsById };
            for (let i = 0; i < 10; i += 1) {
                const pluginId = `happier.perf${String(i).padStart(3, '0')}`;
                const placementId = `${pluginId}/page`;
                nextPlacements[placementId] = Object.freeze({
                    ...nextPlacements[placementId]!,
                    occurrenceId: `${machineId}:${pluginId}:occ-v2`,
                    placement: Object.freeze({ container: 'appPage', title: `Plugin ${i} v2` }),
                });
            }
            return Object.freeze({
                ...base,
                generation: 2,
                surfacePlacementsById: Object.freeze(nextPlacements),
            });
        };

        const nextM0 = projectionUnionIndex.publishProjectionPluginIndex(
            mutate10(baseM0, 'm0'),
            projectionUnionIndex.prepareProjectionPluginIndex(mutate10(baseM0, 'm0')),
        );
        const nextM1 = projectionUnionIndex.publishProjectionPluginIndex(
            mutate10(baseM1, 'm1'),
            projectionUnionIndex.prepareProjectionPluginIndex(mutate10(baseM1, 'm1')),
        );

        const indexSpy = vi.spyOn(projectionUnionIndex, 'prepareProjectionPluginIndex');
        const updated = publication.publish([makeMember('m0', nextM0), makeMember('m1', nextM1)]);
        const indexCalls = indexSpy.mock.calls.length;
        indexSpy.mockRestore();

        console.info(`W53D_1B_METRICS prepareProjectionPluginIndexCalls=${indexCalls}`);
        // Before fix: replacePublishedPluginSlices calls prepareProjectionPluginIndex 10 times (once per changed plugin).
        expect(indexCalls).toBe(0);
        // Behavior parity: matches cold union output exactly.
        const cold = unionPluginUiProjections([makeMember('m0', nextM0), makeMember('m1', nextM1)]);
        expect(updated.pluginUiProjection?.surfacePlacementsById).toEqual(cold.pluginUiProjection?.surfacePlacementsById);
        // Unchanged plugins retain exact object identity.
        expect(updated.pluginUiProjection?.surfacePlacementsById['happier.perf050/page'])
            .toBe(initial.pluginUiProjection?.surfacePlacementsById['happier.perf050/page']);
    });

    it('1C: batches ensureBundledDeclarations for K=24 plugins into 1 declaration-slice publish instead of 24', async () => {
        const pluginCount = 24;
        const digest = `sha256:${'b'.repeat(64)}`;
        const graph = PluginUiArtifactsManifestEntryV2Schema.parse({
            artifactId: 'actions',
            tier: 'reactNative',
            digest,
            entry: 'react-native/actions/entry.cjs.bundle',
            files: [{ relativePath: 'react-native/actions/entry.cjs.bundle', digest, byteSize: 1 }],
            executable: { exports: ['run'] },
            builtWith: { bundler: 'esbuild', version: '0.27.2' },
            hostUiApiRange: '^1.0.0',
        });

        const bundles = Array.from({ length: pluginCount }, (_, i) => {
            const pluginId = `happier.batch${String(i).padStart(2, '0')}`;
            const manifest = PluginPortableReleaseManifestV1Schema.parse({
                schemaVersion: 2,
                id: pluginId,
                version: '1.0.0',
                displayName: `Batch Plugin ${i}`,
                runtime: { apiVersion: 1 },
                contributes: {
                    actions: [{
                        id: 'ping',
                        title: `Ping ${i}`,
                        scopes: ['global'],
                        surfaces: ['ui'],
                        placementBindings: [],
                        dangerLevel: 'safe',
                        execution: { target: 'client', platforms: ['web'], client: { artifactId: 'actions', exportName: 'run' } },
                    }],
                },
            });
            return Object.freeze({
                pluginId,
                pluginVersion: '1.0.0',
                displayName: `Batch Plugin ${i}`,
                packageName: `@happier-dev/${pluginId}`,
                entriesById: Object.freeze({}),
                artifactGraphs: Object.freeze([graph]),
                targetedPluginIds: Object.freeze(['happier.target']),
                loadDeclaration: async () => Object.freeze({
                    pluginId,
                    pluginVersion: '1.0.0',
                    displayName: `Batch Plugin ${i}`,
                    packageName: `@happier-dev/${pluginId}`,
                    entriesById: Object.freeze({}),
                    artifactGraphs: Object.freeze([graph]),
                    normalizedManifest: manifest,
                }),
            });
        });

        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: bundles });
        const scope = { serverId: 'srv_1', accountId: 'acc-1' };
        store.replace({
            scope,
            snapshot: {
                availabilityCursor: 1,
                inventoryComplete: true,
                intentReads: [],
                materializations: [],
                snapshots: [],
                releases: [],
            },
        });

        let notifications = 0;
        const unsub = store.subscribe(() => { notifications += 1; });
        const sliceSpy = vi.spyOn(accountUiDeclarationSlice, 'replaceAccountUiDeclarationSlice');
        try {
            const reader = store.bind(scope);
            await reader.ensureAccountTargetDeclarations('happier.target');
        } finally {
            unsub();
        }
        const sliceMergeCalls = sliceSpy.mock.calls.length;
        sliceSpy.mockRestore();

        console.info(`W53D_1C_METRICS sliceMergeCalls=${sliceMergeCalls} notifications=${notifications}`);
        // Before fix: loops over all 24 plugins calling publishDeclaration -> replaceAccountUiDeclarationSlice 24 times.
        expect(sliceMergeCalls).toBeLessThanOrEqual(1);
        expect(notifications).toBe(1);
        // Behavior parity: all 24 actions are materialized in accountUiProjection.
        const uiModel = store.bind(scope).readUiProjectionInputs()?.accountUiProjection;
        expect(Object.keys(uiModel?.actionsById ?? {}).length).toBe(pluginCount);
        expect(uiModel?.actionsById['happier.batch00/ping']).toBeDefined();
        expect(uiModel?.actionsById['happier.batch23/ping']).toBeDefined();
    });
});
