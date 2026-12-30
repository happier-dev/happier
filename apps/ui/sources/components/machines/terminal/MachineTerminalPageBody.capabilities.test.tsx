// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import {
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { publishMachineContributionRegistryProjectionInvalidation } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';

const probe = vi.hoisted(() => ({
    rpc: vi.fn<(input: { method: string; machineId: string; payload: unknown }) => Promise<unknown>>(),
}));

vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock('@/modal', async () =>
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
const { MachineTerminalPageBody } = await import('./MachineTerminalPageBody');
const { storage } = await import('@/sync/domains/state/storageStore');

beforeEach(() => {
    installReactDomPortalBoundaryForTests();
    probe.rpc.mockResolvedValue({
        protocolVersion: 1,
        results: {
            'tool.tmux': { ok: true, checkedAt: 1, data: { available: true } },
            'tool.windowsTerminal': { ok: true, checkedAt: 1, data: { available: true } },
        },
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

async function renderTerminalForPlatform(platform: 'darwin' | 'win32', machineId: string) {
    const serverId = `srv_terminal_caps_${platform}`;
    const connection = await restoreServerAccountForTest({
        serverUrl: `https://terminal-caps-${platform}.example.test`,
        serverIdentityId: serverId,
    });
    onTestFinished(() => connection.dispose());
    const machine = createMachineFixture({
        id: machineId,
        active: true,
        activeAt: Date.now(),
        daemonStateVersion: 1,
        metadata: {
            ...createMachineFixture().metadata!,
            platform,
        },
    });
    publishMachineActivity(machine, { active: true, activeAt: machine.activeAt }, []);
    storage.setState({
        isDataReady: true,
        machines: { [machine.id]: machine },
        machineListByServerId: { [serverId]: [machine] },
        machineListStatusByServerId: { [serverId]: 'idle' },
    });
    const screen = await renderScreen(
        <MachineTerminalPageBody
            machine={machine}
            serverId={serverId}
            isServerSwitching={false}
            refreshKey={0}
        />,
    );
    onTestFinished(() => screen.unmount());
    await vi.waitFor(() => {
        const detectCalls = probe.rpc.mock.calls.filter(([call]) => call.method === 'capabilities.detect');
        expect(detectCalls).toHaveLength(1);
    });
    return { screen, serverId, machine, detectCalls: probe.rpc.mock.calls.filter(([call]) => call.method === 'capabilities.detect') };
}

it('refreshes capabilities on daemon authority changes without using unrelated daemon state updates', async () => {
    const { screen, serverId, machine } = await renderTerminalForPlatform('win32', 'term-registry');
    const detectCalls = () => probe.rpc.mock.calls.filter(([call]) => call.method === 'capabilities.detect');
    await screen.update(<MachineTerminalPageBody machine={{ ...machine, daemonStateVersion: 2 }}
        serverId={serverId} isServerSwitching={false} refreshKey={0} />);
    expect(detectCalls()).toHaveLength(1);
    await act(async () => publishMachineContributionRegistryProjectionInvalidation({ machineId: machine.id, serverId }, 'authority'));
    await vi.waitFor(() => expect(detectCalls()).toHaveLength(2));
});

it('requests only tool.tmux on non-Windows machines without agent CLI or login-status probes', async () => {
    const { detectCalls } = await renderTerminalForPlatform('darwin', 'term-mac');
    expect(detectCalls).toHaveLength(1);
    const payload = detectCalls[0]![0].payload as Record<string, unknown>;
    expect(payload).toEqual({ requests: [{ id: 'tool.tmux' }] });
    expect(JSON.stringify(payload)).not.toContain('cli.');
    expect(JSON.stringify(payload)).not.toContain('includeLoginStatus');
});

it('requests only tool.tmux and tool.windowsTerminal on Windows machines without agent CLI or login-status probes', async () => {
    const { detectCalls } = await renderTerminalForPlatform('win32', 'term-win');
    expect(detectCalls).toHaveLength(1);
    const payload = detectCalls[0]![0].payload as Record<string, unknown>;
    expect(payload).toEqual({ requests: [{ id: 'tool.tmux' }, { id: 'tool.windowsTerminal' }] });
    expect(JSON.stringify(payload)).not.toContain('cli.');
    expect(JSON.stringify(payload)).not.toContain('includeLoginStatus');
});
