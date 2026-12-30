import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { MachineResourcesPolicyV1Schema, type MachineResourcesPolicyPatchV1 } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { ItemList } from '@/components/ui/lists/ItemList';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

installDisconnectedServerSocketBoundary();
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
// Only the Machine network is replaced; credential binding, the policy Action and store, and the card run for real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: transport.rpc }));
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { storage } = await import('@/sync/domains/state/storageStore');
const { MachineBusyLimitsCard } = await import('./MachineBusyLimitsCard');
await import('@/sync/ops/actions/defaultActionExecutor');

const before = storage.getState();
beforeEach(async () => { await home.reset(); transport.rpc.mockReset(); });
afterEach(async () => { standardCleanup(); storage.setState(before); await home.reset(); });

const CPU = 'machine-busy-limits-maximumCpuBusyPercent';
const MEMORY = 'machine-busy-limits-minimumFreeMemoryPercent';

async function mount(options: Readonly<{ role?: 'use' | 'manage'; refuse?: boolean }> = {}) {
    const writes: MachineResourcesPolicyPatchV1[] = [];
    const custodian = options.role === 'use' ? 'other' : 'owner';
    const serverId = await home.addHome({ name: 'Limits Home', serverUrl: `https://busy-limits-${Math.random().toString(36).slice(2)}.test`,
        serverIdentityId: 'srv_busy_limits', accountId: 'owner', currentAccount: true });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    let policy = MachineResourcesPolicyV1Schema.parse({ v: 1, capacity: { maximumCpuBusyPercent: 80 } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createMachineFixture({
        id: 'machine', activeAt: Date.now(), storageMode: 'plain', isShared: options.role === 'use',
        metadata: { host: 'devbox', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/dev/.happier', homeDir: '/home/dev', resourcesPolicyV1: policy },
        access: { role: options.role ?? 'manage', custodian: { accountId: custodian, displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
        daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } } },
    })]);
    const answer = { refused: options.refuse === true };
    transport.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: { patch: MachineResourcesPolicyPatchV1 } }) => {
        if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) throw new Error(`unexpected ${method}`);
        writes.push(payload.patch);
        if (answer.refused) return { status: 'unavailable', reason: 'invalid' };
        policy = { ...policy, capacity: { ...policy.capacity, ...payload.patch.capacity } };
        return { status: 'applied', policy, revision: writes.length + 1 };
    });
    const screen = await renderScreen(<ItemList><MachineBusyLimitsCard serverId={serverId} machineId="machine" /></ItemList>);
    onTestFinished(() => screen.unmount());
    const typed = async (limit: string, text: string) => {
        await act(async () => { screen.changeTextByTestId(`${limit}.field`, text); });
        await act(async () => { screen.findByTestId(`${limit}.field`)?.props.onBlur(); });
    };
    const shown = (limit: string) => screen.findByTestId(`${limit}.field`)?.props.value;
    return { screen, writes, typed, shown, answer };
}

it('shows the saved limit and the default one, and saves only the limit that was changed', async () => {
    const { writes, typed, shown } = await mount();
    await act(async () => { await vi.waitFor(() => expect(shown(CPU)).toBe('80')); });
    expect(shown(MEMORY)).toBe('10');
    await typed(MEMORY, '25');
    await act(async () => { await vi.waitFor(() => expect(writes).toEqual([{ capacity: { minimumFreeMemoryPercent: 25 } }])); });
    await act(async () => { await vi.waitFor(() => expect(shown(MEMORY)).toBe('25')); });
    expect(shown(CPU)).toBe('80');
});

it('refuses a limit outside 1 to 100 at its own row, sends nothing, and takes the corrected one', async () => {
    const { screen, writes, typed, shown } = await mount();
    await act(async () => { await vi.waitFor(() => expect(shown(CPU)).toBe('80')); });
    for (const wrong of ['0', '101']) {
        await typed(CPU, wrong);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${CPU}.error`)).not.toBeNull()); });
        expect(screen.findByTestId(`${MEMORY}.error`)).toBeNull();
        expect(shown(CPU)).toBe(wrong);
    }
    expect(writes).toEqual([]);
    await typed(CPU, '100');
    await act(async () => { await vi.waitFor(() => expect(writes).toEqual([{ capacity: { maximumCpuBusyPercent: 100 } }])); });
    expect(screen.findByTestId(`${CPU}.error`)).toBeNull();
});

it('keeps what was typed when the machine refuses it, says so, and saves it on the next try', async () => {
    const { screen, writes, typed, shown, answer } = await mount({ refuse: true });
    await act(async () => { await vi.waitFor(() => expect(shown(CPU)).toBe('80')); });
    await typed(CPU, '70');
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${CPU}.error`)).not.toBeNull()); });
    expect(shown(CPU)).toBe('70');
    answer.refused = false;
    await act(async () => { screen.findByTestId(`${CPU}.field`)?.props.onSubmitEditing(); });
    await act(async () => { await vi.waitFor(() => expect(writes).toHaveLength(2)); });
    await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(`${CPU}.error`)).toBeNull()); });
    expect(shown(CPU)).toBe('70');
});

it('lets someone who only uses the machine read both limits without a field', async () => {
    const { screen } = await mount({ role: 'use' });
    await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('80%')); });
    expect(screen.getTextContent()).toContain('10%');
    expect(screen.findByTestId(`${CPU}.field`)).toBeNull();
    expect(screen.findByTestId(`${MEMORY}.field`)).toBeNull();
});
