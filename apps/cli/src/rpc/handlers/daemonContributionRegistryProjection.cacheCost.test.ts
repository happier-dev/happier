import { describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { PluginTargetActivationFact } from '@/plugins/runtime/lifecycle/activation/facts';
import {
    invalidateDaemonContributionRegistryProjectionCache,
    registerDaemonContributionRegistryProjectionHandler,
} from './daemonContributionRegistryProjection';

function createActivationFact(overrides: Partial<PluginTargetActivationFact> = {}): PluginTargetActivationFact {
    return Object.freeze({
        pluginId: 'acme.cache-probe',
        pluginVersion: '1.0.0',
        source: 'bundled',
        occurrenceId: 'acme.cache-probe:1',
        host: 'daemon',
        platform: 'linux',
        occurredAtMs: 1_700_000_000_000,
        status: 'active',
        required: Object.freeze([]),
        bound: Object.freeze([]),
        diagnostics: Object.freeze([]),
        ...overrides,
    });
}

function createMinimalRuntimeRegistry(params: Readonly<{
    getTargetActivationFacts: () => readonly PluginTargetActivationFact[];
    getPluginBrandAsset: (pluginId: string) => undefined;
}>): ResolvedExecutablePluginRuntimeRegistry {
    const occurrenceId = createPluginRuntimeOccurrenceId('acme.cache-probe');
    const contributes = createResolvedContributionRegistry({
        activationTargets: [{
            pluginId: 'acme.cache-probe',
            manifest: createPluginManifestV2Fixture({
                id: 'acme.cache-probe',
                version: '1.0.0',
                contributes: { actions: [], hooks: [], resources: [], backgroundServices: [] },
            }),
            sourceSpec: { kind: 'bundled', locator: 'acme.cache-probe' } as never,
            provenance: 'first_party',
            manifestPath: '/tmp/acme.cache-probe/plugin.json',
            pluginRootPath: '/tmp/acme.cache-probe',
        } as never],
        occurrenceIdsByPluginId: { 'acme.cache-probe': occurrenceId },
    });
    const runtime: Record<string, unknown> = {
        generation: 1,
        contributes,
        pluginDiagnosticsByPluginId: Object.freeze({}),
        readPluginOccurrenceId: (pluginId: string) => pluginId === 'acme.cache-probe' ? occurrenceId : null,
        readPluginSourceCustody: () => Object.freeze({ kind: 'bundled_first_party' }),
        getPluginBrandAsset: params.getPluginBrandAsset,
        readReleaseLessMaterializations: () => [],
    };
    Object.defineProperty(runtime, 'targetActivationFacts', {
        enumerable: true,
        get: () => params.getTargetActivationFacts(),
    });
    return runtime as unknown as ResolvedExecutablePluginRuntimeRegistry;
}

describe('daemonContributionRegistryProjection cache cost contract', () => {
    it.each(['consecutive', 'overlapping'])('isolates Action plugin selections across %s Workflow describes', async (order) => {
        const pluginA = 'acme.workflow-action-a';
        const pluginB = 'acme.workflow-action-b';
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            coldStart: true,
            plugins: [pluginA, pluginB].map((id) => ({
                manifest: createPluginManifestV2Fixture({ id, contributes: {
                    actions: [{ id: 'read', title: 'Read', dangerLevel: 'safe', scopes: ['global'],
                        surfaces: ['cli', 'agent'], execution: { target: 'daemon' },
                        inputSchema: { type: 'object', additionalProperties: false } }],
                } }),
                files: { 'daemon.mjs': 'export function activate(api) { api.actions.register("read", async () => "ready"); }' },
            })),
        });
        try {
            const machineId = 'workflow-action-machine';
            const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {} });
            let originReads = 0;
            registerDaemonContributionRegistryProjectionHandler(rpc, {
                resolveRuntimeRegistry: async () => fixture.registry,
                resolveGeneration: async () => fixture.registry.generation,
                resolvePluginProjectionExecutionOriginContext: () => {
                    originReads += 1;
                    return null;
                },
            });
            const describeWorkflow = (actionPluginIds: string[]) => rpc.invokeLocal(
                RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                { machineId, selection: 'workflowMaterialization', actionPluginIds },
            );
            const [a, b, sameA] = order === 'overlapping'
                ? await Promise.all([describeWorkflow([pluginA]), describeWorkflow([pluginB]), describeWorkflow([pluginA, pluginA])])
                : [await describeWorkflow([pluginA]), await describeWorkflow([pluginB]), await describeWorkflow([pluginA, pluginA])];
            for (const [reply, pluginId] of [[a, pluginA], [b, pluginB]] as const) {
                const { projection } = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(reply);
                expect(projection.generation).toBe(fixture.registry.generation);
                expect(Object.keys(projection.actionsById)).toEqual([`${pluginId}/read`]);
                expect(projection.actionsById[`${pluginId}/read`]?.executionOrigin).toBeUndefined();
            }
            expect(sameA).toBe(a);
            // Three initial origin reads and one refresh for each distinct build.
            expect(originReads).toBe(5);

            const combined = await describeWorkflow([pluginA, pluginB]);
            expect(Object.keys(DaemonContributionRegistryProjectionDescribeResponseSchema.parse(combined).projection.actionsById).sort())
                .toEqual([`${pluginA}/read`, `${pluginB}/read`]);
            expect(await describeWorkflow([pluginB, pluginA, pluginB])).toBe(combined);
        } finally {
            await fixture.dispose();
        }
    });

    it('reuses cached projection across diagnostic-free occurredAtMs clock ticks and avoids re-scanning immutable brand assets', async () => {
        invalidateDaemonContributionRegistryProjectionCache();
        let currentFacts: readonly PluginTargetActivationFact[] = [
            createActivationFact({ status: 'dormant', occurredAtMs: 1_000 }),
        ];
        const getPluginBrandAsset = vi.fn((_pluginId: string) => undefined);
        const runtime = createMinimalRuntimeRegistry({
            getTargetActivationFacts: () => currentFacts,
            getPluginBrandAsset,
        });
        let installedPackageReads = 0;
        const rpc = new RpcHandlerManager({ scopePrefix: 'cache-cost-machine', encryptionMode: 'plain', logger: () => {} });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => runtime,
            resolveGeneration: async () => 1,
            resolveInstalledPackages: async () => {
                installedPackageReads += 1;
                return [];
            },
            resolveServerFeaturesSnapshot: async () => undefined,
            resolvePluginProjectionExecutionOriginContext: async () => ({
                serverIdentityId: 'srv_cache_cost',
                machineId: 'cache-cost-machine',
            }),
        });

        const describe = () => rpc.invokeLocal(
            RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
            { machineId: 'cache-cost-machine', locale: 'en' },
        );

        const first = await describe();
        expect(DaemonContributionRegistryProjectionDescribeResponseSchema.safeParse(first).success).toBe(true);
        expect(installedPackageReads).toBe(1);
        const brandReadsAfterFirst = getPluginBrandAsset.mock.calls.length;
        expect(brandReadsAfterFirst).toBe(1);

        // Advancing occurredAtMs on a healthy (diagnostic-free) plugin must NOT miss the projection cache.
        currentFacts = [createActivationFact({ status: 'dormant', occurredAtMs: 9_999 })];
        const second = await describe();
        expect(second).toBe(first);
        expect(installedPackageReads).toBe(1);
        // Immutable per-runtimeRegistry brand assets must not be re-scanned on subsequent describes.
        expect(getPluginBrandAsset.mock.calls.length).toBe(brandReadsAfterFirst);

        // A first healthy start changes nothing the App reads; a plugin that fails does.
        currentFacts = [createActivationFact({ status: 'active', occurredAtMs: 10_000 })];
        expect(await describe()).toBe(first);
        currentFacts = [createActivationFact({ status: 'unavailable', occurredAtMs: 11_000 })];
        const third = await describe();
        expect(third).not.toBe(first);
        expect(installedPackageReads).toBe(2);

        // A diagnostic change (including its occurredAtMs) MUST invalidate the cache and rebuild.
        currentFacts = [createActivationFact({
            status: 'unavailable',
            occurredAtMs: 20_000,
            diagnostics: [{ code: 'activation_failed', message: 'boom', stage: 'activation', severity: 'error' } as never],
        })];
        const fourth = await describe();
        expect(fourth).not.toBe(third);
        expect(installedPackageReads).toBe(3);

        currentFacts = [createActivationFact({
            status: 'unavailable',
            occurredAtMs: 25_000,
            diagnostics: [{ code: 'activation_failed', message: 'boom', stage: 'activation', severity: 'error' } as never],
        })];
        const fifth = await describe();
        expect(fifth).not.toBe(fourth);
        expect(installedPackageReads).toBe(4);
    });
});
