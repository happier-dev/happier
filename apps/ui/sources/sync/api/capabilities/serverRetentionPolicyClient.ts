import { AsyncTtlCache } from '@happier-dev/protocol/common/asyncTtlCache';
import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { ServerRetentionPolicyV2Schema } from '@happier-dev/protocol/retention/serverRetentionPolicyV2';

import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';
import { createServerFetchAtEndpoint, serverFetch, type ServerFetch } from '@/sync/http/client';
import { getServerFeaturesSnapshot, resolveExplicitServerFeatureTransport } from './serverFeaturesClient';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    areServerProfileIdentifiersEquivalent,
    getServerProfileById,
    resolveServerProfileScopeIdForIdentifier,
} from '@/sync/domains/server/serverProfiles';
import { normalizeBaseUrl } from './probeAuthenticatedServerAuthPingEndpoint';
import { runtimeFetchWithServerReachability } from '@/sync/runtime/connectivity/serverReachabilityRuntimeFetch';
import type { ResolvedServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import { fireAndForget } from '@/utils/system/fireAndForget';
import {
    normalizeServerRetentionPolicyV2,
    readServerRetentionPolicy,
    type ServerRetentionPolicyView,
} from '@/sync/domains/server/retention/serverRetentionPolicy';

const cache = new AsyncTtlCache<ServerRetentionPolicyView>({
    successTtlMs: 10 * 60 * 1000,
    errorTtlMs: 5 * 1000,
});

/**
 * One read of a Home's retention policy. `failed` means the policy could not be read (the Home did
 * not answer, answered with an error, or sent a policy this client cannot parse): a reader shows
 * that it could not read it, never a verdict from the features snapshot.
 */
export type ServerRetentionPolicyRead =
    | Readonly<{ status: 'ready'; policy: ServerRetentionPolicyView }>
    | Readonly<{ status: 'failed' }>;

/** Welcome's admitted anonymous transport and its observation of this exact Home. */
export type PublicRetentionPolicyEndpoint = Readonly<{
    serverId: string;
    endpointUrl: string;
    generation: ReturnType<typeof getActiveServerSnapshot>['generation'];
    request: ServerFetch;
    /** Ends with the reader's transport. */
    signal: AbortSignal;
    features: FeaturesResponse;
}>;

function joinBaseAndPath(baseUrl: string, path: string): string {
    return `${String(baseUrl).replace(/\/+$/, '')}${path}`;
}

/**
 * Reads the complete `/v2/retention-policy`. How long it may wait is the transport owners' budget
 * (`serverFetch`, or the reachability runtime for another saved Home), not a cutoff of its own. An
 * older Home without the endpoint (404) answers with its features snapshot, which is explicitly
 * incomplete (`legacy_partial`).
 */
export async function getServerRetentionPolicy(params?: {
    serverId?: string;
    force?: boolean;
    publicEndpoint?: PublicRetentionPolicyEndpoint;
}): Promise<ServerRetentionPolicyRead> {
    const active = getActiveServerSnapshot();
    const requested = String(params?.serverId ?? '').trim();
    const endpoint = params?.publicEndpoint;
    const explicit = !endpoint && requested.length > 0 && !areServerProfileIdentifiersEquivalent(requested, active.serverId);
    const serverId = endpoint?.serverId ?? (explicit ? resolveServerProfileScopeIdForIdentifier(requested) : active.serverId);
    const cacheKey = endpoint
        ? JSON.stringify(['public', serverId, endpoint.endpointUrl, endpoint.generation])
        : serverId;

    const cached = cache.get(cacheKey);
    if (!params?.force && cached && cache.isFresh(cached)) {
        return cached.kind === 'success' ? { status: 'ready', policy: cached.value } : { status: 'failed' };
    }

    const read = async (): Promise<ServerRetentionPolicyRead> => {
        const succeed = (policy: ServerRetentionPolicyView): ServerRetentionPolicyRead => {
            cache.setSuccess(cacheKey, policy);
            return { status: 'ready', policy };
        };
        const fail = (): ServerRetentionPolicyRead => {
            cache.setError(cacheKey);
            return { status: 'failed' };
        };
        const explicitProfile = explicit ? getServerProfileById(serverId) : null;
        const explicitUrl = explicit ? normalizeBaseUrl(explicitProfile?.serverUrl ?? '') : null;
        if (explicit && !explicitUrl) return fail();

        const conditionalScope = resolveHttpConditionalScope({
            namespace: 'server-retention-policy',
            serverId,
            endpointUrl: endpoint?.endpointUrl ?? (explicit ? explicitUrl : active.serverUrl),
            generation: endpoint?.generation ?? (explicit ? '' : active.generation),
        });
        const conditionalKey = buildHttpConditionalCacheKey(conditionalScope, '/v2/retention-policy');
        const conditionalCached = readConditionalHttpCache<ServerRetentionPolicyView>(conditionalKey);
        const requestInit: RequestInit = conditionalCached
            ? { method: 'GET', headers: { 'If-None-Match': conditionalCached.etag } }
            : { method: 'GET' };

        let transport: ResolvedServerScopedTransport | null = null;
        try {
            if (explicitProfile) {
                transport = await resolveExplicitServerFeatureTransport({ serverId, profile: explicitProfile });
            }
            const request = transport
                ? createServerFetchAtEndpoint({
                    endpointUrl: transport.canonicalServerUrl,
                    runtimeOrigin: transport.runtimeOrigin,
                    ...(transport.homeCarrier ? { homeCarrier: transport.homeCarrier } : {}),
                    ...(transport.certificateEndpoint ? { certificateEndpoint: transport.certificateEndpoint } : {}),
                    serverId,
                    credentials: null,
                })
                : endpoint?.request ?? serverFetch;
            const response = explicit && !transport
                ? await runtimeFetchWithServerReachability({
                    serverUrl: explicitUrl!,
                    ...(explicitProfile?.serverIdentityId ? { homeIdentityId: explicitProfile.serverIdentityId } : {}),
                    token: null,
                    url: joinBaseAndPath(explicitUrl!, '/v2/retention-policy'),
                    init: requestInit,
                })
                : await request('/v2/retention-policy', requestInit, { includeAuth: false, retry: 'none' });
            if (response.status === 304 && conditionalCached) {
                return succeed(conditionalCached.value);
            }
            if (response.status === 404) {
                deleteConditionalHttpCacheEntry(conditionalKey);
                if (endpoint) {
                    const legacy = readServerRetentionPolicy(endpoint.features);
                    return legacy ? succeed(legacy) : fail();
                }
                const features = await getServerFeaturesSnapshot({ serverId: requested || undefined });
                const legacy = features.status === 'ready' ? readServerRetentionPolicy(features.features) : null;
                return legacy ? succeed(legacy) : fail();
            }
            if (!response.ok) {
                if (response.status === 401 || response.status === 403) {
                    deleteConditionalHttpCacheEntry(conditionalKey);
                }
                return fail();
            }
            const parsed = ServerRetentionPolicyV2Schema.safeParse(await response.json());
            if (!parsed.success) return fail();
            const normalized = normalizeServerRetentionPolicyV2(parsed.data);
            const etag = response.headers?.get?.('etag')?.trim();
            writeConditionalHttpCache(conditionalScope, conditionalKey, etag ? { etag, value: normalized } : null);
            return succeed(normalized);
        } catch {
            // Given up by its reader: that says nothing about the Home.
            return endpoint?.signal.aborted ? { status: 'failed' } : fail();
        } finally {
            if (transport) fireAndForget(transport.release(), { tag: 'serverRetentionPolicyClient.releaseTransport' });
        }
    };
    // An admitted transport ends with the reader that opened it, so its read is never shared with the next reader.
    return endpoint ? await read() : await cache.runDedupe(cacheKey, read);
}

function cacheKeyForHome(serverId?: string): string {
    const active = getActiveServerSnapshot();
    const requested = String(serverId ?? '').trim();
    return requested && !areServerProfileIdentifiersEquivalent(requested, active.serverId)
        ? resolveServerProfileScopeIdForIdentifier(requested)
        : active.serverId;
}

export function getCachedServerRetentionPolicy(serverId?: string): ServerRetentionPolicyView | null {
    const cached = cache.get(cacheKeyForHome(serverId));
    return cached?.kind === 'success' ? cached.value : null;
}

const changeListeners = new Set<(serverId: string) => void>();

/** Wakes the readers on screen when a Home's policy may have changed. */
export function subscribeServerRetentionPolicyChanges(listener: (serverId: string) => void): () => void {
    changeListeners.add(listener);
    return () => { changeListeners.delete(listener); };
}

/**
 * This Home's settings were saved, so its policy is read again: at once by a reader on screen,
 * otherwise by the next one. Until that answers, readers keep the last policy they showed.
 */
export function markServerRetentionPolicyChanged(serverId: string): void {
    const cacheKey = cacheKeyForHome(serverId);
    const cached = cache.get(cacheKey);
    if (cached?.kind === 'success') cache.setSuccess(cacheKey, cached.value, { ttlMs: 0 });
    for (const listener of changeListeners) listener(serverId);
}

export function resetServerRetentionPolicyClientForTests(): void {
    cache.clear();
}
