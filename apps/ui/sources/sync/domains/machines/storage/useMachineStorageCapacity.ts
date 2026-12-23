import * as React from 'react';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import type { HappierStorageSummaryV1 } from '@happier-dev/protocol/storage/storageV1';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { machineResourceStore } from '../resources/machineResourceStore';
import type { MachineStorageKey } from './machineRpc';

type StorageVolume = HappierStorageSummaryV1['volumes'][number];
type VitalsVolumes = Extract<MachineVitalsSampleV1['disk'], { reported: true }>['volumes'];
type ReadVolume = (volume: StorageVolume) => StorageVolume;

function readVolumes(key: MachineStorageKey | undefined): VitalsVolumes | null {
    const disk = key ? machineResourceStore.getState({ ...key, view: 'summary' }).snapshot?.sample?.disk : null;
    return disk?.reported ? disk.volumes : null;
}

/** Match by volume identity. Scan occupancy and an optional scan-only APFS estimate remain intact. */
function joinCapacity(volume: StorageVolume, capacity: VitalsVolumes | null): StorageVolume {
    const current = capacity?.find(entry => entry.id === volume.volume.volumeId);
    if (!current) return volume;
    const availableIncludingPurgeableBytes = current.availableIncludingPurgeableBytes ?? volume.availableIncludingPurgeableBytes;
    if (volume.totalBytes === current.totalBytes && volume.freeBytes === current.availableBytes
        && volume.availableIncludingPurgeableBytes === availableIncludingPurgeableBytes) return volume;
    return { ...volume, totalBytes: current.totalBytes, freeBytes: current.availableBytes,
        ...(availableIncludingPurgeableBytes === undefined ? {} : { availableIncludingPurgeableBytes }) };
}

/** Read current capacity for a person-initiated operation, without acquiring another watch. */
export function readMachineStorageCapacity<T>(key: MachineStorageKey | undefined, select: (read: ReadVolume) => T): T {
    const capacity = readVolumes(key);
    return select(volume => joinCapacity(volume, capacity));
}

/** Only byte presentation subscribes to Vitals. The Storage summary holds the existing demand. */
export function useMachineStorageCapacity<T>(key: MachineStorageKey | undefined, select: (read: ReadVolume) => T): T {
    const subscribe = React.useCallback((listener: () => void) =>
        key ? machineResourceStore.observe({ ...key, view: 'summary' }, listener) : () => {}, [key]);
    const getSnapshot = React.useMemo(() => {
        let previous: { capacity: VitalsVolumes | null; value: T } | undefined;
        return () => {
            const capacity = readVolumes(key);
            if (previous && previous.capacity === capacity) return previous.value;
            const value = retainDeep(previous?.value, select(volume => joinCapacity(volume, capacity)));
            previous = { capacity, value };
            return value;
        };
    }, [key, select]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useMachineStorageVolume(key: MachineStorageKey | undefined, volume: StorageVolume): StorageVolume;
export function useMachineStorageVolume(key: MachineStorageKey | undefined, volume: StorageVolume | null): StorageVolume | null;
export function useMachineStorageVolume(key: MachineStorageKey | undefined, volume: StorageVolume | null): StorageVolume | null {
    const select = React.useCallback((read: ReadVolume) => volume ? read(volume) : null, [volume]);
    return useMachineStorageCapacity(volume ? key : undefined, select);
}
