import * as React from 'react';

import { machinePreviewEnv, type PreviewEnvValue } from '@/sync/ops';
import { ProbedResourceCache } from '@happier-dev/protocol/common/probedResourceCache';
import { fireAndForget } from '@/utils/system/fireAndForget';

export type EnvPresenceMeta = Record<string, { isSet: boolean; display: PreviewEnvValue['display'] }>;

export type UseMachineEnvPresenceResult = Readonly<{
    isLoading: boolean;
    isPreviewEnvSupported: boolean;
    meta: EnvPresenceMeta;
    refreshedAt: number | null;
    refresh: () => void;
}>;

type CacheEntry = {
    updatedAt: number;
    isPreviewEnvSupported: boolean;
    meta: EnvPresenceMeta;
};

const emptyMeta: EnvPresenceMeta = Object.freeze({});
const cache = new ProbedResourceCache<CacheEntry>({
    // Call sites may use per-hook `ttlMs` freshness checks.
    staleTimeMs: 0,
    errorCooldownMs: 5_000,
});

function parseScopedMachineKey(cacheKey: string): { serverId: string | null; machineId: string } | null {
    const firstSep = cacheKey.indexOf('::');
    if (firstSep <= 0) return null;

    const secondSep = cacheKey.indexOf('::', firstSep + 2);
    if (secondSep <= 0) {
        return {
            serverId: null,
            machineId: cacheKey.slice(0, firstSep),
        };
    }

    return {
        serverId: cacheKey.slice(0, firstSep),
        machineId: cacheKey.slice(firstSep + 2, secondSep),
    };
}

function matchesInvalidationTarget(cacheKey: string, machineId: string, serverId?: string | null): boolean {
    const parsed = parseScopedMachineKey(cacheKey);
    if (!parsed) return false;
    if (parsed.machineId !== machineId) return false;
    const normalizedServerId = String(serverId ?? '').trim();
    if (!normalizedServerId) return true;
    return parsed.serverId === normalizedServerId;
}

export function invalidateMachineEnvPresence(params?: { machineId?: string; serverId?: string | null }) {
    const machineId = typeof params?.machineId === 'string' ? params.machineId.trim() : '';
    for (const key of cache.keys()) {
        if (!machineId || matchesInvalidationTarget(key, machineId, params?.serverId)) {
            cache.delete(key);
        }
    }
}

function makeCacheKey(machineId: string, keys: string[], presenceOnly: boolean): string {
    const sorted = [...keys].sort((a, b) => a.localeCompare(b)).join(',');
    return `${machineId}::${sorted}${presenceOnly ? ':presence' : ''}`;
}

function makeServerScopedMachineKey(machineId: string, serverId?: string | null): string {
    const sid = String(serverId ?? '').trim();
    if (!sid) return machineId;
    return `${sid}::${machineId}`;
}

function normalizeKeys(keys: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of keys) {
        if (typeof raw !== 'string') continue;
        const name = raw.trim();
        if (!name) continue;
        // Match the daemon-side var name validation.
        if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) continue;
        if (seen.has(name)) continue;
        seen.add(name);
        out.push(name);
    }
    return out;
}

export function useMachineEnvPresence(
    machineId: string | null,
    keys: string[],
    opts?: {
        ttlMs?: number;
        serverId?: string | null;
        presenceOnly?: boolean;
    },
): UseMachineEnvPresenceResult {
    const ttlMs = opts?.ttlMs ?? 2 * 60_000;
    const serverId = opts?.serverId ?? null;
    const presenceOnly = opts?.presenceOnly ?? false;
    const [refreshNonce, setRefreshNonce] = React.useState(0);

    const normalizedKeys = React.useMemo(() => normalizeKeys(keys), [keys]);
    const cacheKey = React.useMemo(() => {
        if (!machineId || normalizedKeys.length === 0) return null;
        const scopedMachineId = makeServerScopedMachineKey(machineId, serverId);
        return makeCacheKey(scopedMachineId, normalizedKeys, presenceOnly);
    }, [machineId, normalizedKeys, presenceOnly, serverId]);

    const [state, setState] = React.useState<{
        cacheKey: string;
        isLoading: boolean;
        entry: CacheEntry | null;
    } | null>(null);

    const refresh = React.useCallback(() => {
        if (cacheKey) cache.delete(cacheKey);
        setRefreshNonce((n) => n + 1);
    }, [cacheKey]);

    React.useEffect(() => {
        if (!machineId || normalizedKeys.length === 0 || !cacheKey) {
            setState(null);
            return;
        }

        let cancelled = false;
        const controller = new AbortController();
        const now = Date.now();
        const snapshot = cache.getSnapshot(cacheKey, now);
        const cached = presenceOnly && snapshot.errorUpdatedAt !== null ? null : snapshot.data;
        const isFresh = cached && (!presenceOnly || ttlMs > 0) && now - cached.updatedAt <= ttlMs;

        if (cached && isFresh) {
            setState({ cacheKey, isLoading: false, entry: cached });
            return;
        }

        // A refresh may retain the same target's last preview only.
        setState((prev) => ({
            cacheKey, isLoading: true,
            entry: cached ?? (prev?.cacheKey === cacheKey ? prev.entry : null),
        }));

        const run = async (signal: AbortSignal): Promise<CacheEntry> => {
            const preview = await machinePreviewEnv(machineId, {
                ...(presenceOnly ? { presenceOnlyKeys: normalizedKeys } : { keys: normalizedKeys }),
                sensitiveKeys: normalizedKeys,
            }, {
                serverId,
                signal,
            });

            if (preview.supported === null) throw new Error(preview.errorCode ?? 'Environment preview unavailable');
            if (preview.supported === false) {
                return {
                    updatedAt: Date.now(),
                    isPreviewEnvSupported: false,
                    meta: {},
                };
            }

            const meta: EnvPresenceMeta = {};
            for (const name of normalizedKeys) {
                const entry = preview.response.values[name];
                if (presenceOnly && !entry) continue;
                meta[name] = { isSet: Boolean(entry?.isSet), display: entry?.display ?? 'unset' };
            }

            return {
                updatedAt: Date.now(),
                isPreviewEnvSupported: true,
                meta,
            };
        };

        const p = cache.ensure(cacheKey, run, { force: true, signal: controller.signal });

        const settle = (entry: CacheEntry | null) => {
            if (cancelled) return;
            setState((prev) => ({
                cacheKey, isLoading: false,
                entry: entry ?? (!presenceOnly && prev?.cacheKey === cacheKey ? prev.entry : null),
            }));
        };
        fireAndForget(
            p.then((next) => {
                if (cancelled) return;
                // The cache can return its last successful data after a failed refresh.
                settle(presenceOnly && cache.getSnapshot(cacheKey).errorUpdatedAt !== null ? null : next);
            }),
            { tag: 'useMachineEnvPresence.refresh', onError: () => settle(null) },
        );

        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [cacheKey, machineId, normalizedKeys, presenceOnly, refreshNonce, serverId, ttlMs]);

    // Hide the previous scope on the render that changes target, before effects run.
    const current = state?.cacheKey === cacheKey ? state : null;
    return {
        isLoading: current?.isLoading ?? (cacheKey !== null),
        isPreviewEnvSupported: current?.entry?.isPreviewEnvSupported ?? false,
        meta: current?.entry?.meta ?? emptyMeta,
        refreshedAt: current?.entry?.updatedAt ?? null,
        refresh,
    };
}
