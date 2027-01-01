import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, createSessionFixture, createRootLayoutFeaturesResponse, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { InboxSummary } from '@/hooks/inbox/useInboxSummary';
import type { Session } from '@/sync/domains/state/storageTypes';
import { act } from 'react-test-renderer';
import { FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { PluginProjectionV2Schema} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { QualifiedConnectedAccountProfileV4Schema} from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { type MachineAgentInventoryItem } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { installConnectedAccountDescriptorProjection } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { advanceConnectedAccountDescriptorProjectionState, createConnectedAccountDescriptorProjectionLoadingState } from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';
import { ConnectedAccountUiProjectionEntryV1Schema } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { storage } from '@/sync/domains/state/storageStore';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerId, removeServerProfile, resolveServerProfileScopeIdForIdentifier, setActiveServerId, setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { prefetchMachineCapabilities } from '@/hooks/server/useMachineCapabilitiesCache';
import { getMachineContributionRegistryProjectionRevision } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { buildMachineAgentsDetectRequest } from '@happier-dev/protocol/capabilities';
import { profileParse, type Profile } from '@/sync/domains/profiles/profile';
import { clearDaemonMergedProjectionCacheForTests, loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { resolveFreshMachineAdministrationExecutionTarget } from '@/sync/domains/machines/administration/useTargetSelection';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { loadEffectiveHomeViewState, updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import { ALL_HOMES_SELECTION_TARGET_ID } from '@/sync/domains/server/selection/allHomesSelectionTarget';
import { clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';
import * as targetState from '@/sync/domains/machines/administration/targetState';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
    profile: {} as Partial<Profile>,
    loginState: 'logged_in' as 'logged_in' | 'logged_out',
    push: null as ((route: unknown) => void) | null,
    pluginCapabilities: null as ReturnType<typeof pluginsAnswer> | null,
    unavailableServerIds: [] as string[],
    serverId: '',
    homeUrl: '',
}));
installDisconnectedServerSocketBoundary();
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(rpc);
});

const SERVICE = { pluginId: 'happier.example', localId: 'subscription' } as const;
const SERVICE_DESCRIPTOR = ConnectedAccountUiProjectionEntryV1Schema.parse({
    id: SERVICE.localId, pluginId: SERVICE.pluginId, serviceId: 'example-subscription',
    provenance: 'external', sourceKind: 'plugin', title: 'Example subscription',
    authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthDeviceCode', outcomeReconciliation: 'none' }] },
    capabilities: [], availability: { state: 'available', reason: 'enabled' }, diagnostics: [],
});

// Collect the real UI closure before a case starts its observable interaction deadline.
const { HubAttentionSection, HubAttentionList, SettingsAttentionSection } = await import('./HubAttentionSection');
const { InboxSummaryProvider, useSharedInboxSummary } = await import('@/hooks/inbox/useInboxSummary');

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: (route: unknown) => state.push?.(route) } }).module;
});

// Device credential storage is a genuine boundary; Account binding and feature decisions are real.
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const { createTokenStorageModuleMock } = await import('@/dev/testkit/mocks/tokenStorage');
    return createTokenStorageModuleMock({ importOriginal, tokenStorage: {
        getCredentialsForServerUrl: async () => ({ token: 'e30.eyJzdWIiOiJhdHRlbnRpb24tYWNjb3VudCJ9.signature' }),
    } });
});

function pluginsAnswer(pendingChanges: unknown[]) {
    return { protocolVersion: 1, results: { 'tool.plugins': { ok: true, checkedAt: 1, data: { installedPlugins: [], pendingChanges } } } };
}

function agentFacts(): MachineAgentInventoryItem {
    return { agentId: 'claude', title: 'Claude', installed: true, version: '1', latestVersion: '1',
        update: { supported: false, command: null }, signIn: { status: state.loginState === 'logged_out' ? 'signedOut' : 'signedIn', loginSupport: 'status_only' },
        platform: { supported: true }, install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] };
}

