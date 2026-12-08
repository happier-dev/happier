import { useMemo } from 'react';
import { MMKV } from 'react-native-mmkv';
import {
    DoctorSnapshotSchema,
    sanitizeDoctorSnapshotUrls,
    type DoctorSnapshot,
} from '@happier-dev/protocol/diagnostics/doctorSnapshot';

export type CachedMachineDoctorSnapshot = Readonly<{
    cachedAt: number;
    snapshot: DoctorSnapshot;
}>;

let storage: MMKV | null = null;
function getStorage(): MMKV {
    return (storage ??= new MMKV());
}
const CACHE_PREFIX = 'system-status.machineDoctorSnapshot.v1';

export function buildMachineDoctorSnapshotCacheKey(input: Readonly<{ serverId: string; machineId: string }>): string {
    return `${CACHE_PREFIX}:${input.serverId}:${input.machineId}`;
}

export function readCachedMachineDoctorSnapshot(input: Readonly<{ serverId: string; machineId: string }>): CachedMachineDoctorSnapshot | null {
    const key = buildMachineDoctorSnapshotCacheKey(input);
    return decodeMachineDoctorSnapshot(key, getStorage().getString(key));
}

/** Keep parsing local to the selected Machine's value and see replacements on the next render. */
export function useCachedMachineDoctorSnapshot(serverId: string | undefined, machineId: string | undefined): CachedMachineDoctorSnapshot | null {
    const key = serverId && machineId ? buildMachineDoctorSnapshotCacheKey({ serverId, machineId }) : null;
    const raw = key ? getStorage().getString(key) : undefined;
    return useMemo(() => key ? decodeMachineDoctorSnapshot(key, raw) : null, [key, raw]);
}

function decodeMachineDoctorSnapshot(key: string, raw: string | undefined): CachedMachineDoctorSnapshot | null {
    if (!raw) return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        getStorage().delete(key);
        return null;
    }

    const cachedAt = (parsed as { cachedAt?: unknown }).cachedAt;
    const snapshot = (parsed as { snapshot?: unknown }).snapshot;
    if (typeof cachedAt !== 'number') {
        getStorage().delete(key);
        return null;
    }

    const result = DoctorSnapshotSchema.safeParse(snapshot);
    if (!result.success) {
        getStorage().delete(key);
        return null;
    }

    return {
        cachedAt,
        snapshot: sanitizeDoctorSnapshotUrls(result.data),
    };
}

export function writeCachedMachineDoctorSnapshot(input: Readonly<{ serverId: string; machineId: string; cachedAt: number; snapshot: DoctorSnapshot }>): void {
    const key = buildMachineDoctorSnapshotCacheKey(input);
    const result = DoctorSnapshotSchema.safeParse(input.snapshot);
    if (!result.success) return;

    getStorage().set(key, JSON.stringify({
        cachedAt: input.cachedAt,
        snapshot: sanitizeDoctorSnapshotUrls(result.data),
    }));
}

export function clearCachedMachineDoctorSnapshot(input: Readonly<{ serverId: string; machineId: string }>): void {
    getStorage().delete(buildMachineDoctorSnapshotCacheKey(input));
}
