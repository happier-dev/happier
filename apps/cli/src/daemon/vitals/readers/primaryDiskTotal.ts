import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';

/** Selects the primary/root filesystem capacity already collected by the vitals disk reader. */
export function resolvePrimaryDiskTotalBytes(disk: MachineVitalsSampleV1['disk']): number | undefined {
    if (!disk.reported || disk.volumes.length === 0) return undefined;
    const primary = (disk.homeVolumeId ? disk.volumes.find((volume) => volume.id === disk.homeVolumeId) : undefined)
        ?? disk.volumes.find((volume) => volume.mount === '/')
        ?? disk.volumes[0];
    if (!primary || !Number.isSafeInteger(primary.totalBytes) || primary.totalBytes < 0) return undefined;
    return primary.totalBytes;
}