const initialStorageState = storage.getState();
const initialServerId = getActiveServerId();
const initialHomeView = loadEffectiveHomeViewState();
let caseNumber = 0;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let studioId: string | undefined;
beforeEach(async () => {
    // Match app-entry bootstrap before the real Home connection performs synchronous hydration.
    await loadSyncSingletonForTests();
    state.homeUrl = `https://attention-${++caseNumber}.example.test`;
    rpc.mockReset();
    rpc.mockImplementation(async (request: { method: string }) => {
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1,
            projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: { claude: { id: 'claude', title: 'Claude',
                providerOwnedEnvironmentKeys: [], capabilities: { surfaces: [], sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } }) };
        if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {
            'cli.claude': { ok: true, checkedAt: Date.now(), data: agentFacts() },
            ...state.pluginCapabilities?.results,
        } };
        throw new Error(`Unexpected Home attention RPC: ${request.method}`);
    });
});
afterEach(async () => {
    standardCleanup();
    clearMachineRequestReachabilityForTest();
    await connection?.dispose();
    connection = undefined;
    if (initialServerId) await setActiveServerId(initialServerId);
    if (state.serverId) await removeServerProfile(state.serverId);
    state.serverId = '';
    if (studioId) await removeServerProfile(studioId);
    studioId = undefined;
    clearDaemonMergedProjectionCacheForTests();
    state.unavailableServerIds = [];
    state.pluginCapabilities = null;
    state.push = null;
    if (initialHomeView) await updateEffectiveHomeViewState(() => initialHomeView, { scope: 'device' });
    storage.setState(initialStorageState, true);
    vi.restoreAllMocks();
});

function account(accountId: string, status: 'connected' | 'needs_reauth' | 'refresh_failed_retryable' | 'refreshing') {
    return QualifiedConnectedAccountProfileV4Schema.parse({ ref: { service: SERVICE, accountId }, status,
        authenticationModeId: 'oauth', revisionSemantics: 'legacy_unfenced', credentialRevision: null,
        configurationRevision: null, configurationReady: true, scopes: [] });
}

