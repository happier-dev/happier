import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { MachineServiceRowV1Schema } from '@happier-dev/protocol/actions/specs/machine/services';
import { HEALTH_CHECK_SETUP_OPEN_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { DaemonPluginUiArtifactBytesReadResponseSchema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { PluginUiArtifactsManifestEntryV2Schema, computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { PluginClientApi } from '@happier-dev/plugin-sdk';
import { activate as activateHealthSetup } from '@happier-dev/plugins-machine-services/happier-plugin-ui/health-setup';

import { AppShellPluginUiProjectionProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { unloadAppShellProjectedClientExecutables } from '@/components/appShell/plugins/appShellClientExecutableActivation';
import { derivePluginReactNativeBundleCacheKey } from '@/components/plugins/reactNative/bundleCache';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { ModalProvider } from '@/modal';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { pluginArtifactTransferDaemonState } from '@/dev/testkit/harness/pluginArtifactTransferBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { resolvePluginUiClientExecutablePlatform } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { useMachineServiceActions } from './useMachineServiceActions';

const boundary = vi.hoisted(() => ({ homeId: 'srv_watched_health', accountId: 'watched-health-account',
    machineId: 'watched-health-machine', projection: null as unknown, artifact: null as unknown }));
const fixtureGlobal = globalThis as typeof globalThis & { activateWatchedHealthSetup?: (api: PluginClientApi) => void };
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

vi.mock('socket.io-client', async original => (await import('@/dev/testkit/harness/serverAccountConnectionHarness'))
    .createSocketIoClientBoundary(original));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/', router: { push: navigation.push },
}).module);
// The daemon transport serves the declaration and file. AppShell resolves, verifies,
// evaluates and dispatches the executable through the production path.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    const { createPluginArtifactTransferBoundary } = await import('@/dev/testkit/harness/pluginArtifactTransferBoundary');
    const transfer = createPluginArtifactTransferBoundary(async () =>
        DaemonPluginUiArtifactBytesReadResponseSchema.parse(boundary.artifact), boundary);
    return createServerScopedMachineRpcBoundaryMock(async request => {
        expect(request.machineId).toBe(boundary.machineId);
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: boundary.projection };
        }
        if (transfer.handles(request.method)) return transfer.request(request);
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) return { ok: true, inputSchema: {} };
        return { ok: false, code: 'method_not_found' };
    });
});
installDisconnectedServerSocketBoundary();

afterEach(async () => {
    await standardCleanup();
    await unloadAppShellProjectedClientExecutables();
    await connection?.dispose();
    navigation.push.mockClear();
    delete fixtureGlobal.activateWatchedHealthSetup;
});

