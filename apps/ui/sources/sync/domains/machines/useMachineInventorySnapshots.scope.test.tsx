import { act } from 'react-test-renderer';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const network = await installSessionOpsNetworkBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { adoptHomeProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { clearMachineRequestReachabilityForTest, recordMachineRequestFailed } = await import('./reachability/machineReachability');
const { useAllProfileMachineInventorySnapshots } = await import('./useMachineInventorySnapshots');
const before = storage.getState();
afterEach(() => { standardCleanup(); storage.setState(before, true); clearMachineRequestReachabilityForTest(); network.resetRequests(); });
afterAll(() => network.dispose());

it('visits one mounted Administration availability row and ignores a foreign Home', async () => {
    const serverUrl = 'https://inventory-administration-replacement.test';
    const scope = { serverId: 'srv_inventory_administration_replacement', accountId: 'administration-account' };
    const foreign = { serverId: 'srv_inventory_administration_foreign', accountId: 'foreign-account' };
    await network.addHome(serverUrl, scope.accountId);
    const home = await adoptHomeProfile({ source: 'manual', descriptor: { v: 1,
        homeServerIdentityId: scope.serverId, canonicalServerUrl: serverUrl,
        revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
    await setActiveServerId(home.id);
    const machines = Array.from({ length: 128 }, (_, index) =>
        createMachineFixture({ id: `administration-${index}`, activeAt: Date.now() }));
    await publishMachineInventoryForTest(scope, machines);
    await publishMachineInventoryForTest(foreign, [machines[1]!]);
    const { useMachineAdministrationTargetRows } = await import('./administration/useTargetSelection');
    const classify = vi.spyOn(await import('./administration/fleetUnion'), 'resolveFleetMachineAvailability');
    const hook = await renderHook(() => useMachineAdministrationTargetRows({
        accountScope: scope, managedInventoryDemand: false,
    }));
    const visits = () => classify.mock.calls.map(([, row]) => row.id);
    const publish = (target: typeof scope) => act(async () => {
        const row = storage.getState().machineRecordsByServerId[target.serverId]![machines[1]!.id]!;
        storage.getState().applyMachines([{ ...row, metadataVersion: row.metadataVersion + 1,
            metadata: { ...row.metadata!, displayName: 'Unselected Machine' } }], false,
        { sourceServerId: target.serverId, sourceAccountId: target.accountId });
    });
    try {
        await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().pickerRows).toHaveLength(128)); });
        classify.mockClear();
        await publish(scope);
        const local = visits();
        classify.mockClear();
        await publish(foreign);
        expect({ local: local.length, foreign: visits().length }).toEqual({ local: 1, foreign: 0 });
        expect(local).toEqual([machines[1]!.id]);
        expect(hook.getCurrent().pickerRows.some(row => row.candidate.displayName === 'Unselected Machine')).toBe(true);
    } finally { await hook.unmount(); classify.mockRestore(); }
});

