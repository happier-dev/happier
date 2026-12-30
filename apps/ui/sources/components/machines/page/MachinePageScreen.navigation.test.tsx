// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createMachineFixture, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { MachineReadBatchRequestV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

const probe = vi.hoisted(() => ({ rpc: vi.fn(), serverId: 'srv_machine_navigation' }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => ({ id: 'navigation-machine', serverId: probe.serverId, tab: 'overview', page: 'computer' }),
}).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
        addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(probe.rpc));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { MachinePageScreen } = await import('./MachinePageScreen');
const { MachineSubPageScreen } = await import('./MachineSubPageScreen');
const { storage } = await import('@/sync/domains/state/storageStore');
const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { PresentedDetailNavigationProvider } = await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { Modal } = await import('@/modal');
const { router } = await import('expo-router');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { SETTINGS_ROUTES } = await import('@/components/settings/catalog/routes');
const { describeMachineLockedReason } = await import('@/utils/sessions/machineDisplayNames');

beforeEach(() => { installReactDomPortalBoundaryForTests(); });
afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    probe.rpc.mockReset();
    probe.serverId = 'srv_machine_navigation';
});

it.each([
    { name: 'overview', Screen: MachinePageScreen },
    { name: 'sub-page', Screen: MachineSubPageScreen },
])('settles a Machine $name link addressed to a forgotten Home', async ({ Screen }) => {
    await prepareSessionDraftPersistenceStorage();
    const machine = createMachineFixture({
        id: 'navigation-machine', active: false, storageMode: 'plain', isShared: false,
    });
    const row = createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine });
    const reads: string[] = [];
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://machine-navigation.example.test', serverIdentityId: 'srv_machine_navigation',
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/profile') return Response.json({ id: 'account-a' });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/machines') return Response.json([row]);
            if (path === '/v1/machines/read-batch') {
                reads.push(path);
                return createMachineReadBatchResponseFixture(JSON.parse(String(init?.body)), id => id === machine.id ? row : null);
            }
            return createEmptyAccountBootstrapHttpResponse(path, init) ?? Response.json({}, { status: 404 });
        },
    });
    onTestFinished(() => connection.dispose());
    await publishMachineInventoryForTest({ serverId: connection.serverId, accountId: 'account-a' }, [machine]);
    storage.setState({ isDataReady: true, isSessionDraftsReady: true });
    probe.serverId = 'srv_forgotten_machine_home';
    reads.length = 0;
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}>
        <PresentedDetailNavigationProvider><Screen /></PresentedDetailNavigationProvider>
    </AuthProvider>);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('machine-detail-not-found')).not.toBeNull());
        expect(reads).toEqual([]);
    } finally { await screen.unmount(); }
});

it('refreshes the open Machine from the overview and sub-page without fetching the rest of the fleet', async () => {
    await prepareSessionDraftPersistenceStorage();
    const machine = createMachineFixture({
        id: 'navigation-machine', active: false, storageMode: 'plain', isShared: false,
    });
    const sibling = createMachineFixture({
        id: 'other-machine', active: false, storageMode: 'plain', isShared: false,
    });
    const rows = new Map([machine, sibling].map(row => [row.id, createPlainMachineRowFixture({ id: row.id, accountId: 'account-a', machine: row })]));
    const reads: (string | readonly string[])[] = [];
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://machine-navigation.example.test', serverIdentityId: 'srv_machine_navigation',
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/profile') return Response.json({ id: 'account-a' });
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/machines') {
                reads.push('fleet');
                return Response.json([...rows.values()]);
            }
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                const input = MachineReadBatchRequestV1Schema.parse(JSON.parse(String(init.body)));
                reads.push(input.machineIds);
                return createMachineReadBatchResponseFixture(input, id => rows.get(id) ?? null);
            }
            return createEmptyAccountBootstrapHttpResponse(path, init) ?? Response.json({}, { status: 404 });
        },
    });
    onTestFinished(() => connection.dispose());
    const settings = storage.getState().settings;
    storage.setState({ isDataReady: true, isSessionDraftsReady: true, settings: { ...settings, voice: {
        ...settings.voice, privacy: { ...settings.voice.privacy, shareDeviceInventory: true },
    } } });
    await publishMachineInventoryForTest({ serverId: connection.serverId, accountId: 'account-a' }, [machine, sibling]);
    probe.rpc.mockImplementation(() => new Promise(() => {}));
    let metadataVersion = machine.metadataVersion;
    for (const Screen of [MachinePageScreen, MachineSubPageScreen]) {
        const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}>
            <PresentedDetailNavigationProvider><Screen /></PresentedDetailNavigationProvider>
        </AuthProvider>);
        try {
            const list = screen.findAllByType(ItemList).find(node => node.props.refreshControl);
            expect(list).toBeDefined();
            const retainedSibling = storage.getState().machines[sibling.id];
            expect(storage.getState().machines[machine.id]?.metadataVersion).toBe(metadataVersion);
            const updated = { ...machine, metadataVersion: ++metadataVersion };
            rows.set(machine.id, createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine: updated }));
            reads.length = 0;
            await act(async () => { await list!.props.refreshControl.props.onRefresh(); });
            expect(reads).toEqual([[machine.id]]);
            expect(storage.getState().machines[machine.id]?.metadataVersion).toBe(updated.metadataVersion);
            expect(storage.getState().machines[sibling.id]).toBe(retainedSibling);
        } finally {
            await screen.unmount();
        }
    }
});

