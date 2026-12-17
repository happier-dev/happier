import { expect, it } from 'vitest';
import { isReadOnlyProfileActionDefinitionV1 } from '@happier-dev/protocol/actions/actionReadOnlyProfile';
import {
    DaemonProjectionDeferredSectionsResponseSchema,
    DaemonProjectionSectionBodyResponseSchema,
    DaemonContributionRegistryProjectionSectionsResponseSchema, reassembleDaemonProjectionSections,
    DAEMON_PROJECTION_SECTION_FRAME_BYTES, computeDaemonProjectionSectionDigest, type PluginProjectionV2,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { parseDaemonContributionRegistryProjectionDescribeResponse } from '../../../../ui/sources/sync/api/daemon/daemonContributionRegistryProjectionProtocol';
import { readDeferredProjection } from '../../../../ui/sources/sync/ops/machineProjectionSections';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import {
    invalidateDaemonContributionRegistryProjectionCache,
    registerDaemonContributionRegistryProjectionHandler,
} from './daemonContributionRegistryProjection';

it.each(['generation', 'activation diagnostics', 'another handler', 'projection invalidation'] as const)(
    'finishes advertised projection sections when %s changes before the next page', async change => {
        const pluginId = 'acme.section-continuity';
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true, plugins: [{
            manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { actions: [{
                id: 'probe', title: 'Probe', scopes: ['global'], surfaces: ['cli'],
                execution: { target: 'daemon' }, dangerLevel: 'safe', placementBindings: [],
            }] } }),
            files: { 'daemon.mjs': 'export function activate() { throw new Error("fixture activation unavailable"); }' },
        }] });
        let generation = fixture.registry.generation;
        const rpc = new RpcHandlerManager({ scopePrefix: 'section-machine', encryptionMode: 'plain', logger: () => {} });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => fixture.registry,
            resolveGeneration: async () => generation,
            resolveInstalledPackages: async () => [],
            resolveServerFeaturesSnapshot: () => undefined,
        });
        const request = { machineId: 'section-machine', deferredSections: true };
        const read = (extra: object = {}) => rpc.invokeLocal(
            RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, { ...request, ...extra });
        try {
            invalidateDaemonContributionRegistryProjectionCache();
            const manifest = DaemonProjectionDeferredSectionsResponseSchema.parse(await read());
            const pageRequest = { sectionRead: { digest: manifest.sections.base!, offset: 0 } };
            const original = DaemonProjectionSectionBodyResponseSchema.parse(await read(pageRequest));
            if (change === 'activation diagnostics') {
                await fixture.registry.activateContributionsOnDemand([{ pluginId, family: 'actions', localId: 'probe' }]);
                expect(fixture.registry.targetActivationFacts).toEqual(expect.arrayContaining([
                    expect.objectContaining({ pluginId, status: 'unavailable' }),
                ]));
            } else {
                generation += 1;
                if (change === 'projection invalidation') {
                    invalidateDaemonContributionRegistryProjectionCache();
                }
                if (change === 'another handler') {
                    const peer = new RpcHandlerManager({ scopePrefix: 'peer-machine', encryptionMode: 'plain', logger: () => {} });
                    registerDaemonContributionRegistryProjectionHandler(peer, {
                        resolveRuntimeRegistry: async () => fixture.registry,
                        resolveGeneration: async () => generation + 1,
                        resolveInstalledPackages: async () => [],
                        resolveServerFeaturesSnapshot: () => undefined,
                    });
                    DaemonProjectionDeferredSectionsResponseSchema.parse(await peer.invokeLocal(
                        RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                        { ...request, machineId: 'peer-machine' }));
                }
            }
            expect(DaemonProjectionSectionBodyResponseSchema.parse(await read(pageRequest))).toEqual(original);
            const current = DaemonProjectionDeferredSectionsResponseSchema.parse(await read());
            expect(current.projectionDigest).not.toBe(manifest.projectionDigest);
            expect(DaemonProjectionSectionBodyResponseSchema.safeParse(await read({ sectionRead: { digest: current.sections.base!, offset: 0 } })).success).toBe(true);
        } finally {
            invalidateDaemonContributionRegistryProjectionCache();
            await fixture.dispose();
        }
    },
);