async function renderSection(Section: React.ComponentType = HubAttentionSection, options: {
    presenceAnswered?: boolean;
    secondaryHome?: { url: string; request: (path: string) => Promise<Response | null> };
} = {}) {
    await upsertServerProfile({ serverUrl: state.homeUrl });
    const declaredHome = await setServerProfileIdentityForUrl(state.homeUrl, `srv_attention_${caseNumber}`);
    if (!declaredHome) throw new Error('The attention fixture Home must exist');
    const profile = profileParse({ ...initialStorageState.profile, ...state.profile, id: 'attention-account' });
    const artifact = createHomeHubArtifactHttpBoundary('attention-account', profile);
    const baseFeatures = createRootLayoutFeaturesResponse();
    const features = FeaturesResponseSchema.parse({ ...baseFeatures,
        capabilities: { ...baseFeatures.capabilities, connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } } });
    connection = await restoreServerAccountForTest({ serverUrl: state.homeUrl, serverIdentityId: declaredHome.serverIdentityId!, accountId: 'attention-account', requestOwnsReachabilityProbes: options.secondaryHome ? true : undefined,
        additionalRequestOrigins: options.secondaryHome ? [options.secondaryHome.url] : undefined, request: (input, init) => {
        const { origin, pathname: path } = new URL(String(input));
        if (options.secondaryHome?.url === origin) return options.secondaryHome.request(path);
        const url = input;
        return path === '/v1/features' || path === '/v1/features/authenticated' ? Promise.resolve(Response.json(features)) : artifact.request(url, init);
    } });
    const home = connection.home;
    state.serverId = home.id;
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(home.id), accountId: 'attention-account' };
    const machine = createMachineFixture({ id: 'machine-1', active: true, activeAt: Date.now(), presenceProtocolVersion: 1, daemonStateVersion: 3,
        metadata: { ...createMachineFixture().metadata!, displayName: 'MacBook Pro' } });
    const presenceAnswered = options.presenceAnswered !== false;
    if (presenceAnswered) publishMachineActivity(machine, machine, []);
    const target = { serverIdentityId: home.serverIdentityId!, machineId: machine.id };
    const seedAttentionState = () => storage.setState({ isDataReady: true, profile, profileScope: scope, settingsScope: scope,
        settings: { ...initialStorageState.settings, ...machineAdministrationTargetPreferencesFixture({
            [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents]: target, [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins]: target })},
        machines: { [machine.id]: machine }, machineListByServerId: { [home.id]: [machine] },
        machineRecordsByServerId: { [home.id]: { [machine.id]: machine } }, machineListStatusByServerId: { [home.id]: 'idle' } });
    seedAttentionState();
    if (state.unavailableServerIds.length > 0) {
        if (!options.secondaryHome) storage.setState({ machineListStatusByServerId: {
            ...storage.getState().machineListStatusByServerId,
            ...Object.fromEntries(state.unavailableServerIds.map(serverId => [serverId, 'error' as const])),
        } });
        await updateEffectiveHomeViewState(current => ({ ...current,
            groups: [{ id: 'attention-homes', name: 'Selected Homes', serverIds: [home.id, ...state.unavailableServerIds] }],
            activeTargetKind: 'group', activeTargetId: 'attention-homes',
        }), { scope: 'device' });
    }
    primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready', features } });
    const push = vi.fn();
    state.push = push;
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('The attention fixture Account must be restored');
    installConnectedAccountDescriptorProjection(advanceConnectedAccountDescriptorProjectionState(
        createConnectedAccountDescriptorProjectionLoadingState(JSON.stringify([scope.serverId, scope.accountId])),
        { kind: 'ready', descriptors: [SERVICE_DESCRIPTOR], conflicts: [] },
    ), lifetime);
    await loadDaemonMergedProjectionInputs({ sections: 'complete', machineId: machine.id, serverId: home.id, accountLifetime: lifetime });
    const revision = getMachineContributionRegistryProjectionRevision({ machineId: machine.id, serverId: home.id });
    // These are the prior Agents/Plugins page observations beneath their real codec/cache owners.
    await prefetchMachineCapabilities({ machineId: machine.id, serverId: lifetime.scope.serverId, accountLifetime: lifetime,
        cacheKeySalt: serverAccountScopedResourceKey(lifetime.scope, 'machine-agents-capabilities', String(revision)),
        request: buildMachineAgentsDetectRequest({ agents: [{ agentId: 'claude', title: 'Claude' }] }),
    });
    if (state.pluginCapabilities) await prefetchMachineCapabilities({ machineId: machine.id, serverId: home.id,
        cacheKeySalt: '3:1', request: { requests: [{ id: 'tool.plugins' }] },
    });
    // Connection bootstrap is asynchronous; install the case's current projection after its reads.
    seedAttentionState();
    if (!options.secondaryHome && state.unavailableServerIds.length > 0) storage.setState({ machineListStatusByServerId: {
        ...storage.getState().machineListStatusByServerId,
        ...Object.fromEntries(state.unavailableServerIds.map(serverId => [serverId, 'error' as const])),
    } });
    expect(lifetime.scope).toEqual(scope);
    const executionTarget = resolveFreshMachineAdministrationExecutionTarget(target, { accountScope: lifetime.scope });
    if (presenceAnswered) expect(executionTarget).toMatchObject({ machine: { id: machine.id }, serverId: home.id });
    else expect(executionTarget).toBeNull();
    rpc.mockClear();
    // Home reads the app shell's one Inbox summary, as the routed page does under the navigator.
    const screen = await renderScreen(<InboxSummaryProvider><Section /></InboxSummaryProvider>);
    await flushHookEffects({ cycles: 3 });
    if (presenceAnswered && state.loginState === 'logged_out') await vi.waitFor(() =>
        expect(screen.findByTestId('settings-overview-attention.agent:claude.action')).not.toBeNull());
    // Reading Home's attention is cache-only: neither the catalog nor the inventory may probe.
    expect(rpc).not.toHaveBeenCalled();
    const actions = screen.findAll((node) => typeof node.props?.testID === 'string'
        && node.props.testID.endsWith('.action')
        && typeof node.props.onPress === 'function');
    return { screen, push, actions };
}

