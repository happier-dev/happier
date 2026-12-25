import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { selectActiveTestHomeForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';

import { createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineResourceFleetAttention } from './useMachineResourceFleetAttention';

const before = storage.getState();
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
// Mounting this always-on selector must not contact the daemon transport.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: transport.rpc }));
afterEach(() => { standardCleanup(); storage.setState(before); transport.rpc.mockClear(); vi.useRealTimers(); vi.unstubAllEnvs(); });

function resourceMachine(id: string, level: 'calm' | 'look' | 'needs_you', overrides: Partial<Machine> = {}) {
    return createMachineFixture({ id, activeAt: Date.now(), daemonState: {
        resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
            attention: { level, reasons: level === 'calm' ? [] : [{
                key: 'memory', metric: 'memory', kind: 'memory_pressure', since: 1, level,
                pressure: level === 'needs_you' ? 'critical' : 'elevated', swapping: false,
            }] },
        },
    }, ...overrides });
}

async function setMachines(machines: Machine[]) {
    const serverId = getActiveServerSnapshot().serverId;
    await publishMachineInventoryForTest({ serverId, accountId: 'resource-account' }, machines);
    return serverId;
}

describe('always-on Machine resource attention', () => {
    it('does no attention collection, parsing or naming for unchanged facts across 148 Machines', async () => {
        const fixture = Array.from({ length: 148 }, (_, index) => resourceMachine(`quiet-${index}`, index === 0 ? 'needs_you' : 'calm'));
        const serverId = getActiveServerSnapshot().serverId;
        await publishMachineInventoryForTest({ serverId, accountId: 'resource-account' }, fixture);
        const collectors = await import('@/components/machines/attention/collectMachineAttention');
        const sentences = await import('@/components/machines/summary/machineResourceSentences');
        const machineNames = await import('@/utils/sessions/machineDisplayNames');
        const collect = vi.spyOn(collectors, 'collectMachineAttention');
        const parse = vi.spyOn(sentences, 'readMachinePublishedResources');
        const names = vi.spyOn(machineNames, 'resolveMachineDisplayNameParts');
        const reachability = await import('@/sync/domains/machines/reachability/machineReachability');
        const reachable = vi.spyOn(reachability, 'isMachineReachable');
        const hook = await renderHook(() => useMachineResourceFleetAttention());
        let rootPublications = 0;
        const stop = storage.subscribe(() => { rootPublications += 1; });
        try {
            expect(hook.getCurrent().needsYou).toEqual([{ serverId, machineId: fixture[0]!.id }]);
            const snapshot = hook.getCurrent();
            collect.mockClear(); parse.mockClear(); names.mockClear(); reachable.mockClear();
            const quiet = storage.getState().machineListByServerId[serverId]!.find(row => row.id === fixture[1]!.id)!;
            await act(async () => storage.getState().applyMachineActivityUpdates(
                [{ id: quiet.id, active: true, activeAt: Date.now() + 1 }], { sourceServerId: serverId, sourceAccountId: 'resource-account' }));
            expect(reachable.mock.calls.map(([, machine]) => machine?.id)).toEqual([quiet.id]);
            expect(parse).not.toHaveBeenCalled();
            expect(hook.getCurrent()).toBe(snapshot);
            for (let index = 1; index <= 20; index += 1) await act(async () => {
                const machine = storage.getState().machineListByServerId[serverId]!.find(row => row.id === fixture[0]!.id)!;
                storage.getState().applyMachineActivityUpdates([{ id: machine.id, active: true, activeAt: Date.now() + index }], { sourceServerId: serverId });
                storage.getState().applyMachines([{ ...machine, metadataVersion: machine.metadataVersion + 1,
                    metadata: { ...machine.metadata!, happyCliVersion: `unrelated-${index}` },
                }], false, { sourceServerId: serverId });
            });
            expect(rootPublications).toBeGreaterThanOrEqual(20);
            console.info('PERF_MACT_ATTENTION_COUNTS', JSON.stringify({ machines: fixture.length, arrivals: 20,
                rootPublications, collections: collect.mock.calls.length, parses: parse.mock.calls.length, names: names.mock.calls.length }));
            expect(collect).not.toHaveBeenCalled();
            expect(parse).not.toHaveBeenCalled();
            expect(names).not.toHaveBeenCalled();
            expect(hook.getCurrent()).toBe(snapshot);

            await act(async () => storage.getState().applyMachines([resourceMachine(fixture[0]!.id, 'calm')], false, { sourceServerId: serverId }));
            expect(collect).toHaveBeenCalledTimes(1);
            expect(hook.getCurrent().needsYou).toEqual([]);
            expect(names).not.toHaveBeenCalled();
            collect.mockClear();
            const key = JSON.stringify([serverId, quiet.id]);
            const target = { serverId, accountId: 'resource-account', machineId: quiet.id };
            reachable.mockClear();
            await act(async () => reachability.recordMachineRequestFailed(target));
            expect(new Set(reachable.mock.calls.map(([, machine]) => machine?.id))).toEqual(new Set([quiet.id]));
            expect(hook.getCurrent().reportingMachineKeys).not.toContain(key);
            await act(async () => reachability.recordMachineRequestSucceeded(target));
            expect(hook.getCurrent().reportingMachineKeys).toContain(key);
        } finally { stop(); await hook.unmount(); collect.mockRestore(); parse.mockRestore(); names.mockRestore(); reachable.mockRestore(); }
    });

    it('leaves the rail heading and counts held on an unrelated Machine replacement', async () => {
        const fixture = Array.from({ length: 400 }, (_, index) =>
            resourceMachine(`rail-${index}`, index === 0 ? 'needs_you' : 'calm'));
        const serverId = await setMachines(fixture);
        const foreign = { serverId: 'foreign-rail-home', accountId: 'other-owner' };
        await publishMachineInventoryForTest(foreign, [resourceMachine('rail-399', 'calm')]);
        const sentences = await import('@/components/machines/summary/machineResourceSentences');
        const reachability = await import('@/sync/domains/machines/reachability/machineReachability');
        const { useMachinesRailSignal } = await import('@/components/navigation/shell/appRail/useMachinesRailSignal');
        const collectors = await import('@/components/machines/attention/collectMachineAttention');
        const facts = vi.spyOn(collectors, 'readMachineAttentionRowInputs');
        const parse = vi.spyOn(sentences, 'readMachinePublishedResources');
        const presence = vi.spyOn(reachability, 'resolveMachineFleetPresence');
        const hook = await renderHook(() => useMachinesRailSignal());
        try {
            const before = hook.getCurrent();
            expect(before.level).toBe('needs_you');
            expect(before.detail).toBeTruthy();
            facts.mockClear();
            const foreignRow = storage.getState().machineRecordsByServerId[foreign.serverId]!['rail-399']!;
            await act(async () => storage.getState().applyMachines([{
                ...foreignRow, metadataVersion: foreignRow.metadataVersion + 1,
                metadata: { ...foreignRow.metadata!, happyCliVersion: 'foreign edit' },
            }], false, { sourceServerId: foreign.serverId, sourceAccountId: foreign.accountId }));
            await act(async () => storage.getState().applyMachines([resourceMachine('foreign-join', 'calm')], false,
                { sourceServerId: foreign.serverId, sourceAccountId: foreign.accountId }));
            expect(storage.getState().machineRecordsByServerId[foreign.serverId]!['foreign-join']).toBeTruthy();
            expect(hook.getCurrent()).toBe(before);
            expect(facts).not.toHaveBeenCalled();

            parse.mockClear(); presence.mockClear();
            const row = storage.getState().machineRecordsByServerId[serverId]!['rail-399']!;
            await act(async () => storage.getState().applyMachines([{
                ...row, metadataVersion: row.metadataVersion + 1, metadata: { ...row.metadata!, happyCliVersion: 'unrelated' },
            }], false, { sourceServerId: serverId, sourceAccountId: 'resource-account' }));
            expect(hook.getCurrent()).toBe(before);
            expect({ titleParses: parse.mock.calls.length, presenceVisits: presence.mock.calls.length })
                .toEqual({ titleParses: 0, presenceVisits: 1 });
            parse.mockClear(); presence.mockClear();
            const other = storage.getState().machineRecordsByServerId[foreign.serverId]!['rail-399']!;
            await act(async () => storage.getState().applyMachines([{
                ...other, daemonStateVersion: other.daemonStateVersion + 1, daemonState: resourceMachine(other.id, 'needs_you').daemonState,
            }], false, { sourceServerId: foreign.serverId, sourceAccountId: foreign.accountId }));
            expect(storage.getState().machineRecordsByServerId[foreign.serverId]![other.id]).not.toBe(other);
            expect(hook.getCurrent()).toBe(before);
            expect({ titleParses: parse.mock.calls.length, presenceVisits: presence.mock.calls.length })
                .toEqual({ titleParses: 0, presenceVisits: 0 });
        } finally { await hook.unmount(); facts.mockRestore(); parse.mockRestore(); presence.mockRestore(); }
    });

    it('keeps ranked detail keyed for Fleet without building ordered entries', async () => {
        const fixtures = [resourceMachine('keyed-attention', 'needs_you'), resourceMachine('keyed-sibling', 'calm')];
        const serverId = getActiveServerSnapshot().serverId;
        const { publishMachineInventoryForTest: publishInventory } = await import('@/dev/testkit/harness/machinePresence');
        await publishInventory({ serverId, accountId: 'resource-account' }, fixtures);
        const { useMachineAttention } = await import('./useMachineAttention');
        const groups = [{ serverId, accountScope: { serverId, accountId: 'resource-account' },
            serverName: '', status: 'idle' as const, machines: storage.getState().machineListByServerId[serverId] ?? [] }];
        const hook = await renderHook(() => useMachineAttention(groups, 'reasons'));
        try {
            const snapshot = hook.getCurrent();
            expect(snapshot.rankedKeys).toHaveLength(1);
            expect(snapshot.entriesByKey.get(snapshot.rankedKeys[0]!)?.machineId).toBe('keyed-attention');
            expect(snapshot.guardEntries).toHaveLength(0);
            expect(snapshot.lookKeys).toHaveLength(0);
        } finally { await hook.unmount(); }
    });

    it('holds named look order across a limit receipt and preserves the keyed detail', async () => {
        const at = Date.now();
        const limit = (used: number, since = 5) => ({ level: 'needs_you', reasons: [{ kind: 'limit_reached',
            key: 'limit', level: 'needs_you', metric: 'limits', limit: 'files', used, max: 2, since }] });
        const machines = Array.from({ length: 400 }, (_, index) => {
            const base = resourceMachine(`named-mixed-${String(index).padStart(3, '0')}`, 'calm');
            return { ...base, presenceProtocolVersion: 1 as const, active: index < 41, activeAt: index < 41 ? at : at - 86_400_000,
                daemonState: { ...base.daemonState, ...(index === 40 ? { managedServices: { failing: 2 } } : {}),
                    resources: { ...base.daemonState.resources, ...(index < 40 ? { attention: limit(3) } : {}) } } };
        });
        const serverId = getActiveServerSnapshot().serverId;
        const { publishMachineInventoryForTest: publishInventory } = await import('@/dev/testkit/harness/machinePresence');
        await publishInventory({ serverId, accountId: 'resource-account' }, machines);
        const scope = { sourceServerId: serverId, sourceAccountId: 'resource-account' };
        const { useMachineAttention } = await import('./useMachineAttention');
        const sentences = await import('@/components/machines/summary/machineResourceSentences');
        const read = await import('@/components/machines/attention/collectMachineAttention');
        const groupReader = await import('@/components/machines/attention/machineAttentionGroupReader');
        const createReader = groupReader.createMachineAttentionGroupReader;
        const projectionVisits: string[] = [];
        const visit = vi.spyOn(groupReader, 'createMachineAttentionGroupReader').mockImplementation((...args) => {
            const readGroup = createReader(...args);
            return (...inputs) => {
                const snapshot = readGroup(...inputs);
                const rows = new Proxy(snapshot.rows, { get(target, property) {
                    if (property === Symbol.iterator) return function* () {
                        for (const row of target) {
                            projectionVisits.push(row[0]);
                            yield row;
                        }
                    };
                    const value: unknown = Reflect.get(target, property, target);
                    return typeof value === 'function' ? value.bind(target) : value;
                } });
                return { ...snapshot, rows };
            };
        });
        const inputs = vi.spyOn(read, 'readMachineAttentionRowInputs');
        const compare = vi.spyOn(sentences, 'compareMachineAttentionRanks');
        const groups = [{ serverId, accountScope: { serverId, accountId: 'resource-account' },
            serverName: '', status: 'idle' as const, machines: storage.getState().machineListByServerId[serverId] ?? [] }];
        const hook = await renderHook(() => useMachineAttention(groups));
        const key = (index: number) => JSON.stringify([serverId, machines[index]!.id]);
        const push = (index: number, attention: ReturnType<typeof limit>) => {
            const machine = storage.getState().machineRecordsByServerId[serverId]![machines[index]!.id]!;
            return storage.getState().applyMachines([{ ...machine, daemonStateVersion: machine.daemonStateVersion + 1,
                daemonState: { ...machine.daemonState, resources: { ...machine.daemonState.resources, attention } } }], false, scope);
        };
        try {
            const initial = hook.getCurrent();
            expect.soft(initial.rankedKeys).toEqual(machines.slice(0, 40).map((_, index) => key(index)));
            expect.soft(initial.lookKeys).toEqual(machines.slice(0, 41).map((_, index) => key(index)));
            expect.soft(initial.entriesByKey?.size).toBe(41);
            expect.soft(initial.firstUrgent?.machineId).toBe(machines[0]!.id);
            expect.soft(initial.firstReportingMachineKey).toBe(key(0));
            inputs.mockClear(); compare.mockClear(); projectionVisits.length = 0;
            await act(async () => push(39, limit(4)));
            const current = hook.getCurrent();
            expect.soft(inputs.mock.calls.map(([machine]) => machine.id)).toEqual([machines[39]!.id]);
            expect.soft(projectionVisits, 'named reads only visit look subjects').toEqual(machines.slice(0, 41).map(machine => machine.id));
            expect.soft(compare).not.toHaveBeenCalled();
            expect.soft(current.lookKeys).toBe(initial.lookKeys);
            expect.soft(current.entriesByKey?.get(key(39))?.attention.reasons[0]).toMatchObject({ used: 4 });
            expect.soft(current.entriesByKey?.get(key(0))).toBe(initial.entriesByKey?.get(key(0)));
            await act(async () => push(39, limit(4, 1)));
            expect.soft(hook.getCurrent().lookKeys[0]).toBe(key(39));
            expect.soft(hook.getCurrent().firstUrgent?.machineId).toBe(machines[0]!.id);
            expect.soft(compare).toHaveBeenCalled();
        } finally { await hook.unmount(); inputs.mockRestore(); compare.mockRestore(); visit.mockRestore(); }
    });

    it('updates the fleet title that names a singleton after its disk label changes', async () => {
        const base = resourceMachine('studio', 'calm');
        const disk = (volumeLabel: string) => ({ level: 'look', reasons: [{ kind: 'disk_nearly_full', key: 'disk',
            metric: 'disk', level: 'look', since: 1, volumeId: 'data', volumeLabel }] });
        const machine = { ...base, daemonState: { ...base.daemonState, resources: { ...base.daemonState.resources, attention: disk('/older') } } };
        const serverId = getActiveServerSnapshot().serverId;
        const { publishMachineInventoryForTest: publishInventory } = await import('@/dev/testkit/harness/machinePresence');
        await publishInventory({ serverId, accountId: 'resource-account' }, [machine]);
        const { useMachineAttention } = await import('./useMachineAttention');
        const { describeFleetTitle } = await import('@/components/machines/summary/machineResourceSentences');
        const groups = [{ serverId, accountScope: { serverId, accountId: 'resource-account' },
            serverName: '', status: 'idle' as const, machines: storage.getState().machineListByServerId[serverId] ?? [] }];
        const hook = await renderHook(() => useMachineAttention(groups));
        const sentences = () => {
            const { lookKeys, entriesByKey, reportingCount } = hook.getCurrent();
            return describeFleetTitle({ reportingCount, lookCount: lookKeys?.length, lookSubject: entriesByKey?.get(lookKeys[0]!) });
        };
        try {
            const previous = hook.getCurrent().lookKeys;
            expect(sentences()).toContain('/older');
            await act(async () => storage.getState().applyMachines([{ ...machine, daemonStateVersion: machine.daemonStateVersion + 1,
                daemonState: { ...machine.daemonState, resources: { ...machine.daemonState.resources, attention: disk('/newer') } } }],
            false, { sourceServerId: serverId, sourceAccountId: 'resource-account' }));
            expect(hook.getCurrent().lookKeys).toBe(previous);
            expect(sentences()).toContain('/newer');
        } finally { await hook.unmount(); }
    });

    it('keeps named attention quiet while preserving renamed Machines and action details', async () => {
        const fixtures = [resourceMachine('named-attention', 'needs_you'), resourceMachine('named-sibling', 'calm')];
        const serverId = getActiveServerSnapshot().serverId;
        await publishMachineInventoryForTest({ serverId, accountId: 'resource-account' }, fixtures);
        const { useMachineAttention } = await import('./useMachineAttention');
        const collectors = await import('@/components/machines/attention/collectMachineAttention');
        const namesModule = await import('@/utils/sessions/machineDisplayNames');
        const collect = vi.spyOn(collectors, 'collectMachineAttention');
        const names = vi.spyOn(namesModule, 'resolveMachineDisplayNameParts');
        const hook = await renderHook(() => useMachineAttention([{ serverId, accountScope: { serverId, accountId: 'resource-account' },
            serverName: '', status: 'idle', machines: storage.getState().machineListByServerId[serverId] ?? [],
        }]));
        try {
            expect(hook.getCurrent().entriesByKey.size).toBe(1);
            const snapshot = hook.getCurrent();
            collect.mockClear(); names.mockClear();
            await act(async () => {
                const machine = storage.getState().machineListByServerId[serverId]![0]!;
                storage.getState().applyMachineActivityUpdates([{ id: machine.id, active: true, activeAt: Date.now() + 1 }], { sourceServerId: serverId });
                storage.getState().applyMachines([{ ...machine, metadataVersion: machine.metadataVersion + 1,
                    metadata: { ...machine.metadata!, happyCliVersion: 'unrelated-version' },
                }], false, { sourceServerId: serverId });
            });
            await hook.rerender();
            expect(hook.getCurrent()).toBe(snapshot);
            expect(collect).not.toHaveBeenCalled();
            expect(names).not.toHaveBeenCalled();
            await act(async () => {
                const machine = storage.getState().machineListByServerId[serverId]![0]!;
                storage.getState().applyMachines([{ ...machine, metadataVersion: machine.metadataVersion + 1,
                    metadata: { ...machine.metadata!, displayName: 'Renamed attention Machine' },
                    daemonState: { ...machine.daemonState, resources: { ...machine.daemonState.resources,
                        lastAutomaticAction: { at: 42, kind: 'stopped_service', entryId: 'acted', undoable: true,
                            facts: { rule: 'left_behind', count: 3 } },
                    } },
                }], false, { sourceServerId: serverId });
            });
            expect(collect).toHaveBeenCalledTimes(1);
            expect(names).toHaveBeenCalledTimes(1);
            expect(hook.getCurrent().entriesByKey.get(JSON.stringify([serverId, fixtures[0]!.id])))
                .toMatchObject({ name: 'Renamed attention Machine', lastAutomaticAction: { at: 42, kind: 'stopped_service', facts: { count: 3 } } });
        } finally { await hook.unmount(); collect.mockRestore(); names.mockRestore(); }
    });

    it('withdraws attention when the active Account scope retires', async () => {
        const serverId = await setMachines([resourceMachine('retired-attention', 'needs_you')]);
        const hook = await renderHook(() => useMachineResourceFleetAttention());
        try {
            expect(hook.getCurrent().needsYou).toEqual([{ serverId, machineId: 'retired-attention' }]);
            await act(async () => storage.setState({ profileScope: null }));
            expect(hook.getCurrent()).toMatchObject({ accountScope: null, needsYou: [], look: [], reportingMachineKeys: [] });
        } finally { await hook.unmount(); }
    });

    it('does not read active fleet resources for foreign Home arrivals', async () => {
        let resourceReads = 0;
        const fixture = Array.from({ length: 128 }, (_, index) => new Proxy(
            resourceMachine(`active-${index}`, index === 0 ? 'needs_you' : 'calm'),
            { get(target, property, receiver) {
                if (property === 'daemonState') resourceReads += 1;
                return Reflect.get(target, property, receiver);
            } },
        ));
        const serverId = await setMachines(fixture);
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useMachineResourceFleetAttention(); });
        try {
            expect(resourceReads).toBeGreaterThan(0);
            const summary = hook.getCurrent();
            const beforeRenders = renders;
            resourceReads = 0;
            for (let index = 0; index < 8; index += 1) await act(async () => {
                storage.getState().applyMachines([resourceMachine(`foreign-${index}`, 'calm')], false,
                    { sourceServerId: 'foreign-home' });
            });
            console.info('PERF_D4_FLEET_COUNTS', JSON.stringify({ activeMachines: fixture.length, foreignArrivals: 8,
                resourceReads, renders: renders - beforeRenders }));
            expect(hook.getCurrent()).toBe(summary);
            expect(renders).toBe(beforeRenders);
            expect(resourceReads).toBe(0);
        } finally { await hook.unmount(); }
    });

    it('suppresses equal payloads at the canonical Machine producer', async () => {
        const fixture = Array.from({ length: 128 }, (_, index) => resourceMachine(`active-${index}`, 'calm'));
        const serverId = await setMachines(fixture);
        const hook = await renderHook(() => useMachineResourceFleetAttention());
        let notifications = 0;
        const stop = storage.subscribe(() => { notifications += 1; });
        try {
            const summary = hook.getCurrent();
            for (let index = 0; index < 8; index += 1) await act(async () => {
                storage.getState().applyMachines(structuredClone(fixture), true, { sourceServerId: serverId });
            });
            expect(notifications).toBe(0);
            expect(hook.getCurrent()).toBe(summary);
        } finally { stop(); await hook.unmount(); }
    });

    it('holds the snapshot across repeated React reads until the server publishes offline presence', async () => {
        vi.useFakeTimers();
        const now = Date.now();
        vi.setSystemTime(now);
        const serverId = await setMachines([resourceMachine('expires', 'needs_you', { activeAt: now - 59_500, presenceProtocolVersion: 1 })]);
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useMachineResourceFleetAttention(); });
        const snapshot = hook.getCurrent();
        expect(snapshot.needsYou).toEqual([{ serverId, machineId: 'expires' }]);
        // A busy browser can cross the lease between React's consistency reads,
        // before the queued shared-clock callback is allowed to run.
        vi.setSystemTime(now + 501);
        await hook.rerender();
        expect(hook.getCurrent()).toBe(snapshot);
        const settledRenders = renders;
        await act(async () => {
            for (let index = 0; index < 10; index += 1) storage.setState({ isDataReady: index % 2 === 0 });
        });
        expect(renders).toBe(settledRenders);
        await act(async () => { await vi.advanceTimersByTimeAsync(501); });
        expect(hook.getCurrent()).toBe(snapshot);
        await act(async () => storage.getState().applyMachineActivityUpdates([{ id: 'expires', active: false, activeAt: now }], { sourceServerId: serverId }));
        expect(hook.getCurrent().needsYou).toEqual([]);
        expect(hook.getCurrent()).not.toBe(snapshot);
        expect(renders).toBe(settledRenders + 1);
        await hook.unmount();
    });
    it('withdraws held attention on the exact offline push without another RPC', async () => {
        vi.useFakeTimers();
        const now = Date.now();
        vi.setSystemTime(now);
        const serverId = await setMachines([resourceMachine('expires', 'needs_you', { activeAt: now - 59_500, presenceProtocolVersion: 1 })]);
        const hook = await renderHook(() => useMachineResourceFleetAttention());
        await vi.waitFor(() => expect(hook.getCurrent().needsYou).toEqual([{ serverId, machineId: 'expires' }]));
        await act(async () => { await vi.advanceTimersByTimeAsync(501); });
        expect(hook.getCurrent().needsYou).toEqual([{ serverId, machineId: 'expires' }]);
        await act(async () => storage.getState().applyMachineActivityUpdates([{ id: 'expires', active: false, activeAt: now }], { sourceServerId: serverId }));
        expect(hook.getCurrent().needsYou).toEqual([]);
        expect(hook.getCurrent().headline).toBeNull();
        expect(transport.rpc).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('reads published attention while excluding offline, revoked, replaced and another Home', async () => {
        const serverId = await setMachines([
            resourceMachine('needs', 'needs_you'), resourceMachine('look', 'look'),
            resourceMachine('offline', 'needs_you', { active: false, activeAt: 1 }),
            resourceMachine('revoked', 'needs_you', { revokedAt: 1 }),
            resourceMachine('replaced', 'needs_you', { replacedByMachineId: 'needs' }),
            resourceMachine('locked', 'needs_you', { availability: { kind: 'locked', reason: 'decryption_failed' } }),
            resourceMachine('acted', 'calm', { daemonState: { resources: {
                ...resourceMachine('acted', 'calm').daemonState.resources,
                lastAutomaticAction: { at: 8, kind: 'stopped_session', entryId: 'entry', undoable: true,
                    facts: { rule: 'memory_guard', freedBytes: 20 } },
            } } }),
            // The computer publishes one latest action for everybody; on a borrowed one it can be another person's.
            resourceMachine('borrowed', 'calm', {
                access: { role: 'use', custodian: { accountId: 'other-person', displayName: 'Other' }, resourceMode: 'plain', accessState: 'ready' },
                daemonState: { resources: {
                    ...resourceMachine('borrowed', 'calm').daemonState.resources,
                    lastAutomaticAction: { at: 9, kind: 'stopped_session', entryId: 'theirs', undoable: true,
                        facts: { rule: 'memory_guard', freedBytes: 20 } },
                } },
            }),
        ]);
        storage.setState(state => ({ machineListByServerId: { ...state.machineListByServerId, other: [resourceMachine('other', 'needs_you')] } }));
        const hook = await renderHook(() => useMachineResourceFleetAttention());
        await vi.waitFor(() => expect(hook.getCurrent().needsYou).toEqual([{ serverId, machineId: 'needs' }]));
        expect(hook.getCurrent().look).toMatchObject([{ machineKey: JSON.stringify([serverId, 'look']), reasonKey: 'memory', target: { serverId, machineId: 'look' } }]);
        expect(hook.getCurrent()).toMatchObject({ reportingMachineKeys: ['acted', 'borrowed', 'look', 'needs'].map(id => JSON.stringify([serverId, id])) });
        expect(hook.getCurrent().lastAutomaticAction).toMatchObject({ machineKey: { serverId, machineId: 'acted' }, action: { at: 8 } });
        expect(hook.getCurrent().headline?.machineKey).toEqual({ serverId, machineId: 'needs' });
        expect(transport.rpc).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('retains the summary identity on unrelated metadata and heartbeats, and follows reason changes', async () => {
        const machine = resourceMachine('needs', 'needs_you');
        await setMachines([machine]);
        let renders = 0;
        const hook = await renderHook(() => { renders += 1; return useMachineResourceFleetAttention(); });
        await vi.waitFor(() => expect(hook.getCurrent().needsYou).toHaveLength(1));
        const summary = hook.getCurrent();
        const previousRenders = renders;
        await act(async () => { await setMachines([{ ...machine, metadataVersion: 2, activeAt: Date.now(), daemonState: structuredClone(machine.daemonState) }]); });
        expect(renders).toBe(previousRenders);
        expect(hook.getCurrent()).toBe(summary);
        await act(async () => { await setMachines([resourceMachine('needs', 'calm')]); });
        expect(hook.getCurrent().needsYou).toEqual([]);
        expect(hook.getCurrent().headline).toBeNull();
        await hook.unmount();
    });

    it('reads published attention from a modern unavailable summary without invented host facts', async () => {
        const current = resourceMachine('no-host', 'needs_you');
        const serverId = await setMachines([{ ...current, daemonState: { resources: { v: 1,
            vitals: { state: 'unavailable', reason: 'reader_failed', since: 1 },
            attention: current.daemonState.resources.attention } } }]);
        const hook = await renderHook(() => useMachineResourceFleetAttention());
        await vi.waitFor(() => expect(hook.getCurrent().needsYou).toEqual([{ serverId, machineId: 'no-host' }]));
        expect(hook.getCurrent().headline?.reason).toMatchObject({ kind: 'memory_pressure', pressure: 'critical' });
        expect(hook.getCurrent()).toMatchObject({ reportingMachineKeys: [] });
        expect(transport.rpc).not.toHaveBeenCalled();
        await hook.unmount();
    });
});

// P03-TESTKIT-SERVER: the unconfigured test build seeds no Home; select one through the real owner.
beforeEach(async () => { await selectActiveTestHomeForTests(); });
