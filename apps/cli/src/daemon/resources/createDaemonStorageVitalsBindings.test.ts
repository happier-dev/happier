import { describe, expect, it, vi } from 'vitest';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import type { MachinePlatformFactsReader } from '../vitals/readers/types';
import { createDaemonStorageVitalsBindings } from './createDaemonStorageVitalsBindings';

function sampleAt(sampledAt: number, onAC?: boolean): MachineVitalsSampleV1 {
    return {
        v: 1,
        sampledAt,
        intervalMs: 60_000,
        cpu: { reported: false, reason: 'unavailable' },
        memory: { reported: false, reason: 'unavailable' },
        disk: { reported: true, volumes: [{ id: 'dev0', label: '/', mount: '/', totalBytes: 100, availableBytes: 50 }] },
        network: { reported: false, reason: 'unavailable' },
        ...(onAC === undefined ? {} : { power: { onAC } }),
    };
}

describe('createDaemonStorageVitalsBindings', () => {
    it('reuses vitals sample.power and skips duplicate readOnAC probes while vitals is reporting', async () => {
        const readDisk = vi.fn<MachinePlatformFactsReader['readDisk']>(async () => ({ reported: false, reason: 'unavailable' }));
        const readOnAC = vi.fn<MachinePlatformFactsReader['readOnAC']>(async () => true);
        let liveListener: ((sample: MachineVitalsSampleV1) => void) | undefined;
        let latestSample: MachineVitalsSampleV1 | null = sampleAt(1_000, true);
        let sampling = true;
        let reporting = true;

        const bindings = createDaemonStorageVitalsBindings({ readDisk, readOnAC }, {
            latest: () => latestSample,
            isSampling: () => sampling,
            state: () => reporting ? { state: 'reporting' } : { state: 'unavailable', reason: 'helper_missing' },
            subscribeLive: listener => { liveListener = listener; return () => { liveListener = undefined; }; },
        });
        const powerChanges = vi.fn();
        const volumeChanges = vi.fn();
        bindings.subscribePower(powerChanges);
        bindings.subscribeVolumes(volumeChanges);

        expect(bindings.readOnAC()).toBe(true);

        // Heartbeat refreshDemanded while vitals is reporting must not re-probe disk or AC.
        for (let i = 0; i < 3; i++) await bindings.refreshDemanded();
        expect(readDisk).toHaveBeenCalledTimes(0);
        expect(readOnAC).toHaveBeenCalledTimes(0);

        // Live vitals sample updates AC state and notifies subscribers directly.
        latestSample = sampleAt(2_000, false);
        liveListener?.(latestSample);
        expect(bindings.readOnAC()).toBe(false);
        expect(powerChanges).toHaveBeenCalledTimes(1);

        // When vitals stops reporting, refreshDemanded falls back to direct platform reads.
        sampling = false;
        reporting = false;
        await bindings.refreshDemanded();
        expect(readDisk).toHaveBeenCalledTimes(1);
        expect(readOnAC).toHaveBeenCalledTimes(1);
        expect(bindings.readOnAC()).toBe(true);
        expect(powerChanges).toHaveBeenCalledTimes(2);

        bindings.close();
    });
});
