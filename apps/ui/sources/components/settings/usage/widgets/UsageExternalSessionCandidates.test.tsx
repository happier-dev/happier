import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { storage } from '@/sync/domains/state/storageStore';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { setActiveServer } from '@/sync/domains/server/serverRuntime';
import { clearDaemonMergedProjectionCacheForTests } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { createDeferred, createMachineFixture, flushHookEffects, PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE, standardCleanup } from '@/dev/testkit';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createHomeGovernanceHarness, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { expectHomePageReadCosts } from '@/dev/testkit/harness/expectHomePageReadCosts';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';
import { OutsideBrowsePage, UsageExternalSessionCandidates, UsageOutsideSessions } from './UsageExternalSessionCandidates';
import { UsageSourcesMachines, UsageSourcesWidget } from './UsageSourcesWidget';
import { UsageShowAllRows } from './usageBodyKit';
import { clearMachineRequestReachabilityForTest, recordMachineRequestFailed } from '@/sync/domains/machines/reachability/machineReachability';
import { renderMountedCurrentUiContext as renderScreen } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { executeCurrentUiContextAction } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

const rpc = vi.hoisted(() => vi.fn());
const homes = createHomeGovernanceHarness();
let serverId: string;
let restoreExecutorModuleLoader: (() => void) | undefined;
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// The transport is the boundary; projection admission, candidates and Account lifetimes remain real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const projection = PluginProjectionV2Schema.parse({ ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE,
    installedPackagesById: { ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE.installedPackagesById,
        'acme.review': { id: 'acme.review', displayName: 'Archive', enabled: true, source: { kind: 'bundled', locator: 'acme.review' } } },
    agentsById: { 'acme.archive': { id: 'acme.archive', identity: { pluginId: 'acme.review', localId: 'archive' }, title: 'Archive Agent',
        externalSessions: { agent: { pluginId: 'acme.review', localId: 'archive' }, generation: PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE.generation,
            operations: { listCandidates: true, resolveLinkIdentity: true, pageTranscript: true, readAfterTranscript: true },
            sources: [{ sourceKind: 'archive', schema: { fields: [{ name: 'kind', kind: 'literal', value: 'archive' }] },
                key: { segments: [{ kind: 'literal', value: 'archive' }] }, instances: [{ kind: 'default', constants: {} }] }] } } },
});

beforeEach(async () => {
    await homes.reset();
    serverId = resolveServerProfileScopeIdForIdentifier(await homes.addHome({ serverUrl: 'https://usage-outside.test',
        serverIdentityId: 'srv_usage_outside', name: 'Usage Home', accountId: 'usage-account', currentAccount: true }));
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async url => {
        const token = homes.findByServerUrl(url)?.token;
        return token ? { token } : null;
    });
    await setActiveServer({ serverId });
    const machine = createMachineFixture({ id: 'machine-1', activeAt: Date.now() });
    publishMachineActivityForTest([machine]);
    const scope = { serverId, accountId: 'usage-account' };
    storage.setState(state => ({ isDataReady: true, settingsVersion: 1, profile: { ...state.profile, id: scope.accountId },
        profileScope: scope, settingsScope: scope, machines: { [machine.id]: machine },
        machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' }, settings: settingsDefaults }));
    publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://usage-outside.test', generation: 0 });
    homes.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [] } });
    setRuntimeFetch((url, init) => homes.request(url, init));
    clearDaemonMergedProjectionCacheForTests();
    rpc.mockReset();
    rpc.mockImplementation(async call => {
        if (call.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1, projection };
        if (call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST) return { ok: true, candidates: [
            { remoteSessionId: 'outside', title: 'Native work', updatedAtMs: 100 },
            { remoteSessionId: 'already-linked', linkedSessionId: 'happy-session', updatedAtMs: 99 },
        ], nextCursor: null };
        throw new Error(`Unexpected outside transport ${call.method}`);
    });
});
afterEach(async () => { standardCleanup(); restoreExecutorModuleLoader?.(); restoreExecutorModuleLoader = undefined;
    clearMachineRequestReachabilityForTest();
    resetRuntimeFetch(); publishAppliedActiveServerRuntimeAvailability(false); vi.restoreAllMocks(); await homes.reset(); });

