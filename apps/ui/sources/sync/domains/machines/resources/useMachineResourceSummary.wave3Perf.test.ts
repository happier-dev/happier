import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import type { MachineVitalsSnapshotV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { useMachineDaemonRevisionObserver } from '../useMachineDaemonReadTarget';
import { machineResourceStore } from './machineResourceStore';
import { useMachineResourceSummary } from './useMachineResourceSummary';

const baseline = storage.getState();

afterEach(() => {
    standardCleanup();
    machineResourceStore.reset();
    vi.restoreAllMocks();
    storage.setState(baseline, true);
});

function createSample(sampledAt: number): MachineVitalsSampleV1 {
    return {
        v: 1,
        sampledAt,
        intervalMs: 2_000,
        cpu: { reported: true, busyPct: 25 },
        memory: {
            reported: true,
            totalBytes: 8_000_000_000,
            usedBytes: 4_000_000_000,
            availableBytes: 4_000_000_000,
            pressure: { level: 'calm', source: 'psi' },
        },
        disk: { reported: true, volumes: [] },
        network: { reported: true, rxBps: 100, txBps: 50 },
    };
}

describe('W3-5 vitals revision observer & published attention contracts', () => {
    it('useMachineDaemonRevisionObserver wakes only for its own machineId, not unrelated fleet updates', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        const watched = createMachineFixture({ id: 'machine-watched', daemonStateVersion: 1 });
        const other = createMachineFixture({ id: 'machine-other', daemonStateVersion: 1 });
        storage.getState().applyMachines([watched, other], true, { sourceServerId: serverId });

        const reports: Array<number | undefined> = [];
        await renderHook(() => {
            useMachineDaemonRevisionObserver(
                { serverId, machineId: watched.id, expectedAccountId: 'acct-1' },
                (version) => { reports.push(version); },
            );
        });
        expect(reports).toEqual([1]);

        // Updating another machine 10 times must produce 0 wakes for watched.
        for (let i = 2; i <= 11; i += 1) {
            await act(async () => {
                storage.getState().applyMachines([
                    { ...other, daemonStateVersion: i },
                ], false, { sourceServerId: serverId });
            });
        }
        expect(reports).toHaveLength(1);

        // Real-change control: updating watched wakes it once.
        await act(async () => {
            storage.getState().applyMachines([
                { ...watched, daemonStateVersion: 2 },
            ], false, { sourceServerId: serverId });
        });
        expect(reports).toEqual([1, 2]);
    });

    it('useMachineResourceSummary does not re-call setPublishedAttention on 2s vitals sample ticks when publishedAttention is unchanged', async () => {
        const serverId = (await upsertAndActivateServer({ serverUrl: 'https://vitals-attention-w3-5.test', name: 'Vitals W3-5' })).id;
        storage.getState().activateProfileScope({ serverId, accountId: 'acct-w3-5' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: createAccountTokenForTests('acct-w3-5') });
        const attention = {
            level: 'look' as const,
            reasons: [
                {
                    key: 'disk:data',
                    kind: 'disk_nearly_full' as const,
                    level: 'look' as const,
                    since: 1,
                    metric: 'disk' as const,
                    volumeId: 'data',
                    volumeLabel: 'Data',
                },
            ],
        };
        const machine = createMachineFixture({
            id: 'machine-attention-tick',
            daemonState: {
                status: 'running',
                resources: {
                    vitals: { state: 'reporting', since: 1000 },
                    attention,
                },
            },
        });
        storage.getState().applyMachines([machine], true, { sourceServerId: serverId });

        const setAttentionSpy = vi.spyOn(machineResourceStore, 'setPublishedAttention');
        await renderHook(() => useMachineResourceSummary({ serverId, machineId: machine.id }));

        await vi.waitFor(() => {
            expect(setAttentionSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
        });
        const settledCalls = setAttentionSpy.mock.calls.length;

        // Updating unrelated fields on the machine (e.g. activeAt heartbeat) must NOT re-call setPublishedAttention.
        for (let tick = 1; tick <= 5; tick += 1) {
            await act(async () => {
                storage.getState().applyMachines([
                    { ...machine, activeAt: 1000 + tick * 2000 },
                ], false, { sourceServerId: serverId });
            });
        }
        expect(setAttentionSpy).toHaveBeenCalledTimes(settledCalls);

        // Verify store-level retention suppresses duplicate publishes when attention is structurally unchanged
        // and retains publishedAttention for snapshots that arrive later.
        const { createMachineResourceStore } = await import('./machineResourceStore');
        let snapshotCalls = 0;
        const localStore = createMachineResourceStore({
            snapshotClient: async () => {
                snapshotCalls += 1;
                return {
                    ok: true,
                    value: {
                        state: 'reporting',
                        sample: createSample(2000 + snapshotCalls * 2000),
                        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
                    },
                };
            },
            watchClient: async () => ({ ok: true, value: { changed: false, samples: [] } }),
            historyClient: async () => ({ ok: false, reason: 'request_failed' }),
        });
        const localKey = { serverId, machineId: machine.id, expectedAccountId: 'acct-1' };
        let notifications = 0;
        const release = localStore.observe({ ...localKey, view: 'summary' }, () => { notifications += 1; });
        try {
            localStore.setPublishedAttention(localKey, attention);
            await localStore.read({ ...localKey, view: 'summary' });
            expect(localStore.getState({ ...localKey, view: 'summary' }).snapshot?.attention).toEqual(attention);
            const afterReadNotifications = notifications;
            // Re-publishing the exact same attention must produce 0 store notifications.
            for (let i = 0; i < 5; i += 1) {
                localStore.setPublishedAttention(localKey, {
                    level: 'look',
                    reasons: attention.reasons.map((r) => ({ ...r })),
                });
            }
            expect(notifications).toBe(afterReadNotifications);
        } finally {
            release();
        }
    });
});
