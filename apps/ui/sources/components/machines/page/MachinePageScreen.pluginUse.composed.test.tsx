// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { MachineReadBatchRequestV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import type { PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeRequestSchema, PluginProjectionV2Schema,
    DaemonPluginUiArtifactBytesReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { normalizePluginUiDestinationBindingV1, computePluginUiArtifactFileSetSha256DigestV1,
    computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui';
import { createMachineFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { pluginArtifactTransferDaemonState } from '@/dev/testkit/harness/pluginArtifactTransferBoundary';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { loadVitestPackageForNodeRequire } from '@/dev/vitestRnShim';

const boundary = vi.hoisted(() => ({ rpc: vi.fn(), tab: 'plugin', serverId: 'srv_machine_plugin_use' }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => ({ id: 'owner-machine', serverId: boundary.serverId, tab: boundary.tab, pluginId: 'acme.machine-use', localId: 'status' }),
}).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }), addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// Only the network is replaced: acquisition, Account projection, Administration
// selection, Artifact adoption and the mounted page's Resource client stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(boundary.rpc));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { MachinePageScreen } = await import('./MachinePageScreen');
const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { storage } = await import('@/sync/domains/state/storageStore');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
const { createPluginArtifactTransferBoundary } = await import('@/dev/testkit/harness/pluginArtifactTransferBoundary');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { PluginSurfaceFallback } = await import('@/components/sessions/panes/PluginSurfaceFallback');
const { readMachineRows } = await import('@/sync/api/machines/machineRowsApi');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { sync } = await import('@/sync/sync');

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let disposePluginUiBridge: (() => void) | undefined;
afterEach(async () => {
    await standardCleanup();
    disposePluginUiBridge?.();
    disposePluginUiBridge = undefined;
    clearPluginAccountAvailabilityProjection();
    await connection?.dispose();
    connection = undefined;
    boundary.rpc.mockReset();
    vi.restoreAllMocks();
});