/** Mounts the Machine page on its Overview for a stopped, plain Machine; machine RPCs never answer. */
async function mountMachinePage(overrides?: Parameters<typeof createMachineFixture>[0],
    beforeRender?: (serverId: string) => Promise<void>,
) {
    const serverId = 'srv_machine_navigation';
    await prepareSessionDraftPersistenceStorage();
    const machine = createHydratedPlainMachineFixture({ id: 'navigation-machine', accountId: 'account-a',
        machine: { active: false, activeAt: 0, isShared: false, ...overrides } });
    const row = createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine });
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://machine-navigation.example.test', serverIdentityId: serverId,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/machines') return Response.json([row]);
            if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
                const input = MachineReadBatchRequestV1Schema.parse(JSON.parse(String(init.body)));
                return createMachineReadBatchResponseFixture(input, id => id === machine.id ? row : null);
            }
            return createEmptyAccountBootstrapHttpResponse(path, init) ?? Response.json({}, { status: 404 });
        },
    });
    onTestFinished(() => connection.dispose());
    storage.setState({ isDataReady: true, isSessionDraftsReady: true });
    await publishMachineInventoryForTest({ serverId: connection.serverId, accountId: 'account-a' }, [machine]);
    await beforeRender?.(connection.serverId);
    probe.rpc.mockImplementation(() => new Promise(() => {}));
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}>
        <PresentedDetailNavigationProvider><MachinePageScreen /></PresentedDetailNavigationProvider>
    </AuthProvider>);
    onTestFinished(() => screen.unmount());
    return { screen, serverId: connection.serverId };
}

async function prepareWorkingFixture() {
    const at = Date.now();
    const activity = await import('@/activity/source/buildActivityOverviewFromSource');
    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
    const serverId = 'srv_machine_navigation';
    const metadata = createSessionFixture().metadata!;
    const sessions = Array.from({ length: 2_000 }, (_, index) => createSessionFixture({
        id: `working-${index}`, serverId, seq: 1, active: true, presence: 'online', thinking: true,
        thinkingAt: at, activeAt: at, updatedAt: at,
        metadata: { ...metadata, machineId: index % 400 === 0 ? 'navigation-machine' : `worker-${index % 400}` },
    }));
    const publish = (next: typeof sessions) => {
        storage.getState().applyServerScopedSessionListRows(
            serverId, next.map(session => buildSessionListRenderableFromSession(session)), { source: 'ordinary', mode: 'append' },
        );
    };
    const walk = activity.forEachActivitySummaryCandidate;
    let candidateVisits = 0;
    const projection = vi.spyOn(activity, 'forEachActivitySummaryCandidate').mockImplementation((params, visit) => walk(params, candidate => {
        candidateVisits++;
        visit(candidate);
    }));
    onTestFinished(() => { projection.mockRestore(); });
    return {
        at,
        seed: async () => { await act(async () => publish(sessions)); },
        settle: async (index: number) => { await act(async () => publish([{ ...sessions[index]!, seq: 2, thinking: false }])); },
        takeVisits: () => { const visits = candidateVisits; candidateVisits = 0; return visits; },
    };
}

