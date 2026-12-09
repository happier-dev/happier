import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginPortableReleaseManifestV1Schema, PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { normalizePluginAccountCollectionContractsV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { defineDeferredDeclarationField } from '@happier-dev/protocol/plugins/contributions/deferredDeclarationFields';
import * as strictJsonModule from '@happier-dev/protocol/json/strictJsonValue';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from './projection';
import { createInstalledPluginUiProjectionPublication } from './projectionUnion';
import { prepareProjectionPluginIndex } from './projectionUnionIndex';
import { createPluginAccountAvailabilityReaderStore, type PluginHostBundledUiDeclaration } from '../availability/reader';
import { createPluginAccountCollectionContractBootstrap } from '@/sync/api/plugins/availability/ensureActivePluginAccountCollectionContract';

function makeUnfrozenPackageEntriesModel(pluginCount: number, mutatedIdx = -1, version = '2.0.0'): PluginUiProjectionModel {
    const actionsById: Record<string, any> = {};
    const installedPackagesById: Record<string, any> = {};
    for (let i = 0; i < pluginCount; i += 1) {
        const pluginId = `acme.p${i}`;
        const v = i === mutatedIdx ? version : '1.0.0';
        actionsById[`${pluginId}/run`] = Object.freeze({
            id: 'run',
            pluginId,
            pluginVersion: v,
            occurrenceId: `occ:${pluginId}:${v}`,
            title: `Run ${pluginId}`,
            scopes: Object.freeze(['global']),
            surfaces: Object.freeze(['ui']),
            execution: Object.freeze({ target: 'account', account: Object.freeze({ artifactId: 'main', exportName: 'run' }) }),
            placementBindings: Object.freeze([]),
            dangerLevel: 'safe',
            available: true,
        });
        // Real reader.ts:2713 shape: outer installedPackagesById map is frozen, individual package entries are plain objects!
        installedPackagesById[pluginId] = {
            id: pluginId,
            displayName: pluginId,
            version: v,
            enabled: true,
            source: { kind: 'bundled', locator: `@happier-dev/${pluginId}` },
        };
    }
    return Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        actionsById: Object.freeze(actionsById),
        installedPackagesById: Object.freeze(installedPackagesById),
    }) as PluginUiProjectionModel;
}

function mutateOnePlugin(base: PluginUiProjectionModel, mutatedIdx: number, version: string): PluginUiProjectionModel {
    const pluginId = `acme.p${mutatedIdx}`;
    const actionsById: Record<string, any> = { ...base.actionsById };
    actionsById[`${pluginId}/run`] = Object.freeze({
        ...base.actionsById[`${pluginId}/run`]!,
        pluginVersion: version,
        occurrenceId: `occ:${pluginId}:${version}`,
    });
    const installedPackagesById: Record<string, any> = { ...base.installedPackagesById };
    installedPackagesById[pluginId] = {
        ...base.installedPackagesById[pluginId]!,
        version,
    };
    return Object.freeze({
        ...base,
        actionsById: Object.freeze(actionsById),
        installedPackagesById: Object.freeze(installedPackagesById),
    }) as PluginUiProjectionModel;
}

