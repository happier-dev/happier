import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { subscribeStoragePaths } from '@/sync/domains/state/storageSubscriptions';
import { useMachineDaemonReadTargets } from './useMachineDaemonReadTarget';
import { useMachineResourceLiveDemand } from './resources/useMachineResourceLiveDemand';
import { machineResourceStore } from './resources/machineResourceStore';
import { selectMachineVitalsExtras } from '@/components/machines/vitals/machineVitalsPresentation';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';

const scopeStatesByKey = new Map<string, ReadonlyMap<string, {
    binding: { accountId: string; isCurrent: () => boolean; onRetire: () => { dispose(): void } };
    resolution: { kind: 'bound'; scope: { serverId: string; accountId: string } };
}>>();

vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeStates: (serverIds: readonly string[]) => {
        const cacheKey = serverIds.join('\0');
        let cached = scopeStatesByKey.get(cacheKey);
        if (!cached) {
            const binding = {
                accountId: 'owner-acct',
                isCurrent: () => true,
                onRetire: () => ({ dispose() {} }),
            };
            cached = new Map(serverIds.map(serverId => [serverId, {
                binding,
                resolution: { kind: 'bound' as const, scope: { serverId, accountId: 'owner-acct' } },
            }]));
            scopeStatesByKey.set(cacheKey, cached);
        }
        return cached;
    },
}));

vi.mock('@/sync/domains/machines/reachability/useMachinePresenceSummary', () => ({
    useMachinePresenceSummary: () => ({ reachability: 'reachable' }),
    useMachinePresenceSummaries: (_serverId: string | null | undefined, machineIds: readonly string[]) =>
        machineIds.map(() => ({ reachability: 'reachable' as const })),
}));

vi.mock('@/utils/runtime/useHostActivelyViewed', () => ({
    useHostActivelyViewed: () => true,
}));

vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', () => ({
    useLayoutPresentationActive: () => true,
}));

describe('UI machine fleet & monitoring pass 2 cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('uses markChangedStorageKeys in machines.ts so updating 1 of 25 machines visits O(1) child keys instead of O(N)', () => {
        const serverId = getActiveServerSnapshot().serverId;
        const machines = Array.from({ length: 25 }, (_, i) =>
            createMachineFixture({ id: `m-${i}`, seq: 1, active: true, daemonStateVersion: 1 }),
        );
        storage.getState().applyMachines(machines, true, { sourceServerId: serverId });

        const woken: string[] = [];
        const unsubs = machines.map(m => subscribeStoragePaths(
            [['state', 'machines', m.id], ['state', 'machineRecordsByServerId', serverId, m.id]],
            () => woken.push(m.id),
        ));

        try {
            const reflectGet = vi.spyOn(Reflect, 'get');
            const updated = createMachineFixture({
                id: 'm-0',
                seq: 2,
                active: true,
                daemonStateVersion: 2,
                daemonState: { status: 'running' },
            });
            storage.getState().applyMachines([updated], false, { sourceServerId: serverId });

            const nextMachines = storage.getState().machines;
            const nextScopedRecords = storage.getState().machineRecordsByServerId[serverId];
            const machinesReads = reflectGet.mock.calls.filter(([target]) => target === nextMachines).length;
            const scopedRecordReads = reflectGet.mock.calls.filter(([target]) => target === nextScopedRecords).length;

            expect(woken).toEqual(['m-0']);
            // With markChangedStorageKeys, publishStoragePaths visits only changed key 'm-0' (1), not all 25 subscribed keys
            expect(machinesReads).toBeLessThanOrEqual(2);
            expect(scopedRecordReads).toBeLessThanOrEqual(2);
        } finally {
            for (const unsub of unsubs) unsub();
        }
    });

    it('preserves identity in useMachineDaemonReadTargets across repeated renders for N > 1 machines (0% WeakMap miss)', async () => {
        const machineIds = Array.from({ length: 15 }, (_, i) => `fleet-m-${i}`);
        const snapshots: Array<ReturnType<typeof useMachineDaemonReadTargets>> = [];
        function Harness({ tick }: { tick: number }) {
            void tick;
            const targets = useMachineDaemonReadTargets({ serverId: 'home-a', machineIds });
            snapshots.push(targets);
            return null;
        }

        const screen = await renderScreen(<Harness tick={0} />);
        try {
            for (let tick = 1; tick <= 4; tick++) {
                await screen.update(<Harness tick={tick} />);
            }
            expect(snapshots.length).toBeGreaterThanOrEqual(5);
            const baseline = snapshots[0]!;
            const latest = snapshots.at(-1)!;
            expect(latest).toBe(baseline);
            for (let i = 0; i < machineIds.length; i++) {
                expect(latest[i]).toBe(baseline[i]);
                expect(latest[i]!.key).toBe(baseline[i]!.key);
            }
        } finally {
            await screen.unmount();
        }
    });

    it('does not tear down and re-subscribe storage on every vitals tick when inline machineKeys array is passed to useMachineResourceLiveDemand', async () => {
        const demandSpy = vi.spyOn(machineResourceStore, 'demand').mockImplementation(() => () => {});
        const subscribeSpy = vi.spyOn(storage, 'subscribe');

        function Harness({ tick }: { tick: number }) {
            // Mirrors useMachineVitalsOverview.ts:24 passing an inline array literal each render
            useMachineResourceLiveDemand(
                [{ serverId: 'home-a', machineId: 'm-0', expectedAccountId: 'owner-acct', daemonStateVersion: 1 }],
                { detail: 'overview' },
            );
            void tick;
            return null;
        }

        const screen = await renderScreen(<Harness tick={0} />);
        try {
            expect(demandSpy).toHaveBeenCalledTimes(1);
            const initialSubscribes = subscribeSpy.mock.calls.length;
            for (let tick = 1; tick <= 8; tick++) {
                await act(async () => {
                    await screen.update(<Harness tick={tick} />);
                });
            }
            // Zero subscription teardowns/re-inserts across 8 re-renders with equal inline keys
            expect(subscribeSpy.mock.calls.length).toBe(initialSubscribes);
        } finally {
            await screen.unmount();
        }
    });

    it('scans only the trailing 30s window in selectMachineVitalsExtras instead of copying/reversing 3,600 1h samples', () => {
        const makeSample = (sampledAt: number, extras?: Partial<MachineVitalsSampleV1>): MachineVitalsSampleV1 => ({
            v: 1,
            sampledAt,
            intervalMs: 1_000,
            cpu: { reported: true, busyPct: 25 },
            memory: {
                reported: true,
                totalBytes: 1000,
                availableBytes: 500,
                usedBytes: 500,
                pressure: { level: 'calm', source: 'psi' },
            },
            disk: { reported: true, volumes: [] },
            network: { reported: true, rxBps: 0, txBps: 0 },
            ...extras,
        });
        const base = 10_000_000;
        const rawSamples = Array.from({ length: 3_600 }, (_, i) =>
            makeSample(base + i * 1_000, i === 3_590 ? { thermal: { state: 'nominal' } } : undefined),
        );
        const latest = makeSample(base + 3_600 * 1_000);
        let elementReads = 0;
        const trackedSamples = new Proxy(rawSamples, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) elementReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });

        const extras = selectMachineVitalsExtras(latest, trackedSamples);

        expect(extras.thermal).toEqual({ state: 'nominal' });
        // Chronological backward scan reads <= 40 trailing elements (not all 3,600 via reverse+filter)
        expect(elementReads).toBeLessThanOrEqual(40);
    });
});
