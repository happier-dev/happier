import { describe, expect, it, vi } from 'vitest';
import type { MachineVitalsSnapshotV1, MachineVitalsWatchResultV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import type { MachineResourceRpcResult } from './machineRpc';
import { createMachineResourceStore } from './machineResourceStore';

function makeSnapshot(sampledAt: number): MachineVitalsSnapshotV1 {
    return {
        state: 'reporting',
        sample: {
            v: 1,
            sampledAt,
            intervalMs: 2_000,
            cpu: { reported: true, busyPct: 25 },
            memory: { reported: true, usedBytes: 4_000, availableBytes: 12_000, totalBytes: 16_000,
                pressure: { level: 'calm', source: 'psi' } },
            disk: { reported: true, volumes: [] },
            network: { reported: true, rxBps: 100, txBps: 50 },
        },
        series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] },
    };
}

describe('machineResourceStore Wave 3 metadata publish watch stability', () => {
    it('does not re-arm a retiring watch when setPublishedAttention or setPublishedHost publishes metadata', async () => {
        let resolveWatch!: (result: MachineResourceRpcResult<MachineVitalsWatchResultV1>) => void;
        const watchClient = vi.fn(() => new Promise<MachineResourceRpcResult<MachineVitalsWatchResultV1>>(resolve => {
            resolveWatch = resolve;
        }));
        const snapshotClient = vi.fn(async (): Promise<MachineResourceRpcResult<MachineVitalsSnapshotV1>> => ({
            ok: true,
            value: makeSnapshot(1_000),
        }));
        const historyClient = vi.fn(async () => ({ ok: false as const, reason: 'request_failed' as const }));
        const store = createMachineResourceStore({ snapshotClient, watchClient, historyClient }, () => 1_000);
        const key = { serverId: 'srv-1', machineId: 'mach-1', expectedAccountId: 'acc-1' };
        const release = store.demand({ ...key, view: 'summary' }, () => {});
        try {
            await vi.waitFor(() => expect(watchClient).toHaveBeenCalledTimes(1));

            // Publish metadata while watch is parked; must pass { resumeWatch: false } so
            // entry.watchRecoveryRequested is NOT set while the watch is active.
            store.setPublishedHost(key, {
                logicalCores: 8,
                memoryTotalBytes: 16_000,
                bootedAt: 0,
            });
            store.setPublishedAttention(key, {
                level: 'look',
                reasons: [{ kind: 'guard_out_of_steps', key: 'guard', level: 'look', since: 1_000, metric: 'memory' }],
            });

            // Now retire the active watch (older_happier -> status: 'unavailable').
            // Without { resumeWatch: false }, watchRecoveryRequested would trigger a 2nd watchClient call.
            resolveWatch({ ok: false, reason: 'older_happier', errorCode: 'unsupported_method' });
            for (let i = 0; i < 6; i++) await Promise.resolve();
            expect(watchClient).toHaveBeenCalledTimes(1);

            // Subsequent metadata publications after retirement must also never re-arm watchClient.
            store.setPublishedAttention(key, {
                level: 'calm',
                reasons: [],
            });
            store.setPublishedHost(key, {
                logicalCores: 16,
                memoryTotalBytes: 32_000,
                bootedAt: 0,
            });
            for (let i = 0; i < 6; i++) await Promise.resolve();
            expect(watchClient).toHaveBeenCalledTimes(1);
        } finally {
            release();
            store.reset();
        }
    });
});
