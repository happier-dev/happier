import { Platform } from 'react-native';
import { MMKV } from 'react-native-mmkv';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { isDemoRuntimeInstalled } from './demoRuntimeInstallation';

export { isDemoRuntimeInstalled } from './demoRuntimeInstallation';

export function usesVolatileBrowserStorage(): boolean {
    return isDemoRuntimeInstalled() || isEmbedWindowContext();
}

type PersistenceStorage = Pick<MMKV, 'set' | 'getString' | 'getBoolean' | 'delete' | 'getAllKeys' | 'clearAll'> & {
    trim?: () => void;
};

let persistedStorage: PersistenceStorage | null = null;
const clearedListeners = new Set<() => void>();

/** Device state projections retire together with their canonical backing storage. */
export function subscribePersistenceStorageCleared(listener: () => void): () => void {
    clearedListeners.add(listener);
    return () => { clearedListeners.delete(listener); };
}

export function clearPersistenceStorage(): void {
    getPersistenceStorage().clearAll();
    publishPersistenceStorageCleared();
}

/** The adapter (including a native boundary reset) must be cleared before publishing this fact. */
export function publishPersistenceStorageCleared(): void {
    for (const listener of clearedListeners) listener();
}

function createMemoryStorage(): PersistenceStorage {
    const values = new Map<string, boolean | string | number | ArrayBuffer>();
    return {
        set: (key, value) => { values.set(key, value); },
        getString: (key) => {
            const value = values.get(key);
            return typeof value === 'string' ? value : undefined;
        },
        getBoolean: (key) => {
            const value = values.get(key);
            return typeof value === 'boolean' ? value : undefined;
        },
        delete: (key) => { values.delete(key); },
        getAllKeys: () => Array.from(values.keys()),
        clearAll: () => { values.clear(); },
        trim: () => {},
    };
}

function hasStoredKey(storage: MMKV, key: string): boolean {
    if (typeof storage.contains === 'function') return storage.contains(key);
    if (storage.getString(key) !== undefined) return true;
    if (typeof storage.getBoolean === 'function' && storage.getBoolean(key) !== undefined) return true;
    if (typeof storage.getNumber === 'function' && storage.getNumber(key) !== undefined) return true;
    return false;
}

function isSameStoredValue(storage: MMKV, key: string, value: boolean | string | number | ArrayBuffer): boolean {
    if (typeof value === 'string') return storage.getString(key) === value;
    if (typeof value === 'boolean') {
        return typeof storage.getBoolean === 'function' && hasStoredKey(storage, key) && storage.getBoolean(key) === value;
    }
    if (typeof value === 'number') {
        return typeof storage.getNumber === 'function' && hasStoredKey(storage, key) && Object.is(storage.getNumber(key), value);
    }
    return false;
}

function wrapPersistenceStorage(storage: MMKV, options: Readonly<{ measure: boolean }>): PersistenceStorage {
    return {
        set(key, value) {
            if (isSameStoredValue(storage, key, value)) return;
            if (!options.measure || !syncPerformanceTelemetry.isEnabled()) return storage.set(key, value);
            const startedAt = performance.now();
            storage.set(key, value);
            syncPerformanceTelemetry.recordDuration('sync.storage.mmkv.write', performance.now() - startedAt, {
                ...(typeof value === 'string' ? { codeUnits: value.length } : {}),
            });
        },
        getString(key) {
            if (!options.measure || !syncPerformanceTelemetry.isEnabled()) return storage.getString(key);
            const startedAt = performance.now();
            const value = storage.getString(key);
            syncPerformanceTelemetry.recordDuration('sync.storage.mmkv.read', performance.now() - startedAt, {
                codeUnits: value?.length ?? 0,
            });
            return value;
        },
        getBoolean: (key) => storage.getBoolean(key),
        delete: (key) => {
            if (!hasStoredKey(storage, key)) return;
            storage.delete(key);
        },
        getAllKeys: () => storage.getAllKeys(),
        clearAll: () => storage.clearAll(),
        trim: () => {
            if (typeof storage.trim === 'function') {
                try { storage.trim(); } catch { /* Best-effort compaction; web or test mocks may omit trim. */ }
            }
        },
    };
}

function isWebRuntime(): boolean {
    return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function normalizeStorageScope(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;

    const sanitized = trimmed.replace(/[^a-zA-Z0-9._-]/g, '_');
    const collapsed = sanitized.replace(/_+/g, '_');
    const clamped = collapsed.slice(0, 64);
    return clamped || null;
}

function readScopedStorageScopeFromEnv(): string | null {
    return normalizeStorageScope(process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE);
}

function buildScopedStorageId(baseId: string, scope: string | null): string {
    return scope ? `${baseId}__${scope}` : baseId;
}

export function getPersistenceStorageId(): string {
    return buildScopedStorageId('default', isWebRuntime() ? null : readScopedStorageScopeFromEnv());
}

export { getPersistenceStorageWebKey } from './persistenceStorageKeys';

export function getPersistenceStorage(): PersistenceStorage {
    if (persistedStorage) return persistedStorage;
    if (usesVolatileBrowserStorage()) {
        persistedStorage = createMemoryStorage();
        return persistedStorage;
    }
    // Keep storage-scope bootstrap local here to avoid import-cycle TDZ hazards during Sync initialization.
    const storageScope = isWebRuntime() ? null : readScopedStorageScopeFromEnv();
    const storage = storageScope ? new MMKV({ id: getPersistenceStorageId() }) : new MMKV();
    persistedStorage = wrapPersistenceStorage(storage, { measure: Platform.OS !== 'web' });
    return persistedStorage;
}

/** Best-effort MMKV storage compaction after deleting persisted entries. */
export function trimPersistenceStorage(): void {
    getPersistenceStorage().trim?.();
}

/** Hard embed retirement clears only this frame's already-created volatile adapter. */
export function clearEmbedMemoryStorage(): void {
    if (isEmbedWindowContext() && persistedStorage) clearPersistenceStorage();
}
