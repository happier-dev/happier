import { ProbedResourceCache, type ProbedResourceSnapshot } from '@happier-dev/protocol/common/probedResourceCache';
import { MMKV } from 'react-native-mmkv';
import type { RpcRequestDisposition } from '@happier-dev/sync-client';
import type { CapabilityInvokeFailure } from '@happier-dev/protocol/capabilities';

import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';

type PersistedEntry<T> = Readonly<{ updatedAt: number; value: T }>;
type PersistedState<T> = Readonly<{ version: number; entries: Record<string, PersistedEntry<T>> }>;

export type ProbedResourceFailure = Readonly<{
    reason?: 'error' | 'not-supported' | 'outcomeUnknown';
    errorCode?: string;
    retryable?: boolean;
    requestDisposition?: RpcRequestDisposition;
    failureCause?: CapabilityInvokeFailure['failureCause'];
    diagnosticDetail?: string;
}>;

export class ProbedResourceError extends Error {
    constructor(message: string, readonly failure?: ProbedResourceFailure) {
        super(message);
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function createPersistentProbedResourceCache<T>(params: Readonly<{
    cacheId: string;
    persistKey: string;
    persistVersion: number;
    persistMaxEntries: number;
    persistMaxAgeMs: number;
    staleTimeMs: number;
    errorCooldownMs: number;
    normalizePersistedValue: (raw: unknown) => T | null;
    deleteOnPersistVersionMismatch?: boolean;
    /** The owner's own entries beside this store; they leave with the same Account. */
    onAccountRetired?: () => void;
}>): Readonly<{
    getSnapshot: (key: string) => ProbedResourceSnapshot<T>;
    writeSuccess: (key: string, value: T, nowMs?: number) => void;
    writeError: (key: string, error: Error, nowMs?: number) => void;
    runDedupe: <R>(key: string, run: (signal: AbortSignal) => Promise<R>, signal?: AbortSignal) => Promise<R>;
    hasPending: (key: string) => boolean;
    /** What this device kept, newest first. */
    listRetained: () => ReadonlyArray<readonly [string, PersistedEntry<T>]>;
    resetForTests: () => void;
}> {
    const cache = new ProbedResourceCache<T>({
        staleTimeMs: params.staleTimeMs,
        errorCooldownMs: params.errorCooldownMs,
    });

    const isWebRuntime = typeof window !== 'undefined' && typeof document !== 'undefined';
    const storageScope = isWebRuntime ? null : readStorageScopeFromEnv();
    let storage: MMKV | null = null;
    function getStorage(): MMKV | null {
        if (isWebRuntime) return null;
        return (storage ??= (storageScope ? new MMKV({ id: scopedStorageId(params.cacheId, storageScope) }) : new MMKV()));
    }

    let persistedState: PersistedState<T> | null = null;
    const inflight = new Map<string, { promise: Promise<unknown>; controller: AbortController; consumers: number }>();

    function readPersistedString(): string | null {
        if (isWebRuntime) {
            try {
                return typeof window?.localStorage?.getItem === 'function' ? window.localStorage.getItem(params.persistKey) : null;
            } catch {
                return null;
            }
        }
        try {
            return getStorage()?.getString(params.persistKey) ?? null;
        } catch {
            return null;
        }
    }

    function writePersistedString(value: string): void {
        if (readPersistedString() === value) return;
        if (isWebRuntime) {
            try {
                if (typeof window?.localStorage?.setItem === 'function') window.localStorage.setItem(params.persistKey, value);
            } catch {
                // ignore
            }
            return;
        }
        try {
            getStorage()?.set(params.persistKey, value);
        } catch {
            // ignore
        }
    }

    function deletePersistedString(): void {
        if (readPersistedString() === null) return;
        if (isWebRuntime) {
            try {
                if (typeof window?.localStorage?.removeItem === 'function') window.localStorage.removeItem(params.persistKey);
            } catch {
                // ignore
            }
            return;
        }
        try {
            getStorage()?.delete(params.persistKey);
        } catch {
            // ignore
        }
    }

    function readPersistedState(): PersistedState<T> | null {
        const raw = readPersistedString();
        if (!raw) return null;
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw);
        } catch {
            return null;
        }
        if (!isRecord(parsed)) return null;
        if (parsed.version !== params.persistVersion) {
            if (params.deleteOnPersistVersionMismatch === true) {
                // Best-effort: schema changes should drop stale caches rather than pinning incomplete lists.
                deletePersistedString();
            }
            return null;
        }
        const entriesRaw = parsed.entries;
        if (!isRecord(entriesRaw)) return null;

        const now = Date.now();
        const out: Record<string, PersistedEntry<T>> = {};
        for (const [key, value] of Object.entries(entriesRaw)) {
            if (typeof key !== 'string' || !key) continue;
            if (!isRecord(value)) continue;
            const updatedAt = Number(value.updatedAt);
            if (!Number.isFinite(updatedAt) || updatedAt <= 0) continue;
            if (now >= 0 && now - updatedAt > params.persistMaxAgeMs) continue;
            const normalized = params.normalizePersistedValue(value.value);
            if (!normalized) continue;
            out[key] = { updatedAt, value: normalized };
        }
        return { version: params.persistVersion, entries: out };
    }