it('advertises exact Search Action bodies in the narrow Search section', async () => {
    const pluginId = 'acme.search-selection';
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true, plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: {
            actions: ['query', 'unrelated'].map(id => ({ id, title: id, scopes: ['global'], surfaces: ['ui'],
                execution: { target: 'daemon' as const }, dangerLevel: 'safe' as const, placementBindings: [] })),
            searchProviders: [{ id: 'entries', action: 'query' }],
        } }), files: { 'daemon.mjs': 'export function activate() {}' },
    }] });
    const rpc = new RpcHandlerManager({ scopePrefix: 'search-machine', encryptionMode: 'plain', logger: () => {} });
    registerDaemonContributionRegistryProjectionHandler(rpc, {
        resolveRuntimeRegistry: async () => fixture.registry,
        resolveGeneration: async () => fixture.registry.generation,
        resolveInstalledPackages: async () => [], resolveServerFeaturesSnapshot: () => undefined,
    });
    const read = (extra: object = {}) => rpc.invokeLocal(
        RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
        { machineId: 'search-machine', deferredSections: true, ...extra });
    try {
        invalidateDaemonContributionRegistryProjectionCache();
        const current = DaemonProjectionDeferredSectionsResponseSchema.parse(await read());
        expect(current.sections.searchProviders).toBeDefined();
        const seeded = DaemonProjectionDeferredSectionsResponseSchema.parse(await read({ sectionDemand: ['searchProviders'] }));
        // The first packet holds the declared body graph for Search, while
        // preserving the original digests and later expansion to full Actions.
        expect(seeded.projectionDigest).toBe(current.projectionDigest);
        const digests = (seeded.bodies ?? []).map(body => body.digest);
        expect(digests).toContain(current.sections.searchProviders);
        expect(digests).not.toContain(current.sections.actionsById);
        expect(seeded.bodies?.every(body => computeDaemonProjectionSectionDigest(body.body) === body.digest)).toBe(true);
        expect(Buffer.byteLength(JSON.stringify(seeded))).toBeLessThanOrEqual(DAEMON_PROJECTION_SECTION_FRAME_BYTES);
        expect(JSON.stringify(seeded.bodies)).not.toContain('unrelated');
        const indexPage = DaemonProjectionSectionBodyResponseSchema.parse(await read({ sectionRead: { digest: current.sections.searchProviders!, offset: 0 } }));
        expect(indexPage.nextOffset).toBeNull();
        const index = DaemonContributionRegistryProjectionSectionsResponseSchema.parse(JSON.parse(indexPage.chunk));
        const bodies = new Map<string, readonly string[]>();
        for (const part of index.parts) {
            if (typeof part === 'string') continue;
            const page = DaemonProjectionSectionBodyResponseSchema.parse(await read({ sectionRead: { digest: part.digest, offset: 0 } }));
            expect(page.nextOffset).toBeNull();
            bodies.set(part.digest, JSON.parse(page.chunk));
        }
        expect(reassembleDaemonProjectionSections(index, bodies)?.response).toMatchObject({ projection: {
            actionsById: { [`${pluginId}/query`]: { id: 'query' } }, familiesById: { pluginUi: { entriesById: {
                [`searchProvider:${pluginId}:entries`]: { action: { pluginId, localId: 'query' } },
            } } },
        } });
        const assembled = reassembleDaemonProjectionSections(index, bodies)?.response;
        expect(JSON.stringify(assembled)).not.toContain(`${pluginId}/unrelated`);
        expect(fixture.registry.activatedPluginIds.size).toBe(0);
    } finally { invalidateDaemonContributionRegistryProjectionCache(); await fixture.dispose(); }
});