it.each([
    { tab: 'settings', online: true },
    { tab: 'security', online: false },
])('does no Activity summary work for a direct $tab entry with no working label', async ({ tab, online }) => {
    const fixture = await prepareWorkingFixture();
    onTestFinished(() => { router.setParams({ tab: 'overview' }); });
    router.setParams({ tab });
    const { screen } = await mountMachinePage({ active: online, activeAt: online ? fixture.at : fixture.at - 86_400_000 }, fixture.seed);
    expect(screen.findByTestId(`machine-page-tab-body.${tab}`)).not.toBeNull();
    const mountVisits = fixture.takeVisits();
    await fixture.settle(0);
    const idlePublicationVisits = fixture.takeVisits();
    await act(async () => { router.setParams({ tab: 'overview' }); });
    const { t } = await import('@/text');
    expect(screen.getTextContent()).toContain(t('machineDetailPage.work.working', { count: 4 }));
    fixture.takeVisits();
    await fixture.settle(400);
    expect(screen.getTextContent()).toContain(t('machineDetailPage.work.working', { count: 3 }));
    const overviewPublicationVisits = fixture.takeVisits();
    await act(async () => { router.setParams({ tab }); });
    fixture.takeVisits();
    await fixture.settle(800);
    expect({ mountVisits, idlePublicationVisits, overviewPublicationVisits,
        retainedOverviewVisits: fixture.takeVisits() }).toEqual({
        mountVisits: 0, idlePublicationVisits: 0, overviewPublicationVisits: 1, retainedOverviewVisits: 0,
    });
});

it('projects one Activity summary for a Session transition and updates the header and Work here', async () => {
    const fixture = await prepareWorkingFixture();
    const machine = { id: 'navigation-machine', active: true, activeAt: fixture.at, updatedAt: fixture.at, daemonStateVersion: 2,
        daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } } } };
    onTestFinished(() => { router.setParams({ tab: 'overview' }); });
    router.setParams({ tab: 'settings' });
    const { screen } = await mountMachinePage(machine, fixture.seed);
    const { t } = await import('@/text');
    expect(screen.findByTestId('machine-page-tab-body.settings')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('machineAttention.machine.working', { count: 5 }));
    expect(screen.findByTestId('machine-work-here')).toBeNull();
    fixture.takeVisits();
    await fixture.settle(0);
    expect(screen.getTextContent()).toContain(t('machineAttention.machine.working', { count: 4 }));
    expect(fixture.takeVisits()).toBe(1);
    await act(async () => { router.setParams({ tab: 'overview' }); });
    const expectWorking = (count: number) => {
        expect(screen.getTextContent()).toContain(t('machineAttention.machine.working', { count }));
        expect(screen.getTextContent()).toContain(t('machineDetailPage.work.working', { count }));
    };
    await vi.waitFor(() => expectWorking(4));
    fixture.takeVisits();
    await fixture.settle(400);
    expectWorking(3);
    expect(fixture.takeVisits()).toBe(1);
});

/** Selecting chrome on a stopped Machine never starts it, and the column Action goes away with the page. */
async function expectQuietUnmount(screen: Awaited<ReturnType<typeof mountMachinePage>>['screen']) {
    expect(probe.rpc.mock.calls.some(([call]) => /wake|power|start/i.test(String(call.method)))).toBe(false);
    await screen.unmount();
    expect(await invokeScopeAction('shell.column.get', { column: 'main' })).toEqual({
        ok: false, errorCode: 'client_surface_unavailable', error: 'client_surface_unavailable',
    });
}

it('opens Tools from its folded Setup page and keeps Tools selected on reselection', async () => {
    onTestFinished(() => { router.setParams({ tab: 'overview' }); });
    router.setParams({ tab: 'setup' });
    const { screen } = await mountMachinePage();
    expect(screen.findByTestId('machine-setup')).not.toBeNull();
    expect(await invokeScopeAction('shell.column.get', { column: 'main' })).toMatchObject({ activeTab: 'setup' });
    const tools = () => invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab: 'tools' });
    await act(async () => { await tools(); });
    expect(screen.findByTestId('machine-tools')).not.toBeNull();
    await act(async () => { await tools(); });
    expect(screen.findByTestId('machine-tools')).not.toBeNull();
    await expectQuietUnmount(screen);
});

