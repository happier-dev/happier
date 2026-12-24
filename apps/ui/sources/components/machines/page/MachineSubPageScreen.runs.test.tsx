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
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import {
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';

const probe = vi.hoisted(() => ({
    rpc: vi.fn(),
    machineControlReads: vi.fn(),
    ownReads: vi.fn(),
    ownRuns: [] as string[],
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
    probe.ownReads.mockReset();
    probe.ownRuns = [];
    vi.spyOn(workflowRunListActions, 'listWorkflowRuns').mockImplementation(async (params) => {
        probe.ownReads(params?.filter);
        const runs = probe.ownRuns.map(id => createWorkflowRunSummaryFixture({ id, state: 'running', machineId: 'runs-machine' }));
        return { runs, nextCursor: undefined, metadataByRunId: Object.fromEntries(runs.map(run => [run.id, { kind: 'available' as const, value: { title: `Title ${run.id}` } }])) };
    });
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

async function renderRunsSubPage(role: 'manage' | 'use', active = true) {
    const serverId = 'srv_machine_runs';
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://machine-runs.example.test',
        serverIdentityId: serverId,
        accountId: role === 'manage' ? 'owner' : 'viewer',
    });
    onTestFinished(() => connection.dispose());
    const machine = createMachineFixture({
        id: 'runs-machine',
        active,
        activeAt: active ? Date.now() : 1,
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

it.each([['manage', true], ['use', true], ['manage', false]] as const)(
    'lists the viewer’s own active Workflow Runs on the Machine and nobody else’s (%s, online %s)', async (role, online) => {
        probe.ownRuns = ['own-run'];
        const screen = await renderRunsSubPage(role, online);
        await vi.waitFor(() => expect(screen.findByTestId('workflow-run-row:own-run')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Title own-run');
        // The Home decides ownership: the request names the caller, never another person's Runs.
        expect(probe.ownReads.mock.calls.map(([filter]) => filter)).toEqual([{ machineId: 'runs-machine', starter: 'current_account',
            states: ['queued', 'claimed', 'running', 'pause_requested', 'paused', 'interrupted'] }]);
    });

it('shows no Workflows section while the viewer has none on the Machine', async () => {
    const screen = await renderRunsSubPage('use');
    await vi.waitFor(() => expect(probe.ownReads).toHaveBeenCalledTimes(1));
    await flushHookEffects();
    expect(screen.findByTestId('machine-own-workflow-runs')).toBeNull();
});
