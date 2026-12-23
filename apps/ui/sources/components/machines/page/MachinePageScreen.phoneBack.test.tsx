// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

const probe = vi.hoisted(() => ({ rpc: vi.fn(), width: 390 }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: { id: 'back-machine', serverId: 'srv_machine_back' },
}).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: probe.width, height: 844, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ width: probe.width, height: 844, scale: 1, fontScale: 1 }),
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
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');

beforeEach(() => { installReactDomPortalBoundaryForTests(); });
afterEach(() => { standardCleanup(); vi.restoreAllMocks(); probe.rpc.mockReset(); });

async function mountMachinePage(present = true) {
    const serverId = 'srv_machine_back';
    await prepareSessionDraftPersistenceStorage();
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://machine-back.example.test', serverIdentityId: serverId });
    onTestFinished(() => connection.dispose());
    const machine = createMachineFixture({ id: 'back-machine', active: false, activeAt: 0, storageMode: 'plain', isShared: false });
    storage.setState({ isDataReady: true, isSessionDraftsReady: true, machines: present ? { [machine.id]: machine } : {},
        machineListByServerId: { [serverId]: present ? [machine] : [] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    probe.rpc.mockImplementation(() => new Promise(() => {}));
    const screen = await renderScreen(<AuthProvider initialCredentials={connection.credentials}><MachinePageScreen /></AuthProvider>);
    onTestFinished(() => screen.unmount());
    if (present) expect(screen.findByTestId('machine-detail-header')).not.toBeNull();
    return screen;
}

it('a phone Machine page has its own way back to Machines (R2: no top bar left no way out)', async () => {
    probe.width = 390;
    const screen = await mountMachinePage();
    expect(screen.findByTestId('machine-page-back')).not.toBeNull();
});

it('a wide Machine page beside its list draws no Back of its own', async () => {
    probe.width = 1440;
    const screen = await mountMachinePage();
    expect(screen.findByTestId('machine-page-back')).toBeNull();
});

it('a phone Machine page hides the navigation header it replaces, so one way back remains', async () => {
    probe.width = 390;
    const screen = await mountMachinePage();
    const declared = screen.tree.findAll(node => node.props.options && typeof node.props.options === 'object'
        && 'headerShown' in node.props.options).map(node => node.props.options.headerShown);
    expect(declared).toContain(false);
    expect(declared).not.toContain(true);
});

it('a removed Machine drops the header that described it and leads back to Machines', async () => {
    // Live at 390 (App 00d580f5434): "Start sessions here and see what runs on this machine." stood over "Machine not found".
    probe.width = 390;
    const screen = await mountMachinePage(false);
    await vi.waitFor(() => expect(screen.findByTestId('machine-detail-not-found')).not.toBeNull());
    expect(screen.findByTestId('machine-detail-header')).toBeNull();
    expect(screen.findByTestId('machine-detail-not-found-back')).not.toBeNull();
    // The phone hides the navigation header only for the machine's own; with that gone, it keeps the way back.
    const declared = screen.tree.findAll(node => node.props.options && typeof node.props.options === 'object'
        && 'headerShown' in node.props.options).map(node => node.props.options.headerShown);
    expect(declared).toContain(true);
    // Opened from a link nothing stands behind the page, so the header carries its own way to Machines.
    expect(screen.tree.findAll(node => typeof node.props.options?.headerLeft === 'function').length).toBeGreaterThan(0);
});
