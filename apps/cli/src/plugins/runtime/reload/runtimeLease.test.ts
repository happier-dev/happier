import { setImmediate } from 'node:timers/promises';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { unexpectedProjectNativeAdapterResolution } from "@/plugins/testkit/unexpectedProjectNativeAdapterResolution";
import { unexpectedCaptureSourceResolution } from "@/plugins/testkit/unexpectedCaptureSourceResolution";
import { afterEach, describe, expect, it, vi } from 'vitest';


import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readAdmittedAgentCatalogSnapshotForRequest } from '@/agent/catalog/snapshot';

import { createPluginReloadController } from './controller';
import {
    acquireAuthoritativePluginRuntimeRegistryLease,
    acquireExecutableAuthoritativePluginRuntimeRegistryLease,
    createEphemeralPluginRuntimeRegistryLease,
    tryAcquireAuthoritativePluginRuntimeRegistryLease,
} from './runtimeLease';

async function createRuntimeRegistry(durableRevision?: number): Promise<ResolvedExecutablePluginRuntimeRegistry> {
    return {
        ...await resolveExecutablePluginRuntimeRegistry({ contributes: createResolvedContributionRegistry({}), pluginIds: [] }),
        contributes: createResolvedContributionRegistry({}),
        hookHandlersByHookId: new Map(),
        agentRuntimesByAgentId: new Map(),
        scmHostingProvidersById: new Map(),
        pluginDiagnosticsByPluginId: Object.freeze({}),
        ...(durableRevision === undefined ? {} : { durableRevision }),
        activatedPluginIds: new Set(),
        activateContributionsOnDemand: async () => [],
        resolveCaptureSource: unexpectedCaptureSourceResolution,
        resolveProjectNativeAdapter: unexpectedProjectNativeAdapterResolution,
        resolvePromptAssetBlocks: async () => [],
        addRuntimeDisposable: (_pluginId, disposable) => disposable,
        createAgentInvocationServices: async () => createUnavailablePluginServices(),
        retireConsumers: () => {},
        dispose: async () => {},
    };
}

