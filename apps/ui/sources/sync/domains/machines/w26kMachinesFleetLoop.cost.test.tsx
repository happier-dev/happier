import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { subscribeServerScopedMachineRecords } from '@/sync/store/machineFieldSubscription';
import { useMachineResourceSummary } from './resources/useMachineResourceSummary';
import { useMachineDaemonRevisionObserver } from './useMachineDaemonReadTarget';
import { useMachineMonitoringMode } from './resources/useMachineMonitoringMode';
import {
    clearCachedMachineDoctorSnapshot,
    readCachedMachineDoctorSnapshot,
    writeCachedMachineDoctorSnapshot,
} from '@/components/machines/doctorSnapshot/machineDoctorSnapshotCache';
import {
    prefetchMachineCapabilities,
    subscribeLatestMachineCapabilityCacheState,
} from '@/hooks/server/useMachineCapabilitiesCache';

const machineCapabilitiesDetectMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/ops', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops')>();
    return {
        ...actual,
        machineCapabilitiesDetect: (...args: unknown[]) => machineCapabilitiesDetectMock(...args),
    };
});

const baseline = storage.getState();

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    machineCapabilitiesDetectMock.mockReset();
    storage.setState(baseline, true);
});

describe('W26-K Machines fleet loop cost contracts', () => {
    it('keeps per-machine subscriptions O(1) across a 30-machine fleet on single-machine updates', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const fleetSize = 30;
        const fleet = Array.from({ length: fleetSize }, (_, index) =>
            createMachineFixture({
                id: `w26k-fleet-machine-${String(index).padStart(2, '0')}`,
                daemonStateVersion: 1,
                daemonState: { status: 'running' },
                metadataVersion: 1,
                metadata: {
                    host: `host-${index}`,
                    platform: 'linux',
                    happyCliVersion: '1.0.0',
                    happyHomeDir: `/home/u${index}/.happier`,
                    homeDir: `/home/u${index}`,
                },
            }),
        );
        storage.getState().applyMachines(fleet, true, { sourceServerId: serverId });
        storage.getState().markMachineListSettled(serverId);

        const targetMachine = fleet[0]!;
        const unaffectedMachines = fleet.slice(1);

        // 1. Track raw store listener wakes across all 29 unaffected machines for subscribeServerScopedMachineRecords.
        let targetRecordWakes = 0;
        let unaffectedRecordWakes = 0;
        const stops: Array<() => void> = [];
        stops.push(subscribeServerScopedMachineRecords(
            storage,
            [{ serverId, machineId: targetMachine.id }],
            () => { targetRecordWakes += 1; },
        ));
        for (const machine of unaffectedMachines) {
            stops.push(subscribeServerScopedMachineRecords(
                storage,
                [{ serverId, machineId: machine.id }],
                () => { unaffectedRecordWakes += 1; },
            ));
        }

        // 2. Mount useMachineResourceSummary, useMachineDaemonRevisionObserver, and useMachineMonitoringMode
        //    on the target machine + a sample of unaffected machines, counting selector/observer work.
        let targetRevisionReports = 0;
        let unaffectedRevisionReports = 0;
        let lastTargetRevision: number | undefined;

        const targetSummaryHook = await renderHook(() => {
            useMachineDaemonRevisionObserver(
                { serverId, machineId: targetMachine.id, expectedAccountId: 'acct-1' },
                (version) => { targetRevisionReports += 1; lastTargetRevision = version; },
            );
            return {
                summary: useMachineResourceSummary({ serverId, machineId: targetMachine.id }),
                monitoring: useMachineMonitoringMode({ serverId, machineId: targetMachine.id }),
            };
        });

        const unaffectedSummaryHooks = [];
        for (const machine of unaffectedMachines.slice(0, 10)) {
            unaffectedSummaryHooks.push(await renderHook(() => {
                useMachineDaemonRevisionObserver(
                    { serverId, machineId: machine.id, expectedAccountId: 'acct-1' },
                    () => { unaffectedRevisionReports += 1; },
                );
                return {
                    summary: useMachineResourceSummary({ serverId, machineId: machine.id }),
                    monitoring: useMachineMonitoringMode({ serverId, machineId: machine.id }),
                };
            }));
        }

        // Count how many times resolveServerScopedMachine / store callbacks run on unaffected machines
        // by spying on storage.getState() during a single-machine daemonState push.
        targetRecordWakes = 0;
        unaffectedRecordWakes = 0;
        targetRevisionReports = 0;
        unaffectedRevisionReports = 0;
        const getStateSpy = vi.spyOn(storage, 'getState');

        await act(async () => {
            storage.getState().applyMachines([{
                ...targetMachine,
                daemonStateVersion: 2,
                daemonState: { status: 'running', marker: 'tick-1' },
            }], false, { sourceServerId: serverId });
        });

        const getStateCallsAfterOneUpdate = getStateSpy.mock.calls.length;
        getStateSpy.mockRestore();

        try {
            expect(targetRecordWakes).toBe(1);
            expect(unaffectedRecordWakes).toBe(0);
            expect(targetRevisionReports).toBe(1);
            expect(lastTargetRevision).toBe(2);
            expect(unaffectedRevisionReports).toBe(0);
            // O(1) wake bound: only the 1 updated machine's hooks read state (not all 11 mounted hooks * multiple subscriptions).
            expect(getStateCallsAfterOneUpdate).toBeLessThanOrEqual(12);
            expect(targetSummaryHook.getCurrent().monitoring).toBe('always');
            expect(unaffectedSummaryHooks).toHaveLength(10);

            // Direct storage.setState({ machineListByServerId }) control: must still notify target and not unaffected rows.
            targetRecordWakes = 0;
            unaffectedRecordWakes = 0;
            const currentList = storage.getState().machineListByServerId[serverId]!;
            const nextList = currentList.map((row) =>
                row.id === targetMachine.id
                    ? { ...row, daemonStateVersion: 3, daemonState: { status: 'running', marker: 'tick-2' } }
                    : row,
            );
            await act(async () => {
                storage.setState({
                    machineListByServerId: {
                        ...storage.getState().machineListByServerId,
                        [serverId]: nextList,
                    },
                });
            });
            expect(targetRecordWakes).toBe(1);
            expect(unaffectedRecordWakes).toBe(0);
            expect(lastTargetRevision).toBe(3);
        } finally {
            for (const stop of stops) stop();
        }
    });

    it('memoizes decoded doctor snapshots across a 30-machine fleet with 0 repeat JSON parses and stable identity', () => {
        const serverId = 'w26k-doctor-srv';
        const machineIds = Array.from({ length: 30 }, (_, index) => `w26k-doc-machine-${index}`);
        const baseSnapshot = {
            capturedAt: '2026-04-07T10:11:12.000Z',
            server: {
                activeServerId: serverId,
                serverUrl: 'https://srv.example.test',
                publicServerUrl: 'https://srv.example.test',
                webappUrl: 'https://srv.example.test',
            },
            accountId: 'acct_1',
            settings: {
                activeServerId: serverId,
                servers: [],
                knownAccountIds: ['acct_1'],
            },
        };

        try {
            for (let i = 0; i < machineIds.length; i += 1) {
                writeCachedMachineDoctorSnapshot({
                    serverId,
                    machineId: machineIds[i]!,
                    cachedAt: 1_000 + i,
                    snapshot: baseSnapshot,
                });
            }

            const firstPass = machineIds.map((machineId) =>
                readCachedMachineDoctorSnapshot({ serverId, machineId }),
            );
            expect(firstPass.every((entry) => entry !== null)).toBe(true);

            const parseSpy = vi.spyOn(JSON, 'parse');
            const secondPass = machineIds.map((machineId) =>
                readCachedMachineDoctorSnapshot({ serverId, machineId }),
            );
            const thirdPass = machineIds.map((machineId) =>
                readCachedMachineDoctorSnapshot({ serverId, machineId }),
            );
            const parseCalls = parseSpy.mock.calls.length;
            parseSpy.mockRestore();

            expect(parseCalls).toBe(0);
            for (let i = 0; i < machineIds.length; i += 1) {
                expect(secondPass[i]).toBe(firstPass[i]);
                expect(thirdPass[i]).toBe(firstPass[i]);
            }

            // Real-change control: overwriting or clearing invalidates the memoized entry.
            writeCachedMachineDoctorSnapshot({
                serverId,
                machineId: machineIds[0]!,
                cachedAt: 9_999,
                snapshot: { ...baseSnapshot, capturedAt: '2026-04-08T00:00:00.000Z' },
            });
            const updated = readCachedMachineDoctorSnapshot({ serverId, machineId: machineIds[0]! });
            expect(updated?.cachedAt).toBe(9_999);
            expect(updated).not.toBe(firstPass[0]);

            clearCachedMachineDoctorSnapshot({ serverId, machineId: machineIds[0]! });
            expect(readCachedMachineDoctorSnapshot({ serverId, machineId: machineIds[0]! })).toBeNull();
        } finally {
            for (const machineId of machineIds) {
                clearCachedMachineDoctorSnapshot({ serverId, machineId });
            }
        }
    });

    it('suppresses spurious latest-capability listener notifications on unchanged revalidations across 20 machines', async () => {
        const serverId = 'w26k-caps-srv';
        const machineIds = Array.from({ length: 20 }, (_, index) => `w26k-caps-machine-${index}`);
        let version = '1.2.3';

        machineCapabilitiesDetectMock.mockImplementation(async () => ({
            supported: true,
            response: {
                protocolVersion: 1,
                results: {
                    'cli.claude': {
                        ok: true,
                        checkedAt: 1_700_000_000_000,
                        data: { available: true, version },
                    },
                },
            },
        }));

        const notificationsByMachine = new Map<string, number>();
        const stops = machineIds.map((machineId) => {
            notificationsByMachine.set(machineId, 0);
            return subscribeLatestMachineCapabilityCacheState(
                machineId,
                serverId,
                'cli.claude',
                () => {
                    notificationsByMachine.set(machineId, (notificationsByMachine.get(machineId) ?? 0) + 1);
                },
            );
        });

        try {
            // Initial hydration across 20 machines
            await Promise.all(machineIds.map((machineId) =>
                prefetchMachineCapabilities({
                    machineId,
                    serverId,
                    request: { requests: [{ id: 'cli.claude' }] },
                }),
            ));

            // Reset counters and run an identical revalidation across all 20 machines
            for (const machineId of machineIds) notificationsByMachine.set(machineId, 0);
            await Promise.all(machineIds.map((machineId) =>
                prefetchMachineCapabilities({
                    machineId,
                    serverId,
                    fresh: true,
                    request: { requests: [{ id: 'cli.claude' }] },
                }),
            ));

            const totalSpuriousNotifications = [...notificationsByMachine.values()].reduce((sum, count) => sum + count, 0);
            expect(totalSpuriousNotifications).toBe(0);

            // Real-change control: genuine capability change on machine 0 wakes only machine 0
            version = '1.3.0';
            await prefetchMachineCapabilities({
                machineId: machineIds[0]!,
                serverId,
                fresh: true,
                request: { requests: [{ id: 'cli.claude' }] },
            });
            expect(notificationsByMachine.get(machineIds[0]!)).toBe(1);
            for (const machineId of machineIds.slice(1)) {
                expect(notificationsByMachine.get(machineId)).toBe(0);
            }
        } finally {
            for (const stop of stops) stop();
        }
    });
});