it('detail-navigation.Machine: lists core pages without mounting siblings and opens Customize without machine reads', async () => {
    const { screen } = await mountMachinePage();
    const listed = await invokeScopeAction('shell.column.get', { column: 'main' });
    // The seven bar tabs, and the folded ones the column Action still selects (agents navigate by Action).
    expect(listed).toMatchObject({ available: true, activeTab: 'overview',
        tabs: ['overview', 'processes', 'storage', 'services', 'tools', 'security', 'settings', 'scheduled', 'guard', 'setup', 'sandboxes'] });
    expect(screen.findByTestId('machine-page-tab-body.services')).toBeNull();
    expect(screen.findByTestId('machine-page-tab-body.processes')).toBeNull();
    expect(screen.findByTestId('machine-page-tab-body.storage')).toBeNull();
    expect(screen.findByTestId('machine-page-tab-body.guard')).toBeNull();
    expect(screen.findByTestId('machine-page-tab-body.setup')).toBeNull();
    expect(screen.findByTestId('machine-page-tab-body.security')).toBeNull();
    const before = probe.rpc.mock.calls.length;
    await invokeScopeAction('shell.column.get', { column: 'main' });
    expect(probe.rpc.mock.calls).toHaveLength(before);
    const menu = screen.findAllByType(DropdownMenu).find(menu => menu.props.items.some((item: { testID?: string }) => item.testID === 'machine-page-tab.more.customize'))!;
    expect(menu).toBeDefined();
    await act(async () => menu.props.onOpenChange(true));
    const customize = menu.props.items.find((item: { testID?: string }) => item.testID === 'machine-page-tab.more.customize');
    expect(customize).toBeDefined();
    await act(async () => menu.props.onSelect(customize.id));
    await vi.waitFor(() => expect(Modal.show).toHaveBeenCalled());
    expect(probe.rpc.mock.calls).toHaveLength(before);
    for (const id of ['services', 'processes', 'storage', 'settings']) expect(screen.findByTestId(`machine-page-tab-body.${id}`)).toBeNull();
    await expectQuietUnmount(screen);
});

// One tab per test: React act() never settles when a retained panel freezes while an Activity panel first mounts
// (RetainedPanelSurface.freezeActivity.test.tsx, skipped; UI SYSTEM ORCH ruling 2026-12-04 18:24 (c)).
it.each([
    ['settings', 'machine-page-tab-body.settings'],
    ['services', 'machine-services'],
    ['processes', 'machine-processes'],
    ['storage', 'machine-page-tab-body.storage'],
    ['tools', 'machine-tools'],
    ['security', 'machine-security-tab'],
] as const)('detail-navigation.Machine: the column Action selects the %s tab', async (tab, body) => {
    const { screen } = await mountMachinePage();
    await act(async () => {
        expect(await invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab })).toEqual({ ok: true });
    });
    expect(screen.findByTestId(body)).not.toBeNull();
    if (tab === 'settings') {
        // Settings (b5): its four card groups and This machine, each card from its owner.
        for (const card of ['machine-settings-terminal', 'machine-settings-agents-run-as', 'machine-settings-isolation', 'machine-settings-share',
            'machine-settings-computer', 'machine-monitoring', 'machine-settings-guard-row', 'machine-settings-alerts',
            'machine-settings-connection', 'machine-settings-updates', 'machine-settings-doctor', 'machine-settings-details']) {
            expect(screen.findByTestId(`${card}.card`)).not.toBeNull();
        }
        expect(screen.findByTestId('machine-settings-rename')).not.toBeNull();
    }
    await expectQuietUnmount(screen);
});

// A folded tab is still a column Action target: it opens under the tab that holds it now, never in the bar.
it.each([
    ['scheduled', 'machine-scheduled'],
    ['guard', 'machine-page-tab-body.guard'],
    ['setup', 'machine-setup'],
    ['sandboxes', 'machine-sandboxes-tab'],
] as const)('detail-navigation.Machine: the column Action opens folded %s under its tab', async (tab, body) => {
    const { screen } = await mountMachinePage();
    await act(async () => {
        expect(await invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab })).toEqual({ ok: true });
    });
    expect(screen.findByTestId(body)).not.toBeNull();
    expect(screen.findByTestId(`machine-page-tab:${tab}`)).toBeNull();
    await expectQuietUnmount(screen);
});

