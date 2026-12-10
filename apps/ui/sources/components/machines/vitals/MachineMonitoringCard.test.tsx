import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { ItemList } from '@/components/ui/lists/ItemList';

installDisconnectedServerSocketBoundary();
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
// Only the Machine network is replaced; credential binding, the policy Action and store, and the card run for real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: transport.rpc }));
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { storage } = await import('@/sync/domains/state/storageStore');
const { MachineMonitoringCard } = await import('./MachineMonitoringCard');
const { Modal } = await import('@/modal');
await import('@/sync/ops/actions/defaultActionExecutor');

const before = storage.getState();
beforeEach(async () => { await home.reset(); transport.rpc.mockReset(); });
afterEach(async () => { standardCleanup(); storage.setState(before); await home.reset(); });

async function mount(writes: unknown[]) {
    const serverId = await home.addHome({ name: 'Monitoring Home', serverUrl: `https://monitoring-card-${Math.random().toString(36).slice(2)}.test`,
        serverIdentityId: 'srv_monitoring_card', accountId: 'owner', currentAccount: true });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'always', intervalMs: 2_000 } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createMachineFixture({
        id: 'machine', activeAt: Date.now(), storageMode: 'plain', isShared: false,
        metadata: { host: 'devbox', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/dev/.happier', homeDir: '/home/dev', resourcesPolicyV1: policy },
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
        daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } } },
    })]);
    transport.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: { patch: Record<string, unknown> } }) => {
        if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) throw new Error(`unexpected ${method}`);
        writes.push(payload.patch);
        return { status: 'applied', policy: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { ...policy.monitoring, ...payload.patch.monitoring as object } }), revision: writes.length + 1 };
    });
    const screen = await renderScreen(<ItemList><MachineMonitoringCard serverId={serverId} machineId="machine" /></ItemList>);
    const interval = () => {
        const control = screen.root.findAll(node => node.props.testID === 'machine-monitoring-interval-select'
            && Array.isArray(node.props.items) && typeof node.props.onSelect === 'function')[0];
        if (!control) throw new Error('The interval select is unavailable');
        return control;
    };
    await act(async () => { await vi.waitFor(() => expect(interval()).toBeDefined()); });
    return { screen, interval };
}

// Plan 00 R43: a continuous value's presets end in "Custom…", which takes any value in the value's own range.
it('reads a custom monitoring interval the presets do not list, and refuses one below a second', async () => {
    const writes: unknown[] = [];
    const { screen, interval } = await mount(writes);
    const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValueOnce('500 ms').mockResolvedValueOnce('90 s');
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    try {
        expect(interval().props.items.map((item: { id: string }) => item.id)).toContain('custom');
        await act(async () => { interval().props.onSelect('custom'); });
        await act(async () => { await vi.waitFor(() => expect(alert).toHaveBeenCalled()); });
        expect(writes).toHaveLength(0);
        await act(async () => { interval().props.onSelect('custom'); });
        await act(async () => { await vi.waitFor(() => expect(writes).toHaveLength(1)); });
        expect(writes[0]).toEqual({ monitoring: { intervalMs: 90_000 } });
    } finally { prompt.mockRestore(); alert.mockRestore(); await screen.unmount(); }
});
