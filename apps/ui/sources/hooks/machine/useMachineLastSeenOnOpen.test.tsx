import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import * as serverProfiles from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storageStore';

import { useMachineLastSeenSnapshotOnOpen } from './useMachineLastSeenOnOpen';

afterEach(() => standardCleanup());

it('reads opened targets once per Home, keeps captured timestamps, prepares nothing on unchanged rerenders, and refreshes on reopening', async () => {
    const store = getStorage();
    const previous = store.getState();
    let activeAt = 42_000;
    const homes = await serveAccountHomes({ homes: [
        { key: 'a', serverUrl: 'https://machine-open-a.test', accountId: 'owner-a' },
        { key: 'b', serverUrl: 'https://machine-open-b.test', accountId: 'owner-b' },
    ], route: request => {
        if (request.path !== '/v1/machines/read-batch') return undefined;
        if (!request.accountId) throw new Error('Expected authenticated Machine read');
        const accountId = request.accountId;
        return createMachineReadBatchResponseFixture(request.body, id => createPlainMachineRowFixture({ id, accountId,
            machine: createMachineFixture({ id, active: false, activeAt, presenceProtocolVersion: 1 }) }));
    } });
    const targets = Object.values(homes.homes).map(home => ({
        serverId: home.id, machineId: 'machine-0',
    }));
    for (const [key, home] of Object.entries(homes.homes)) store.getState().applyMachines(targets.filter(target => target.serverId === home.id)
        .map(target => createMachineFixture({ id: target.machineId, active: true, activeAt: 1_000, presenceProtocolVersion: 1 })), true,
    { sourceServerId: home.id, sourceAccountId: `owner-${key}` });
    const normalizations = vi.spyOn(serverProfiles, 'resolveServerProfileScopeIdForIdentifier');
    let hook = await renderHook(useMachineLastSeenSnapshotOnOpen, { initialProps: targets });
    const batches = () => homes.requests.filter(request => request.path === '/v1/machines/read-batch');
    const activeAtOf = (serverId: string, machineId: string) => {
        const machine = resolveServerScopedMachine(store.getState(), serverId, machineId);
        return machine ? readMachineActivity(machine).activeAt : undefined;
    };
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent().size).toBe(2));
        expect(batches().map(request => (request.body as { machineIds: string[] }).machineIds.length)).toEqual([1, 1]);
        expect(hook.getCurrent().get(homes.homes.a!.id)?.get('machine-0')).toBe(42_000);
        expect(activeAtOf(homes.homes.a!.id, 'machine-0')).toBe(42_000);
        // The Homes' own start-up reads resolve the same ids; count from when they are done.
        await vi.waitFor(async () => {
            const count = normalizations.mock.calls.length;
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
            expect(normalizations.mock.calls.length).toBe(count);
        }, { timeout: 10_000 });
        const prepared = normalizations.mock.calls.length;
        for (let i = 0; i < 5; i += 1) await hook.rerender(targets);
        expect(normalizations.mock.calls.length - prepared).toBe(0);
        activeAt = 90_000;
        await hook.rerender([...targets].reverse());
        expect(batches()).toHaveLength(2);
        expect(hook.getCurrent().get(homes.homes.a!.id)?.get('machine-0')).toBe(42_000);
        await hook.unmount();
        hook = await renderHook(useMachineLastSeenSnapshotOnOpen, { initialProps: targets });
        await waitForHomeGovernance(() => expect(hook.getCurrent().get(homes.homes.a!.id)?.get('machine-0')).toBe(90_000));
        expect(batches()).toHaveLength(4);
    } finally { normalizations.mockRestore(); await hook.unmount(); await homes.dispose(); store.setState(previous); }
});