describe('acquireAuthoritativePluginRuntimeRegistryLease', () => {
    afterEach(() => {
        vi.doUnmock('@/configuration');
        vi.doUnmock('./singleton');
        vi.resetModules();
        vi.restoreAllMocks();
    });

    it('serves repeated admitted declaration reads without retaining the executable registry', async () => {
        const { pluginReloadController } = await import('./singleton');
        const acquire = vi.spyOn(pluginReloadController, 'tryAcquireRuntimeRegistry');
        await expect(readAdmittedAgentCatalogSnapshotForRequest()).resolves.toBeUndefined();
        const first = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        let next: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        try {
            await expect(readAdmittedAgentCatalogSnapshotForRequest()).resolves.toBe(first.registry.contributes);
            next = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
            await expect(readAdmittedAgentCatalogSnapshotForRequest()).resolves.toBe(next.registry.contributes);
        } finally {
            await next?.dispose();
            await first.dispose();
            await pluginReloadController.shutdown();
        }
        await expect(readAdmittedAgentCatalogSnapshotForRequest()).resolves.toBeUndefined();
        expect(acquire).toHaveBeenCalledTimes(0);
    });

    it('delegates to the controller runtime lease when an active registry exists', async () => {
        const activeRegistry = (await createRuntimeRegistry());
        const release = vi.fn().mockResolvedValue(undefined);
        const tryAcquireRuntimeRegistry = vi.fn().mockReturnValue({
            registry: activeRegistry,
            source: 'active',
            release,
        });
        const lease = await acquireAuthoritativePluginRuntimeRegistryLease({
            controller: {
                getState: vi.fn().mockReturnValue({
                    generation: 2,
                    activeRegistry,
                    lastResult: null,
                }),
                acquireRuntimeRegistry: vi.fn(),
                tryAcquireRuntimeRegistry,
            } as never,
        });

        expect(lease.registry).toBe(activeRegistry);
        expect(lease.source).toBe('active');
        expect(tryAcquireRuntimeRegistry).toHaveBeenCalledTimes(1);
        await lease.release();

        expect(release).toHaveBeenCalledTimes(1);
    });

    it('does not start plugin runtime resolution when an advisory consumer only accepts an active lease', async () => {
        const acquireRuntimeRegistry = vi.fn();
        const tryAcquireRuntimeRegistry = vi.fn().mockReturnValue(null);

        const lease = tryAcquireAuthoritativePluginRuntimeRegistryLease({
            controller: {
                getState: vi.fn().mockReturnValue({ generation: 0, activeRegistry: null, lastResult: null }),
                acquireRuntimeRegistry,
                tryAcquireRuntimeRegistry,
            } as never,
        });

        expect(lease).toBeNull();
        expect(tryAcquireRuntimeRegistry).toHaveBeenCalledOnce();
        expect(acquireRuntimeRegistry).not.toHaveBeenCalled();
    });

    it('fails when the daemon-applied lease is unavailable', async () => {
        const acquireRuntimeRegistry = vi.fn();

        await expect(acquireAuthoritativePluginRuntimeRegistryLease({
            controller: {
                getState: () => ({
                    generation: 0,
                    activeRegistry: null,
                    lastResult: null,
                }),
                acquireRuntimeRegistry,
                tryAcquireRuntimeRegistry: () => null,
            } as never,
        })).rejects.toMatchObject({
            code: 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE',
        });

        expect(acquireRuntimeRegistry).not.toHaveBeenCalled();
    });

    it.each(['restoration', 'recovery'] as const)('settles executable acquisition when the daemon stops during %s', async (phase) => {
        const controller = createPluginReloadController({ resolveRuntimeRegistry: () => createRuntimeRegistry() });
        const pending = Promise.withResolvers<void>();
        const recovering = Promise.withResolvers<void>();
        try {
            const advisory = await controller.acquireRuntimeRegistry();
            await advisory.release();
            if (phase === 'restoration') {
                controller.setRuntimeInitialization(pending.promise);
            } else {
                controller.setRuntimeInitialization(Promise.resolve(), () => {
                    recovering.resolve();
                    return pending.promise;
                });
            }
            const result = acquireExecutableAuthoritativePluginRuntimeRegistryLease({ controller })
                .then((lease) => lease, (error: unknown) => error);
            if (phase === 'recovery') await recovering.promise;

            await controller.shutdown();

            const stillWaiting = Symbol('still waiting after shutdown');
            await expect(Promise.race([result, setImmediate(stillWaiting)])).resolves.toMatchObject({
                code: 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE',
            });
        } finally {
            pending.resolve();
            await controller.shutdown();
        }
    });

    it('gives direct ephemeral hook registries the same one-shot release contract', async () => {
        const registry = (await createRuntimeRegistry(7));
        const disposeSpy = vi.spyOn(registry, 'dispose');
        const lease = createEphemeralPluginRuntimeRegistryLease(registry);

        await lease.release();
        await lease.release();

        expect(lease.source).toBe('ephemeral');
        expect(lease.durableRevision).toBe(7);
        expect(disposeSpy).toHaveBeenCalledTimes(1);
    });

    it('uses the singleton controller when the explicit happy home is the configured home', async () => {
        vi.resetModules();

        const activeRegistry = (await createRuntimeRegistry());
        const release = vi.fn().mockResolvedValue(undefined);
        const tryAcquireRuntimeRegistry = vi.fn().mockReturnValue({
            registry: activeRegistry,
            source: 'active',
            release,
        });
        vi.doMock('@/configuration', () => ({
            configuration: {
                happyHomeDir: '/configured-home',
            },
        }));
        vi.doMock('./singleton', () => ({
            pluginReloadController: {
                getState: vi.fn(),
                tryAcquireRuntimeRegistry,
            },
        }));

        const { acquireAuthoritativePluginRuntimeRegistryLease: acquireLease } = await import('./runtimeLease');

        const lease = await acquireLease({
            happyHomeDir: '/configured-home',
        });

        expect(lease.registry).toBe(activeRegistry);
        expect(lease.source).toBe('active');
        expect(tryAcquireRuntimeRegistry).toHaveBeenCalledTimes(1);
        await lease.release();

        expect(release).toHaveBeenCalledTimes(1);
    });
});