describe('HubAttentionSection', () => {
    it('keeps the selected Agent sign-in row without walking other Machine choices', async () => {
        state.loginState = 'logged_out';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [] };
        const { screen } = await renderSection();
        const seed = storage.getState();
        const selected = seed.machines['machine-1']!;
        const build = vi.spyOn(targetState, 'buildMachineAdministrationCandidateInventoryRowsFromSnapshots');
        try {
            for (let index = 0; index < 5; index++) {
                const other = createMachineFixture({ id: 'unrelated-attention-machine', active: false,
                    updatedAt: index + 1, metadataVersion: index + 1,
                    metadata: { ...selected.metadata!, displayName: `Other ${index}` } });
                await act(async () => storage.setState({
                    machines: { ...seed.machines, [other.id]: other },
                    machineListByServerId: { ...seed.machineListByServerId, [state.serverId]: [selected, other] },
                    machineRecordsByServerId: { ...seed.machineRecordsByServerId,
                        [state.serverId]: { [selected.id]: selected, [other.id]: other } },
                }));
            }
            expect(screen.findByTestId('settings-overview-attention.agent:claude.action')).not.toBeNull();
            const fleetDerivations = build.mock.calls.filter(([{ snapshots }]) => snapshots.some(snapshot =>
                snapshot.kind === 'resolved' && snapshot.machines.some(machine => machine.id === 'unrelated-attention-machine')));
            expect(fleetDerivations).toHaveLength(0);
        } finally { build.mockRestore(); await screen.unmount(); }
    });

    it('does not serialize sign-in facts on health arrivals and still shows a new sign-in need', async () => {
        state.loginState = 'logged_in';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [account('acct-ok', 'connected')] };
        const { screen } = await renderSection();
        const stringify = vi.spyOn(JSON, 'stringify');
        try {
            for (const status of ['refresh_failed_retryable', 'connected', 'refreshing'] as const) {
                await act(async () => { storage.getState().applyProfile({ ...storage.getState().profile,
                    connectedAccountsV4: [account('acct-ok', status)] }); });
            }
            const signInSerializations = stringify.mock.calls.filter(([value]) => value && typeof value === 'object'
                && Object.keys(value).length === 2 && 'connectedAccountsV4' in value && 'connectedServicesV2' in value);
            expect(signInSerializations).toHaveLength(0);
            expect(screen.getTextContent()).toBe('');
            await act(async () => { storage.getState().applyProfile({ ...storage.getState().profile,
                connectedAccountsV4: [account('acct-ok', 'needs_reauth')] }); });
            expect(screen.findByTestId('settings-overview-attention.service:happier.example/subscription/acct-ok.action')).not.toBeNull();
        } finally { stringify.mockRestore(); await screen.unmount(); }
    });
    it.each([['Home', HubAttentionSection], ['Settings', SettingsAttentionSection]] as const)('keeps %s reconnect in place when its selected Agents machine has unknown presence', async (_name, Section) => {
        state.loginState = 'logged_out';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [account('acct-1', 'needs_reauth')] };
        const { screen, push } = await renderSection(Section, { presenceAnswered: false });
        expect(screen.findAll(node => node.props?.testID === 'settings-overview-attention.agent:claude.action'))
            .toHaveLength(0);
        const serviceAction = screen.findByTestId('settings-overview-attention.service:happier.example/subscription/acct-1.action');
        expect(serviceAction).not.toBeNull();
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        const trigger = { getBoundingClientRect: () => ({ x: 10, y: 20, width: 120, height: 40 }) };
        await act(async () => { serviceAction!.props.onPress({ currentTarget: trigger }); });
        expect(Modal.show).toHaveBeenCalledTimes(1);
        expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'connect-sheet' }),
            props: expect.objectContaining({ request: expect.objectContaining({
                intent: 'reconnect', service: SERVICE, account: { service: SERVICE, accountId: 'acct-1' },
            }) }),
        }));
        expect(push).not.toHaveBeenCalled();

        await act(async () => storage.getState().applyMachineActivityUpdates(
            [{ id: 'machine-1', active: true, activeAt: Date.now() + 1 }], { sourceServerId: state.serverId },
        ));
        await flushHookEffects({ cycles: 2 });
        expect(screen.findByTestId('settings-overview-attention.agent:claude.action')).not.toBeNull();
        expect(rpc).not.toHaveBeenCalled();
    });

    it("offers what waits in the Inbox with the Inbox's own count and opens it", async () => {
        state.loginState = 'logged_in';
        state.profile = {};
        const { screen, push } = await renderSection();
        const now = Date.now();
        const session = createSessionFixture({ id: 'pending-session', serverId: state.serverId,
            viewer: undefined, active: true, presence: 'online', activeAt: now, updatedAt: now,
            agentState: { requests: { approval: { tool: 'Bash', arguments: {}, createdAt: now } }, completedRequests: {} },
        });
        await act(async () => {
            storage.setState({ sessions: { [session.id]: session },
                sessionListRowsByServerId: { [state.serverId]: { [session.id]: buildSessionListRenderableFromSession(session) } },
                ordinarySessionListMembershipByServerId: { [state.serverId]: [session.id] } });
        });
        await flushHookEffects({ cycles: 2 });
        await vi.waitFor(() => expect(screen.findAll((node) => node.props?.testID === 'settings-overview-attention.inbox.action'
            && typeof node.props.onPress === 'function')).not.toHaveLength(0));
        const action = screen.findAll((node) => node.props?.testID === 'settings-overview-attention.inbox.action'
            && typeof node.props.onPress === 'function')[0];
        // The row carries the Inbox's own count (the text module is the testkit's key echo here).
        expect(screen.getTextContent()).toContain('homeIndex.inboxWaiting(count=1)');
        action!.props.onPress();
        expect(push).toHaveBeenCalledWith('/inbox');
        await act(async () => { storage.setState({ sessions: {}, sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {} }); });
        expect(screen.findAll((node) => node.props?.testID === 'settings-overview-attention.inbox.action')).toHaveLength(0);
    });
    it('counts only what needs the person: a finished Session left to read is not waiting', async () => {
        state.loginState = 'logged_in';
        state.profile = {};
        const { HubStatusLine } = await import('./header/HubStatusLine');
        const { screen } = await renderSection(() => <>
            <HubAttentionSection />
            <HubStatusLine home={() => null} />
        </>);
        const now = Date.now();
        const base = { serverId: state.serverId, viewer: undefined, active: true, presence: 'online' as const, activeAt: now, updatedAt: now };
        const finished = createSessionFixture({ ...base, id: 'finished-session', seq: 4, lastViewedSessionSeq: 0,
            latestTurnStatus: 'completed', latestReadyEventSeq: 4, latestReadyEventAt: now,
            agentState: { requests: {}, completedRequests: {} } });
        const pending = createSessionFixture({ ...base, id: 'pending-session',
            agentState: { requests: { approval: { tool: 'Bash', arguments: {}, createdAt: now } }, completedRequests: {} } });
        let summary: InboxSummary | null = null;
        function SummaryProbe() { summary = useSharedInboxSummary(); return null; }
        await renderScreen(<InboxSummaryProvider><SummaryProbe /></InboxSummaryProvider>);
        const show = async (sessions: readonly Session[]) => {
            await act(async () => {
                storage.setState({ sessions: Object.fromEntries(sessions.map(session => [session.id, session])),
                    sessionListRowsByServerId: { [state.serverId]: Object.fromEntries(sessions.map(session => [session.id, buildSessionListRenderableFromSession(session)])) },
                    ordinarySessionListMembershipByServerId: { [state.serverId]: sessions.map(session => session.id) } });
            });
            await flushHookEffects({ cycles: 2 });
        };
        await show([finished]);
        await vi.waitFor(() => expect(summary).toMatchObject({ count: 1, needsYouCount: 0 }));
        expect(screen.getTextContent()).not.toContain('homeIndex.inboxWaiting');
        await show([finished, pending]);
        await vi.waitFor(() => expect(summary).toMatchObject({ count: 2, needsYouCount: 1 }));
        expect(screen.getTextContent().match(/homeIndex\.inboxWaiting\(count=\d+\)/g))
            .toEqual(['homeIndex.inboxWaiting(count=1)', 'homeIndex.inboxWaiting(count=1)']);
    });
    it('lists a signed-out agent and an expired account, each with the action that fixes it', async () => {
        state.loginState = 'logged_out';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [account('acct-ok', 'connected'), account('acct-1', 'needs_reauth')] };
        const { screen, push, actions } = await renderSection();

        expect(screen.getTextContent()).toContain('MacBook Pro');
        expect(screen.getTextContent()).toContain('Example subscription');
        const testIDs = [...new Set(actions.map((node) => node.props.testID as string))];
        expect(testIDs).toEqual([
            'settings-overview-attention.agent:claude.action',
            'settings-overview-attention.service:happier.example/subscription/acct-1.action',
        ]);

        // Both sign in where the person is: no page with a second "Sign in" in between.
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        for (const testID of testIDs) actions.find((node) => node.props.testID === testID)!.props.onPress();
        await vi.waitFor(() => expect(vi.mocked(Modal.show).mock.calls.map(([shown]) => shown.chrome?.kind === 'card' && shown.chrome.testID).sort())
            .toEqual(['agent-setup-sheet', 'connect-sheet']));
        expect(vi.mocked(Modal.show).mock.calls).toContainEqual([expect.objectContaining({ props: {
            target: expect.objectContaining({ agent: expect.objectContaining({ agentId: 'claude' }), machineId: 'machine-1', machineName: 'MacBook Pro' }),
        } })]);
        expect(push).not.toHaveBeenCalled();
    });

    it('counts the other Home’s sign-in in Inbox while showing the active Home’s sign-in directly', async () => {
        state.loginState = 'logged_in';
        state.profile = { connectedAccountsV4: [{ ...account('work', 'needs_reauth'), displayName: 'Local work' }] };
        const studioUrl = 'https://inbox-sign-in-studio.example.test';
        const studio = await upsertServerProfile({ serverUrl: studioUrl, name: 'Inbox Studio' });
        studioId = studio.id;
        await setServerProfileIdentityForUrl(studioUrl, 'srv_inbox_sign_in_studio');
        const profile = profileParse({ id: 'attention-account',
            connectedAccountsV4: [{ ...account('work', 'needs_reauth'), displayName: 'Studio work' }] });
        const studioHttp = createHomeHubArtifactHttpBoundary(profile.id, profile, { machines: [], sessionList: () => [] });
        let summary: InboxSummary | null = null;
        function SummaryProbe() { summary = useSharedInboxSummary(); return null; }
        const { screen } = await renderSection(() => <><HubAttentionSection /><SummaryProbe /></>, {
            secondaryHome: { url: studioUrl, request: path => studioHttp.request(new URL(path, studioUrl)) },
        });
        await act(async () => {
            await updateEffectiveHomeViewState(current => ({
                ...current, activeTargetKind: 'group', activeTargetId: ALL_HOMES_SELECTION_TARGET_ID,
            }), { scope: 'device' });
        });

        await vi.waitFor(() => expect(summary).toMatchObject({ count: 2, needsYouCount: 2 }));
        expect(screen.findByTestId('settings-overview-attention.service:happier.example/subscription/work.action')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Local work');
        expect(screen.getTextContent()).not.toContain('Studio work');
        expect(screen.getTextContent()).toContain('homeIndex.inboxWaiting(count=1)');
    });

    it('says that a kept sign-in no longer works instead of asking to sign in again', async () => {
        state.loginState = 'logged_in';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [{ ...account('acct-1', 'needs_reauth'), authenticationModeId: null }] };
        const { screen } = await renderSection();
        const page = screen.getTextContent();
        expect(page).toContain('connectedServicesSettings.signInRetired');
        expect(page).toContain('connectedServicesSettings.signInRetiredAction');
        expect(page).not.toContain('connectedServicesSettings.signInAgain');
    });

    it('names the expired account a row is about', async () => {
        state.loginState = 'logged_in';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [
            { ...account('acct-1', 'needs_reauth'), displayName: 'Work' },
            { ...account('acct-2', 'needs_reauth'), displayName: 'Side project' },
        ] };
        const { screen } = await renderSection();
        expect(screen.getTextContent()).toContain('Work');
        expect(screen.getTextContent()).toContain('Side project');
    });

    it('in Settings keeps what Settings repairs and leaves Sessions to Home and the Inbox', async () => {
        state.loginState = 'logged_in';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [account('acct-1', 'needs_reauth')] };
        const { screen } = await renderSection(SettingsAttentionSection);
        const now = Date.now();
        const session = createSessionFixture({ id: 'pending-session', serverId: state.serverId,
            viewer: undefined, active: true, presence: 'online', activeAt: now, updatedAt: now,
            agentState: { requests: { approval: { tool: 'Bash', arguments: {}, createdAt: now } }, completedRequests: {} },
        });
        await act(async () => {
            storage.setState({ sessions: { [session.id]: session },
                sessionListRowsByServerId: { [state.serverId]: { [session.id]: buildSessionListRenderableFromSession(session) } },
                ordinarySessionListMembershipByServerId: { [state.serverId]: [session.id] } });
        });
        await flushHookEffects({ cycles: 2 });
        expect(screen.findAll((node) => node.props?.testID === 'settings-overview-attention.inbox.action')).toHaveLength(0);
        expect(screen.findAll((node) => node.props?.testID === 'settings-overview-attention.machines.action')).toHaveLength(0);
        expect(screen.findAll((node) => node.props?.testID === 'settings-overview-attention.service:happier.example/subscription/acct-1.action').length).toBeGreaterThan(0);
    });

    it('is absent when nothing needs the person', async () => {
        state.loginState = 'logged_in';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [account('acct-ok', 'connected')] };
        const { screen } = await renderSection();

        expect(screen.getTextContent()).toBe('');
    });

    it('leaves plugin trust reviews with the canonical approval Inbox instead of duplicating daemon review facts', async () => {
        const { createPluginInstallationReviewFixture } = await import('@happier-dev/protocol/testing/pluginInstallationReviewFixture');
        state.loginState = 'logged_in';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [] };
        state.pluginCapabilities = pluginsAnswer([
            { kind: 'reviewRequired', reviewKind: 'installation', reason: 'firstInstall', currentVersion: null, authorityExpansion: [], pendingChangeId: 'p-1', review: createPluginInstallationReviewFixture() },
            { kind: 'applying', pendingChangeId: 'p-2' },
        ]);
        const { screen, actions } = await renderSection();
        expect(screen.findByTestId('settings-overview-attention.plugins:awaitingReview.action')).toBeNull();
        expect(actions).toEqual([]);
        state.pluginCapabilities = null;
    });

    it('reconnects only the offline secondary Home when its attention row is retried', async () => {
        const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } =
            await import('@/sync/runtime/orchestration/concurrentSessionCache');
        const { configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        state.loginState = 'logged_in';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [] };
        const studioUrl = 'https://studio.example';
        const studio = await upsertServerProfile({ serverUrl: studioUrl, name: 'Studio' });
        studioId = studio.id;
        state.unavailableServerIds = [studio.id];
        const studioSocket = vi.fn();
        const socketBoundary = installDisconnectedServerSocketBoundary((socket, url) => {
            if (url !== studioUrl) return;
            studioSocket();
            configureConnectedServerSocketBoundary(socket);
        });
        let studioOnline = false;
        const studioPing = vi.fn();
        const { screen } = await renderSection(HubAttentionSection, {
            secondaryHome: { url: studioUrl, request: async path => {
                if (path === '/v1/auth/ping') {
                    studioPing();
                    if (!studioOnline) throw new TypeError('Studio is offline');
                    return Response.json({});
                }
                if (path === '/v1/machines') return Response.json([]);
                if (path === '/v2/sessions') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
                return null;
            } },
        });
        try {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            startConcurrentSessionCacheSync();
            const row = `settings-overview-attention.home:${studio.id}.action`;
            await vi.waitFor(() => {
                expect(storage.getState().concurrentSessionListCacheByServerId?.[studio.id]?.listObservation?.phase)
                    .toBe('offline');
                expect(screen.findByTestId(row)).not.toBeNull();
            });
            expect(screen.getTextContent()).toContain('Studio');
            expect(studioSocket).toHaveBeenCalledTimes(0);
            const pingsBeforeRetry = studioPing.mock.calls.length;
            expect(pingsBeforeRetry).toBeGreaterThan(0);
            studioOnline = true;
            await act(async () => {
                screen.pressByTestId(row);
                await vi.advanceTimersByTimeAsync(0);
            });
            expect(studioPing.mock.calls.length - pingsBeforeRetry).toBe(1);
            await vi.waitFor(() => expect(studioSocket).toHaveBeenCalledTimes(1));
            await vi.waitFor(() => expect(screen.findByTestId(row)).toBeNull());
        } finally {
            stopConcurrentSessionCacheSync();
            vi.useRealTimers();
            socketBoundary.dispose();
            await screen.unmount();
        }
    });

    it('says the Home in use is not answering only when it does not, not when its list of computers failed', async () => {
        state.loginState = 'logged_in';
        state.profile = { connectedServicesV2: [], connectedAccountsV4: [] };
        const { screen } = await renderSection();
        const homeId = resolveServerProfileScopeIdForIdentifier(state.serverId);
        const settle = (endpointStatus: 'online' | 'offline') => act(async () => storage.setState({ endpointStatus, endpointReason: null,
            machines: {}, machineRecordsByServerId: {}, machineListByServerId: { [homeId]: null }, machineListStatusByServerId: { [homeId]: 'error' } }));
        const saysHome = () => screen.findAll((node) => String(node.props?.testID).startsWith('settings-overview-attention.home:')).length > 0;
        await settle('offline');
        expect(saysHome()).toBe(true);
        await settle('online');
        expect(saysHome()).toBe(false);
    });
});

