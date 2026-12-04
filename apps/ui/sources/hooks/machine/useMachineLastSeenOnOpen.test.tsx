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

import { useMachineLastSeenOnOpen, useMachineLastSeenSnapshotOnOpen } from './useMachineLastSeenOnOpen';

afterEach(() => standardCleanup());

it('reads a whole open fleet once per Home, keeps captured timestamps, and refreshes on reopening', async () => {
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
    const targets = Object.values(homes.homes).flatMap(home => Array.from({ length: 128 }, (_, index) => ({
        serverId: home.id, machineId: `machine-${index}`,
    })));
    for (const [key, home] of Object.entries(homes.homes)) store.getState().applyMachines(targets.filter(target => target.serverId === home.id)
        .map(target => createMachineFixture({ id: target.machineId, active: true, activeAt: 1_000, presenceProtocolVersion: 1 })), true,
    { sourceServerId: home.id, sourceAccountId: `owner-${key}` });
    let hook = await renderHook(useMachineLastSeenSnapshotOnOpen, { initialProps: targets });
    const batches = () => homes.requests.filter(request => request.path === '/v1/machines/read-batch');
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent().size).toBe(2));
        expect(batches().map(request => (request.body as { machineIds: string[] }).machineIds.length)).toEqual([128, 128]);
        expect(hook.getCurrent().get(homes.homes.a!.id)?.get('machine-0')).toBe(42_000);
        activeAt = 90_000;
        await hook.rerender([...targets].reverse());
        expect(batches()).toHaveLength(2);
        expect(hook.getCurrent().get(homes.homes.a!.id)?.get('machine-0')).toBe(42_000);
        await hook.unmount();
        hook = await renderHook(useMachineLastSeenSnapshotOnOpen, { initialProps: targets });
        await waitForHomeGovernance(() => expect(hook.getCurrent().get(homes.homes.a!.id)?.get('machine-0')).toBe(90_000));
        expect(batches()).toHaveLength(4);
    } finally { await hook.unmount(); await homes.dispose(); store.setState(previous); }
});

it('publishes an opening read without re-rendering its host and prepares nothing again until membership changes', async () => {
    const store = getStorage();
    const previous = store.getState();
    const homes = await serveAccountHomes({ homes: [
        { key: 'a', serverUrl: 'https://machine-roster-a.test', accountId: 'owner-a' },
        { key: 'b', serverUrl: 'https://machine-roster-b.test', accountId: 'owner-b' },
    ], route: request => {
        if (request.path !== '/v1/machines/read-batch') return undefined;
        const accountId = request.accountId ?? '';
        return createMachineReadBatchResponseFixture(request.body, id => createPlainMachineRowFixture({ id, accountId,
            machine: createMachineFixture({ id, active: false, activeAt: 42_000, presenceProtocolVersion: 1 }) }));
    } });
    const targets = Object.values(homes.homes).flatMap(home => Array.from({ length: 64 }, (_, index) => ({
        serverId: home.id, machineId: `machine-${index}`,
    })));
    for (const [key, home] of Object.entries(homes.homes)) store.getState().applyMachines(targets.filter(target => target.serverId === home.id)
        .map(target => createMachineFixture({ id: target.machineId, active: true, activeAt: 1_000, presenceProtocolVersion: 1 })), true,
    { sourceServerId: home.id, sourceAccountId: `owner-${key}` });
    const batches = () => homes.requests.filter(request => request.path === '/v1/machines/read-batch');
    const activeAt = (serverId: string, machineId: string) => {
        const machine = resolveServerScopedMachine(store.getState(), serverId, machineId);
        return machine ? readMachineActivity(machine).activeAt : undefined;
    };
    // Target normalization per roster render is the cost under test (one per target per search keystroke before).
    const normalizations = vi.spyOn(serverProfiles, 'resolveServerProfileScopeIdForIdentifier');
    let renders = 0;
    const hook = await renderHook((props: typeof targets) => { renders += 1; return useMachineLastSeenOnOpen(props); }, { initialProps: targets });
    try {
        await waitForHomeGovernance(() => {
            expect(activeAt(homes.homes.a!.id, 'machine-0')).toBe(42_000);
            expect(activeAt(homes.homes.b!.id, 'machine-63')).toBe(42_000);
        });
        expect(batches()).toHaveLength(2);
        // The roster discards per-opening timestamps: the fresh read lands in the activity owner, not in host state.
        expect(renders).toBe(1);
        const prepared = normalizations.mock.calls.length;
        for (let keystroke = 0; keystroke < 5; keystroke += 1) await hook.rerender(targets);
        expect(normalizations.mock.calls.length - prepared).toBe(0);
        expect(renders).toBe(6);
        expect(batches()).toHaveLength(2);
        await hook.rerender([...targets, { serverId: homes.homes.a!.id, machineId: 'machine-64' }]);
        await waitForHomeGovernance(() => expect(batches()).toHaveLength(4));
        expect((batches()[2]!.body as { machineIds: string[] }).machineIds.length
            + (batches()[3]!.body as { machineIds: string[] }).machineIds.length).toBe(129);
    } finally { normalizations.mockRestore(); await hook.unmount(); await homes.dispose(); store.setState(previous); }
});
