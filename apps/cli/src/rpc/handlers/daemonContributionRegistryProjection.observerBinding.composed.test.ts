import { afterEach, expect, it, vi } from 'vitest';
import { projectAutomationEligibleEventsCatalogV1 } from '@happier-dev/protocol/daemon/automationEligibleEvents';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import * as persistence from '@/persistence';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { invalidateDaemonContributionRegistryProjectionCache, registerDaemonContributionRegistryProjectionHandler } from './daemonContributionRegistryProjection';

afterEach(() => {
    vi.restoreAllMocks();
    invalidateDaemonContributionRegistryProjectionCache();
});

it('reports an unavailable daemon plugin runtime when describing eligible Workflow events', async () => {
    const handlers = new Map<string, RpcHandler>();
    const registrar: RpcHandlerRegistrar = { registerHandler(method, handler) { handlers.set(method, handler); } };
    registerDaemonContributionRegistryProjectionHandler(registrar, { resolveGeneration: async () => 1 });

    const describe = handlers.get(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)!;
    await expect(describe({ machineId: 'eadc2422-b42b-478d-97b1-af9b530d5f08', automationEventsOnly: true,
        supportedEventObservationBindingVersions: [1] })).rejects.toMatchObject({
        code: 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE',
    });
});

it('publishes the real machine-services health Event observer assignment from its release-less runtime declaration', async () => {
    // Credential persistence is the system boundary; projection needs no ambient Account credential.
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(null);
    const pluginId = 'happier.machine.services';
    const machineId = 'eadc2422-b42b-478d-97b1-af9b530d5f08';
    const serverIdentityId = 'srv_health_observer';
    const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
        pluginIds: [pluginId],
        resolveCurrentMachineId: () => machineId,
    } });
    try {
        const handlers = new Map<string, RpcHandler>();
        const registrar: RpcHandlerRegistrar = { registerHandler(method, handler) { handlers.set(method, handler); } };
        const readInstalledPackages = vi.fn(async () => []);
        const readServerFeatures = vi.fn(async () => undefined);
        registerDaemonContributionRegistryProjectionHandler(registrar, {
            resolveRuntimeRegistry: async () => fixture.registry,
            resolveInstalledPackages: readInstalledPackages,
            resolveServerFeaturesSnapshot: readServerFeatures,
            resolvePluginProjectionExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
        });
        const declaration = fixture.registry.readReleaseLessMaterializations?.().find(row => row.pluginId === pluginId);
        expect(declaration).toMatchObject({ version: '0.0.0', enabled: true, trustState: 'trusted' });
        const sourceCustody = fixture.registry.readPluginSourceCustody?.(pluginId);
        expect(sourceCustody).toBeDefined();
        const describe = handlers.get(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)!;
        const request = { machineId, supportedEventObservationBindingVersions: [1] };
        const selectedStarted = performance.now();
        const response = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(await describe({
            ...request, automationEventsOnly: true,
        }));
        const selectedMs = performance.now() - selectedStarted;
        expect(readInstalledPackages).not.toHaveBeenCalled();
        expect(readServerFeatures).not.toHaveBeenCalled();
        expect(response).toMatchObject({ projection: { familiesById: {}, installedPackagesById: {} } });
        expect(response).not.toHaveProperty('projectionDigest');
        expect(response).not.toHaveProperty('composerSurfaceCatalog');
        expect(response.automationEligibleEvents?.find(entry => entry.event.identity.localId === 'health-check-failed'))
            .toMatchObject({ event: { identity: { pluginId, localId: 'health-check-failed' }, sourceCustody },
                observationBinding: {
                    executionOrigin: { serverIdentityId, sourceRef: { machineId, pluginId, sourceCustody } },
                    materializationRef: { machineId, pluginId, materializationId: declaration?.materializationId },
                } });
        const fullStarted = performance.now();
        const full = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(await describe(request));
        const fullMs = performance.now() - fullStarted;
        if (process.env.HAPPIER_WEB_LATENCY_TRACE === '1') {
            console.info('[workflow Event projection]', { selectedMs, fullMs, eventCount: response.automationEligibleEvents?.length });
        }
        expect(response.automationEligibleEvents)
            .toEqual(projectAutomationEligibleEventsCatalogV1(full.automationEligibleEvents ?? []));
        expect(readInstalledPackages).toHaveBeenCalledTimes(1);
        expect(readServerFeatures).toHaveBeenCalledTimes(1);
    } finally {
        await fixture.dispose();
    }
});
