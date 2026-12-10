import { useMemo } from 'react';
import { MMKV } from 'react-native-mmkv';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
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

// In-memory decoded projection keyed by cache key and verified against exact MMKV raw bytes.
// Eliminates O(M) repeated JSON.parse + Zod DoctorSnapshotSchema.safeParse work during fleet
// re-seeds while preserving exact referential identity for unchanged entries.
const decodedCache = new Map<string, Readonly<{ raw: string; value: CachedMachineDoctorSnapshot }>>();

(globalThis as unknown as { [key: symbol]: Map<string, () => void> | undefined })[Symbol.for('happier.vitest.testResets')]
    ?.set('machineDoctorSnapshotCache', () => {
        decodedCache.clear();
    });

function resolveDoctorSnapshotAccountId(accountId?: string | null): string {
    if (typeof accountId === 'string') return accountId;
    return readRegisteredStorageState()?.profile?.id ?? '';
}

export function buildMachineDoctorSnapshotCacheKey(input: Readonly<{ serverId: string; machineId: string; accountId?: string | null }>): string {
    return `${CACHE_PREFIX}:${resolveDoctorSnapshotAccountId(input.accountId)}:${input.serverId}:${input.machineId}`;
}

export function readCachedMachineDoctorSnapshot(input: Readonly<{ serverId: string; machineId: string; accountId?: string | null }>): CachedMachineDoctorSnapshot | null {
    const key = buildMachineDoctorSnapshotCacheKey(input);
    return decodeMachineDoctorSnapshot(key, getStorage().getString(key));
}

/** Keep parsing local to the selected Machine's value and see replacements on the next render. */
export function useCachedMachineDoctorSnapshot(serverId: string | undefined, machineId: string | undefined): CachedMachineDoctorSnapshot | null {
    const accountId = resolveDoctorSnapshotAccountId();
    const key = serverId && machineId ? buildMachineDoctorSnapshotCacheKey({ serverId, machineId, accountId }) : null;
    const raw = key ? getStorage().getString(key) : undefined;
    return useMemo(() => key ? decodeMachineDoctorSnapshot(key, raw) : null, [key, raw]);
}

function decodeMachineDoctorSnapshot(key: string, raw: string | undefined): CachedMachineDoctorSnapshot | null {
    if (!raw) {
        decodedCache.delete(key);
        return null;
    }

    const cached = decodedCache.get(key);
    if (cached && cached.raw === raw) {
        return cached.value;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        decodedCache.delete(key);
        getStorage().delete(key);
        return null;
    }

    const cachedAt = (parsed as { cachedAt?: unknown }).cachedAt;
    const snapshot = (parsed as { snapshot?: unknown }).snapshot;
    if (typeof cachedAt !== 'number') {
        decodedCache.delete(key);
        getStorage().delete(key);
        return null;
    }

    const result = DoctorSnapshotSchema.safeParse(snapshot);
    if (!result.success) {
        decodedCache.delete(key);
        getStorage().delete(key);
        return null;
    }

    const value: CachedMachineDoctorSnapshot = {
        cachedAt,
        snapshot: sanitizeDoctorSnapshotUrls(result.data),
    };
    decodedCache.set(key, { raw, value });
    return value;
}

export function writeCachedMachineDoctorSnapshot(input: Readonly<{ serverId: string; machineId: string; accountId?: string | null; cachedAt: number; snapshot: DoctorSnapshot }>): void {
    const key = buildMachineDoctorSnapshotCacheKey(input);
    const result = DoctorSnapshotSchema.safeParse(input.snapshot);
    if (!result.success) return;

    const snapshot = sanitizeDoctorSnapshotUrls(result.data);
    const raw = JSON.stringify({
        cachedAt: input.cachedAt,
        snapshot,
    });
    const storage = getStorage();
    if (storage.getString(key) !== raw) storage.set(key, raw);
    decodedCache.set(key, { raw, value: { cachedAt: input.cachedAt, snapshot } });
}

export function clearCachedMachineDoctorSnapshot(input: Readonly<{ serverId: string; machineId: string; accountId?: string | null }>): void {
    const key = buildMachineDoctorSnapshotCacheKey(input);
    decodedCache.delete(key);
    const storage = getStorage();
    if (storage.getString(key) !== undefined) storage.delete(key);
}
