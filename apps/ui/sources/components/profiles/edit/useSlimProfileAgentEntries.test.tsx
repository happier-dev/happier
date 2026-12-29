import * as React from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildDeferredDaemonProjectionSections, demandedDaemonProjectionSections,
    DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { listSelectableBundledAgentExecutionTargets } from '@happier-dev/agents/definitions';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

// Serve the ACP catalog and daemon RPC at their network boundaries so the catalog readers stay real.
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { DAEMON_AGENT_CATALOG_SECTIONS } = await import('@/agents/backendCatalog/agentCatalogSections');
const { storage } = await import('@/sync/domains/state/storage');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
const { useSlimProfileAgentEntries } = await import('./useSlimProfileAgentEntries');
afterAll(async () => { await network.dispose(); });

const projection = {
    v: 2 as const, generation: 3,
    installedPackagesById: { 'acme.review': { id: 'acme.review', displayName: 'Review', version: '1.0.0', enabled: true,
        source: { kind: 'path' as const, locator: '/plugins/acme.review' } } },
    agentsById: { 'acme.review/agent': { id: 'acme.review/agent', identity: { pluginId: 'acme.review', localId: 'agent' }, title: 'Review agent' } },
    actionsById: { 'acme.review/run': { id: 'acme.review/run', pluginId: 'acme.review', occurrenceId: 'occurrence-a', title: 'Run',
        scopes: ['global'], surfaces: ['agent'], execution: { target: 'daemon' }, dangerLevel: 'safe', available: true } },
    familiesById: {},
};

describe('useSlimProfileAgentEntries', () => {
    let serverId: string;
    const sectionsRead = new Set<string>();
    let sectionPageReads = 0;
    let deferred: ReturnType<typeof buildDeferredDaemonProjectionSections>;

    async function connectHome(scenario: 'projection' | 'configured' | 'installed') {
        network.resetRequests();
        storage.setState(storage.getInitialState(), true);
        sectionsRead.clear();
        sectionPageReads = 0;
        deferred = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projection, projectionDigest: 'c'.repeat(64) }));
        const sectionByIndexDigest = new Map(Object.entries(deferred.manifest.sections).map(([section, digest]) => [digest, section]));
        network.setHttpResponder(async (input) => {
            const url = new URL(String(input));
            if (url.pathname !== ACP_CATALOG_ROWS_ROUTE_V1) return null;
            if (scenario !== 'configured') return Response.json({ status: 'deleted', revision: 1 });
            return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [{
                id: 'custom-backend', name: 'custom-backend', title: 'Custom Backend',
                launch: { kind: 'command', command: 'custom-acp', args: [] }, env: {}, createdAt: 1, updatedAt: 1,
            }] } } });
        });
        const home = await network.addHome(`https://slim-profile-agents-${scenario}.example.test`, 'account-a');
        serverId = home.id;
        network.setRpcAckResponder(async (request) => {
            if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: false, error: 'Unsupported fixture RPC', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
            }
            const read = (request.payload as Readonly<{ sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } }>).sectionRead;
            if (!read) return { ok: true, result: deferred.manifest };
            sectionPageReads += 1;
            for (const digest of [read.digest, ...read.includeDigests ?? []]) {
                const section = sectionByIndexDigest.get(digest);
                if (section) sectionsRead.add(section);
            }
            return { ok: true, result: deferred.read(read.digest, read.offset, read.includeDigests) };
        });
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer({ token: home.token });
        clearDaemonMergedProjectionCacheForTests();
    }
    afterEach(async () => {
        standardCleanup();
        clearDaemonMergedProjectionCacheForTests();
        await disconnectActiveServerConnection();
        await serverScopedRpcSocketPool.stopAll();
        serverScopedRpcSocketPool.resetForTests();
        resetScopedMachineTransportCacheForTests();
    });

    it('reads the Machine\'s Agent declarations while hydrating only the Agent catalogue sections', async () => {
        await connectHome('projection');
        const hook = await renderHook(() => useSlimProfileAgentEntries('machine-1', serverId));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().projection.inputs?.mergedProviderProjectionById['acme.review/agent']).toBeDefined());
            expect([...sectionsRead].sort()).toEqual([...demandedDaemonProjectionSections(deferred.manifest, DAEMON_AGENT_CATALOG_SECTIONS)].sort());
            expect(sectionsRead.has('actionsById')).toBe(false);
        } finally { await hook.unmount(); }
    });

    it.each(['configured', 'installed'] as const)('filters Start as and keeps incompatible Presets in Settings with the %s Agent alone', async (targetKind) => {
        await connectHome(targetKind);
        const { ProfilesList } = await import('@/components/profiles/ProfilesList');
        const { useStartAsPresetSource } = await import('@/components/sessions/new/startAs/useStartAsPresetSource');
        const { AIBackendProfileSchema } = await import('@/sync/domains/profiles/profileCompatibility');
        const { readAgentUniverseBackendTargetKey } = await import('@/agents/catalog/agentUniverse');
        const backendEnabledByTargetKey = Object.fromEntries(listSelectableBundledAgentExecutionTargets().flatMap(({ agentId }) => {
            const key = readAgentUniverseBackendTargetKey(agentId);
            return key ? [[key, false]] : [];
        }));
        storage.setState(state => ({ settings: { ...state.settings, backendEnabledByTargetKey } }));
        const configured = targetKind === 'configured';
        const machineId = configured ? null : 'machine-1';
        const targetKey = configured
            ? 'agent:happier.agent.custom-acp/custom-acp:definition:custom-backend'
            : 'agent:acme.review/agent';

        const compatibility = [true, false].map((compatible) => AIBackendProfileSchema.parse({
            id: compatible ? 'eligible' : 'refused', name: compatible ? 'Eligible' : 'Refused',
            compatibility: {}, compatibilityByTargetKey: { [targetKey]: compatible }, environmentVariables: [],
            createdAt: 1, updatedAt: 1, isBuiltIn: false, version: '1.0.0',
        }));
        const profiles = [...compatibility, { ...compatibility[0]!, id: 'role', name: 'As a Role', startsAs: { kind: 'role', roleId: 'assistant' } }];
        try {
            const startAs = await renderHook(() => useStartAsPresetSource({
                profiles, favoriteProfileIds: [], machineId, serverId, defaultPresetId: DEFAULT_SESSION_PRESET_ID,
            }));
            const settings = await renderScreen(<ProfilesList presentation="page" customProfiles={profiles} favoriteProfileIds={[]}
                onFavoriteProfileIdsChange={() => {}} selectedProfileId={null} includeDisabledProfiles machineId={machineId} serverId={serverId} />);
            await vi.waitFor(() => {
                const source = startAs.getCurrent().source;
                expect(source.status).toBe('ready');
                const rowIds = source.rows?.map((row) => row.id);
                expect(rowIds).toEqual(expect.arrayContaining([DEFAULT_SESSION_PRESET_ID, 'eligible']));
                expect(rowIds).not.toContain('refused');
                // It names no Agent of its own: the Role's one starts, never "any".
                expect(source.rows?.find((row) => row.id === 'role')?.summary).toBe('crews.roleDefault');
                expect(settings.findByTestId(`profiles-list-row:${DEFAULT_SESSION_PRESET_ID}`)).not.toBeNull();
                expect(settings.findByTestId('profiles-list-row:eligible')).not.toBeNull();
                expect(settings.findByTestId('profiles-list-row:refused')).not.toBeNull();
            });
        } finally {
            standardCleanup();
        }
    });
});