describe('W64-WEB-FLAMES-A P0-W64-2 projectionUnion, projectionUnionIndex, availability reader, and collection contract cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('T4: caches prepareProjectionPluginIndex for frozen models with plain installedPackagesById entries and avoids freezing 49 unchanged plugins on 1-plugin incremental updates', () => {
        const modelA = makeUnfrozenPackageEntriesModel(50);
        const indexA = prepareProjectionPluginIndex(modelA);
        // Must hit preparedIndexByModel cache even when installedPackagesById entries are plain objects!
        expect(prepareProjectionPluginIndex(modelA)).toBe(indexA);

        // Incremental 1-plugin update: new frozen actionsById + installedPackagesById where only acme.p0 changed
        // and the other 49 plugins keep their entry references (matching reader.ts/projection.ts structural sharing).
        const modelB = mutateOnePlugin(modelA, 0, '2.0.0');
        const freezeSpy = vi.spyOn(Object, 'freeze');
        const indexB = prepareProjectionPluginIndex(modelB, indexA, modelA);
        const freezeCalls = freezeSpy.mock.calls.length;
        freezeSpy.mockRestore();

        expect(indexB.slices['acme.p0']!.model.installedPackagesById['acme.p0']!.version).toBe('2.0.0');
        expect(indexB.slices['acme.p1']).toBe(indexA.slices['acme.p1']);
        expect(indexB.slices['acme.p49']).toBe(indexA.slices['acme.p49']);
        // Cost contract: incremental 1-of-50 update must NOT group & freeze all 50 plugins' maps (was >100 freezes!).
        expect(freezeCalls).toBeLessThanOrEqual(20);
    });

    it('T5: publishInstalledPluginChanges avoids Object.defineProperty per normal key and avoids freezing 30+ empty families per changed plugin', () => {
        const pub = createInstalledPluginUiProjectionPublication();
        const installedA = makeUnfrozenPackageEntriesModel(50);
        const first = pub.publish([installedA], null);
        expect(first).not.toBeNull();

        const installedB = mutateOnePlugin(installedA, 0, '2.0.0');
        const definePropSpy = vi.spyOn(Object, 'defineProperty');
        const freezeSpy = vi.spyOn(Object, 'freeze');

        const second = pub.publish([installedB], null);
        const defineCalls = definePropSpy.mock.calls.filter(([, prop]) => prop === 'acme.p0/run' || prop === 'acme.p0').length;
        const freezeCalls = freezeSpy.mock.calls.length;
        definePropSpy.mockRestore();
        freezeSpy.mockRestore();

        expect(second).not.toBe(first);
        expect(second!.actionsById['acme.p0/run']!.pluginVersion).toBe('2.0.0');
        expect(second!.actionsById['acme.p1/run']).toBe(first!.actionsById['acme.p1/run']);
        // Cost contract: normal keys use direct assignment (0 Object.defineProperty calls for entry ids)
        // and empty families skip Object.freeze (<< 100 freezes instead of 35+ per stage).
        expect(defineCalls).toBe(0);
        expect(freezeCalls).toBeLessThanOrEqual(35);
    });

    it('T6: availability reader deriveAvailabilityObservations does not invoke deferred manifest getters or deep-walk targeted manifests on cursor-only replace', () => {
        let deferredSchemaReads = 0;
        const makeManifest = (pluginId: string, targetPluginId?: string) => {
            const m = PluginPortableReleaseManifestV1Schema.parse({
                schemaVersion: 2,
                id: pluginId,
                version: '1.0.0',
                displayName: pluginId,
                runtime: { apiVersion: 1 },
                contributes: {
                    actions: [{
                        id: 'op',
                        title: `Op ${pluginId}`,
                        scopes: ['global'],
                        surfaces: ['ui'],
                        dangerLevel: 'safe',
                        placementBindings: [],
                        execution: { target: 'account', account: { artifactId: 'main', exportName: 'op' } },
                        inputSchema: { type: 'object' },
                        resultSchema: { type: 'object' },
                    }],
                    ...(targetPluginId ? {
                        targetedPluginContributions: [{
                            id: 'ext-1',
                            target: { pluginId: targetPluginId, pointId: 'pt' },
                            protocol: { id: `${targetPluginId}/pt`, version: 1 },
                            descriptor: { label: 'ext' },
                            operations: {},
                        }],
                    } : {}),
                },
            });
            defineDeferredDeclarationField(m.contributes.actions[0]!, 'inputSchema', () => {
                deferredSchemaReads += 1;
                return { type: 'object' };
            }, { jsonObject: true });
            return m;
        };

        const targetManifest = makeManifest('acme.target');
        const contributorManifest = makeManifest('acme.contrib', 'acme.target');
        const bundles: PluginHostBundledUiDeclaration[] = [
            {
                pluginId: 'acme.target',
                pluginVersion: '1.0.0',
                packageName: '@happier-dev/acme-target',
                displayName: 'Target',
                entriesById: {},
                artifactGraphs: [],
                normalizedManifest: targetManifest,
            },
            {
                pluginId: 'acme.contrib',
                pluginVersion: '1.0.0',
                packageName: '@happier-dev/acme-contrib',
                displayName: 'Contrib',
                entriesById: {},
                artifactGraphs: [],
                normalizedManifest: contributorManifest,
            },
        ];

        const scope = { serverId: 'srv-w64', accountId: 'acct-w64' };
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: bundles });
        const makeMat = (pluginId: string, observedAt: number) => ({
            serverIdentityId: 'srv-id',
            machineId: 'm-1',
            materializationId: `mat:${pluginId}`,
            pluginId,
            version: '1.0.0',
            sourceClass: 'bundledFirstParty' as const,
            portableRelease: false,
            enabled: true,
            trustState: 'trusted' as const,
            observedAt,
            uiArtifacts: [],
        });
        const makeIntent = (pluginId: string, cursor: number) => ({
            pluginId,
            response: {
                availabilityCursor: cursor,
                hostingCapability: { enabled: false as const },
                intent: {
                    pluginId,
                    desiredVersion: null,
                    enabled: true,
                    offlineUiHosting: 'disabled' as const,
                    writableCollections: [],
                    revision: '1',
                },
                release: null,
                uiArtifacts: [],
                packageAssets: [],
            },
        });

        store.replace({
            scope,
            snapshot: {
                availabilityCursor: 1,
                inventoryComplete: true,
                snapshots: [{
                    serverIdentityId: 'srv-id',
                    machineId: 'm-1',
                    materializations: [makeMat('acme.target', 100), makeMat('acme.contrib', 100)],
                }],
                materializations: [makeMat('acme.target', 100), makeMat('acme.contrib', 100)],
                releases: [],
                intentReads: [makeIntent('acme.target', 1), makeIntent('acme.contrib', 1)],
            },
        });
        const tokenTarget1 = store.getObservationSnapshot('acme.target');
        deferredSchemaReads = 0;

        const strictSpy = vi.spyOn(strictJsonModule, 'sameStrictJsonValue');
        // Cursor + observedAt-only replace: must NOT evaluate deferred schema getters on targeted manifests!
        store.replace({
            scope,
            snapshot: {
                availabilityCursor: 2,
                inventoryComplete: true,
                snapshots: [{
                    serverIdentityId: 'srv-id',
                    machineId: 'm-1',
                    materializations: [makeMat('acme.target', 200), makeMat('acme.contrib', 200)],
                }],
                materializations: [makeMat('acme.target', 200), makeMat('acme.contrib', 200)],
                releases: [],
                intentReads: [makeIntent('acme.target', 2), makeIntent('acme.contrib', 2)],
            },
        });
        const tokenTarget2 = store.getObservationSnapshot('acme.target');
        const strictCalls = strictSpy.mock.calls.length;
        strictSpy.mockRestore();

        expect(tokenTarget2).toBe(tokenTarget1);
        // Cost contract: deferred manifest schemas MUST NEVER be read during observation comparison,
        // and cursor/observedAt-only updates must hit fast structural/identity paths instead of walking
        // materializations/intentReads with sameStrictJsonValue!
        expect(deferredSchemaReads).toBe(0);
        expect(strictCalls).toBeLessThanOrEqual(4);
    });

    it('T7: ensureActivePluginAccountCollectionContract reuses canonical JSON on 404 fallback without re-traversing deferred manifest fields twice', async () => {
        let deferredReads = 0;
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2,
            id: 'acme.w64.claim',
            version: '1.0.0',
            displayName: 'W64 Claim',
            runtime: { apiVersion: 1 },
            contributes: {
                actions: [{
                    id: 'ping',
                    title: 'Ping',
                    scopes: ['global'],
                    surfaces: ['ui'],
                    dangerLevel: 'safe',
                    placementBindings: [],
                    execution: { target: 'account', account: { artifactId: 'main', exportName: 'ping' } },
                    inputSchema: { type: 'object' },
                    resultSchema: { type: 'object' },
                }],
                accountCollections: [{
                    id: 'items',
                    schemaVersion: 1,
                    schema: { type: 'object', properties: { id: { type: 'string', maxLength: 64 } }, required: ['id'], additionalProperties: false },
                    rowIdField: 'id',
                    indexes: [],
                    uiQueries: [],
                    relations: [],
                    serverReadable: ['id'],
                    readableSchemaVersions: [1],
                }],
            },
        });
        defineDeferredDeclarationField(manifest.contributes.actions[0]!, 'inputSchema', () => {
            deferredReads += 1;
            return { type: 'object', properties: { q: { type: 'string' } } };
        }, { jsonObject: true });

        const contracts = normalizePluginAccountCollectionContractsV1({
            pluginId: manifest.id,
            contributions: manifest.contributes.accountCollections,
        });
        const ref = {
            pluginId: contracts[0]!.pluginId,
            collectionId: contracts[0]!.collectionId,
            schemaVersion: contracts[0]!.schemaVersion,
            contractDigest: contracts[0]!.contractDigest,
        };
        const scope = { serverId: 'srv-t7', accountId: 'acct-t7' };
        const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
        const store = createPluginAccountAvailabilityReaderStore({
            hostBundledUi: [{
                pluginId: manifest.id,
                pluginVersion: manifest.version,
                packageName: '@happier-dev/acme-w64-claim',
                displayName: 'W64 Claim',
                normalizedManifest: manifest,
                artifactGraphs: [],
                entriesById: {},
                collectionContracts: [ref],
            }],
        });
        store.replace({
            scope,
            snapshot: { availabilityCursor: 1, inventoryComplete: true, snapshots: [], materializations: [], releases: [], intentReads: [] },
        });
        deferredReads = 0;

        let calls = 0;
        let receivedFullClaim: unknown = null;
        const request = async (path: string, init?: RequestInit) => {
            if (path !== PluginAvailabilityActionHttpPathsV1['account.plugins.availability.collectionWriters.claim']) {
                throw new Error(`Unexpected path: ${path}`);
            }
            calls += 1;
            const parsed = JSON.parse(String(init?.body ?? '{}'));
            if (calls === 1) {
                return new Response(JSON.stringify({ error: 'plugin_declaration_not_found' }), {
                    status: 404,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            receivedFullClaim = parsed;
            return new Response(JSON.stringify({
                intent: {
                    pluginId: manifest.id,
                    desiredVersion: null,
                    enabled: true,
                    offlineUiHosting: 'disabled',
                    writableCollections: [ref],
                    revision: '2',
                },
            }), { headers: { 'Content-Type': 'application/json' } });
        };

        const ensure = createPluginAccountCollectionContractBootstrap({
            captureRequestAuthority: async () => ({ request }),
            refreshAvailability: async () => {
                store.replace({
                    scope,
                    pluginIds: [manifest.id],
                    snapshot: {
                        availabilityCursor: 2,
                        inventoryComplete: true,
                        snapshots: [],
                        materializations: [],
                        releases: [],
                        intentReads: [{
                            pluginId: manifest.id,
                            response: {
                                availabilityCursor: 2,
                                hostingCapability: { enabled: false },
                                intent: {
                                    pluginId: manifest.id,
                                    desiredVersion: null,
                                    enabled: true,
                                    offlineUiHosting: 'disabled',
                                    writableCollections: [ref],
                                    revision: '2',
                                },
                                release: null,
                                uiArtifacts: [],
                                packageAssets: [],
                            },
                        }],
                    },
                });
            },
        });

        expect(await ensure({
            pluginId: manifest.id,
            collectionId: 'items',
            accountLifetime,
            readAvailability: () => store.bind(scope),
        })).toBe(true);
        expect(calls).toBe(2);
        expect((receivedFullClaim as { manifest?: { id?: string } })?.manifest?.id).toBe(manifest.id);
        // Cost contract: digest computation already serialized the manifest once; 404 fallback must NOT re-walk it a 2nd time!
        expect(deferredReads).toBe(1);
    });
});
