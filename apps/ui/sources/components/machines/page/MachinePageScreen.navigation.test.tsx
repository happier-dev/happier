// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { MachineReadBatchRequestV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

const probe = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: { id: 'navigation-machine', serverId: 'srv_machine_navigation', tab: 'overview' },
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
const { MachinePageScreen } = await import('./MachinePageScreen');
const { storage } = await import('@/sync/domains/state/storageStore');
const { invokeScopeAction } = await import('@/sync/ops/actions/scopeActionFamily');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { PresentedDetailNavigationProvider } = await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { Modal } = await import('@/modal');
const { router } = await import('expo-router');

beforeEach(() => { installReactDomPortalBoundaryForTests(); });
afterEach(() => { standardCleanup(); vi.restoreAllMocks(); probe.rpc.mockReset(); });

it('refreshes the open Machine without fetching the rest of the fleet', async () => {
    await prepareSessionDraftPersistenceStorage();
    const machine = createMachineFixture({
        id: 'navigation-machine', active: false, storageMode: 'plain', isShared: false,
    });
    const sibling = createMachineFixture({
        id: 'other-machine', active: false, storageMode: 'plain', isShared: false,
    });
    const updated = { ...machine, metadataVersion: machine.metadataVersion + 1 };
    const rows = new Map([machine, sibling].map(row => [row.id, createPlainMachineRowFixture({ id: row.id, accountId: 'account-a', machine: row })]));
    const reads: (string | readonly string[])[] = [];
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://machine-navigation.example.test', serverIdentityId: 'srv_machine_navigation',
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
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
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}>
        <PresentedDetailNavigationProvider><MachinePageScreen /></PresentedDetailNavigationProvider>
    </AuthProvider>);
    onTestFinished(() => screen.unmount());
    const list = screen.findAllByType(ItemList).find(node => node.props.refreshControl);
    expect(list).toBeDefined();
    const retainedSibling = storage.getState().machines[sibling.id];
    expect(storage.getState().machines[machine.id]?.metadataVersion).toBe(machine.metadataVersion);
    rows.set(machine.id, createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine: updated }));
    reads.length = 0;
    await act(async () => { await list!.props.refreshControl.props.onRefresh(); });
    expect(reads).toEqual([[machine.id]]);
    expect(storage.getState().machines[machine.id]?.metadataVersion).toBe(updated.metadataVersion);
    expect(storage.getState().machines[sibling.id]).toBe(retainedSibling);
});

it('detail-navigation.Machine: lists core pages without mounting siblings and selects through the existing column Action', async () => {
    const serverId = 'srv_machine_navigation';
    await prepareSessionDraftPersistenceStorage();
    const machine = createMachineFixture({ id: 'navigation-machine', active: false, activeAt: 0, storageMode: 'plain', isShared: false });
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
    probe.rpc.mockImplementation(() => new Promise(() => {}));
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}>
        <PresentedDetailNavigationProvider><MachinePageScreen /></PresentedDetailNavigationProvider>
    </AuthProvider>);
    onTestFinished(() => screen.unmount());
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
    await act(async () => { expect(await invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab: 'settings' })).toEqual({ ok: true }); });
    expect(screen.findByTestId('machine-page-tab-body.settings')).not.toBeNull();
    expect(screen.findByTestId('machine-page-tab-body.storage')).toBeNull();
    for (const [tab, body] of [
        ['services', 'machine-services'],
        ['processes', 'machine-processes'],
        ['storage', 'machine-page-tab-body.storage'],
        ['tools', 'machine-setup'],
        ['security', 'machine-security-tab'],
    ] as const) {
        await act(async () => {
            expect(await invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab })).toEqual({ ok: true });
        });
        expect(screen.findByTestId(body)).not.toBeNull();
    }
    // A folded tab is still a column Action target: it opens under the tab that holds it now, never in the bar.
    for (const [tab, body] of [
        ['scheduled', 'machine-scheduled-lede'],
        ['guard', 'machine-page-tab-body.guard'],
        ['setup', 'machine-setup'],
        ['sandboxes', 'machine-sandboxes-tab'],
    ] as const) {
        await act(async () => {
            expect(await invokeScopeAction('shell.column.set', { column: 'main', visible: true, tab })).toEqual({ ok: true });
        });
        expect(screen.findByTestId(body)).not.toBeNull();
        expect(screen.findByTestId(`machine-page-tab:${tab}`)).toBeNull();
    }
    for (const page of ['network', 'sharing', 'isolation'] as const) {
        await act(async () => { router.setParams({ tab: 'security', page }); });
        expect(screen.findByTestId(`machine-security-${page}-page`)).not.toBeNull();
        expect(screen.findByTestId('machine-security-page-back')).not.toBeNull();
    }
    await act(async () => { router.setParams({ tab: 'overview', page: undefined }); });
    expect(screen.findByTestId('machine-page-tab-body.overview')).not.toBeNull();
    // A stopped Machine is navigable; describing/selecting chrome must not start it.
    expect(probe.rpc.mock.calls.some(([call]) => /wake|power|start/i.test(String(call.method)))).toBe(false);
    await screen.unmount();
    expect(await invokeScopeAction('shell.column.get', { column: 'main' })).toEqual({
        ok: false, errorCode: 'client_surface_unavailable', error: 'client_surface_unavailable',
    });
});