describe('Usage shared outside-session candidates', () => {
    it('releases Work source wakes while hidden and resumes discovery when presented', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        const answer = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.USAGE_SOURCES_DISCOVER || call.method === RPC_METHODS.USAGE_SOURCES_GET
            ? { sources: [] } : answer?.(call));
        const query = normalizeUsageQuery({});
        const page = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active={presented}>
            <UsageOutsideSessions serverId={serverId} query={query} testID="work.outside" />
        </PluginSurfaceFocusEligibilityProvider>;
        const count = (method: string) => rpc.mock.calls.filter(([call]) => call.method === method).length;
        const wake = async () => {
            await act(async () => { publishHomeAccountChange(serverId, [], { usageSourcesMachineIds: ['machine-1'] }); });
            await flushHookEffects({ cycles: 20 });
        };
        const screen = await renderScreen(page(true));
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(count(RPC_METHODS.USAGE_SOURCES_DISCOVER)).toBe(1); });
        await wake();
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(count(RPC_METHODS.USAGE_SOURCES_GET)).toBe(1); });
        await screen.update(page(false));
        await wake();
        expect.soft(count(RPC_METHODS.USAGE_SOURCES_GET)).toBe(1);
        await screen.update(page(true));
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(count(RPC_METHODS.USAGE_SOURCES_DISCOVER)).toBe(2); });
    });
    it('holds Browse\'s row while a candidate\'s Agent projection is still reading, so the button never pushes the sources down (R142)', async () => {
        const described = createDeferred<unknown>();
        const answer = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
            ? described.promise : answer?.(call));
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'disabled' as const, status: 'found' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const screen = await renderScreen(<OutsideBrowsePage testID="page">
            <UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" />
        </OutsideBrowsePage>);
        // The button holds its row from the first paint, disabled until a Source can use it: never a blank band (VISUAL-344 N6).
        expect(screen.findByTestId('page.browseRow')).toBeTruthy();
        const browse = () => screen.findAllByType(RoundButton).find(node => node.props.testID === 'page.browse');
        expect(browse()?.props.disabled).toBe(true);
        await act(async () => { described.resolve({ protocolVersion: 1, projection }); });
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(browse()?.props.disabled).toBe(false); });
    });
    it('keeps an agent Browse subject to the candidate Action surface restriction', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { 'sessions.external.candidates.list': { disabledSurfaces: ['agent'] } },
        }) } }));
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'disabled' as const, status: 'found' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" />);
        const read = await executeCurrentUiContextAction({ actionId: 'ui.current_context.read', input: {}, context: { surface: 'agent' } });
        if (!read.ok) throw new Error(read.errorCode);
        const parsed = (await import('@happier-dev/protocol/plugins/ui/currentUiContext')).CurrentUiContextSnapshotV1Schema.parse(read.result);
        const command = parsed.commands.find(row => row.title === 'externalSessions.browseTitle');
        expect(command).toBeDefined();
        await act(async () => { await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
            input: { commandId: command!.id }, context: { surface: 'agent' } }); });
        await flushHookEffects({ cycles: 20 });
        expect(rpc.mock.calls.some(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toBe(false);
    });
    it('lets an agent browse the same mounted outside sessions and continue the chosen candidate', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        const setLinkApproval = (waiveForAgent: boolean) => storage.setState(state => ({ settings: {
            ...state.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, approvalWaivedSurfaces: { 'sessions.external.link.ensure': waiveForAgent ? ['ui', 'agent'] : ['ui'] },
            }),
        } }));
        setLinkApproval(false);
        const originalRpc = rpc.getMockImplementation();
        let candidateReads = 0;
        let refuseLink = true;
        rpc.mockImplementation(async call => {
            if (call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE)
                return refuseLink ? { ok: false, errorCode: 'agent_unavailable', error: 'Agent unavailable' }
                    : { ok: true, sessionId: 'continued', created: true };
            if (call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST) {
                candidateReads++;
                if (candidateReads === 2) return { ok: false, errorCode: 'agent_unavailable', error: 'Agent unavailable' };
                if (candidateReads === 1) return { ok: true, candidates: [
                    { remoteSessionId: 'outside', title: 'Native work', updatedAtMs: 100 },
                ], nextCursor: 'outside-next' };
            }
            return originalRpc?.(call);
        });
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'disabled' as const, status: 'found' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const screen = await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" />);
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.browse')).toBeTruthy(); });
        const invoke = async (title: string, expected: object = { ok: true }) => {
            const read = await executeCurrentUiContextAction({ actionId: 'ui.current_context.read', input: {}, context: { surface: 'agent' } });
            if (!read.ok) throw new Error(read.errorCode);
            const parsed = (await import('@happier-dev/protocol/plugins/ui/currentUiContext')).CurrentUiContextSnapshotV1Schema.parse(read.result);
            const command = parsed.commands.find(row => row.title === title);
            expect(command, `mounted command for ${title}`).toBeDefined();
            await act(async () => { expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
                input: { commandId: command!.id }, context: { surface: 'agent' } })).toMatchObject(expected); });
            return command!.id;
        };
        await invoke('externalSessions.browseTitle');
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.continue.outside')).toBeTruthy(); });
        await invoke('externalSessions.settingsTitle: common.next', { ok: false, errorCode: 'agent_unavailable' });
        expect(screen.findByTestId('outside.continue.outside')).toBeTruthy();
        await invoke('usage.board.sources.continueInHappier: Native work', { ok: true, result: {
            kind: 'approval_request_created', artifactId: expect.any(String), actionId: 'sessions.external.link.ensure',
        } });
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE)).toHaveLength(0);
        setLinkApproval(true);
        await invoke('usage.board.sources.continueInHappier: Native work', { ok: false, errorCode: 'agent_unavailable' });
        refuseLink = false;
        const previousContinue = await invoke('usage.board.sources.continueInHappier: Native work');
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE)).toHaveLength(2);
        await screen.update(<UsageExternalSessionCandidates source={{ ...source, sourceId: 'next-source' }} lifetime={lifetime} online testID="outside" />);
        expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
            input: { commandId: previousContinue }, context: { surface: 'agent' } })).toMatchObject({ ok: false });
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.browse')).toBeTruthy(); });
        await invoke('externalSessions.browseTitle');
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.continue.outside')).toBeTruthy(); });
        await screen.pressByTestIdAsync('outside.continue.outside');
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE)).toHaveLength(3);
    });
    it('refuses a human Continue while the canonical link Action is disabled', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { 'sessions.external.link.ensure': { enabled: false } },
        }) } }));
        const originalRpc = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE
            ? { ok: true, sessionId: 'continued', created: true } : originalRpc?.(call));
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'disabled' as const, status: 'found' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const screen = await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" />);
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.browse')).toBeTruthy(); });
        await screen.pressByTestIdAsync('outside.browse');
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.continue.outside')).toBeTruthy(); });
        await screen.pressByTestIdAsync('outside.continue.outside');
        await flushHookEffects({ cycles: 20 });
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_LINK_ENSURE)).toHaveLength(0);
        expect(homes.requestsFor('/v2/account/settings').filter(request => request.input !== null)).toEqual([]);
    });
    // A person with one computer chosen pays for that computer: the others coming and going redraw nothing.
    it.each(['Sources', 'Work'] as const)('follows only the chosen computer in %s, however many others come and go', async card => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        const answer = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.USAGE_SOURCES_DISCOVER || call.method === RPC_METHODS.USAGE_SOURCES_GET
            ? { sources: [] } : answer?.(call));
        const machines = ['machine-1', ...Array.from({ length: 20 }, (_, index) => `other-${index}`)]
            .map(id => createMachineFixture({ id, activeAt: Date.now() }));
        publishMachineActivityForTest(machines);
        await act(async () => { storage.setState({ machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
            machineListByServerId: { [serverId]: machines } }); });
        let commits = 0;
        const query = normalizeUsageQuery({ machines: ['machine-1'] });
        const screen = await renderScreen(<React.Profiler id="card" onRender={() => { commits += 1; }}>
            {card === 'Work' ? <UsageOutsideSessions serverId={serverId} query={query} testID="card" />
                : <UsageSourcesWidget serverId={serverId} input={{ machines: ['machine-1'] }} testID="card" />}
        </React.Profiler>);
        await flushHookEffects({ cycles: 20 });
        expect(screen.findByTestId('card')).toBeTruthy();
        const goOffline = async (machine: typeof machines[number]) => {
            commits = 0;
            await act(async () => { publishMachineActivityForTest([machine], { active: false, activeAt: machine.activeAt });
                recordMachineRequestFailed({ serverId, accountId: 'usage-account', machineId: machine.id }); });
            await flushHookEffects({ cycles: 5 });
            return commits;
        };
        const others: number[] = [];
        for (const machine of machines.slice(1)) others.push(await goOffline(machine));
        expect(others).toEqual(Array(20).fill(0));
        expect(await goOffline(machines[0]!)).toBeGreaterThan(0);
    });
    it('withdraws Work source discovery after a machine request failure', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        recordMachineRequestFailed({ serverId, accountId: 'usage-account', machineId: 'machine-1' });
        await renderScreen(<UsageOutsideSessions serverId={serverId} query={normalizeUsageQuery({})} testID="work.outside" />);
        await flushHookEffects({ cycles: 20 });
        expect(rpc.mock.calls.some(([call]) => call.method === RPC_METHODS.USAGE_SOURCES_DISCOVER)).toBe(false);
    });
    it('refuses browsing when the canonical candidate-list Action is disabled without reading vendor records', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        storage.setState(state => ({ settings: { ...state.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { 'sessions.external.candidates.list': { enabled: false } },
        }) } }));
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'disabled' as const, status: 'found' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const screen = await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" />);
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.browse')).toBeTruthy(); });
        await screen.pressByTestIdAsync('outside.browse');
        await flushHookEffects({ cycles: 20 });
        expect(Boolean(screen.findByTestId('outside.continue.outside'))).toBe(false);
        expect(rpc.mock.calls.some(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toBe(false);
    });
    it('keeps every discovered Work source metadata-only until one explicit browse for the whole page, within the pinned Machine scope', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        const kv = createAccountKvHttpFixture();
        homes.answer(serverId, 'POST /v1/kv/bulk', { select: async (_input, request) => {
            const response = await kv.handleFetch(request.url, request.init);
            if (!response) throw new Error('Expected Account KV route');
            return { status: response.status, body: await response.json() };
        } });
        const source = { serverId, machineId: 'machine-1', agent: { pluginId: 'acme.review', localId: 'archive' },
            accountingSources: ['codex-native-accounting'], captureKind: 'from_logs',
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'disabled' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const metadataBoundary = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.USAGE_SOURCES_DISCOVER
            ? { sources: [{ ...source, sourceId: 'found', status: 'found' }, { ...source, sourceId: 'stopped', status: 'stopped' }] }
            : metadataBoundary?.(call));
        const excluded = createMachineFixture({ id: 'machine-excluded', activeAt: Date.now() });
        storage.setState(state => ({ machines: { ...state.machines, [excluded.id]: excluded },
            machineListByServerId: { [serverId]: [...(state.machineListByServerId[serverId] ?? []), excluded] } }));
        const query = normalizeUsageQuery({ machines: ['machine-1'], agents: ['acme.archive'], sources: ['codex-native-accounting'] });
        const screen = await renderScreen(<UsageOutsideSessions serverId={serverId} query={query} testID="work.outside" />);
        const found = 'work.outside.machine-1.found';
        const stopped = 'work.outside.machine-1.stopped';
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(rpc.mock.calls.map(([call]) => ({ method: call.method, machineId: call.machineId })))
                .toContainEqual({ method: RPC_METHODS.USAGE_SOURCES_DISCOVER, machineId: 'machine-1' });
            expect(screen.findByTestId('work.outside.browse')).toBeTruthy();
        });
        // One affordance for the page, never one identical button per Source.
        expect(screen.findByTestId(`${found}.browse`)).toBeNull();
        expect(screen.findByTestId(`${stopped}.browse`)).toBeNull();
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toHaveLength(0);
        expect(rpc.mock.calls.every(([call]) => call.machineId !== excluded.id)).toBe(true);
        await screen.pressByTestIdAsync('work.outside.browse');
        await waitForHomeGovernance(async () => { await flushHookEffects();
            expect(screen.findByTestId(`${found}.continue.outside`)).toBeTruthy();
            expect(screen.findByTestId(`${stopped}.continue.outside`)).toBeTruthy(); });
        expect(screen.findByTestId('work.outside.browse')).toBeNull();
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toHaveLength(2);
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)
            .map(([call]) => call.accountId)).toEqual(['usage-account', 'usage-account']);
        await screen.update(<UsageOutsideSessions serverId={serverId}
            query={normalizeUsageQuery({ ...query, sources: ['runtime'] })} testID="work.outside" />);
        expect(screen.findByTestId(`${found}.continue.outside`)).toBeNull();
        expect(screen.findByTestId(`${found}.browse`)).toBeNull();
        await screen.update(<UsageOutsideSessions serverId={serverId}
            query={normalizeUsageQuery({ ...query, sources: ['native'] })} testID="work.outside" />);
        expect(screen.findByTestId(`${found}.browse`)).toBeNull();
        await act(async () => {
            publishAppliedActiveServerRuntimeAvailability(false);
            storage.setState(state => ({ profile: { ...state.profile, id: 'next-account' },
                profileScope: { serverId, accountId: 'next-account' }, settingsScope: { serverId, accountId: 'next-account' } }));
            publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://usage-outside.test', generation: 1 });
        });
        await flushHookEffects();
        expect(screen.findByTestId(`${found}.continue.outside`) === null).toBe(true);
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toHaveLength(2);
        expect(rpc.mock.calls.every(([call]) => call.method !== RPC_METHODS.USAGE_SOURCES_CONSENT_SET)).toBe(true);
    });
    it('browses and offers Continue for a newly found Source without enabling capture', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' },
            isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'found', agent: { pluginId: 'acme.review', localId: 'archive' },
            captureKind: 'from_logs', externalSessionSource: { kind: 'archive' }, root: { kind: 'default', path: '/root' },
            consent: 'disabled', status: 'found', coverage: 'unknown', pendingCount: 0, asOfMs: null };
        const transport = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.USAGE_SOURCES_DISCOVER
            ? { sources: [source] } : transport?.(call));
        const now = Date.now();
        storage.getState().applySessions(Array.from({ length: 1_000 }, (_, index) => createSessionFixture({
            id: `budget-session-${index}`, serverId, createdAt: now - 1_000, updatedAt: now,
        })));
        const machines = [
            { id: 'machine-1', name: 'Machine', online: true },
            ...Array.from({ length: 599 }, (_, index) => ({ id: `budget-machine-${index}`, name: 'Other Machine', online: true })),
        ];
        const visit = <UsageSourcesMachines serverId={serverId} lifetime={lifetime} testID="sources"
            input={{ agents: [], machines: ['machine-1'], sources: [] }} machines={machines} />;
        const row = 'sources.machine.machine-1.source.found';
        const projectionRead = RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE;
        const candidateRead = RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST;
        const screen = await expectHomePageReadCosts({
            home: { get requests() {
                return rpc.mock.calls.flatMap(([call]) => call.method === projectionRead || call.method === candidateRead
                    ? [{ path: call.method }] : []);
            } },
            mount: () => renderScreen(visit),
            leave: <></>,
            returnTo: visit,
            settled: mounted => {
                expect(mounted.findByTestId(`${row}.add`)).toBeTruthy();
                expect(mounted.findByTestId('sources.browse.browse')).toBeTruthy();
            },
            cold: { [projectionRead]: 1, [candidateRead]: 0 },
            returning: { [projectionRead]: 0, [candidateRead]: 0 },
            // Presence and Source discovery own their own timers. Only the two added-demand paths are counted here.
            checkIdleTimers: false,
        });
        await screen.pressByTestIdAsync('sources.browse.browse');
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId(`${row}.outside.continue.outside`)).toBeTruthy(); });
        expect(screen.findByTestId(`${row}.outside.continue.already-linked`)).toBeNull();
        expect(screen.findByTestId(`${row}.add`)).toBeTruthy();
        expect(rpc.mock.calls.filter(([call]) => call.method === candidateRead)).toHaveLength(1);
        expect(rpc.mock.calls.every(([call]) => call.method !== RPC_METHODS.USAGE_SOURCES_CONSENT_SET)).toBe(true);
    });
    it.each(['sources', 'work'] as const)('shows a failed first Browse with Retry in %s and accepts an empty reply', async view => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const source = { serverId, machineId: 'machine-1', sourceId: 'found', agent: { pluginId: 'acme.review', localId: 'archive' },
            captureKind: 'from_logs', externalSessionSource: { kind: 'archive' }, root: { kind: 'default', path: '/root' },
            consent: 'disabled', status: 'found', coverage: 'unknown', pendingCount: 0, asOfMs: null };
        let answer: 'failure' | 'empty' | 'history' = 'empty';
        const transport = rpc.getMockImplementation();
        rpc.mockImplementation(async call => {
            if (call.method === RPC_METHODS.USAGE_SOURCES_DISCOVER) return { sources: [source] };
            if (call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST) {
                if (answer === 'failure') return { ok: false, errorCode: 'agent_unavailable', error: 'external_session_agent_unavailable' };
                if (answer === 'empty') return { ok: true, candidates: [], nextCursor: null };
            }
            return transport?.(call);
        });
        const page = view === 'sources' ? <UsageSourcesMachines serverId={serverId} lifetime={lifetime} testID="sources"
            input={{ agents: [], machines: ['machine-1'], sources: [] }} machines={[{ id: 'machine-1', name: 'Machine', online: true }]} />
            : <UsageOutsideSessions serverId={serverId} query={normalizeUsageQuery({})} testID="work" />;
        const browse = view === 'sources' ? 'sources.browse.browse' : 'work.browse';
        const outside = view === 'sources' ? 'sources.machine.machine-1.source.found.outside' : 'work.machine-1.found';
        const open = async () => {
            const screen = await renderScreen(page);
            await waitForHomeGovernance(() => expect(screen.findByTestId(browse)).toBeTruthy());
            await screen.pressByTestIdAsync(browse);
            await waitForHomeGovernance(() => expect(screen.findByTestId(browse)).toBeNull());
            return screen;
        };
        const empty = await open();
        await flushHookEffects();
        expect(empty.findByTestId(`${outside}.error`)).toBeNull();
        expect(empty.findByTestId(`${outside}.continue.outside`)).toBeNull();
        await empty.unmount();
        answer = 'failure';
        const failed = await open();
        await waitForHomeGovernance(() => expect(failed.findByTestId(`${outside}.error`)).toBeTruthy());
        answer = 'history';
        await failed.pressByTestIdAsync(`${outside}.retry`);
        await waitForHomeGovernance(() => expect(failed.findByTestId(`${outside}.continue.outside`)).toBeTruthy());
        expect(failed.findByTestId(`${outside}.error`)).toBeNull();
    });

    it('continues past linked-only results and removes Next on exhaustion', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            captureKind: 'from_logs' as const, externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'disabled' as const, status: 'found' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const transport = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST
            ? call.payload.cursor === 'older'
                ? { ok: true, candidates: [{ remoteSessionId: 'older', title: 'Older work', updatedAtMs: 99 }], nextCursor: null }
                : { ok: true, candidates: [{ remoteSessionId: 'linked', linkedSessionId: 'in-happier', updatedAtMs: 100 }], nextCursor: 'older' }
            : transport?.(call));
        const screen = await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('outside.browse')).toBeTruthy());
        await screen.pressByTestIdAsync('outside.browse');
        const next = () => screen.findAllByType(RoundButton).find(button => button.props.title === t('common.next'));
        await waitForHomeGovernance(() => expect(next()).toBeTruthy());
        expect(screen.findByTestId('outside.continue.linked')).toBeNull();
        await act(async () => { next()!.props.onPress(); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('outside.continue.older')).toBeTruthy());
        expect(screen.findByTestId('outside.continue.linked')).toBeNull();
        expect(next()).toBeUndefined();
    });

    it('browses both stopped roots in the fold without rereading them on Show all', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const source = { serverId, machineId: 'machine-1', agent: { pluginId: 'acme.review', localId: 'archive' },
            captureKind: 'from_logs', externalSessionSource: { kind: 'archive' }, root: { kind: 'default', path: '/root' },
            consent: 'disabled', coverage: 'unknown', pendingCount: 0, asOfMs: null };
        const transport = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.USAGE_SOURCES_DISCOVER
            ? { sources: [{ ...source, sourceId: 'found', status: 'found' }, ...['stopped-a', 'stopped-b'].map(sourceId =>
                ({ ...source, sourceId, status: 'stopped', root: { kind: 'configured', path: `/root/${sourceId}` } }))] }
            : transport?.(call));
        const screen = await renderScreen(<UsageSourcesMachines serverId={serverId} lifetime={lifetime} testID="sources"
            input={{ agents: [], machines: ['machine-1'], sources: [] }} machines={[{ id: 'machine-1', name: 'Machine', online: true }]} />);
        const machine = 'sources.machine.machine-1';
        const visible = (id: string) => screen.findByTestId(`${machine}.source.${id}.outside.continue.outside`);
        const reads = () => rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST);
        await waitForHomeGovernance(() => expect(screen.findByTestId('sources.browse.browse')).toBeTruthy());
        expect(screen.findByTestId(`${machine}.source.stopped-a`)).toBeNull();
        expect(reads()).toHaveLength(0);
        await screen.pressByTestIdAsync('sources.browse.browse');
        await waitForHomeGovernance(() => {
            expect(visible('found')).toBeTruthy();
            expect(visible('stopped-a')).toBeTruthy();
            expect(visible('stopped-b')).toBeTruthy();
        });
        expect(reads()).toHaveLength(3);
        const fold = screen.findAllByType(UsageShowAllRows).find(node => node.props.testID.startsWith(`${machine}.agent.`));
        expect(fold).toBeDefined();
        await screen.pressByTestIdAsync(`${fold!.props.testID}.toggle`);
        expect(screen.findByTestId(`${machine}.source.stopped-a`)).toBeTruthy();
        expect(visible('stopped-a')).toBeTruthy();
        expect(reads()).toHaveLength(3);
    });

    it('keeps both Machine sources browsable when Home cannot read dismissals', async () => {
        restoreExecutorModuleLoader = await installRealActionExecutorModuleLoader();
        homes.answer(serverId, 'POST /v1/kv/bulk', { status: 500, body: { error: 'internal_error' } });
        const source = { serverId, machineId: 'machine-1', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default', path: '/root' },
            consent: 'disabled', coverage: 'unknown', pendingCount: 0, asOfMs: null };
        const boundary = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.USAGE_SOURCES_DISCOVER
            ? { sources: [{ ...source, sourceId: 'found', status: 'found' }, { ...source, sourceId: 'stopped', status: 'stopped' }] }
            : boundary?.(call));
        const screen = await renderScreen(<UsageOutsideSessions serverId={serverId}
            query={normalizeUsageQuery({})} testID="work.outside" />);
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(homes.requestsFor('/v1/kv/bulk').length).toBeGreaterThan(0);
            expect(screen.findByTestId('work.outside.browse')).toBeTruthy();
        });
        await screen.pressByTestIdAsync('work.outside.browse');
        await waitForHomeGovernance(async () => {
            await flushHookEffects();
            expect(screen.findByTestId('work.outside.machine-1.found.continue.outside')).toBeTruthy();
            expect(screen.findByTestId('work.outside.machine-1.stopped.continue.outside')).toBeTruthy();
            expect(screen.findByTestId('work.outside.machine-1.dismissalReadWarning')).toBeTruthy();
        });
    });

    it('withdraws explicit browsing immediately when the root changes, requiring a new request for the new root', async () => {
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'disabled' as const, status: 'found' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const screen = await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" />);
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.browse')).toBeTruthy(); });
        await screen.pressByTestIdAsync('outside.browse');
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.continue.outside')).toBeTruthy(); });
        const changed = { ...source, root: { kind: 'override' as const, path: '/other-root' } };
        await act(async () => screen.update(<UsageExternalSessionCandidates source={changed} lifetime={lifetime} online testID="outside" />));
        expect(screen.findByTestId('outside.continue.outside') === null).toBe(true);
        expect(screen.findByTestId('outside.browse')).toBeTruthy();
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toHaveLength(1);
        await screen.pressByTestIdAsync('outside.browse');
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.continue.outside')).toBeTruthy(); });
    });
    it('admits consented history reads but revocation aborts pending history and rejects its late rows until fresh explicit browsing', async () => {
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'enabled' as const, status: 'ready' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const entered = createDeferred<{ signal: AbortSignal }>();
        const response = createDeferred<{ ok: true; candidates: { remoteSessionId: string; updatedAtMs: number }[]; nextCursor: null }>();
        const metadataBoundary = rpc.getMockImplementation();
        rpc.mockImplementation(async call => {
            if (call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST) {
                entered.resolve(call);
                return response.promise;
            }
            return metadataBoundary?.(call);
        });
        const screen = await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" />);
        const request = await entered.promise;
        const stopped = { ...source, consent: 'disabled' as const, status: 'stopped' as const };
        await act(async () => screen.update(<UsageExternalSessionCandidates source={stopped} lifetime={lifetime} online testID="outside" />));
        expect(request.signal.aborted).toBe(true);
        await act(async () => response.resolve({ ok: true, candidates: [{ remoteSessionId: 'outside', updatedAtMs: 100 }], nextCursor: null }));
        await flushHookEffects();
        expect(screen.findByTestId('outside.continue.outside') === null).toBe(true);
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toHaveLength(1);
        await screen.pressByTestIdAsync('outside.browse');
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.continue.outside')).toBeTruthy(); });
        expect(rpc.mock.calls.every(([call]) => !String(call.method).includes('consent'))).toBe(true);
    });
    it('folds a consented Source\'s outside sessions behind their count, and names each by its title or by first activity date and folder, never by id', async () => {
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'enabled' as const, status: 'ready' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const untitled = '3d66ec14-078d-45b7-8c4c-51195c04b8c8';
        const transport = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST
            ? { ok: true, candidates: [{ remoteSessionId: 'outside', title: 'Native work', updatedAtMs: 100, messageCount: 12, cwd: '/root/fixture-project' },
                { remoteSessionId: untitled, cwd: '/root/fixture-project', createdAtMs: Date.UTC(2026, 9, 14, 12), updatedAtMs: Date.UTC(2026, 9, 15, 12) }], nextCursor: null } : transport?.(call));
        const screen = await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" />);
        // A short list reads whole, with no fold (81 R8).
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.continue.outside')).toBeTruthy(); });
        expect(screen.findByTestId('outside.more.toggle')).toBeNull();
        expect(screen.findByTestId(`outside.continue.${untitled}`)).toBeTruthy();
        const texts = screen.findByTestId('outside')!.findAll(node => typeof node.props.children === 'string').map(node => node.props.children as string);
        // The year shows only when it is not this one (82B #12).
        const day = new Date().getFullYear() === 2026 ? /^Oct 14\b(?!, 2026).*fixture-project/ : /Oct 14, 2026.*fixture-project/;
        expect(texts).toEqual(expect.arrayContaining(['Native work', expect.stringMatching(day)]));
        expect(texts.findIndex(text => day.test(text))).toBeLessThan(texts.indexOf('Native work'));
        const { HappierListItem } = await import('@happier-dev/plugin-ui/presentation');
        const rows = screen.findAllByType(HappierListItem).filter(row => row.props.testID?.startsWith('outside.row.'));
        expect(rows[0]?.props.subtitle).toContain('/root/fixture-project');
        expect(rows[1]?.props.subtitle).not.toContain('/root/fixture-project');
        expect(texts.some(text => text.includes(untitled))).toBe(false);
    });
    it('leads a long consented list with its first rows and keeps the rest one Show all away (81 R8)', async () => {
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'enabled' as const, status: 'ready' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const transport = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST
            ? { ok: true, candidates: Array.from({ length: 12 }, (_, index) => ({ remoteSessionId: `s${index}`, title: `Work ${index}`,
                updatedAtMs: 1000 - index })), nextCursor: null } : transport?.(call));
        const screen = await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" />);
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.continue.s0')).toBeTruthy(); });
        const shown = () => Array.from({ length: 12 }, (_, index) => screen.findByTestId(`outside.continue.s${index}`)).filter(Boolean).length;
        expect(shown()).toBeLessThan(12);
        await screen.pressByTestIdAsync('outside.more.toggle');
        expect(shown()).toBe(12);
    });
    it('draws a consented Source\'s outside sessions on Work as one counted row, never the list Sources draws (82 #6)', async () => {
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'enabled' as const, status: 'ready' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const transport = rpc.getMockImplementation();
        rpc.mockImplementation(async call => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST
            ? { ok: true, candidates: Array.from({ length: 12 }, (_, index) => ({ remoteSessionId: `s${index}`, title: `Work ${index}`,
                updatedAtMs: 1000 - index })), nextCursor: null } : transport?.(call));
        const screen = await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online summary testID="outside" />);
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.summary')).toBeTruthy(); });
        expect(screen.findByTestId('outside.continue.s0')).toBeNull();
        const texts = screen.findByTestId('outside.summary')!.findAll(node => typeof node.props.children === 'string')
            .map(node => node.props.children as string);
        expect(texts).toContain(t('usage.board.work.outsideCount', { count: 12 }));
    });
    it('retains page Browse intent for an offscreen Source without mounting its controls', async () => {
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => true,
            onRetire: () => ({ dispose() {} }) };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'disabled' as const, status: 'stopped' as const, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const page = (visible: boolean) => <OutsideBrowsePage testID="page">
            <UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" visible={visible} />
        </OutsideBrowsePage>;
        const screen = await renderScreen(page(false));
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('page.browse')).toBeTruthy(); });
        await screen.pressByTestIdAsync('page.browse');
        await waitForHomeGovernance(async () => { await flushHookEffects();
            expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toHaveLength(1); });
        await flushHookEffects();
        expect(screen.findByTestId('outside.continue.outside')).toBeNull();
        await screen.update(page(true));
        expect(screen.findByTestId('outside.continue.outside')).toBeTruthy();
        expect(screen.findByTestId('page.browse')).toBeNull();
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toHaveLength(1);
    });
    it.each(['found', 'stopped'] as const)('keeps %s discovery metadata-only until explicit browsing, with qualified Agent and Account fencing', async status => {
        let current = true;
        const retirements = new Set<() => void>();
        const lifetime: ServerAccountScopeLifetime = { scope: { serverId, accountId: 'usage-account' }, isCurrent: () => current,
            onRetire: listener => { retirements.add(listener); return { dispose: () => retirements.delete(listener) }; } };
        const source = { serverId, machineId: 'machine-1', sourceId: 'source', agent: { pluginId: 'acme.review', localId: 'archive' },
            externalSessionSource: { kind: 'archive' }, root: { kind: 'default' as const, path: '/root' },
            consent: 'disabled' as const, status, coverage: 'unknown' as const, pendingCount: 0, asOfMs: null };
        const screen = await renderScreen(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside"
            agentIds={['acme.archive']} />);
        await waitForHomeGovernance(async () => { await flushHookEffects();
            expect(rpc.mock.calls.some(([call]) => call.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)).toBe(true); });
        await flushHookEffects();
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)).toHaveLength(0);
        expect(screen.findByTestId('outside.continue.outside') === null).toBe(true);
        await screen.pressByTestIdAsync('outside.browse');
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.continue.outside')).toBeTruthy(); });
        expect(screen.findByTestId('outside.continue.already-linked')).toBeNull();
        expect(rpc.mock.calls.filter(([call]) => call.method === RPC_METHODS.DAEMON_EXTERNAL_SESSIONS_CANDIDATES_LIST)
            .map(([call]) => call)).toMatchObject([{ serverId, accountId: 'usage-account', machineId: 'machine-1',
                payload: { agentId: 'acme.archive', source: { kind: 'archive' } } }]);
        await act(async () => screen.update(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" agentIds={['archive']} />));
        expect(screen.findByTestId('outside.continue.outside') === null).toBe(true);
        await act(async () => screen.update(<UsageExternalSessionCandidates source={source} lifetime={lifetime} online testID="outside" agentIds={['acme.archive']} />));
        await screen.pressByTestIdAsync('outside.browse');
        await waitForHomeGovernance(async () => { await flushHookEffects(); expect(screen.findByTestId('outside.continue.outside')).toBeTruthy(); });
        await act(async () => { current = false; for (const listener of retirements) listener(); });
        expect(screen.findByTestId('outside.continue.outside') === null).toBe(true);
        expect(rpc.mock.calls.every(([call]) => !String(call.method).includes('consent'))).toBe(true);
    });
});