it('keeps daemon Action classifications through browser admission on full, deferred and mounted reads', async () => {
    const pluginId = 'acme.projected-content';
    const machineId = 'content-machine';
    const classifications = { metadata: 'none', files: 'files' } as const;
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ coldStart: true, plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: {
            actions: Object.entries(classifications).map(([id, returnsContent]) => ({
                id, title: id, scopes: ['global'], surfaces: ['ui'],
                execution: { target: 'daemon' as const }, dangerLevel: 'safe' as const,
                placementBindings: [], readOnly: true, returnsContent,
            })),
        } }), files: { 'daemon.mjs': 'export function activate() {}' },
    }] });
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {} });
    registerDaemonContributionRegistryProjectionHandler(rpc, {
        resolveRuntimeRegistry: async () => fixture.registry,
        resolveGeneration: async () => fixture.registry.generation,
        resolveInstalledPackages: async () => [],
        resolveServerFeaturesSnapshot: () => undefined,
        resolvePluginProjectionExecutionOriginContext: () => ({ machineId, serverIdentityId: 'srv_projected_content' }),
    });
    const read = (extra: object = {}) => rpc.invokeLocal(
        RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, { machineId, ...extra });
    const metadataId = `${pluginId}/metadata`;
    const filesId = `${pluginId}/files`;
    const assertProfileClassification = (projection: PluginProjectionV2) => {
        const actions = projection.actionsById;
        expect(actions[metadataId]).toMatchObject({ id: 'metadata', readOnly: true, returnsContent: 'none' });
        expect(actions[filesId]).toMatchObject({ id: 'files', readOnly: true, returnsContent: 'files' });
        for (const [id, allowed] of [[metadataId, true], [filesId, false]] as const) {
            expect(isReadOnlyProfileActionDefinitionV1({ id, safety: 'safe', sideEffectClass: 'read',
                returnsContent: actions[id]?.returnsContent }, false)).toBe(allowed);
        }
    };
    const readFull = async (request?: object) => {
        const accepted = parseDaemonContributionRegistryProjectionDescribeResponse(await read(request));
        if (!accepted) throw new Error('Browser rejected the daemon projection response');
        assertProfileClassification(accepted.projection);
        return accepted;
    };
    const sections = ['actionsById'];
    const readDeferredActions = async (held: ReadonlyMap<string, readonly string[]> = new Map()) => {
        const request = { deferredSections: true, sectionBindingOverlay: true };
        const manifest = DaemonProjectionDeferredSectionsResponseSchema.parse(await read({
            ...request, ...(held.size === 0 ? { sectionDemand: sections } : {}),
        }));
        return await readDeferredProjection({
            manifest, sections, held,
            read: (digest, offset, includeDigests) => read({ ...request, sectionRead: { digest, offset, includeDigests } }),
        });
    };
    try {
        invalidateDaemonContributionRegistryProjectionCache();
        const cold = await readDeferredActions();
        assertProfileClassification(cold.projection);
        const full = await readFull();
        expect(cold.projectionDigest).toBe(full.projectionDigest);
        await expect(read({ knownProjectionDigest: full.projectionDigest }))
            .resolves.toMatchObject({ protocolVersion: 1, unchanged: true, projectionDigest: full.projectionDigest });
        const warm = await readDeferredActions(cold.sectionBodies);
        assertProfileClassification(warm.projection);
        expect(warm.projectionDigest).toBe(cold.projectionDigest);
        expect(warm.projection.actionsById).toEqual(cold.projection.actionsById);
        const occurrenceId = fixture.registry.readPluginOccurrenceId!(pluginId);
        const sourceCustody = fixture.registry.readPluginSourceCustody!(pluginId);
        expect(occurrenceId).toBeDefined();
        expect(sourceCustody).toBeDefined();
        await readFull({ selection: 'mountedActions', callers: [{ pluginId, occurrenceId, sourceCustody }],
            actions: Object.keys(classifications).map(localId => ({ pluginId, localId })) });
    } finally { invalidateDaemonContributionRegistryProjectionCache(); await fixture.dispose(); }
});