it.each([
    { watched: true, baseUrl: 'https://service.example.test', useServiceMachine: false },
    { watched: true, baseUrl: 'http://[::1]:8080', useServiceMachine: true },
    { watched: false, baseUrl: null, useServiceMachine: false },
])('opens Health setup for the Service with endpoint $baseUrl', async ({ watched, baseUrl, useServiceMachine }) => {
    const { homeId: serverIdentityId, accountId, machineId } = boundary;
    const { pluginId, localId: actionId } = HEALTH_CHECK_SETUP_OPEN_ACTION_REF_V1;
    const occurrenceId = 'health-install';
    const artifactId = 'health-setup';
    const platform = resolvePluginUiClientExecutablePlatform();
    const entry = { artifactId, exportName: 'activate' };
    const relativePath = 'react-native/health-setup/entry.cjs.bundle';
    // The test transport serves a small entrypoint that runs the real Health
    // activation with the live AppShell API instead of a stub Action handler.
    fixtureGlobal.activateWatchedHealthSetup = activateHealthSetup;
    const bytes = new TextEncoder().encode(`exports.activate = function(api) {
        globalThis.activateWatchedHealthSetup(api);
    };`);
    const file = { relativePath, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength };
    const artifactDigest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes }]);
    const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative', entry: relativePath,
        files: [file], digest: artifactDigest, builtWith: { bundler: 'esbuild', version: '0.27.2' },
        executable: { exports: ['activate'] }, hostUiApiRange: '^1.0.0' });
    boundary.artifact = { ok: true, artifactFamily: 'reactNative', cacheIdentity: { artifactDigest },
        artifact: { artifactKind: 'reactNativeBundle', digest: artifactDigest, format: 'plainJs', byteSize: bytes.byteLength },
        files: [{ ...file, bytesBase64: Buffer.from(bytes).toString('base64') }] };
    const action = { id: actionId, title: 'Add Check', scopes: ['global'], surfaces: ['ui'], placementBindings: [],
        dangerLevel: 'safe', execution: { target: 'client', client: entry, platforms: [platform] } };
    const sourceCustody = { kind: 'development', registeredRootId: '/fixture/plugins/machine-services' };
    const executionOrigin = { serverIdentityId, sourceRef: { machineId, pluginId, sourceCustody } };
    const bundleId = `reactNativeBundle:${pluginId}:${actionId}`;
    boundary.projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [pluginId]: { id: pluginId, displayName: pluginId, version: '1.0.0', enabled: true,
            occurrenceId, executionOrigin, sourceCustody, source: { kind: 'localPath', locator: sourceCustody.registeredRootId } } },
        actionsById: { [`${pluginId}/${actionId}`]: { ...action, pluginId, occurrenceId, executionOrigin, available: true,
            // A client executable can open setup while the daemon execution generation is still cold.
            authorization: { generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId,
                appliedGeneration: null, targetGenerationMode: 'current' }, resourceSelections: [], scopedGrants: [],
                serviceAvailability: [], operatingSystemAuthorization: [] } } },
        familiesById: { pluginUi: { family: 'pluginUi', entriesById: { [bundleId]: { id: bundleId, pluginId, occurrenceId,
            contributionId: actionId, executionOrigin, contributionKind: 'reactNativeBundle', generatedOwnerKind: 'clientContribution',
            artifactGraph, entry, artifactSelectionOwner: 'daemonProjection',
            runtime: { decision: { state: 'load' }, loadPolicy: { source: 'installedArtifact' }, cacheIdentity: { artifactDigest },
                cacheKey: derivePluginReactNativeBundleCacheKey({ pluginId, contributionId: actionId, artifactId, artifactDigest, platform }) } } } } } });

    const declaredManifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: pluginId,
        engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: { actions: [action] } });
    const materialization = { serverIdentityId, machineId, pluginId, materializationId: occurrenceId, version: '1.0.0',
        sourceClass: 'localPath' as const, portableRelease: false, declaredManifest,
        declaredUiEntries: projectPluginPortableUiDeclarationsV1(declaredManifest, [artifactGraph]),
        uiArtifacts: [{ contributionId: actionId, artifactId, tier: 'reactNative' as const, platform, artifactDigest, hostUiApiRange: '^1.0.0' }],
        enabled: true, trustState: 'trusted' as const, observedAt: 1 };
    const snapshots = [{ serverIdentityId, machineId, materializations: [materialization] }];
    const machine = createHydratedPlainMachineFixture({ id: machineId, accountId, machine: {
        activeAt: Date.now(), daemonState: pluginArtifactTransferDaemonState, presenceProtocolVersion: 1,
    } });
    const http = createHomeHubArtifactHttpBoundary(accountId, undefined, {
        machines: [createPlainMachineRowFixture({ id: machineId, accountId, machine })],
        pluginMaterializations: { availabilityCursor: 1, snapshots },
    });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://watched-health.test', serverIdentityId, accountId,
        request: (url, init) => {
            if (['/v1/features', '/v1/features/authenticated'].includes(new URL(String(url)).pathname)) {
                return Promise.resolve(Response.json(createRootLayoutFeaturesResponse({
                    features: { machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: false } } },
                        plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: true }, reactNativeBundles: { enabled: true } } } },
                })));
            }
            return http.request(url, init);
        },
    });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the signed-in Account lifetime');
    const { serverId } = lifetime.scope;
    storage.setState({ profileScope: lifetime.scope, settingsScope: lifetime.scope, endpointStatus: 'online', isDataReady: true });
    replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: { availabilityCursor: 1,
        snapshots, materializations: [materialization], intentReads: [] } });
    await publishMachineInventoryForTest(lifetime.scope, [machine]);
    const service = MachineServiceRowV1Schema.parse({ serviceId: watched ? 'watched-web' : 'caddy', name: 'Web',
        authority: watched ? 'machine' : 'infrastructure',
        ...(watched ? {} : { identity: { kind: 'infrastructure', machineId, serviceId: 'caddy', declarationRevision: '1' } }),
        lifecyclePurpose: watched ? 'development' : 'infrastructure', state: 'running', generation: 'watched-generation', baseUrl,
        ...(watched ? { watchId: 'watch-web', watchRevision: '1' } : {}),
        capabilities: { exec: watched, start: false, stop: false, restart: false, logs: true, accounting: true } });
    let actions: ReturnType<typeof useMachineServiceActions> | undefined;
    function WatchedService() {
        actions = useMachineServiceActions({ serverId, machineId, machineName: 'Machine',
            service, offline: false, active: true });
        return null;
    }
    const screen = await renderScreen(<AppShellPluginUiProjectionProvider><ModalProvider><WatchedService /></ModalProvider></AppShellPluginUiProjectionProvider>);
    await vi.waitFor(() => expect(actions?.addCheck).toBeTypeOf('function'));
    await act(async () => { await actions?.addCheck?.(); });
    expect(actions?.outcome).toBeNull();
    expect(navigation.push).not.toHaveBeenCalled();
    expect(screen.findByTestId('health-check-setup')).not.toBeNull();
    const { AddCheckSetup } = await import('@/components/projects/deployments/AddCheckSetup');
    const seed = screen.findByType(AddCheckSetup).props.seed;
    expect(seed?.setupInput.subject).toEqual({ kind: 'machineService', machineId, serviceId: service.serviceId });
    expect(seed?.monitoringMachineId).toBe(useServiceMachine ? machineId : undefined);
});
