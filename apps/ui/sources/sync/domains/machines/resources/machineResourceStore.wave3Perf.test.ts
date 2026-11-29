import { describe, expect, it, vi } from 'vitest';
import type { MachineVitalsSnapshotV1, MachineVitalsWatchResultV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import type { MachineResourceRpcResult } from './machineRpc';
import { createMachineResourceStore } from './machineResourceStore';

function makeSnapshot(sampledAt: number): MachineVitalsSnapshotV1 {
    return {
        state: 'reporting',
        cadenceMs: 2_000,
        sample: {
            sampledAt,
            cpu: { busyPct: 25, cores: 8 },
            memory: { usedBytes: 4_000, totalBytes: 16_000 },
            disk: { usedBytes: 100_000, totalBytes: 500_000 },
            network: { rxBytesPerSec: 100, txBytesPerSec: 50 },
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
        const historyClient = vi.fn(async () => ({ ok: false as const, reason: 'unavailable' as const }));
        const store = createMachineResourceStore({ snapshotClient, watchClient, historyClient }, () => 1_000);
        const key = { serverId: 'srv-1', machineId: 'mach-1', expectedAccountId: 'acc-1' };
        const release = store.demand({ ...key, view: 'summary' }, () => {});
        try {
            await vi.waitFor(() => expect(watchClient).toHaveBeenCalledTimes(1));

            // Publish metadata while watch is parked; must pass { resumeWatch: false } so
            // entry.watchRecoveryRequested is NOT set while the watch is active.
            store.setPublishedHost(key, {
                hostname: 'host-a',
                platform: 'linux',
                arch: 'x64',
                cpuCores: 8,
                totalMemoryBytes: 16_000,
            });
            store.setPublishedAttention(key, {
                level: 'elevated',
                reasons: ['cpu'],
            });

            // Now retire the active watch (older_happier -> status: 'unavailable').
            // Without { resumeWatch: false }, watchRecoveryRequested would trigger a 2nd watchClient call.
            resolveWatch({ ok: false, reason: 'older_happier', errorCode: 'unsupported_method' });
            for (let i = 0; i < 6; i++) await Promise.resolve();
            expect(watchClient).toHaveBeenCalledTimes(1);

            // Subsequent metadata publications after retirement must also never re-arm watchClient.
            store.setPublishedAttention(key, {
                level: 'normal',
                reasons: [],
            });
            store.setPublishedHost(key, {
                hostname: 'host-b',
                platform: 'linux',
                arch: 'x64',
                cpuCores: 16,
                totalMemoryBytes: 32_000,
            });
            for (let i = 0; i < 6; i++) await Promise.resolve();
            expect(watchClient).toHaveBeenCalledTimes(1);
        } finally {
            release();
            store.reset();
        }
    });
});
