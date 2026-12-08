import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createMachineGuardViewFixture } from './guard/guardViewFixtures';

// Mock only the authenticated machine RPC boundary; hooks, credential scopes, and shared stores stay real.
const network = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(network.execute);
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

const { storage } = await import('@/sync/domains/state/storageStore');
const { machineProcessesStore } = await import('./processes/machineProcessesStore');
const { useMachineProcesses } = await import('./processes/useMachineProcesses');
const { machineGuardStore } = await import('./guard/machineGuardStore');
const { useMachineGuardView } = await import('./guard/useMachineGuardView');

const beforeState = storage.getState();

beforeEach(async () => {
    await homes.reset();
    await loadSyncSingletonForTests();
});

afterEach(async () => {
    standardCleanup();
    machineProcessesStore.reset();
    machineGuardStore.reset();
    network.execute.mockReset();
    storage.setState(beforeState);
    await homes.reset();
});

it('shares one list and one parked daemon.processes.watch across sibling active and passive consumers without re-arming on presence ticks', async () => {
    const serverId = await homes.addHome({
        name: 'Processes Cost',
        serverUrl: 'https://processes-cost.test',
        serverIdentityId: 'srv_processes_cost',
        accountId: 'owner',
        currentAccount: true,
    });
    const machine = createMachineFixture({
        id: 'm1',
        active: true,
        activeAt: Date.now(),
        daemonStateVersion: 1,
    });
    storage.setState({ profileScope: { serverId, accountId: 'owner' } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);

    const calls: Array<{ method: string; payload: unknown }> = [];
    const watchSignals: AbortSignal[] = [];
    network.execute.mockImplementation(async (input: { method: string; payload?: unknown; signal?: AbortSignal }) => {
        calls.push({ method: input.method, payload: input.payload });
        if (input.method === RPC_METHODS.DAEMON_PROCESSES_WATCH) {
            if (input.signal) watchSignals.push(input.signal);
            return new Promise(resolve => input.signal?.addEventListener('abort', () => resolve({ changed: false }), { once: true }));
        }
        return {
            v: 1,
            machineId: 'm1',
            capturedAtMs: 1000,
            state: 'live',
            platform: 'linux',
            evidenceModel: 'fenced',
            owners: [],
            leftBehind: [],
            totals: { happier: { processCount: 0, memoryBytes: 0 }, leftBehind: { processCount: 0, memoryBytes: 0 } },
        };
    });

    function SiblingProcessesConsumers() {
        // Overview active consumer + sibling active consumer + Ask-style passive observer (active: false).
        useMachineProcesses({ serverId, machineId: 'm1', scope: 'happier', view: 'owners', online: true, enabled: true });
        useMachineProcesses({ serverId, machineId: 'm1', scope: 'happier', view: 'owners', online: true, enabled: true });
        useMachineProcesses({ serverId, machineId: 'm1', scope: 'happier', view: 'owners', active: false });
        return null;
    }

    const screen = await renderScreen(<SiblingProcessesConsumers />);
    try {
        await act(async () => {
            await vi.waitFor(() => expect(watchSignals).toHaveLength(1));
        });
        // Unrelated machine presence ticks must not tear down or re-issue the parked watch.
        await act(async () => {
            await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
                { ...machine, activeAt: machine.activeAt + 1000, daemonStateVersion: 2 },
            ]);
        });
        expect(calls.filter(c => c.method === RPC_METHODS.MACHINES_PROCESSES_LIST)).toHaveLength(1);
        expect(calls.filter(c => c.method === RPC_METHODS.DAEMON_PROCESSES_WATCH)).toHaveLength(1);
        expect(watchSignals[0]?.aborted).toBe(false);
    } finally {
        await screen.unmount();
    }
});

it('shares one baseline and one parked daemon.guard.watch across sibling consumers without re-arming on presence ticks', async () => {
    const serverId = await homes.addHome({
        name: 'Guard Cost',
        serverUrl: 'https://guard-cost.test',
        serverIdentityId: 'srv_guard_cost',
        accountId: 'owner',
        currentAccount: true,
    });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    const machine = createMachineFixture({
        id: 'm1',
        active: true,
        activeAt: Date.now(),
        daemonStateVersion: 1,
        storageMode: 'plain',
        isShared: false,
        metadata: { host: 'Guard machine', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/test/.happier', homeDir: '/home/test' },
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
    });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);

    const guardCalls: Array<{ since?: number }> = [];
    const parkedSignals: AbortSignal[] = [];
    network.execute.mockImplementation(async (input: { method: string; payload?: { since?: number }; signal?: AbortSignal }) => {
        if (input.method !== RPC_METHODS.DAEMON_GUARD_WATCH) throw new Error(`unexpected ${input.method}`);
        guardCalls.push({ since: input.payload?.since });
        if (input.payload?.since === undefined) {
            return { changed: true, since: 1, view: createMachineGuardViewFixture() };
        }
        if (input.signal) parkedSignals.push(input.signal);
        return new Promise(resolve => input.signal?.addEventListener('abort', () => resolve({ changed: false }), { once: true }));
    });

    function SiblingGuardConsumers() {
        useMachineGuardView({ serverId, machineId: 'm1' });
        useMachineGuardView({ serverId, machineId: 'm1' });
        return null;
    }

    const screen = await renderScreen(<SiblingGuardConsumers />);
    try {
        await act(async () => {
            await vi.waitFor(() => expect(parkedSignals).toHaveLength(1));
        });
        await act(async () => {
            await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
                { ...machine, activeAt: machine.activeAt + 1000, daemonStateVersion: 2 },
            ]);
        });
        expect(guardCalls).toEqual([{ since: undefined }, { since: 1 }]);
        expect(parkedSignals[0]?.aborted).toBe(false);
    } finally {
        await screen.unmount();
    }
});
