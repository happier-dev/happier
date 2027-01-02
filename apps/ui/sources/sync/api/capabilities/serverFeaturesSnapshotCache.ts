import type { RetryLaterHints } from '@happier-dev/connection-supervisor';
import type { HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { FeaturesResponseSchema, type FeaturesResponse as ServerFeatures } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { AsyncTtlCache } from '@happier-dev/protocol/common/asyncTtlCache';
import { z } from 'zod/mini';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    areServerProfileIdentifiersEquivalent,
    getServerProfileById,
    resolveServerProfileScopeIdForIdentifier,
} from '@/sync/domains/server/serverProfiles';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import type { HomeResponseIncompatibleCause } from './decodeBoundedJsonResponse';
import { normalizeBaseUrl } from './normalizeProbeBaseUrl';

export const TTL_READY_MS = Number.POSITIVE_INFINITY;
export const TTL_ERROR_NETWORK_MS = 5 * 1000;

export type ServerFeaturesSnapshot =
    | Readonly<{ status: 'ready'; features: ServerFeatures; publishedHomeConnectionDescriptor?: ServerFeatures['homeConnectionDescriptor']; serverIdentityId?: string | null }>
    | Readonly<{ status: 'unsupported'; reason: 'endpoint_missing' }>
    | Readonly<{ status: 'unsupported'; reason: 'invalid_payload'; cause: HomeResponseIncompatibleCause }>
    | Readonly<{ status: 'error'; reason: 'network' | 'home_unreachable' | 'timeout' | 'response_status' | 'identity_conflict'; httpStatus?: number; certificateFailure?: HomeClientCertificateFailure; retryLater?: RetryLaterHints }>;

export const cache = new AsyncTtlCache<ServerFeaturesSnapshot>({
    successTtlMs: TTL_READY_MS,
    errorTtlMs: TTL_ERROR_NETWORK_MS,
});
// Authentication extends the same Home view. This metadata distinguishes a public
// answer that still needs upgrading; full descriptors never enter public storage.
export const authenticatedSnapshotKeys = new Set<string>();

const PUBLIC_SNAPSHOT_STORAGE_PREFIX = 'server-features-snapshot-v1:';
const StoredPublicSnapshotSchema = z.object({
    serverUrl: z.string(),
    updatedAt: z.number(),
    expiresAt: z.number(),
    features: createStoredReadSchema(FeaturesResponseSchema),
    etag: z.optional(z.string()),
});

export type CachedServerFeaturesEtagEntry = Readonly<{
    etag: string;
    endpointPath: '/v1/features' | '/v1/features/authenticated';
    serverUrl: string;
    snapshot: Extract<ServerFeaturesSnapshot, { status: 'ready' }>;
}>;

export const etagByCacheKey = new Map<string, CachedServerFeaturesEtagEntry>();

export function publicSnapshotServerUrl(cacheKey: string): string | null {
    const active = getActiveServerSnapshot();
    return normalizeBaseUrl(getServerProfileById(cacheKey)?.serverUrl
        ?? (areServerProfileIdentifiersEquivalent(cacheKey, active.serverId) ? active.serverUrl : ''));
}

/** Public discovery only. The existing cache keeps last-known facts while refreshing; reload
 * restores that same entry and its original freshness, never an authenticated descriptor. */
export function restorePublicSnapshot(cacheKey: string): void {
    if (cache.get(cacheKey) || authenticatedSnapshotKeys.has(cacheKey)) return;
    try {
        const raw = getPersistenceStorage().getString(`${PUBLIC_SNAPSHOT_STORAGE_PREFIX}${cacheKey}`);
        if (!raw) return;
        const parsed = StoredPublicSnapshotSchema.safeParse(JSON.parse(raw));
        if (!parsed.success || parsed.data.serverUrl !== publicSnapshotServerUrl(cacheKey)) return;
        const { features, updatedAt, expiresAt, etag } = parsed.data;
        const restoredSnapshot: Extract<ServerFeaturesSnapshot, { status: 'ready' }> = {
            status: 'ready',
            features,
            serverIdentityId: features.capabilities.serverIdentity.serverIdentityId,
        };
        cache.setSuccess(cacheKey, restoredSnapshot,
            { nowMs: updatedAt, ttlMs: expiresAt - updatedAt });
        if (typeof etag === 'string' && etag.trim().length > 0 && !etagByCacheKey.has(cacheKey)) {
            etagByCacheKey.set(cacheKey, {
                etag: etag.trim(),
                endpointPath: '/v1/features',
                serverUrl: parsed.data.serverUrl,
                snapshot: restoredSnapshot,
            });
        }
    } catch {
        // Unreadable derived storage is a cold start; network discovery still owns the answer.
    }
}

export function persistPublicSnapshot(cacheKey: string): void {
    try {
        const entry = cache.get(cacheKey);
        const key = `${PUBLIC_SNAPSHOT_STORAGE_PREFIX}${cacheKey}`;
        if (authenticatedSnapshotKeys.has(cacheKey) || entry?.kind !== 'success' || entry.value.status !== 'ready') {
            getPersistenceStorage().delete(key);
            return;
        }
        const serverUrl = publicSnapshotServerUrl(cacheKey);
        if (!serverUrl) return;
        const cachedEtag = etagByCacheKey.get(cacheKey);
        const persistedEtag = cachedEtag && cachedEtag.endpointPath === '/v1/features' && cachedEtag.serverUrl === serverUrl
            ? cachedEtag.etag
            : undefined;
        // A reload is a new connection: a per-connection answer restores as last-known, not fresh.
        getPersistenceStorage().set(key, JSON.stringify({
            serverUrl,
            updatedAt: entry.updatedAt,
            expiresAt: Number.isFinite(entry.expiresAt) ? entry.expiresAt : entry.updatedAt,
            features: entry.value.features,
            ...(persistedEtag ? { etag: persistedEtag } : {}),
        }));
    } catch {
        // Optional derived persistence cannot turn successful discovery into a failure.
    }
}

export function getCacheKey(serverId?: string): string {
    const snapshot = getActiveServerSnapshot();
    const requested = String(serverId ?? '').trim();
    if (!requested || areServerProfileIdentifiersEquivalent(requested, snapshot.serverId)) return snapshot.serverId;
    return resolveServerProfileScopeIdForIdentifier(requested);
}

export function getCachedServerFeaturesSnapshot(params?: { serverId?: string }): ServerFeaturesSnapshot | null {
    const cacheKey = getCacheKey(params?.serverId);
    restorePublicSnapshot(cacheKey);
    const cached = cache.get(cacheKey);
    return cached?.kind === 'success' ? cached.value : null;
}

export function clearPersistedPublicServerFeaturesSnapshots(): void {
    for (const key of getPersistenceStorage().getAllKeys()) {
        if (key.startsWith(PUBLIC_SNAPSHOT_STORAGE_PREFIX)) getPersistenceStorage().delete(key);
    }
}