// The drawn list alone: no Home, Account or Machine fixture.
it('puts a computer and sign-in ahead of the question and counts the other items separately', async () => {
    const { HubHomeAttentionView } = await import('./HubAttentionSection');
    const { createHomeAttentionFixture } = await import('@/components/dev/home/homeAttentionFixtures');
    const { machine, attention } = createHomeAttentionFixture('computerAndQuestion', Date.now());
    const { attention: withOthers } = createHomeAttentionFixture('question', Date.now());
    const screen = await renderScreen(<HubHomeAttentionView
        attention={{ ...attention, otherCount: withOthers.otherCount }} machine={machine}
        setup={{ blocking: [{ key: 'sign-in', title: 'Sign in', mark: null, actionLabel: 'Sign in', onAction: vi.fn() }], waiting: [] }}
        review={vi.fn()} openMachine={vi.fn()} />);
    const ids = ['settings-overview-attention.machines', 'settings-overview-attention.sign-in', 'hub.question', 'settings-overview-attention.inbox'];
    const rows = screen.tree.root.findAll(node => ids.includes(node.props.testID));
    expect([...new Set(rows.map(node => node.props.testID))]).toEqual(ids);
    expect(screen.findByProps({ testID: 'settings-overview-attention.inbox' }).props.title).toBe('inbox.work.question.more(count=3)');
});