    function prunePersistedState(state: PersistedState<T>, nowMs = Date.now()): PersistedState<T> {
        const entries = Object.entries(state.entries)
            .filter(([, entry]) => !(nowMs >= 0 && nowMs - entry.updatedAt > params.persistMaxAgeMs))
            .sort((a, b) => b[1].updatedAt - a[1].updatedAt);

        const trimmed = entries.slice(0, params.persistMaxEntries);
        const nextEntries: Record<string, PersistedEntry<T>> = {};
        for (const [key, entry] of trimmed) nextEntries[key] = entry;
        return { version: params.persistVersion, entries: nextEntries };
    }

    function ensureHydrated(): void {
        if (persistedState) return;
        persistedState = prunePersistedState(readPersistedState() ?? { version: params.persistVersion, entries: {} });
        for (const [key, entry] of Object.entries(persistedState.entries)) {
            cache.setSuccess(key, entry.value, entry.updatedAt);
        }
    }

    function persistSuccess(key: string, value: T, updatedAt: number): void {
        ensureHydrated();
        const current = persistedState ?? { version: params.persistVersion, entries: {} };
        const next = prunePersistedState({
            version: params.persistVersion,
            entries: {
                ...current.entries,
                [key]: { updatedAt, value },
            },
        });
        persistedState = next;
        writePersistedString(JSON.stringify(next));
    }

    function clearEverything(): void {
        for (const flight of inflight.values()) flight.controller.abort();
        inflight.clear();
        cache.clear();
        persistedState = null;
        deletePersistedString();
    }

    // Hydrate lazily on first read/write so importing probe caches never opens MMKV on cold boot.
    // A probe key names a Machine, never an Account, and answers survive on this device.
    subscribeHomeCredentialChange((_event, { accountLeft }) => {
        if (!accountLeft) return;
        clearEverything();
        params.onAccountRetired?.();
    });

    return {
        getSnapshot: (key: string) => {
            ensureHydrated();
            return cache.getSnapshot(key);
        },
        writeSuccess: (key: string, value: T, nowMs = Date.now()) => {
            ensureHydrated();
            cache.setSuccess(key, value, nowMs);
            persistSuccess(key, value, nowMs);
        },
        writeError: (key: string, error: Error, nowMs = Date.now()) => {
            ensureHydrated();
            cache.setError(key, error, nowMs);
        },
        hasPending: (key) => inflight.has(key),
        listRetained: () => {
            ensureHydrated();
            return Object.entries(persistedState?.entries ?? {});
        },
        runDedupe: <R,>(key: string, run: (signal: AbortSignal) => Promise<R>, signal?: AbortSignal): Promise<R> => {
            ensureHydrated();
            const abortError = () => Object.assign(new Error('Probe consumer cancelled'), { name: 'AbortError' });
            if (signal?.aborted) return Promise.reject(abortError());
            let flight = inflight.get(key);
            if (!flight) {
                const created = { promise: Promise.resolve<unknown>(undefined), controller: new AbortController(), consumers: 0 };
                inflight.set(key, created);
                created.promise = (async () => await run(created.controller.signal))().finally(() => {
                    if (inflight.get(key) === created) inflight.delete(key);
                });
                flight = created;
            }
            const owned = flight;
            owned.consumers += 1;
            return new Promise<R>((resolve, reject) => {
                let settled = false;
                const finish = (commit: () => void) => {
                    if (settled) return;
                    settled = true;
                    signal?.removeEventListener('abort', cancel);
                    owned.consumers -= 1;
                    commit();
                };
                const cancel = () => {
                    finish(() => reject(abortError()));
                    if (owned.consumers !== 0 || inflight.get(key) !== owned) return;
                    inflight.delete(key);
                    owned.controller.abort();
                };
                signal?.addEventListener('abort', cancel, { once: true });
                if (signal?.aborted) cancel();
                void owned.promise.then(
                    (value) => finish(() => resolve(value as R)),
                    (error: unknown) => finish(() => reject(error)),
                );
            });
        },
        resetForTests: clearEverything,
    };
}