it.each(['raw', 'selected facts'] as const)('projects one changed row and zero foreign rows with %s inventory', async (mode) => {
    const serverUrl = 'https://inventory-replacement.test';
    const scope = { serverId: 'srv_inventory_replacement', accountId: 'replacement-account' };
    const foreign = { serverId: 'srv_inventory_replacement_foreign', accountId: 'foreign-account' };
    await network.addHome(serverUrl, scope.accountId);
    const home = await adoptHomeProfile({ source: 'manual', descriptor: { v: 1,
        homeServerIdentityId: scope.serverId, canonicalServerUrl: serverUrl,
        revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
    await setActiveServerId(home.id);
    const rows = Array.from({ length: 128 }, (_, index) =>
        createMachineFixture({ id: `replacement-${index}`, activeAt: Date.now() }));
    await publishMachineInventoryForTest(scope, rows);
    await publishMachineInventoryForTest(foreign, [rows[0]!]);
    const project = vi.spyOn(await import('./administration/fleetUnion'), 'resolveFleetMachineAvailability');
    const select = vi.fn((row: typeof rows[number]) => [row.id, row.metadata?.displayName]);
    const selection = { scope, machineId: null };
    const hook = await renderHook(() => useAllProfileMachineInventorySnapshots(true, selection,
        mode === 'selected facts' ? select : undefined));
    const publish = (target: typeof scope, displayName: string) => act(async () => {
        const row = storage.getState().machineRecordsByServerId[target.serverId]![rows[0]!.id]!;
        storage.getState().applyMachines([{ ...row, metadataVersion: row.metadataVersion + 1,
            metadata: { ...row.metadata!, displayName } }], false,
        { sourceServerId: target.serverId, sourceAccountId: target.accountId });
    });
    try {
        await act(async () => { await vi.waitFor(() => expect(hook.getCurrent()[0]).toMatchObject({
            accountId: scope.accountId, machines: expect.arrayContaining([expect.objectContaining({ id: rows[0]!.id })]),
        })); });
        const initial = hook.getCurrent()[0]!;
        project.mockClear();
        select.mockClear();
        await publish(scope, 'Local rename');
        const local = [project.mock.calls.length, select.mock.calls.length];
        const next = hook.getCurrent()[0]!;
        project.mockClear();
        select.mockClear();
        await publish(foreign, 'Foreign rename');
        const remote = [project.mock.calls.length, select.mock.calls.length];
        expect({ local, remote }).toEqual({ local: [1, mode === 'selected facts' ? 1 : 0], remote: [0, 0] });
        expect(next.machines.find(row => row.id === rows[1]!.id)).toBe(initial.machines.find(row => row.id === rows[1]!.id));
        expect(hook.getCurrent()[0]).toBe(next);
    } finally { await hook.unmount(); project.mockRestore(); }
});

it('observes one selected Machine without reading unrelated rows on inventory publication', async () => {
    const serverUrl = 'https://inventory-selected-row.test';
    await network.addHome(serverUrl, 'account-selected');
    const serverId = 'srv_inventory_selected_row';
    const home = await adoptHomeProfile({ source: 'manual', descriptor: { v: 1,
        homeServerIdentityId: serverId, canonicalServerUrl: serverUrl,
        revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
    await setActiveServerId(home.id);
    const scope = { serverId, accountId: 'account-selected' };
    storage.setState({ profileScope: scope });
    const rows = Array.from({ length: 128 }, (_, index) => createMachineFixture({ id: `machine-${index}` }));
    const selected = rows[127];
    await publishMachineInventoryForTest(scope, rows);
    let unrelatedRowReads = 0;
    const observe = (inventory: typeof rows) => new Proxy(inventory, {
        get(target, property, receiver) {
            if (typeof property === 'string' && /^\d+$/.test(property) && Number(property) < 127) unrelatedRowReads++;
            return Reflect.get(target, property, receiver);
        },
    });
    const selection = { scope, machineId: selected.id };
    const hook = await renderHook(() => useAllProfileMachineInventorySnapshots(true, selection));
    try {
        await act(async () => { await vi.waitFor(() => expect(hook.getCurrent()[0]).toMatchObject({
            accountId: scope.accountId, machines: [expect.objectContaining({ id: selected.id })],
        })); });
        const beforePublication = hook.getCurrent();
        await act(async () => storage.setState(state => {
            const updated = { ...rows[0], updatedAt: rows[0].updatedAt + 1 };
            return {
                machineListByServerId: { ...state.machineListByServerId, [serverId]: observe([updated, ...rows.slice(1)]) },
                machineRecordsByServerId: { ...state.machineRecordsByServerId,
                    [serverId]: { ...state.machineRecordsByServerId[serverId], [updated.id]: updated } },
            };
        }));
        expect(hook.getCurrent()).toBe(beforePublication);
        expect(unrelatedRowReads).toBe(0);
    } finally { await hook.unmount(); }
});

it('projects each Home under its credential Account instead of the focused Account', async () => {
    const homes = [];
    for (const suffix of ['a', 'b']) {
        const serverUrl = `https://inventory-scope-${suffix}.test`;
        await network.addHome(serverUrl, `account-${suffix}`);
        homes.push(await adoptHomeProfile({ source: 'manual', descriptor: { v: 1,
            homeServerIdentityId: `srv_inventory_scope_${suffix}`, canonicalServerUrl: serverUrl,
            revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } }));
    }
    const [homeA, homeB] = homes;
    if (!homeA?.serverIdentityId || !homeB?.serverIdentityId) throw new Error('Expected exact Home identities');
    await setActiveServerId(homeA.id);
    const machine = createMachineFixture({ id: 'studio', activeAt: Date.now() });
    const scopeA = { serverId: homeA.serverIdentityId, accountId: 'account-a' };
    storage.setState({ profileScope: scopeA });
    await publishMachineInventoryForTest(scopeA, [machine]);
    await publishMachineInventoryForTest({ serverId: homeB.serverIdentityId, accountId: 'account-b' }, [machine]);
    recordMachineRequestFailed({ serverId: homeB.serverIdentityId, accountId: scopeA.accountId, machineId: machine.id });
    const hook = await renderHook(() => useAllProfileMachineInventorySnapshots());
    const snapshot = (serverIdentityId: string) => hook.getCurrent().find(row => row.kind === 'resolved' && row.serverIdentityId === serverIdentityId);
    await act(async () => { await vi.waitFor(() => {
        expect(snapshot(homeA.serverIdentityId!)).toMatchObject({ accountId: 'account-a', executionEligibleMachineIds: [machine.id] });
        expect(snapshot(homeB.serverIdentityId!)).toMatchObject({ accountId: 'account-b', executionEligibleMachineIds: [machine.id] });
    }); });
    await act(async () => recordMachineRequestFailed({ ...scopeA, machineId: machine.id }));
    expect(snapshot(homeA.serverIdentityId)).toMatchObject({ executionEligibleMachineIds: [] });
    expect(snapshot(homeB.serverIdentityId)).toMatchObject({ executionEligibleMachineIds: [machine.id] });
    expect(network.requests).toEqual([]);
    await hook.unmount();
});