it.each([
    { title: 'opens the page of a plugin installed on the viewer\'s own Machine without Account installation census', tab: 'plugin', custodianId: 'viewer-b' },
    { title: 'says where the plugin is instead of running its native page from another person\'s Machine', tab: 'plugin', custodianId: 'owner-a' },
    { title: 'shares one Machine Overview manifest between the Agents tile and the plugin tab catalog', tab: 'overview', custodianId: 'owner-a' },
])('$title', async ({ tab, custodianId }) => {
    boundary.tab = tab;
    if (tab === 'plugin') {
        installReactDomPortalBoundaryForTests();
        // Metro's call-time require shares Vitest's source-loaded Plugin UI instance.
        disposePluginUiBridge = await loadVitestPackageForNodeRequire('@happier-dev/plugin-ui');
    }
    await prepareSessionDraftPersistenceStorage();
    const serverIdentityId = tab === 'overview' ? 'srv_machine_plugin_overview' : 'srv_machine_plugin_use';
    boundary.serverId = serverIdentityId;
    const pluginId = 'acme.machine-use';
    const own = custodianId === 'viewer-b';
    const machine = createMachineFixture({ id: 'owner-machine', active: true, activeAt: Date.now(), storageMode: 'plain',
        ...(own ? {} : { isShared: true, access: { role: 'use' as const, custodian: { accountId: custodianId, displayName: 'Owner A' },
            resourceMode: 'plain' as const, accessState: 'ready' as const } }), daemonState: pluginArtifactTransferDaemonState });
    const other = createMachineFixture({ id: 'unopened-machine', active: true, activeAt: Date.now(), storageMode: 'plain', daemonState: pluginArtifactTransferDaemonState });
    const machineRows = new Map([
        [machine.id, own ? createPlainMachineRowFixture({ id: machine.id, accountId: custodianId, machine })
            : createPlainSharedMachineRowFixture({ id: machine.id, custodianAccountId: custodianId, role: 'use', machine })],
        [other.id, createPlainSharedMachineRowFixture({ id: other.id, custodianAccountId: 'owner-a', role: 'use', machine: other })],
    ]);
    const machineRowReads: Array<Readonly<{ machineIds: readonly string[]; usesViewerCredentials: boolean }>> = [];
    connection = await restoreServerAccountForTest({ serverUrl: tab === 'overview' ? 'https://machine-plugin-overview.example.test' : 'https://machine-plugin-use.example.test', serverIdentityId, accountId: 'viewer-b',
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                features: { machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: false }, serverRouted: { enabled: false } } },
                    plugins: { enabled: true, ui: { enabled: true, reactNativeBundles: { enabled: true } } } },
            }));
            if (path === '/v1/machines' && (init?.method ?? 'GET') === 'GET') return Response.json([...machineRows.values()]);
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                const input = MachineReadBatchRequestV1Schema.parse(JSON.parse(String(init.body)));
                machineRowReads.push({ machineIds: input.machineIds,
                    usesViewerCredentials: connection !== undefined && new Headers(init.headers).get('Authorization') === `Bearer ${connection.credentials.token}` });
                return createMachineReadBatchResponseFixture(input, id => machineRows.get(id) ?? null);
            }
            return createEmptyAccountBootstrapHttpResponse(path, init) ?? Response.json({}, { status: 404 });
        } });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected viewer Account lifetime');
    const serverId = lifetime.scope.serverId;
    const account = await captureLazyActionAccountContext(serverId);
    try {
        expect(account.accountId).toBe('viewer-b');
        if (!account.readTransport) throw new Error('Expected captured viewer Machine read transport');
        const machineIds = [machine.id, other.id, 'unknown-machine'];
        const rows = await readMachineRows({ readTransport: account.readTransport, machineIds, fresh: true });
        expect(rows.get(machine.id)).toMatchObject({ id: machine.id, access: { custodian: { accountId: custodianId } } });
        expect(rows.get(other.id)).toMatchObject({ id: other.id, access: { custodian: { accountId: 'owner-a' } } });
        expect(rows.get('unknown-machine')).toBeNull();
        expect(machineRowReads).toContainEqual({ machineIds, usesViewerCredentials: true });
    } finally { account.dispose(); }
    await sync.refreshMachines();
    storage.setState({ isDataReady: true, isSessionDraftsReady: true, profileScope: lifetime.scope, settingsScope: lifetime.scope });
    expect(storage.getState().machines[machine.id]).toMatchObject({ id: machine.id, storageMode: 'plain',
        access: { custodian: { accountId: custodianId } } });
    const sourceCustody = { kind: 'development' as const, registeredRootId: 'owner-plugin-root' };
    const origin: PluginMachineExecutionOriginV1 = { serverIdentityId,
        materializationRef: { machineId: machine.id, pluginId, materializationId: 'owner-materialization' } };
    const bytes = new TextEncoder().encode(`
        const React = require('react');
        const Native = require('react-native');
        const { defineUiSurface, usePluginHostApi } = require('@happier-dev/plugin-ui');
        function Status() {
            const host = usePluginHostApi();
            const [value, setValue] = React.useState('waiting');
            React.useEffect(() => { let current = true;
                host.readResource('status').then(result => { if (current) setValue(String.fromCharCode(...result.bytes)); },
                    error => { if (current) setValue(error.code || error.message); });
                return () => { current = false; };
            }, [host]);
            return React.createElement(Native.Text, { testID: 'owner-plugin-status' }, value);
        }
        exports.renderSurface = defineUiSurface(Status);
    `);
    const entry = 'react-native/status-renderer/entry.cjs.bundle';
    const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath: entry, bytes }]);
    const graph = { artifactId: 'status-renderer', tier: 'reactNative', entry, digest,
        files: [{ relativePath: entry, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: '0.27.2' }, executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0' };
    const binding = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'status', rendererId: 'status-renderer',
        container: 'appPage', target: { kind: 'machine' } });
    if (!binding) throw new Error('Expected public Machine page binding');
    const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Owner plugin', version: '1.0.0', enabled: true,
            occurrenceId: 'owner-installation', sourceCustody, executionOrigin: origin, source: { kind: 'path', locator: '/owner/plugin' } } },
        agentsById: {}, actionsById: {}, resourcesById: { [`${pluginId}/status`]: {
            id: 'status', pluginId, occurrenceId: 'owner-installation', executionOrigin: origin,
            resourceKind: 'config', scope: 'global', contentType: 'text/plain',
        } }, settingsById: {}, diagnostics: [],
        familiesById: { pluginUi: { family: 'pluginUi', entriesById: {
            [`surfacePlacement:${pluginId}:status`]: { id: `surfacePlacement:${pluginId}:status`, pluginId, occurrenceId: 'owner-installation',
                executionOrigin: origin, contributionKind: 'surfacePlacement', descriptorId: 'status', binding, target: binding.target,
                renderer: { kind: 'reactNative', contributionId: 'status-renderer' }, display: { title: 'Owner status' },
                availability: { state: 'available', reason: 'available', diagnostics: [] },
                runtime: { resourceCapability: { readable: true, dynamic: true } } },
            [`reactNativeBundle:${pluginId}:status-renderer`]: { id: `reactNativeBundle:${pluginId}:status-renderer`, pluginId,
                occurrenceId: 'owner-installation', executionOrigin: origin, contributionKind: 'reactNativeBundle', contributionId: 'status-renderer',
                artifactSelectionOwner: 'daemonProjection', generatedV2: true, artifactGraph: graph,
                hostApi: { minVersion: '1.0.0', methods: ['readResource'] },
                runtime: { decision: { state: 'load', reason: 'compatible', diagnostics: [] }, loadPolicy: { source: 'installedArtifact' }, cacheKey: digest,
                    cacheIdentity: { artifactDigest: digest } } },
        } } } });
    const artifacts = createPluginArtifactTransferBoundary(() => DaemonPluginUiArtifactBytesReadResponseSchema.parse({
        ok: true, artifactFamily: 'reactNative', cacheIdentity: { artifactDigest: digest },
        artifact: { artifactKind: 'reactNativeBundle', digest, format: 'plainJs', byteSize: bytes.byteLength },
        files: graph.files.map(file => ({ ...file, bytesBase64: Buffer.from(bytes).toString('base64') })),
    }), { homeId: serverIdentityId, accountId: 'viewer-b' });
    const described: string[] = [];
    const sectionDemands: (readonly string[] | undefined)[] = [];
    const readSectionDigests = new Set<string>();
    const deferred = buildDeferredDaemonProjectionSections({
        protocolVersion: 1, projectionDigest: 'c'.repeat(64), projection,
    });
    boundary.rpc.mockImplementation(async (request: { method: string; machineId: string; payload: unknown }) => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            const { sectionDemand, sectionRead } = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(request.payload);
            if (tab === 'overview' && sectionRead) {
                readSectionDigests.add(sectionRead.digest);
                for (const digest of sectionRead.includeDigests ?? []) readSectionDigests.add(digest);
                return deferred.read(sectionRead.digest, sectionRead.offset, sectionRead.includeDigests);
            }
            described.push(request.machineId);
            sectionDemands.push(sectionDemand);
            return tab === 'overview' ? deferred.manifest : { protocolVersion: 1, projection };
        }
        if (artifacts.handles(request.method)) return artifacts.request(request);
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) return {
            status: 'current', targetedContributions: {
                target: { pluginId, occurrenceId: 'owner-installation', sourceCustody }, points: [],
            }, targetedSurfaceMounts: [],
            resourceDeclarationsByPluginId: { [pluginId]: projection.resourcesById },
        };
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) return {
            ok: true, resource: { pluginId, localId: 'status' }, kind: 'config', contentType: 'text/plain',
            digest: `sha256:${'a'.repeat(64)}`, bytesBase64: Buffer.from('owner-installed-ready').toString('base64'),
        };
        return new Promise(() => {});
    });
    const content = (active: boolean) => <AuthProvider initialCredentials={connection!.credentials}>
        <AppShellPluginUiProjectionProvider><PluginSurfaceFocusEligibilityProvider active={active}>
            <MachinePageScreen />
        </PluginSurfaceFocusEligibilityProvider></AppShellPluginUiProjectionProvider>
    </AuthProvider>;
    const screen = await renderScreen(content(false));
    await flushHookEffects();
    expect(described).toEqual([]);
    await screen.update(content(true));
    if (tab === 'overview') {
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(screen.getTextContent()).toContain('Owner status');
            // A narrow reply exposes each owner's demand even when the other owner asks for the manifest first.
            const loadedSections = Object.entries(deferred.manifest.sections)
                .filter(([, digest]) => readSectionDigests.has(digest))
                .map(([section]) => section);
            expect(loadedSections.sort()).toEqual(['agentsById', 'base', 'familiesById.pluginUi', 'installedPackagesById', 'resourcesById']);
        });
        expect(described).toEqual([machine.id]);
        return;
    }
    // An opened plugin page asks a shared Machine once what it has installed, and reads the page itself only here.
    const expectOnlyThisMachineRead = () => {
        expect(new Set(described)).toEqual(new Set([machine.id, other.id]));
        expect(sectionDemands.filter((_, index) => described[index] === other.id)).toEqual([[]]);
    };
    if (!own) {
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(screen.getTextContent()).toContain('pluginRuntime.codeFromOtherComputer');
        }, { timeout: 5_000 });
        expectOnlyThisMachineRead();
        const methods = boundary.rpc.mock.calls.map(([request]) => request.method);
        expect(methods.filter(method => method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ || artifacts.handles(method))).toEqual([]);
        return;
    }
    await vi.waitFor(async () => {
        await flushHookEffects();
        expect(screen.getTextContent(), JSON.stringify(screen.findAllByType(PluginSurfaceFallback).map(node => node.props.reasonCode))).toContain('owner-installed-ready');
    }, { timeout: 5_000 });
    expect(readPluginAccountAvailability(lifetime.scope)?.readInstalledPlugins()).toMatchObject({ kind: 'available', plugins: [] });
    expectOnlyThisMachineRead();
    const reads = boundary.rpc.mock.calls.map(([request]) => request).filter(request => request.method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ);
    expect(reads).toEqual(expect.arrayContaining([expect.objectContaining({ machineId: machine.id,
        payload: expect.objectContaining({ callerPluginId: pluginId, expectedCallerOccurrenceId: 'owner-installation' }) })]));
});