// The computer's schedules are its owner's: a person it is shared with is neither shown the list nor asks for it.
it.each([['alice', false], ['account-a', true]] as const)('shows the schedules of a computer owned by %s only to its owner', async (owner, shown) => {
    onTestFinished(() => { router.setParams({ tab: 'overview' }); });
    router.setParams({ tab: 'services' });
    const { screen } = await mountMachinePage({ active: true, activeAt: Date.now(), isShared: owner !== 'account-a',
        access: { custodian: { accountId: owner, displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
    await vi.waitFor(() => expect(screen.findByTestId('machine-page-tab-body.services')).not.toBeNull());
    expect(screen.findByTestId('machine-scheduled') !== null).toBe(shown);
    const asked = probe.rpc.mock.calls.some(call => JSON.stringify(call).includes('machines.scheduled.'));
    if (!shown) expect(asked).toBe(false);
});

it.each(['network', 'sharing', 'isolation'] as const)('detail-navigation.Machine: Security pushes its %s page with a way back', async (page) => {
    const { screen } = await mountMachinePage();
    await act(async () => { router.setParams({ tab: 'security', page }); });
    expect(screen.findByTestId(`machine-security-${page}-page`)).not.toBeNull();
    expect(screen.findByTestId('machine-security-page-back')).not.toBeNull();
    await expectQuietUnmount(screen);
});

it.each(['processes', 'services'] as const)('opens one Ask composer only on demand from Machine %s', async (tab) => {
    onTestFinished(() => { router.setParams({ tab: 'overview' }); });
    router.setParams({ tab });
    const { screen } = await mountMachinePage({ active: true, activeAt: Date.now() });
    expect(screen.findAllByTestId('machine-resources-ask.composer')).toHaveLength(0);
    const line = screen.findByTestId('machine-resources-ask.line');
    expect(line).not.toBeNull();
    await act(async () => { line!.props.onPress(); });
    expect(screen.findAllByTestId('machine-resources-ask.composer')).toHaveLength(1);
});

it('restores a Setup visit from the header when reopening a bare Machine route', async () => {
    onTestFinished(() => { router.setParams({ tab: 'overview' }); });
    const { screen } = await mountMachinePage();
    const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'machine-detail-menu')!;
    await act(async () => menu.props.onSelect('environment-apply'));
    expect(screen.findByTestId('machine-setup')).not.toBeNull();
    await expectQuietUnmount(screen);
    const { screen: reopened } = await mountMachinePage(undefined, async () => {
        router.setParams({ tab: undefined });
    });
    expect(reopened.findByTestId('machine-setup')).not.toBeNull();
    await act(async () => { router.setParams({ tab: 'overview' }); });
    expect(reopened.findByTestId('machine-page-tab-body.overview')).not.toBeNull();
    await expectQuietUnmount(reopened);
});

it.each([
    { reason: 'recipient_encryption_incompatible', tab: 'overview' },
    { reason: 'recipient_access_refused', tab: 'services' },
    { reason: 'recipient_key_pending', tab: 'overview' },
    { reason: 'content_unpublished', tab: 'services' },
    { reason: 'daemon_upgrade_required', tab: 'overview' },
    { reason: 'machine_owner_share_required', tab: 'services' },
] as const)("says only why somebody else's computer is locked, on whatever tab its link names: $reason", async ({ reason, tab }) => {
    onTestFinished(() => { router.setParams({ tab: 'overview' }); });
    router.setParams({ tab });
    const access = { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use' as const, resourceMode: 'e2ee' as const,
        accessState: reason === 'recipient_key_pending' ? 'key_pending' as const : 'refused' as const,
        // A plain refusal carries no reason on the wire.
        ...(reason === 'recipient_access_refused' ? {} : { reason }) };
    const locked = { active: true, activeAt: Date.now(), isShared: true, storageMode: 'e2ee' as const, metadata: null, daemonState: null, access,
        availability: { kind: 'locked' as const, reason } };
    const { screen } = await mountMachinePage(locked);
    const { t } = await import('@/text');
    const card = screen.findByType(SurfaceStateCard);
    expect(card.props.testID).toBe('machine-detail-locked');
    expect(card.props.title).toBe(describeMachineLockedReason(createMachineFixture(locked)));
    // Only an unencrypted Account can do something about it itself, and the page leads there.
    const settings = screen.findByTestId('machine-detail-locked-settings');
    if (reason === 'recipient_encryption_incompatible') {
        expect(card.props.reason).toBe(t('machine.lockedReason.accountNotEncryptedHelp'));
        const push = vi.spyOn(router, 'push');
        await act(async () => { settings!.props.onPress(); });
        expect(push).toHaveBeenCalledWith({ pathname: SETTINGS_ROUTES.accountSecurity, params: { serverId: 'srv_machine_navigation' } });
    } else expect(settings).toBeNull();
    // Nothing that could be repaired, updated or authorized: no tab, no start help, and the machine is asked nothing.
    expect(screen.findByTestId(`machine-page-tab-body.${tab}`)).toBeNull();
    expect(screen.findByTestId('machine-detail-unavailable')).toBeNull();
    expect(screen.findByTestId('machine-detail-header')).not.toBeNull();
    expect(probe.rpc).not.toHaveBeenCalled();
    await expectQuietUnmount(screen);
});

it("keeps the page of the person's own locked computer", async () => {
    const { screen } = await mountMachinePage({ active: true, activeAt: Date.now(), metadata: null, daemonState: null,
        availability: { kind: 'locked', reason: 'encryption_material_unavailable' } });
    expect(screen.findByTestId('machine-detail-locked')).toBeNull();
    expect(screen.findByTestId('machine-page-tab-body.overview')).not.toBeNull();
    await expectQuietUnmount(screen);
});
