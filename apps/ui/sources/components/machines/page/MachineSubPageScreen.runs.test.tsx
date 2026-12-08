// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import {
    createMachineFixture,
    flushHookEffects,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import {
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

const probe = vi.hoisted(() => ({
    rpc: vi.fn(),
    machineControlReads: vi.fn(),
}));

vi.mock(
    'expo-router',
    async () =>
        (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
            params: {
                id: 'runs-machine',
                serverId: 'srv_machine_runs',
                page: 'runs',
            },
        }).module,
);
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        useWindowDimensions: () => ({
            width: 1440,
            height: 1000,
            scale: 1,
            fontScale: 1,
        }),
        Dimensions: {
            get: () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 }),
            addEventListener: () => ({ remove: () => {} }),
        },
    }),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock(
    '@/modal',
    async () =>
        (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock(
    '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
    async () =>
        (
            await import('@/dev/testkit/mocks/serverScopedRpc')
        ).createServerScopedMachineRpcBoundaryMock(probe.rpc),
);

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { MachineSubPageScreen } = await import('./MachineSubPageScreen');
const { storage } = await import('@/sync/domains/state/storageStore');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const workflowRunListActions = await import('@/sync/domains/workflows/workflowRunListActions');

beforeEach(() => {
    installReactDomPortalBoundaryForTests();
    probe.rpc.mockImplementation(() => new Promise(() => {}));
    probe.machineControlReads.mockReset();
    vi.spyOn(workflowRunListActions, 'listMachineControlWorkflowRuns').mockImplementation(async (params) => {
        probe.machineControlReads(params);
        return { runs: [], nextCursor: undefined };
    });
});

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    probe.rpc.mockReset();
    storage.setState({
        machines: {},
        machineListByServerId: {},
        machineListStatusByServerId: {},
    });
});

async function renderRunsSubPage(role: 'manage' | 'use') {
    const serverId = 'srv_machine_runs';
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://machine-runs.example.test',
        serverIdentityId: serverId,
        accountId: role === 'manage' ? 'owner' : 'viewer',
    });
    onTestFinished(() => connection.dispose());
    const machine = createMachineFixture({
        id: 'runs-machine',
        active: true,
        activeAt: Date.now(),
        storageMode: 'plain',
        access: {
            role,
            custodian: { accountId: 'owner', displayName: 'Owner' },
            resourceMode: 'plain',
            accessState: 'ready',
        },
    });
    storage.setState({
        isDataReady: true,
        machines: { [machine.id]: machine },
        machineListByServerId: { [serverId]: [machine] },
        machineListStatusByServerId: { [serverId]: 'idle' },
    });
    const screen = await renderScreen(
        <AuthProvider initialCredentials={connection.credentials}>
            <MachineSubPageScreen />
        </AuthProvider>,
    );
    onTestFinished(() => screen.unmount());
    await flushHookEffects();
    return screen;
}

it('skips machine-control shared workflow run reads when the viewer cannot manage the Machine', async () => {
    await renderRunsSubPage('use');
    expect(probe.machineControlReads).toHaveBeenCalledTimes(0);
});

it('reads machine-control shared workflow runs when the viewer can manage the Machine', async () => {
    await renderRunsSubPage('manage');
    await vi.waitFor(() => {
        expect(probe.machineControlReads).toHaveBeenCalledTimes(1);
    });
});
