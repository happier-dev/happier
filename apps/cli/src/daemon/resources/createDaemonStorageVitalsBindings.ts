import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import type { MachineVitalsSampler } from '../vitals/createMachineVitalsSampler';
import type { MachinePlatformFactsReader } from '../vitals/readers/types';

const unavailable: MachineVitalsSampleV1['disk'] = { reported: false, reason: 'unavailable' };

function observeFact<T>(initial: T, read: () => Promise<T>, identity: (value: T) => string | boolean | null) {
    let value = initial;
    let previous = identity(value);
    let reading: Promise<void> | undefined;
    const listeners = new Set<() => void>();
    const publish = (next: T) => {
        value = next;
        const key = identity(next);
        if (key === previous) return;
        previous = key;
        for (const listener of listeners) listener();
    };
    const refresh = () => reading ??= read().then(publish).finally(() => { reading = undefined; });
    return {
        read: () => value,
        refresh,
        isObserved: () => listeners.size > 0,
        accept: (next: T) => { if (!reading) publish(next); },
        subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}

/** Publishes mount and AC changes independently of machine telemetry demand. */
export function createDaemonStorageVitalsBindings(readers: MachinePlatformFactsReader,
    vitals: Pick<MachineVitalsSampler, 'latest' | 'subscribeLive' | 'isSampling' | 'state'>, nowMs = Date.now) {
    // Capacity updates the current read without re-running mount-dependent maintenance.
    const disk = observeFact(vitals.latest()?.disk ?? unavailable, readers.readDisk,
        value => value.reported ? JSON.stringify(value.volumes.map(volume => [volume.id, volume.mount]).sort()) : null);
    const power = observeFact<boolean | null>(vitals.latest()?.power?.onAC ?? null, readers.readOnAC, value => value);
    let explicitMountReadAt = Number.NEGATIVE_INFINITY;
    let explicitPowerReadAt = Number.NEGATIVE_INFINITY;
    const release = vitals.subscribeLive(sample => {
        if (sample.sampledAt > explicitMountReadAt) disk.accept(sample.disk);
        if (sample.sampledAt > explicitPowerReadAt && sample.power !== undefined) power.accept(sample.power.onAC);
    });
    const refreshVolumes = () => { explicitMountReadAt = nowMs(); return disk.refresh(); };
    const refreshPower = () => { explicitPowerReadAt = nowMs(); return power.refresh(); };
    const readVolumes = () => { const current = disk.read(); return current.reported ? current.volumes : []; };
    const readVolumeCapacities = readers.readVolumeCapacities;
    return {
        readVolumes,
        ...(readVolumeCapacities ? {
            readDisplayVolumes: () => readVolumeCapacities({ volumes: readVolumes(), monotonicMs: performance.now() }),
        } : {}),
        readVolumesReported: () => disk.read().reported,
        refreshVolumes,
        subscribeVolumes: disk.subscribe,
        readOnAC: power.read,
        refreshPower,
        isOnPower: async () => { await refreshPower(); return power.read() === true; },
        subscribePower: power.subscribe,
        // The daemon already wakes for lifecycle checks. Use that observation edge
        // for demanded facts where the platform exposes no shared change stream.
        async refreshDemanded() {
            const reporting = vitals.isSampling() && vitals.state().state === 'reporting';
            await Promise.all([
                disk.isObserved() && !reporting ? refreshVolumes() : undefined,
                power.isObserved() && (!reporting || vitals.latest()?.power === undefined) ? refreshPower() : undefined,
            ]);
        },
        close: release,
    };
}
