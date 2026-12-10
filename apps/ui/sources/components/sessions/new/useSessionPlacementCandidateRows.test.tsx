import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, createMachineFixture, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { useSessionPlacementCandidateRows } = await import('./useSessionPlacementCandidateRows');

describe('useSessionPlacementCandidateRows', () => {
    afterEach(standardCleanup);

    it('reclassifies only the changed checkout Machine and ignores another Home with the same id', async () => {
        const previous = storage.getState();
        const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const scope = { serverId: getActiveServerId(), accountId: 'placement-count-owner' };
        const foreign = { serverId: 'placement-count-foreign', accountId: 'placement-count-other' };
        const machines = Array.from({ length: 128 }, (_, index) =>
            createMachineFixture({ id: `checkout-${index}`, activeAt: Date.now() }));
        const candidates = machines.map(machine => ({
            projectKey: { id: machine.id }, serverId: scope.serverId, machineId: machine.id, rootPath: '/h/app', reachable: true, worktrees: [],
        }));
        await publishMachineInventoryForTest(scope, machines);
        await publishMachineInventoryForTest(foreign, [machines[0]!]);
        const readiness = vi.spyOn(await import('@/sync/domains/machines/identity/resolveMachineSpawnReadiness'), 'resolveMachineSpawnReadiness');
        const hook = await renderHook(() => useSessionPlacementCandidateRows(candidates));
        const publish = (target: typeof scope, displayName: string) => act(async () => {
            const row = storage.getState().machineRecordsByServerId[target.serverId]![machines[0]!.id]!;
            storage.getState().applyMachines([{ ...row, metadataVersion: row.metadataVersion + 1,
                metadata: { ...row.metadata!, displayName } }], false,
            { sourceServerId: target.serverId, sourceAccountId: target.accountId });
        });
        try {
            readiness.mockClear();
            await publish(scope, 'Renamed checkout');
            const local = readiness.mock.calls.length;
            const next = hook.getCurrent();
            readiness.mockClear();
            await publish(foreign, 'Foreign checkout');
            expect({ local, foreign: readiness.mock.calls.length }).toEqual({ local: 1, foreign: 0 });
            expect(next.find(row => row.index === 0)?.subtitle).toContain('Renamed checkout');
            expect(hook.getCurrent()).toBe(next);
        } finally { await hook.unmount(); readiness.mockRestore(); storage.setState(previous, true); }
    });

    it('names a Machine as soon as its list answers, and an unrelated publication changes nothing', async () => {
        const previous = storage.getState();
        const serverId = 'server-1';
        const machine = createMachineFixture({ id: 'machine-1', activeAt: Date.now(),
            metadata: { host: 'studio', platform: 'darwin', happyCliVersion: '1', happyHomeDir: '/h/.happier', homeDir: '/h', displayName: 'Studio' } });
        const candidates = [{ projectKey: { id: 'app' }, serverId, machineId: machine.id, rootPath: '/h/app', reachable: true, worktrees: [] }];
        let renders = 0;
        try {
            await act(async () => { storage.setState({ machineListByServerId: { [serverId]: [] }, machineListStatusByServerId: { [serverId]: 'loading' } }); });
            const hook = await renderHook(() => { renders += 1; return useSessionPlacementCandidateRows(candidates); });
            expect(hook.getCurrent()[0]).toMatchObject({ title: 'app', availability: 'unknown' });
            await act(async () => { storage.setState({ machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' } }); });
            await flushHookEffects();
            expect(hook.getCurrent()[0]?.subtitle).toContain('Studio');
            const settled = hook.getCurrent();
            const settledRenders = renders;
            await act(async () => { storage.setState({ machineListStatusByServerId: { [serverId]: 'idle', other: 'idle' } }); });
            await flushHookEffects();
            expect(hook.getCurrent()).toBe(settled);
            expect(renders).toBe(settledRenders);
        } finally { storage.setState(previous); }
    });

    it('drops a removed Machine\'s checkout from what the active Home offers, unless the draft already names it (owner ruling 11-08)', async () => {
        const previous = storage.getState();
        const { getActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const serverId = getActiveServerId();
        const live = createMachineFixture({ id: 'machine-live', activeAt: Date.now() });
        const removed = createMachineFixture({ id: 'machine-removed', activeAt: Date.now(), revokedAt: 1,
            metadata: { host: 'old', platform: 'linux', happyCliVersion: '1', happyHomeDir: '/o/.happier', homeDir: '/o', displayName: 'Old box' } });
        const candidates = [
            { projectKey: { id: 'past' }, serverId, machineId: removed.id, rootPath: '/o/past', reachable: true, worktrees: [] },
            { projectKey: { id: 'app' }, serverId, machineId: live.id, rootPath: '/h/app', reachable: true, worktrees: [] },
        ];
        try {
            await act(async () => { storage.setState({ machines: { [live.id]: live, [removed.id]: removed },
                machineListByServerId: { [serverId]: [live, removed] }, machineListStatusByServerId: { [serverId]: 'idle' } }); });
            const offered = await renderHook(() => useSessionPlacementCandidateRows(candidates));
            expect(offered.getCurrent().map(row => row.index)).toEqual([1]);
            const current = await renderHook(() => useSessionPlacementCandidateRows(candidates, 0));
            expect(current.getCurrent().map(row => [row.index, row.subtitle])).toEqual([
                [1, expect.any(String)], [0, 'Removed machine · Old box · ~/past'],
            ]);
        } finally { storage.setState(previous); }
    });

    it('reads nothing without candidates and returns one stable empty list', async () => {
        const hook = await renderHook(() => useSessionPlacementCandidateRows(undefined));
        const first = hook.getCurrent();
        expect(first).toEqual([]);
        await act(async () => { storage.setState({ machineListStatusByServerId: { unrelated: 'loading' } }); });
        expect(hook.getCurrent()).toBe(first);
    });
});