describe('HubAttentionList folded', () => {
    it('folded, keeps one need as its own row and folds several into one counted row that opens them', async () => {
        const item = (key: string, title: string) => ({ key, mark: null, title, actionLabel: 'Fix', onAction: vi.fn() });
        const single = await renderScreen(<HubAttentionList folded items={[item('updates', '2 updates available')]} />);
        expect(single.findByTestId('settings-overview-attention.updates.action')).not.toBeNull();
        expect(single.findByTestId('settings-overview-attention.folded')).toBeNull();
        const screen = await renderScreen(<HubAttentionList folded items={[item('updates', '2 updates available'), item('home:studio', 'Studio is not answering')]} />);
        const folded = screen.findByTestId('settings-overview-attention.folded');
        expect(folded).not.toBeNull();
        expect(screen.getTextContent()).toContain('2');
        expect(screen.findByTestId('settings-overview-attention.updates.action')).toBeNull();
        const header = () => screen.findAllByTestId('settings-overview-attention.folded.header').find((node) => typeof node.type === 'string' && typeof node.props.onPress === 'function')!;
        await act(async () => { header().props.onPress(); });
        await flushHookEffects({ cycles: 2 });
        expect(screen.findByTestId('settings-overview-attention.updates.action')).not.toBeNull();
        expect(screen.findByTestId('settings-overview-attention.home:studio.action')).not.toBeNull();
    });
});
