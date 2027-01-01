import { readHomeClientCertificateFailure, readHomeClientCertificateRefusal, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { prepareHomeClientCertificateEndpoint, supportsHomeClientCertificateTransport, type PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { FeaturesResponseSchema, type FeaturesResponse as ServerFeatures } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { z } from 'zod/mini';
import { AsyncTtlCache } from '@happier-dev/protocol/common/asyncTtlCache';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { retainsHomeReadOnCredentialRenewal, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';

import * as serverHttp from '@/sync/http/client';
import type { ServerFetch } from '@/sync/http/client';
import {
    ServerFetchAbortedForServerSwitchError,
    StaleServerGenerationError,
} from '@/sync/http/client';
import { getActiveServerCertificateEndpoint, getActiveServerHomeCarrier, getActiveServerSnapshot, subscribeActiveServer } from '@/sync/domains/server/serverRuntime';
import {
    areServerProfileIdentifiersEquivalent,
    getSavedHomeConnectionAddress,
    getServerProfileById,
    isOtherIdentifiedHomeAtLoopbackUrl,
    readActiveHomeTransport,
    resolveHomeCarrierDescriptor,
    resolveServerProfileScopeIdForIdentifier,
    reconcileServerProfileHomeConnectionDescriptor,
    setServerProfileIdentityForUrl,
} from '@/sync/domains/server/serverProfiles';
import { readServerFeaturesResponse } from './serverFeaturesParse';
import type { HomeResponseIncompatibleCause } from './decodeBoundedJsonResponse';
import { runtimeFetchWithServerReachability } from '@/sync/runtime/connectivity/serverReachabilityRuntimeFetch';
import { ServerReachabilityOfflineError } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { normalizeBaseUrl } from './probeAuthenticatedServerAuthPingEndpoint';
import { isServerFeaturesProbeRetryable } from './serverFeaturesProbeRetryability';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import type { ResolvedServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { isServerRuntimeTransportPublished, requiresSelectedHomeTransport } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import { isAbortError } from '@/sync/http/abortError';
import { resolveIndependentHttpsServerOrigin } from '@/sync/domains/server/url/serverUrlCanonical';

export { isServerFeaturesProbeRetryable } from './serverFeaturesProbeRetryability';

/**
 * A ready descriptor is the Home's answer for the current connection: deploys restart the server
 * and drop sockets, and the reconnect expires it (`expireServerFeaturesSnapshotForReconnect`).
 * A bit changed without a reconnect shows at the next one; server gates still refuse per request.
 */
const TTL_READY_MS = Number.POSITIVE_INFINITY;
const TTL_UNSUPPORTED_ENDPOINT_MISSING_MS = 60 * 60 * 1000;
const TTL_UNSUPPORTED_INVALID_PAYLOAD_MS = 10 * 60 * 1000;
const TTL_ERROR_NETWORK_MS = 5 * 1000;
const TTL_ERROR_TIMEOUT_MS = 5 * 1000;
const TTL_ERROR_RESPONSE_STATUS_MS = 30 * 1000;
// A successfully parsed Home descriptor can still describe an active indexing
// transition. Reuse the existing short retry window for transient feature
// observations; this protects readiness freshness without a Search-owned poller.
const TTL_TRANSITIONAL_FEATURE_MS = TTL_ERROR_NETWORK_MS;

export type ServerFeaturesSnapshot =
    | Readonly<{ status: 'ready'; features: ServerFeatures; serverIdentityId?: string | null }>
    | Readonly<{ status: 'unsupported'; reason: 'endpoint_missing' }>
    | Readonly<{ status: 'unsupported'; reason: 'invalid_payload'; cause: HomeResponseIncompatibleCause }>
    | Readonly<{ status: 'error'; reason: 'network' | 'home_unreachable' | 'timeout' | 'response_status' | 'identity_conflict'; httpStatus?: number; certificateFailure?: HomeClientCertificateFailure }>;

export function isServerFeaturesAccessRefused(snapshot: ServerFeaturesSnapshot | null | undefined): boolean {
    return snapshot?.status === 'error' && snapshot.reason === 'response_status'
        && (snapshot.httpStatus === 401 || snapshot.httpStatus === 403);
}

async function readRefusedFeatures(response: Response): Promise<ServerFeaturesSnapshot> {
    return {
        status: 'error', reason: 'response_status', httpStatus: response.status,
        ...(response.status === 400 ? { certificateFailure: await readHomeClientCertificateRefusal(response) } : {}),
    };
}

export function readServerFeaturesCertificateFailure(snapshot: ServerFeaturesSnapshot | undefined): HomeClientCertificateFailure | undefined {
    if (snapshot?.status !== 'error') return undefined;
    return snapshot.certificateFailure;
}

export type VerifiedHomeServerFeaturesObservation = Readonly<{
    snapshot: Extract<ServerFeaturesSnapshot, { status: 'ready' }>;
    endpointUrl: string;
    runtimeOrigin?: string;
    homeCarrierEndpointId?: string;
    serverId?: string;
    serverIdentityId?: string;
    source: 'active_snapshot' | 'endpoint_probe';
}>;

const cache = new AsyncTtlCache<ServerFeaturesSnapshot>({
    successTtlMs: TTL_READY_MS,
    errorTtlMs: TTL_ERROR_NETWORK_MS,
});
// Authentication extends the same Home view. This metadata distinguishes a public
// answer that still needs upgrading; full descriptors never enter public storage.
const authenticatedSnapshotKeys = new Set<string>();
// Explicit endpoint probes are diagnostic inputs for their caller, not active
// Home state. Keep their cache and in-flight map separate so a probe cannot
// notify active feature subscribers or collide with an id-scoped entry.
const endpointCache = new AsyncTtlCache<ServerFeaturesSnapshot>({
    successTtlMs: TTL_READY_MS,
    errorTtlMs: TTL_ERROR_NETWORK_MS,
});
const snapshotListeners = new Map<(invalidated: boolean) => void, readonly string[] | undefined>();
let unsubscribeSnapshotActiveHome: (() => void) | undefined;
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const transientRetryAtByHome = new Map<string, number>();
const PUBLIC_SNAPSHOT_STORAGE_PREFIX = 'server-features-snapshot-v1:';
const StoredPublicSnapshotSchema = z.object({
    serverUrl: z.string(),
    updatedAt: z.number(),
    expiresAt: z.number(),
    features: createStoredReadSchema(FeaturesResponseSchema),
    etag: z.optional(z.string()),
});

type CachedServerFeaturesEtagEntry = Readonly<{
    etag: string;
    endpointPath: '/v1/features' | '/v1/features/authenticated';
    serverUrl: string;
    snapshot: Extract<ServerFeaturesSnapshot, { status: 'ready' }>;
}>;

const etagByCacheKey = new Map<string, CachedServerFeaturesEtagEntry>();

function readFeaturesResponseEtag(response: Response): string | null {
    const raw = response.headers?.get?.('etag');
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function publicSnapshotServerUrl(cacheKey: string): string | null {
    const active = getActiveServerSnapshot();
    return normalizeBaseUrl(getServerProfileById(cacheKey)?.serverUrl
        ?? (areServerProfileIdentifiersEquivalent(cacheKey, active.serverId) ? active.serverUrl : ''));
}

/** Public discovery only. The existing cache keeps last-known facts while refreshing; reload
 * restores that same entry and its original freshness, never an authenticated descriptor. */
function restorePublicSnapshot(cacheKey: string): void {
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

function persistPublicSnapshot(cacheKey: string): void {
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

function notifyServerFeaturesSnapshotChanged(invalidated = false): void {
    for (const listener of snapshotListeners.keys()) {
        listener(invalidated);
    }
}

function clearSnapshotRetry(cacheKey: string): void {
    const timer = retryTimers.get(cacheKey);
    if (timer !== undefined) clearTimeout(timer);
    retryTimers.delete(cacheKey);
}

function hasSnapshotDemand(cacheKey: string): boolean {
    if (snapshotListeners.size === 0) return false;
    const activeKey = getCacheKey();
    for (const serverIds of snapshotListeners.values()) {
        if (serverIds === undefined ? activeKey === cacheKey : serverIds.some(id => getCacheKey(id) === cacheKey)) return true;
    }
    return false;
}

function clearUnobservedSnapshotRetries(): void {
    for (const key of retryTimers.keys()) {
        if (!hasSnapshotDemand(key)) clearSnapshotRetry(key);
    }
}

/** Recovery uses the snapshot's existing retry deadline, once per Home while observed. */
function armSnapshotRetry(cacheKey: string): void {
    clearSnapshotRetry(cacheKey);
    if (!hasSnapshotDemand(cacheKey)) return;
    const entry = cache.get(cacheKey);
    if (entry?.kind !== 'success') return;
    const delay = getServerFeaturesSnapshotRetryDelayMs({ serverId: cacheKey, snapshot: entry.value });
    if (delay === null) return;
    const timer = setTimeout(() => {
        if (retryTimers.get(cacheKey) !== timer) return;
        retryTimers.delete(cacheKey);
        fireAndForget(getServerFeaturesSnapshot({ serverId: cacheKey }), { tag: 'serverFeaturesClient.retrySnapshot' });
    }, delay);
    retryTimers.set(cacheKey, timer);
}

function reconcileServerRequirements(serverUrl: string | null, snapshot: ServerFeaturesSnapshot): void {
    // A pending or retryable observation does not retract accepted protocol
    // support, and neither does a refused sign-in: it describes the credential,
    // not the server. Conclusive replacement still withdraws incompatible/absent
    // requirements before subscribers can admit another stored-content read.
    if (!serverUrl || isServerFeaturesProbeRetryable(snapshot) || isServerFeaturesAccessRefused(snapshot)) return;
    recordAccountStoredContentServerRequirements({
        serverUrl,
        requirements: snapshot.status === 'ready'
            ? snapshot.features.capabilities.accountStoredContentCompatibility
            : undefined,
    });
}

function writeServerFeaturesSnapshot(
    cacheKey: string,
    snapshot: ServerFeaturesSnapshot,
    ttlMs: number,
    // Presentation priming carries no fresh server observation authority.
    serverUrl: string | null = null,
): ServerFeaturesSnapshot {
    const previous = cache.get(cacheKey);
    const retained = retainServerFeaturesSnapshot(previous?.kind === 'success' ? previous.value : undefined, snapshot);
    transientRetryAtByHome.delete(cacheKey);
    reconcileServerRequirements(serverUrl, retained);
    cache.setSuccess(cacheKey, retained, { ttlMs });
    armSnapshotRetry(cacheKey);
    if (previous?.kind !== 'success' || retained !== previous.value) notifyServerFeaturesSnapshotChanged();
    return retained;
}

type ActiveFeatureProjection = 'public' | 'authenticated';

function retainServerFeaturesSnapshot(
    previous: ServerFeaturesSnapshot | undefined,
    snapshot: ServerFeaturesSnapshot,
): ServerFeaturesSnapshot {
    return previous && stableJsonStringify(previous) === stableJsonStringify(snapshot) ? previous : snapshot;
}

/**
 * Keys of reads currently in flight. The first read of a Home
 * learns its identity, which renames the same Home (URL-derived id -> identity
 * id) and notifies id-keyed consumers before that read publishes. A request
 * under the renamed id is the same Home's read, so it joins the in-flight one
 * instead of reading again. A different Home never matches.
 */
const pendingReads = new Map<string, () => AuthCredentials | undefined>();

function resolveSameHomeReadKey(cacheKey: string): string {
    if (pendingReads.has(cacheKey)) return cacheKey;
    const targetUrl = publicSnapshotServerUrl(cacheKey);
    const targetProfile = getServerProfileById(cacheKey);
    const targetIdentity = targetProfile?.serverIdentityId ?? targetProfile?.legacyServerIds?.[0];
    for (const key of pendingReads.keys()) {
        if (areServerProfileIdentifiersEquivalent(key, cacheKey)) return key;
        if (targetUrl && publicSnapshotServerUrl(key) === targetUrl) {
            const pendingProfile = getServerProfileById(key);
            if (!pendingProfile || !isOtherIdentifiedHomeAtLoopbackUrl(targetUrl, targetIdentity, pendingProfile)) return key;
        }
    }
    return cacheKey;
}

function writeActiveProjectionSnapshot(
    projection: ActiveFeatureProjection,
    cacheKey: string,
    snapshot: ServerFeaturesSnapshot,
    ttlMs: number,
    serverUrl: string | null,
): ServerFeaturesSnapshot {
    const sameProjection = projection !== 'authenticated' || authenticatedSnapshotKeys.has(cacheKey);
    if (sameProjection && isServerFeaturesProbeRetryable(snapshot)) {
        const previous = cache.get(cacheKey);
        if (previous?.kind === 'success' && previous.value.status === 'ready') {
            cache.setSuccess(cacheKey, previous.value, { ttlMs });
            transientRetryAtByHome.set(cacheKey, Date.now() + ttlMs);
            armSnapshotRetry(cacheKey);
            notifyServerFeaturesSnapshotChanged();
            return previous.value;
        }
    }
    if (projection === 'authenticated') authenticatedSnapshotKeys.add(cacheKey);
    transientRetryAtByHome.delete(cacheKey);
    // An offline health verdict settles this observation without replacing
    // the last feature declaration received from the Home.
    const offline = snapshot.status === 'error' && snapshot.reason === 'home_unreachable';
    const retained = writeServerFeaturesSnapshot(cacheKey, snapshot, ttlMs, offline ? null : serverUrl);
    if (!offline) persistPublicSnapshot(cacheKey);
    return retained;
}

function writeEndpointServerFeaturesSnapshot(
    cacheKey: string,
    serverUrl: string,
    snapshot: ServerFeaturesSnapshot,
    ttlMs: number,
): void {
    reconcileServerRequirements(serverUrl, snapshot);
    endpointCache.setSuccess(cacheKey, snapshot, { ttlMs });
}

/** Omit serverIds to follow the active Home. An empty list subscribes only to cached changes. */
export function subscribeServerFeaturesSnapshot(
    listener: (invalidated: boolean) => void,
    serverIds?: readonly string[],
): () => void {
    if (snapshotListeners.size === 0) {
        unsubscribeSnapshotActiveHome = subscribeActiveServer(({ serverId }) => {
            clearUnobservedSnapshotRetries();
            if (!retryTimers.has(serverId)) armSnapshotRetry(serverId);
        });
    }
    snapshotListeners.set(listener, serverIds);
    for (const key of serverIds?.map(getCacheKey) ?? [getCacheKey()]) {
        if (!retryTimers.has(key)) armSnapshotRetry(key);
    }
    return () => {
        snapshotListeners.delete(listener);
        clearUnobservedSnapshotRetries();
        if (snapshotListeners.size === 0) {
            unsubscribeSnapshotActiveHome?.();
            unsubscribeSnapshotActiveHome = undefined;
        }
    };
}

function isEndpointMissing(status: number): boolean {
    return status === 404 || status === 405 || status === 501;
}

function getCacheTtlMs(snapshot: ServerFeaturesSnapshot): number {
    if (snapshot.status === 'ready') {
        return snapshot.features.capabilities.homeSearch?.reason === 'indexing'
            ? TTL_TRANSITIONAL_FEATURE_MS
            : TTL_READY_MS;
    }
    if (snapshot.status === 'unsupported') {
        return snapshot.reason === 'endpoint_missing'
            ? TTL_UNSUPPORTED_ENDPOINT_MISSING_MS
            : TTL_UNSUPPORTED_INVALID_PAYLOAD_MS;
    }

    // error
    switch (snapshot.reason) {
        case 'timeout':
            return TTL_ERROR_TIMEOUT_MS;
        case 'network':
            return TTL_ERROR_NETWORK_MS;
        case 'response_status':
        case 'identity_conflict':
            return TTL_ERROR_RESPONSE_STATUS_MS;
        default:
            return TTL_ERROR_NETWORK_MS;
    }
}

function getCacheKey(serverId?: string): string {
    const snapshot = getActiveServerSnapshot();
    const requested = String(serverId ?? '').trim();
    if (!requested || areServerProfileIdentifiersEquivalent(requested, snapshot.serverId)) return snapshot.serverId;
    return resolveServerProfileScopeIdForIdentifier(requested);
}

/**
 * What a read of this Home's features answers without any I/O: its fresh cached success. A forced read and a
 * stale or missing entry return null and go through the read. Features are Home facts, so every consumer that
 * mounts on a screen or Session switch shares this answer instead of starting its own wait.
 */
function readKnownFreshSnapshot(projection: ActiveFeatureProjection, cacheKey: string, force: boolean): ServerFeaturesSnapshot | null {
    if (force) return null;
    if (projection === 'public') restorePublicSnapshot(cacheKey);
    if (projection === 'authenticated' && !authenticatedSnapshotKeys.has(cacheKey)) return null;
    const entry = cache.get(cacheKey);
    return entry?.kind === 'success' && cache.isFresh(entry) ? entry.value : null;
}

function readKnownServerFeaturesSnapshotForProjection(
    read: Readonly<{ projection: ActiveFeatureProjection; serverId?: string; force?: boolean }>,
): ServerFeaturesSnapshot | null {
    if (requiresExplicitTransportDrain(read.serverId)) return null;
    return readKnownFreshSnapshot(read.projection, getCacheKey(read.serverId), read.force ?? false);
}

/**
 * The Home's features when they are already known and fresh (no I/O), else null. A consumer that mounts per
 * screen or Session uses it before starting a wait, so a switch re-reads nothing and starts no observer; on null
 * it calls {@link getServerFeaturesSnapshot}, which revalidates a stale answer.
 */
export function readKnownServerFeaturesSnapshot(params?: Readonly<{ serverId?: string }>): ServerFeaturesSnapshot | null {
    return readKnownServerFeaturesSnapshotForProjection({ projection: 'public', serverId: params?.serverId });
}

/** An explicit (non-focused) Iroh Home drains retained transport release custody before any cached answer. */
function requiresExplicitTransportDrain(serverId: string | undefined): boolean {
    const requested = String(serverId ?? '').trim();
    if (!requested || areServerProfileIdentifiersEquivalent(requested, getActiveServerSnapshot().serverId)) return false;
    return getServerProfileById(resolveServerProfileScopeIdForIdentifier(requested))?.homeConnectionDescriptor?.endpoints
        .some((endpoint) => endpoint.kind === 'iroh') === true;
}

function joinBaseAndPath(baseUrl: string, path: string): string {
    const base = String(baseUrl ?? '').replace(/\/+$/, '');
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${base}${normalizedPath}`;
}

/**
 * Explicit endpoint probes are keyed by their stable URL and effective request
 * origin rather than the focused server id. Keep the namespace separate from
 * id-scoped entries in the legacy active-server cache; a URL is allowed to be
 * unknown to the local profile store.
 */
function getEndpointCacheKey(
    endpointUrl: string,
    runtimeOrigin: string,
    homeCarrier?: HomeCarrier,
    expectedServerIdentityId?: string,
    certificateEndpoint?: PreparedHomeCertificateEndpoint,
    redirect?: 'error',
): string {
    const target = `endpoint:${endpointUrl}\u0000identity:${expectedServerIdentityId ?? 'unknown'}\u0000runtime:${runtimeOrigin}\u0000carrier:${homeCarrier?.endpointId ?? 'url'}`;
    const certificateScope = certificateEndpoint
        ? `\u0000certificate:${JSON.stringify([certificateEndpoint.endpoint.leaseId, certificateEndpoint.bindingId])}`
        : '';
    const redirectScope = redirect === 'error' ? '\u0000redirect:error' : '';
    return target + certificateScope + redirectScope;
}

function normalizeExplicitEndpointUrl(raw: unknown): string {
    const value = String(raw ?? '').trim();
    if (!value) return '';
    try {
        const parsed = new URL(value);
        parsed.username = '';
        parsed.password = '';
        parsed.search = '';
        parsed.hash = '';
        return parsed.toString().replace(/\/+$/, '');
    } catch {
        return '';
    }
}

function resolveEffectiveProbeRuntimeOrigin(
    endpointUrl: string,
    runtimeOrigin: unknown,
): string {
    const candidate = String(runtimeOrigin ?? '').trim();
    if (!candidate) return endpointUrl;
    try {
        const parsed = new URL(candidate);
        if (
            (parsed.protocol === 'http:' || parsed.protocol === 'https:')
            && !parsed.username
            && !parsed.password
            && !parsed.search
            && !parsed.hash
        ) {
            return parsed.toString().replace(/\/+$/, '');
        }
    } catch {
        // Invalid runtime origins use the same stable-endpoint fallback as the
        // explicit request adapter.
    }
    return endpointUrl;
}


export async function resolveExplicitServerFeatureTransport(params: Readonly<{
    serverId: string;
    profile: NonNullable<ReturnType<typeof getServerProfileById>>;
    credentials?: AuthCredentials;
}>): Promise<ResolvedServerScopedTransport | null> {
    // Profiles remain stable identity/routing input only. Runtime transport is
    // acquired from the existing server-scoped authority for the duration of
    // this request and is never written back to the profile.
    if (!params.profile.serverIdentityId || !resolveHomeCarrierDescriptor(params.profile)) return null;

    const credentials = params.credentials ?? await import('@/auth/storage/tokenStorage')
        .then(async ({ TokenStorage }) => await TokenStorage.getCredentialsForServerUrl(
            params.profile.serverUrl,
            { serverId: params.serverId },
        ));
    if (!credentials) return null;

    // Keep this import lazy: the native Iroh verification probe itself uses
    // this feature client at its explicit endpoint seam. Loading the scoped
    // transport owner only after this module is initialized avoids turning
    // that valid runtime composition into an eager module cycle.
    const { resolveServerScopedTransport } = await import(
        '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport'
    );
    return await resolveServerScopedTransport({
        profile: params.profile,
        credentials,
    });
}

async function drainExplicitServerFeatureTransportReleaseCustody(): Promise<void> {
    const { drainRetainedHomeCarrierReleases } = await import(
        '@/sync/runtime/homeCarrierPolicy'
    );
    await drainRetainedHomeCarrierReleases();
}

async function getServerFeaturesSnapshotWithRetry(
    params: {
        timeoutMs?: number;
        force?: boolean;
        serverId?: string;
        projection?: ActiveFeatureProjection;
        credentials?: AuthCredentials;
        scopedTransport?: ResolvedServerScopedTransport;
        signal?: AbortSignal;
    } | undefined,
    onStart: () => void,
): Promise<ServerFeaturesSnapshot> {
    const force = params?.force ?? false;
    let projection = params?.projection ?? 'public';
    let credentials = params?.credentials;
    let cacheKey = getCacheKey(params?.serverId);
    const requestedServerId = String(params?.serverId ?? '').trim();
    let activeSnapshot = getActiveServerSnapshot();
    const isExplicitServerRequest = requestedServerId.length > 0
        && !areServerProfileIdentifiersEquivalent(requestedServerId, activeSnapshot.serverId);
    const explicitServerId = isExplicitServerRequest ? resolveServerProfileScopeIdForIdentifier(requestedServerId) : '';
    const explicitServerProfile = isExplicitServerRequest
        ? getServerProfileById(explicitServerId)
        : null;
    const explicitServerUrl = isExplicitServerRequest
        ? normalizeBaseUrl(explicitServerProfile?.serverUrl ?? '')
        : null;
    const explicitRuntimeOrigin = explicitServerProfile ? getSavedHomeConnectionAddress({
        canonicalServerUrl: explicitServerProfile.canonicalServerUrl ?? explicitServerProfile.serverUrl,
        serverIdentityId: explicitServerProfile.id,
    }) : null;
    if (projection === 'public') restorePublicSnapshot(cacheKey);

    // A previous explicit probe can finish its feature response before its
    // request-scoped transport release rejects. Retry that retained cleanup at
    // the next explicit Iroh operation boundary, before a cached feature result
    // can bypass transport ownership entirely. A repeated cleanup failure stays
    // retained and does not invalidate an otherwise valid cached observation.
    if (requiresExplicitTransportDrain(params?.serverId)) {
        await drainExplicitServerFeatureTransportReleaseCustody();
    }

    const known = readKnownFreshSnapshot(projection, cacheKey, force);
    if (known) return known;

    const readKey = resolveSameHomeReadKey(cacheKey);
    if (projection === 'authenticated' && !authenticatedSnapshotKeys.has(readKey) && !pendingReads.has(readKey)) {
        // A public answer cannot decide authenticated gates, including when the
        // upgrade fails. Retire that read before its replacement can publish.
        cache.delete(readKey);
        authenticatedSnapshotKeys.add(readKey);
    }
    const snapshot = await cache.runDedupe(readKey, async ({ signal, isCurrent }): Promise<ServerFeaturesSnapshot> => {
        onStart();
        const signedCredential = () => projection === 'authenticated' ? credentials : undefined;
        pendingReads.set(readKey, signedCredential);
        try {
            if (params?.projection === undefined) {
                const serverUrl = isExplicitServerRequest ? explicitServerUrl : activeSnapshot.serverUrl;
                credentials = serverUrl
                    ? await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: cacheKey }) ?? undefined
                    : undefined;
                projection = credentials ? 'authenticated' : 'public';
            }
            return await readServerFeaturesSnapshot({ signal, isCurrent });
        } finally {
            if (pendingReads.get(readKey) === signedCredential) pendingReads.delete(readKey);
        }
    }, { signal: params?.signal });
    // An authenticated caller can join discovery while its credentials resolve.
    // Only a completed public answer still needs an authenticated upgrade.
    if (params?.projection === 'authenticated' && !params.signal?.aborted
        && !authenticatedSnapshotKeys.has(getCacheKey(params.serverId))) {
        return await getServerFeaturesSnapshotWithRetry(params, onStart);
    }
    return snapshot;

    async function readServerFeaturesSnapshot({ signal, isCurrent }: Readonly<{ signal: AbortSignal; isCurrent: () => boolean }>): Promise<ServerFeaturesSnapshot> {
        const publishSnapshot = (value: ServerFeaturesSnapshot, key = cacheKey): ServerFeaturesSnapshot => {
            return isCurrent()
                ? writeActiveProjectionSnapshot(projection, key, value, getCacheTtlMs(value),
                    isExplicitServerRequest ? explicitServerUrl : activeSnapshot.serverUrl)
                : value;
        };
        const cachedEntry2 = cache.get(cacheKey);
        const cached2 = cachedEntry2?.kind === 'success' ? cachedEntry2.value : null;
        if (!force && cached2 && cachedEntry2 && cache.isFresh(cachedEntry2)
            && (projection !== 'authenticated' || authenticatedSnapshotKeys.has(cacheKey))) return cached2;

        if (isExplicitServerRequest && !explicitServerUrl) {
            const value: ServerFeaturesSnapshot = { status: 'error', reason: 'network' };
            return publishSnapshot(value);
        }

        // Public current-Home observations survive transport-owner retirement. Authenticated
        // observations retain their captured Account/Home; ordinary network failures still settle.
        // eslint-disable-next-line no-constant-condition
        while (true) {
            throwIfAborted(signal);
            let releaseExplicitTransport: (() => Promise<void>) | null = null;

            try {
                let response: Response;
                let descriptorObservation: 'exact' | 'public' = 'public';
                let reachedDirectly = false;
                const observedServerUrl = isExplicitServerRequest ? explicitServerUrl! : activeSnapshot.serverUrl;
                const primaryEndpointPath: '/v1/features' | '/v1/features/authenticated' =
                    projection === 'authenticated' ? '/v1/features/authenticated' : '/v1/features';
                const cachedEtagEntry = etagByCacheKey.get(cacheKey);
                const primaryConditionalEtag =
                    cachedEtagEntry
                    && cachedEtagEntry.endpointPath === primaryEndpointPath
                    && cachedEtagEntry.serverUrl === observedServerUrl
                        ? cachedEtagEntry
                        : null;
                let activeConditionalEtag: CachedServerFeaturesEtagEntry | null = primaryConditionalEtag;
                let resolvedEndpointPath: '/v1/features' | '/v1/features/authenticated' = primaryEndpointPath;
                const resolveFallbackConditionalEtag = (): CachedServerFeaturesEtagEntry | null => (
                    cachedEtagEntry
                    && cachedEtagEntry.endpointPath === '/v1/features'
                    && cachedEtagEntry.serverUrl === observedServerUrl
                        ? cachedEtagEntry
                        : null
                );
                // One binding for the whole signed read: the sign-in, its Home and that Home's selected
                // transport. A prepared transport is used as given; nothing below reads the live carrier.
                let signedTransport: Pick<ResolvedServerScopedTransport, 'canonicalServerUrl' | 'runtimeOrigin' | 'homeCarrier' | 'certificateEndpoint'> | null = null;
                if (!isExplicitServerRequest && projection === 'authenticated') {
                    if (params?.scopedTransport) {
                        signedTransport = params.scopedTransport;
                    } else {
                        const current = getActiveServerSnapshot();
                        if (current.serverId !== activeSnapshot.serverId || current.generation !== activeSnapshot.generation) {
                            // The Home changed while this read waited for its sign-in, which belongs to the Home it left.
                            if (requestedServerId && !areServerProfileIdentifiersEquivalent(requestedServerId, current.serverId)
                                || params?.projection !== undefined) {
                                return { status: 'error', reason: 'network' };
                            }
                            if (!areServerProfileIdentifiersEquivalent(readKey, current.serverId)) {
                                return await getServerFeaturesSnapshotWithRetry({ ...params, signal }, onStart);
                            }
                            // Re-entering dedupe for the same Home would join this read, so it starts over here.
                            activeSnapshot = current;
                            cacheKey = current.serverId;
                            credentials = await TokenStorage.getCredentialsForServerUrl(
                                current.serverUrl, { serverId: current.serverId }) ?? undefined;
                            projection = credentials ? 'authenticated' : 'public';
                            continue;
                        }
                        // The transport can be published while this read waited for its credential.
                        activeSnapshot = current;
                        if (!isServerRuntimeTransportPublished(current)) {
                            // The bearer leaves only over the transport the connection owner selected for this Home.
                            // Nothing was asked yet, so this is not the Home's signed-in answer: publishing it as
                            // public lets the connection's own read replace it without waiting out its retry.
                            projection = 'public';
                            return publishSnapshot({ status: 'error', reason: 'network' });
                        }
                        const homeCarrier = getActiveServerHomeCarrier();
                        const certificateEndpoint = getActiveServerCertificateEndpoint();
                        reachedDirectly = current.carrier === 'iroh';
                        signedTransport = {
                            canonicalServerUrl: current.serverUrl,
                            runtimeOrigin: current.runtimeOrigin ?? current.serverUrl,
                            ...(homeCarrier ? { homeCarrier } : {}),
                            ...(certificateEndpoint ? { certificateEndpoint } : {}),
                        };
                    }
                }
                // Until the connection owner publishes a transport, a direct HTTPS Home needs its certificate here.
                const prepareDirectCertificate = async (runtimeOrigin: string) => {
                    const { serverId, carrier } = activeSnapshot;
                    if (!supportsHomeClientCertificateTransport || carrier === 'iroh'
                        || getServerProfileById(serverId)?.homeConnectionDescriptor?.endpoints
                            .some((endpoint) => endpoint.kind === 'iroh')) return null;
                    const prepared = await prepareHomeClientCertificateEndpoint(runtimeOrigin, null, signal);
                    if (prepared) releaseExplicitTransport = prepared.endpoint.release;
                    return prepared;
                };
                const admitPublicDiscovery = async (): Promise<ServerFetch | undefined> => {
                    if (getActiveServerHomeCarrier() || getActiveServerCertificateEndpoint()) return undefined;
                    const { serverId, serverUrl, generation } = activeSnapshot;
                    const runtimeOrigin = serverHttp.resolvePublicDiscoveryRuntimeOrigin(activeSnapshot);
                    const certificateEndpoint = await prepareDirectCertificate(runtimeOrigin);
                    if (!certificateEndpoint) return undefined;
                    return serverHttp.createServerFetchAtEndpoint({
                        endpointUrl: serverUrl, runtimeOrigin, certificateEndpoint, serverId, credentials: null,
                        isCurrent: () => {
                            const current = getActiveServerSnapshot();
                            return current.serverId === serverId && current.generation === generation;
                        },
                    });
                };
                try {
                    if (signedTransport && !params?.scopedTransport && !signedTransport.homeCarrier && !signedTransport.certificateEndpoint) {
                        const certificateEndpoint = await prepareDirectCertificate(signedTransport.runtimeOrigin);
                        if (certificateEndpoint) signedTransport = { ...signedTransport, certificateEndpoint };
                    }
                    const requestSignedHome = signedTransport && serverHttp.createServerFetchAtEndpoint({
                        endpointUrl: signedTransport.canonicalServerUrl,
                        runtimeOrigin: signedTransport.runtimeOrigin,
                        // An ingress-less Home has no URL a platform fetch can reach; discovery uses the same
                        // carrier the requests do, while the canonical URL stays the cache and profile key.
                        ...(signedTransport.homeCarrier ? { homeCarrier: signedTransport.homeCarrier } : {}),
                        ...(signedTransport.certificateEndpoint ? { certificateEndpoint: signedTransport.certificateEndpoint } : {}),
                        serverId: activeSnapshot.serverId,
                        credentials,
                    });
                    if (isExplicitServerRequest) {
                        const transport = params?.scopedTransport ?? (explicitServerProfile
                            ? await resolveExplicitServerFeatureTransport({
                                serverId: explicitServerId,
                                profile: explicitServerProfile,
                                credentials: credentials,
                            })
                            : null);
                        if (transport) {
                            reachedDirectly = transport.carrier === 'iroh';
                            // A caller-supplied scoped transport belongs to that
                            // secondary runtime. Only request-local acquisitions
                            // are released by the feature client.
                            if (!params?.scopedTransport) {
                                releaseExplicitTransport = transport.release;
                            }
                            const request = serverHttp.createServerFetchAtEndpoint({
                                endpointUrl: transport.canonicalServerUrl,
                                runtimeOrigin: transport.runtimeOrigin,
                                ...(transport.homeCarrier ? { homeCarrier: transport.homeCarrier } : {}),
                                ...(transport.certificateEndpoint ? { certificateEndpoint: transport.certificateEndpoint } : {}),
                                serverId: explicitServerId,
                                ...(projection === 'public'
                                    ? { credentials: null }
                                    : credentials
                                        ? { credentials: credentials }
                                        : {}),
                            });
                            response = await request(
                                primaryEndpointPath,
                                {
                                    method: 'GET',
                                    signal,
                                    ...(primaryConditionalEtag ? { headers: { 'If-None-Match': primaryConditionalEtag.etag } } : {}),
                                },
                                { includeAuth: projection === 'authenticated', retry: 'none' },
                            );
                            if (projection === 'authenticated') {
                                if (isEndpointMissing(response.status)) {
                                    resolvedEndpointPath = '/v1/features';
                                    activeConditionalEtag = resolveFallbackConditionalEtag();
                                    response = await request(
                                        '/v1/features',
                                        {
                                            method: 'GET',
                                            signal,
                                            ...(activeConditionalEtag ? { headers: { 'If-None-Match': activeConditionalEtag.etag } } : {}),
                                        },
                                        { includeAuth: false, retry: 'none' },
                                    );
                                } else if (response.ok || response.status === 304) {
                                    descriptorObservation = 'exact';
                                }
                            }
                        } else {
                            if (explicitRuntimeOrigin && requiresSelectedHomeTransport(explicitServerProfile, explicitRuntimeOrigin)) {
                                return publishSnapshot({ status: 'error', reason: 'home_unreachable' });
                            }
                            response = await runtimeFetchWithServerReachability({
                                serverUrl: explicitServerUrl!,
                                runtimeOrigin: explicitRuntimeOrigin!,
                                ...(explicitServerProfile?.serverIdentityId
                                    ? { homeIdentityId: explicitServerProfile.serverIdentityId }
                                    : {}),
                                token: null,
                                ...(projection === 'public' ? { stopOnOffline: true } : {}),
                                url: joinBaseAndPath(
                                    explicitRuntimeOrigin!,
                                    primaryEndpointPath,
                                ),
                                init: {
                                    method: 'GET',
                                    signal,
                                    ...((projection === 'authenticated' && credentials?.token) || primaryConditionalEtag
                                        ? {
                                            headers: {
                                                ...(projection === 'authenticated' && credentials?.token
                                                    ? { Authorization: `Bearer ${credentials.token}` }
                                                    : {}),
                                                ...(primaryConditionalEtag
                                                    ? { 'If-None-Match': primaryConditionalEtag.etag }
                                                    : {}),
                                            },
                                        }
                                        : {}),
                                },
                            });
                            if (projection === 'authenticated') {
                                if (isEndpointMissing(response.status)) {
                                    resolvedEndpointPath = '/v1/features';
                                    activeConditionalEtag = resolveFallbackConditionalEtag();
                                    response = await runtimeFetchWithServerReachability({
                                        serverUrl: explicitServerUrl!,
                                        runtimeOrigin: explicitRuntimeOrigin!,
                                        ...(explicitServerProfile?.serverIdentityId
                                            ? { homeIdentityId: explicitServerProfile.serverIdentityId }
                                            : {}),
                                        token: null,
                                        url: joinBaseAndPath(explicitRuntimeOrigin!, '/v1/features'),
                                        init: {
                                            method: 'GET',
                                            signal,
                                            ...(activeConditionalEtag ? { headers: { 'If-None-Match': activeConditionalEtag.etag } } : {}),
                                        },
                                    });
                                } else if (response.ok || response.status === 304) {
                                    descriptorObservation = 'exact';
                                }
                            }
                        }
                    } else {
                        response = requestSignedHome
                            ? await requestSignedHome(
                                '/v1/features/authenticated',
                                {
                                    method: 'GET',
                                    signal,
                                    ...(primaryConditionalEtag ? { headers: { 'If-None-Match': primaryConditionalEtag.etag } } : {}),
                                },
                                { includeAuth: true, retry: 'none' },
                            )
                            : await serverHttp.createServerFetchForPublicDiscovery(activeSnapshot, await admitPublicDiscovery())(
                                '/v1/features',
                                {
                                    method: 'GET',
                                    signal,
                                    ...(primaryConditionalEtag ? { headers: { 'If-None-Match': primaryConditionalEtag.etag } } : {}),
                                },
                            );
                    }
                    if (requestSignedHome) {
                        if (isEndpointMissing(response.status)) {
                            resolvedEndpointPath = '/v1/features';
                            activeConditionalEtag = resolveFallbackConditionalEtag();
                            response = await requestSignedHome(
                                '/v1/features',
                                {
                                    method: 'GET',
                                    signal,
                                    ...(activeConditionalEtag ? { headers: { 'If-None-Match': activeConditionalEtag.etag } } : {}),
                                },
                                { includeAuth: false, retry: 'none' },
                            );
                        } else if (response.ok || response.status === 304) {
                            descriptorObservation = 'exact';
                        }
                    }
                } catch (error) {
                    throwIfAborted(signal);
                    if (error instanceof ServerReachabilityOfflineError) {
                        return publishSnapshot({ status: 'error', reason: 'home_unreachable' });
                    }
                    const aborted = isAbortError(error);
                    const serverSwitchFailure =
                        error instanceof ServerFetchAbortedForServerSwitchError
                        || error instanceof StaleServerGenerationError;

                    const current = getActiveServerSnapshot();
                    const activeChanged = current.serverId !== activeSnapshot.serverId
                        || current.generation !== activeSnapshot.generation;
                    if (!isExplicitServerRequest && projection === 'public'
                        && (serverSwitchFailure || (aborted && activeChanged))) {
                        // Only unscoped readers can follow focus to a different Home.
                        if (requestedServerId && !areServerProfileIdentifiersEquivalent(requestedServerId, current.serverId)) {
                            return { status: 'error', reason: 'network' };
                        }
                        if (activeChanged) {
                            if (!areServerProfileIdentifiersEquivalent(readKey, current.serverId)) {
                                return await getServerFeaturesSnapshotWithRetry({ ...params, signal }, onStart);
                            }
                            // The shared read survives a same-Home rekey. Re-entering dedupe
                            // would join this producer, so retry here and publish under the new key.
                            activeSnapshot = current;
                            cacheKey = current.serverId;
                            continue;
                        }
                        await new Promise<void>((resolve) => setTimeout(resolve, 0));
                        continue;
                    }

                    if (aborted) {
                        // Likely cancelled upstream (e.g. unmount). Do not cache.
                        return { status: 'error', reason: 'network' };
                    }

                    const certificateFailure = readHomeClientCertificateFailure(error);
                    const value: ServerFeaturesSnapshot = {
                        status: 'error', reason: 'network', ...(certificateFailure ? { certificateFailure } : {}),
                    };
                    return publishSnapshot(value);
                }

                throwIfAborted(signal);
                if (response.status === 304 && activeConditionalEtag) {
                    const refreshedEtag = readFeaturesResponseEtag(response) ?? activeConditionalEtag.etag;
                    const retainedEntry: CachedServerFeaturesEtagEntry = {
                        ...activeConditionalEtag,
                        etag: refreshedEtag,
                    };
                    etagByCacheKey.set(cacheKey, retainedEntry);
                    const { serverIdentityId, features } = retainedEntry.snapshot;
                    if (descriptorObservation === 'exact' && serverIdentityId && features.homeConnectionDescriptor) {
                        // Unchanged is still an observation: the address it announces may answer by now.
                        await reconcileServerProfileHomeConnectionDescriptor({
                            serverUrl: observedServerUrl,
                            observedServerIdentityId: serverIdentityId,
                            descriptor: features.homeConnectionDescriptor,
                            observation: descriptorObservation,
                            ...(reachedDirectly ? { reachedDirectly } : {}),
                        });
                        throwIfAborted(signal);
                    }
                    const published = publishSnapshot(retainedEntry.snapshot);
                    const canonicalCacheKey = getCacheKey(params?.serverId);
                    if (canonicalCacheKey !== cacheKey) {
                        etagByCacheKey.set(canonicalCacheKey, retainedEntry);
                        return publishSnapshot(retainedEntry.snapshot, canonicalCacheKey);
                    }
                    return published;
                }
                if (!response.ok) {
                    if (isEndpointMissing(response.status) || response.status === 401 || response.status === 403) {
                        etagByCacheKey.delete(cacheKey);
                    }
                    const value: ServerFeaturesSnapshot = isEndpointMissing(response.status)
                        ? { status: 'unsupported', reason: 'endpoint_missing' }
                        : await readRefusedFeatures(response);
                    return publishSnapshot(value);
                }

                const contentType = String(response.headers?.get?.('content-type') ?? '').toLowerCase();
                if (contentType && !contentType.includes('application/json') && !contentType.includes('+json')) {
                    const value: ServerFeaturesSnapshot = { status: 'unsupported', reason: 'invalid_payload', cause: 'non_json' };
                    return publishSnapshot(value);
                }

                const read = await readServerFeaturesResponse(response);
                throwIfAborted(signal);
                if (!read.ok) {
                    const value: ServerFeaturesSnapshot = { status: 'unsupported', reason: 'invalid_payload', cause: read.cause };
                    return publishSnapshot(value);
                }
                const parsed = read.features;

                const serverIdentityId = parsed.capabilities.serverIdentity.serverIdentityId;
                if (serverIdentityId) {
                    const observedServerUrl = isExplicitServerRequest ? explicitServerUrl! : activeSnapshot.serverUrl;
                    const learnedProfile = await setServerProfileIdentityForUrl(
                        observedServerUrl,
                        serverIdentityId,
                        isExplicitServerRequest ? explicitServerId : activeSnapshot.serverId,
                    );
                    throwIfAborted(signal);
                    if (!learnedProfile) {
                        const value: ServerFeaturesSnapshot = { status: 'error', reason: 'identity_conflict' };
                        return publishSnapshot(value);
                    }
                    if (
                        learnedProfile.serverIdentityId === serverIdentityId
                        && parsed.homeConnectionDescriptor
                    ) {
                        const reconciliation = await reconcileServerProfileHomeConnectionDescriptor({
                            serverUrl: observedServerUrl,
                            observedServerIdentityId: serverIdentityId,
                            descriptor: parsed.homeConnectionDescriptor,
                            observation: descriptorObservation,
                            ...(reachedDirectly ? { reachedDirectly } : {}),
                        });
                        throwIfAborted(signal);
                        if (reconciliation.kind === 'conflict') {
                            const value: ServerFeaturesSnapshot = { status: 'error', reason: 'identity_conflict' };
                            return publishSnapshot(value);
                        }
                    }
                }

                const value: Extract<ServerFeaturesSnapshot, { status: 'ready' }> = {
                    status: 'ready',
                    features: parsed,
                    serverIdentityId,
                };
                const responseEtag = readFeaturesResponseEtag(response);
                const nextEtagEntry: CachedServerFeaturesEtagEntry | null = responseEtag
                    ? {
                        etag: responseEtag,
                        endpointPath: resolvedEndpointPath,
                        serverUrl: observedServerUrl,
                        snapshot: value,
                    }
                    : null;
                if (nextEtagEntry) {
                    etagByCacheKey.set(cacheKey, nextEtagEntry);
                } else {
                    etagByCacheKey.delete(cacheKey);
                }
                const published = publishSnapshot(value);
                // Learning a stable server identity can synchronously change
                // the active/profile scope key. Publish the same observed
                // snapshot under that canonical key before returning so an
                // immediate identity-scoped consumer cannot miss the ready
                // result and fail closed on a transient null cache entry.
                // Keep the captured key until its TTL expires: deleting it
                // here would also remove this still-running dedupe entry.
                const canonicalCacheKey = getCacheKey(params?.serverId);
                if (canonicalCacheKey !== cacheKey) {
                    if (nextEtagEntry) {
                        etagByCacheKey.set(canonicalCacheKey, nextEtagEntry);
                    } else {
                        etagByCacheKey.delete(canonicalCacheKey);
                    }
                    return publishSnapshot(value, canonicalCacheKey);
                }
                return published;
            } catch {
                throwIfAborted(signal);
                // Decoding and identity/descriptor persistence are part of discovery too.
                // Publish their failure so subscribers leave cold Loading and can recover.
                return publishSnapshot({ status: 'error', reason: 'network' });
            } finally {
                if (releaseExplicitTransport) {
                    try {
                        await releaseExplicitTransport();
                    } catch {
                        // The carrier owner retains a failed release for its next drain.
                        console.warn('[serverFeaturesClient] Feature transport release failed');
                    }
                }
            }
        }
    }
}

async function waitForServerFeaturesSnapshot(
    request: (signal: AbortSignal, onStart: () => void) => Promise<ServerFeaturesSnapshot>,
    options: Readonly<{
        waitBudgetMs?: number;
        signal?: AbortSignal;
        force?: boolean;
        /** An active-projection read; explicit-URL probes answer their own cache before waiting. */
        read?: Readonly<{ projection: ActiveFeatureProjection; serverId?: string; onWait?: () => void }>;
    }>,
): Promise<ServerFeaturesSnapshot> {
    const { waitBudgetMs, signal, force, read } = options;
    if (signal?.aborted) return { status: 'error', reason: 'network' };
    // A known fresh answer needs no wait, observer, deadline or shared-request demand.
    const known = read ? readKnownServerFeaturesSnapshotForProjection({ ...read, force }) : null;
    if (known) return known;
    read?.onWait?.();
    return await new Promise<ServerFeaturesSnapshot>((resolve, reject) => {
        const observer = new AbortController();
        let settled = false;
        let cancelTimer: (() => void) | null = null;
        const cleanup = () => {
            cancelTimer?.();
            signal?.removeEventListener('abort', onAbort);
        };
        const finish = (snapshot: ServerFeaturesSnapshot) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(snapshot);
        };
        const onAbort = () => {
            finish({ status: 'error', reason: 'network' });
            observer.abort(signal?.reason);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        if (typeof waitBudgetMs === 'number' && Number.isFinite(waitBudgetMs) && waitBudgetMs > 0) {
            cancelTimer = armDeadlineTimer(Date.now() + waitBudgetMs, () => {
                finish({ status: 'error', reason: 'timeout' });
                observer.abort();
            });
        }
        // Cancellation also settles a caller still preparing an explicit transport, before it
        // reaches dedupe. The signal retires its shared demand whenever preparation completes.
        const observe = async () => {
            let startedRead = false;
            const onStart = () => { startedRead = true; };
            const snapshot = await request(observer.signal, onStart);
            // A forced refresh can share a usable in-flight result. If it only joined
            // an older failure, its requested refresh still needs to run.
            if (force && !startedRead && !observer.signal.aborted && snapshot.status === 'error') {
                return await request(observer.signal, onStart);
            }
            return snapshot;
        };
        void observe().then(finish, (error: unknown) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(error);
        });
    });
}

/**
 * Fresh authenticated observation used by enrollment and credential-verification transactions.
 * It deliberately bypasses reusable feature caches while keeping endpoint ownership and decoding
 * inside the canonical feature client.
 */
export async function observeAuthenticatedServerFeaturesFresh(params: Readonly<{
    request: ServerFetch;
    signal?: AbortSignal;
    timeoutMs?: number;
}>): Promise<ServerFeaturesSnapshot> {
    return await observeServerFeaturesFresh({ ...params, projection: 'authenticated' });
}

/** Fresh public capability discovery through the caller's scoped transport. */
export async function observePublicServerFeaturesFresh(params: Readonly<{
    request: ServerFetch;
    timeoutMs?: number;
}>): Promise<ServerFeaturesSnapshot> {
    return await observeServerFeaturesFresh({ ...params, projection: 'public' });
}

async function observeServerFeaturesFresh(params: Readonly<{
    request: ServerFetch;
    signal?: AbortSignal;
    timeoutMs?: number;
    projection: 'public' | 'authenticated';
}>): Promise<ServerFeaturesSnapshot> {
    try {
        const response = await params.request(
            params.projection === 'authenticated' ? '/v1/features/authenticated' : '/v1/features',
            { method: 'GET', ...(params.signal ? { signal: params.signal } : {}) },
            { includeAuth: params.projection === 'authenticated', retry: 'none', ...(params.timeoutMs === undefined ? {} : { timeoutMs: params.timeoutMs }) },
        );
        if (!response.ok) {
            return isEndpointMissing(response.status)
                ? { status: 'unsupported', reason: 'endpoint_missing' }
                : await readRefusedFeatures(response);
        }
        const read = await readServerFeaturesResponse(response);
        if (!read.ok) return { status: 'unsupported', reason: 'invalid_payload', cause: read.cause };
        const parsed = read.features;
        return {
            status: 'ready',
            features: parsed,
            serverIdentityId: parsed.capabilities.serverIdentity.serverIdentityId,
        };
    } catch (error) {
        const certificateFailure = readHomeClientCertificateFailure(error);
        return { status: 'error', reason: 'network', ...(certificateFailure ? { certificateFailure } : {}) };
    }
}

export async function getServerFeaturesSnapshot(params?: {
    /** Stop this caller's wait early only when it has its own fallback. Omit to await the shared attempt. */
    timeoutMs?: number;
    force?: boolean;
    serverId?: string;
    /** Cancels this waiter without aborting other consumers' shared request. */
    signal?: AbortSignal;
    /** Signals that this caller has no fresh snapshot and is waiting for one. */
    onWait?: () => void;
}): Promise<ServerFeaturesSnapshot> {
    return await waitForServerFeaturesSnapshot(
        (signal, onStart) => getServerFeaturesSnapshotWithRetry({ ...params, signal }, onStart),
        {
            waitBudgetMs: params?.timeoutMs,
            signal: params?.signal,
            force: params?.force,
            read: { projection: 'public', serverId: params?.serverId, onWait: params?.onWait },
        },
    );
}

/**
 * Refresh the focused Home's full descriptor after authentication has already
 * succeeded. It upgrades the canonical cached view used by every consumer.
 * Older Homes fall back to the public projection.
 */
export async function refreshAuthenticatedServerFeaturesSnapshot(params: {
    credentials: AuthCredentials;
    timeoutMs?: number;
    force?: boolean;
    serverId?: string;
    /** Existing secondary-runtime transport; ownership remains with the caller. */
    scopedTransport?: ResolvedServerScopedTransport;
    signal?: AbortSignal;
}): Promise<ServerFeaturesSnapshot> {
    return await waitForServerFeaturesSnapshot(
        (signal, onStart) => getServerFeaturesSnapshotWithRetry({ ...params, signal, projection: 'authenticated' }, onStart),
        {
            waitBudgetMs: params.timeoutMs,
            signal: params.signal,
            force: params.force,
            read: { projection: 'authenticated', serverId: params.serverId },
        },
    );
}

/** Wait for the existing signed observation to finish applying the Home descriptor. */
export async function waitForPendingAuthenticatedHomeDescriptor(serverId: string, signal: AbortSignal): Promise<void> {
    const readKey = resolveSameHomeReadKey(getCacheKey(serverId));
    if (!pendingReads.get(readKey)?.()) return;
    try {
        await cache.waitForPending(readKey, signal);
    } catch (error) {
        if (signal.aborted || !(error instanceof Error) || error.name !== 'AbortError') throw error;
        // A retired observation has no descriptor to apply. The caller still checks its scope.
    }
}

export function getCachedServerFeaturesSnapshot(params?: { serverId?: string }): ServerFeaturesSnapshot | null {
    const cacheKey = getCacheKey(params?.serverId);
    restorePublicSnapshot(cacheKey);
    const cached = cache.get(cacheKey);
    return cached?.kind === 'success' ? cached.value : null;
}

export function getServerFeaturesSnapshotRetryDelayMs(params: {
    serverId?: string;
    snapshot: ServerFeaturesSnapshot;
}): number | null {
    const cacheKey = getCacheKey(params.serverId);
    const transientRetryAt = transientRetryAtByHome.get(cacheKey);
    if (transientRetryAt !== undefined) {
        return Math.max(0, transientRetryAt - Date.now());
    }
    const shouldRetry = isServerFeaturesProbeRetryable(params.snapshot)
        || (
            params.snapshot.status === 'ready'
            && params.snapshot.features.capabilities.homeSearch?.reason === 'indexing'
        );
    if (!shouldRetry) return null;
    const cached = cache.get(getCacheKey(params.serverId));
    if (cached?.kind !== 'success' || cached.value !== params.snapshot) {
        return getCacheTtlMs(params.snapshot);
    }
    return Math.max(0, cached.expiresAt - Date.now());
}

export function primeServerFeaturesSnapshot(params: {
    serverId?: string;
    snapshot: ServerFeaturesSnapshot;
    ttlMs?: number;
}): void {
    writeServerFeaturesSnapshot(
        getCacheKey(params.serverId),
        params.snapshot,
        params.ttlMs ?? getCacheTtlMs(params.snapshot),
    );
}

/**
 * The Home's socket reconnected: its per-connection answers are no longer current. Last-known
 * values stay readable while one read replaces them, and only while something observes features.
 */
export function expireServerFeaturesSnapshotForReconnect(params: { serverId: string }): void {
    const cacheKey = getCacheKey(params.serverId);
    const entry = cache.get(cacheKey);
    if (entry?.kind === 'success') cache.setSuccess(cacheKey, entry.value, { nowMs: entry.updatedAt, ttlMs: 0 });
    if (!hasSnapshotDemand(cacheKey)) return;
    fireAndForget(getServerFeaturesSnapshot({ serverId: params.serverId }), { tag: 'serverFeaturesClient.reconnect' });
}

/**
 * The Home's socket connected: an answer that failed while it was unreachable no longer stands, so
 * the next read goes to the Home instead of reusing it for its TTL. A ready answer is untouched; a
 * reconnect expires that through {@link expireServerFeaturesSnapshotForReconnect}.
 */
export function expireFailedServerFeaturesSnapshotForConnect(params: { serverId: string }): void {
    const cacheKey = getCacheKey(params.serverId);
    const entry = cache.get(cacheKey);
    if (entry?.kind !== 'success' || entry.value.status !== 'error') return;
    cache.setSuccess(cacheKey, entry.value, { nowMs: entry.updatedAt, ttlMs: 0 });
}

/**
 * A person's Retry of feature discovery: re-reads only an answer that is not ready (failed,
 * unsupported, transitional). A ready answer holds for the connection.
 */
export async function retryServerFeaturesSnapshot(params: { serverId: string; signal?: AbortSignal }): Promise<ServerFeaturesSnapshot> {
    const cached = getCachedServerFeaturesSnapshot({ serverId: params.serverId });
    const ready = cached?.status === 'ready' && getServerFeaturesSnapshotRetryDelayMs({ serverId: params.serverId, snapshot: cached }) === null;
    return await getServerFeaturesSnapshot({ ...params, force: !ready });
}

export function deleteServerFeaturesSnapshot(params?: { serverId?: string }): void {
    deleteCachedServerFeaturesSnapshot(getCacheKey(params?.serverId));
    notifyServerFeaturesSnapshotChanged(true);
}

function deleteCachedServerFeaturesSnapshot(cacheKey: string, retainPendingRead = false): void {
    clearSnapshotRetry(cacheKey);
    if (retainPendingRead) {
        cache.deleteValue(cacheKey);
    } else {
        cache.delete(cacheKey);
        pendingReads.delete(cacheKey);
    }
    etagByCacheKey.delete(cacheKey);
    authenticatedSnapshotKeys.delete(cacheKey);
    persistPublicSnapshot(cacheKey);
    transientRetryAtByHome.delete(cacheKey);
}

// Home credential changes retire the one view, including its private descriptor.
// Mounted readers consume its replacement through the existing notification path.
subscribeHomeCredentialChange((event, { accountLeft, storageMutation }) => {
    if (!storageMutation) return;
    const keys = new Set([...cache.keys(), ...pendingReads.keys(), ...authenticatedSnapshotKeys]);
    const url = normalizeBaseUrl(event.serverUrl);
    let invalidated = false;
    for (const key of keys) {
        const sameHome = areServerProfileIdentifiersEquivalent(key, event.serverId);
        if (!sameHome && publicSnapshotServerUrl(key) !== url) continue;
        const credential = pendingReads.get(key)?.();
        const retainPendingRead = sameHome && !accountLeft && credential !== undefined
            && retainsHomeReadOnCredentialRenewal(credential, event);
        deleteCachedServerFeaturesSnapshot(key, retainPendingRead);
        invalidated = true;
    }
    if (invalidated) notifyServerFeaturesSnapshotChanged(true);
});

export type ProbeServerFeaturesAtUrlOptions = Readonly<{
    /**
     * How long this caller waits for the shared request before acting on its own fallback.
     * Omit (or use `0`) to wait for the shared request.
     * A shorter budget is opt-in and requires a real fallback at the caller.
     */
    timeoutMs?: number;
    /** Force a refresh even when a URL-scoped snapshot is still fresh. */
    force?: boolean;
    /** Stable profile/identity hint used only for credential/reachability scoping. */
    serverId?: string;
    /** Request-only transport origin (for example an Iroh loopback origin). */
    runtimeOrigin?: string | null;
    /** Semantic browser Iroh carrier, where a loopback runtime origin cannot exist. */
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    /** An exact certificate operation refuses redirects during its identity observation. */
    redirect?: 'error';
    /** Cancels this waiter without aborting other consumers' shared request or changing focus. */
    signal?: AbortSignal;
}>;

export type ProbeServerFeaturesAtUrlInput = ProbeServerFeaturesAtUrlOptions & {
    /** Canonical spelling used by the endpoint contracts. */
    endpointUrl?: string;
    /** Compatibility spelling retained by the earlier probe helper contract. */
    serverUrl?: string;
};

function normalizeProbeServerFeaturesArgs(
    endpointOrInput: string | ProbeServerFeaturesAtUrlInput,
    options?: ProbeServerFeaturesAtUrlOptions,
): ProbeServerFeaturesAtUrlInput {
    if (typeof endpointOrInput === 'string') {
        return {
            endpointUrl: endpointOrInput,
            ...(options ?? {}),
        };
    }
    return {
        ...endpointOrInput,
        endpointUrl: endpointOrInput.endpointUrl ?? endpointOrInput.serverUrl ?? '',
    };
}

/**
 * Probe a Home/Account Service at an explicit endpoint. This is intentionally
 * independent from the focused-server snapshot/profile path: the URL is the
 * request's stable audience and the optional runtime origin is transport-only.
 * The result records observed identity, but does not adopt it into profiles or
 * change focus.
 */
export async function probeServerFeaturesAtUrl(
    endpointUrl: string,
    options?: ProbeServerFeaturesAtUrlOptions,
): Promise<ServerFeaturesSnapshot>;
export async function probeServerFeaturesAtUrl(
    input: ProbeServerFeaturesAtUrlInput,
): Promise<ServerFeaturesSnapshot>;
export async function probeServerFeaturesAtUrl(
    endpointOrInput: string | ProbeServerFeaturesAtUrlInput,
    options?: ProbeServerFeaturesAtUrlOptions,
): Promise<ServerFeaturesSnapshot> {
    const input = normalizeProbeServerFeaturesArgs(endpointOrInput, options);
    const endpointUrl = normalizeExplicitEndpointUrl(input.endpointUrl);
    const runtimeOrigin = resolveEffectiveProbeRuntimeOrigin(endpointUrl, input.runtimeOrigin);
    const cacheKey = getEndpointCacheKey(
        endpointUrl,
        runtimeOrigin,
        input.homeCarrier,
        String(input.serverId ?? '').trim() || undefined,
        input.certificateEndpoint,
        input.redirect,
    );
    const force = input.force ?? false;

    const cachedEntry = endpointCache.get(cacheKey);
    const cached = cachedEntry?.kind === 'success' ? cachedEntry.value : null;
    if (!force && cached && cachedEntry && endpointCache.isFresh(cachedEntry)) return cached;

    if (!force && !input.homeCarrier && !input.certificateEndpoint && !input.redirect && endpointUrl && runtimeOrigin === endpointUrl) {
        const canonicalKey = getCacheKey(input.serverId);
        const canonicalEntry = cache.get(canonicalKey);
        if (
            canonicalEntry?.kind === 'success'
            && canonicalEntry.value.status === 'ready'
            && cache.isFresh(canonicalEntry)
            && !transientRetryAtByHome.has(canonicalKey)
            && normalizeExplicitEndpointUrl(publicSnapshotServerUrl(canonicalKey) ?? '') === endpointUrl
            && !requiresSelectedHomeTransport(getServerProfileById(canonicalKey), endpointUrl)
        ) {
            return canonicalEntry.value;
        }
    }

    const observe = (observerSignal: AbortSignal, onStart: () => void) => endpointCache.runDedupe(cacheKey, async ({ signal, isCurrent }): Promise<ServerFeaturesSnapshot> => {
        onStart();
        const publishSnapshot = (value: ServerFeaturesSnapshot): ServerFeaturesSnapshot => {
            if (isCurrent()) writeEndpointServerFeaturesSnapshot(cacheKey, endpointUrl, value, getCacheTtlMs(value));
            return value;
        };
        const cachedEntry2 = endpointCache.get(cacheKey);
        const cached2 = cachedEntry2?.kind === 'success' ? cachedEntry2.value : null;
        if (!force && cached2 && cachedEntry2 && endpointCache.isFresh(cachedEntry2)) return cached2;

        if (!endpointUrl) {
            const value: ServerFeaturesSnapshot = { status: 'error', reason: 'network' };
            return publishSnapshot(value);
        }

        const request = serverHttp.createServerFetchAtEndpoint({
            endpointUrl,
            runtimeOrigin,
            ...(input.homeCarrier ? { homeCarrier: input.homeCarrier } : {}),
            ...(input.certificateEndpoint ? { certificateEndpoint: input.certificateEndpoint } : {}),
            serverId: input.serverId,
            // A feature probe is intentionally unauthenticated. Passing null
            // also prevents a scoped credential lookup if a future caller
            // omits includeAuth on the request adapter.
            credentials: null,
        });

        let response: Response;
        try {
            response = await request(
                '/v1/features',
                {
                    method: 'GET',
                    ...(input.redirect ? { redirect: input.redirect } : {}),
                    signal,
                },
                { includeAuth: false, retry: 'none' },
            );
        } catch (error) {
            throwIfAborted(signal);
            const certificateFailure = readHomeClientCertificateFailure(error);
            const value: ServerFeaturesSnapshot = {
                status: 'error', reason: 'network', ...(certificateFailure ? { certificateFailure } : {}),
            };
            return publishSnapshot(value);
        }

        throwIfAborted(signal);
        if (!response.ok) {
            const value: ServerFeaturesSnapshot = isEndpointMissing(response.status)
                ? { status: 'unsupported', reason: 'endpoint_missing' }
                : await readRefusedFeatures(response);
            return publishSnapshot(value);
        }

        const contentType = String(response.headers?.get?.('content-type') ?? '').toLowerCase();
        if (contentType && !contentType.includes('application/json') && !contentType.includes('+json')) {
            const value: ServerFeaturesSnapshot = { status: 'unsupported', reason: 'invalid_payload', cause: 'non_json' };
            return publishSnapshot(value);
        }

        const read = await readServerFeaturesResponse(response);
        throwIfAborted(signal);
        if (!read.ok) {
            const value: ServerFeaturesSnapshot = { status: 'unsupported', reason: 'invalid_payload', cause: read.cause };
            return publishSnapshot(value);
        }
        const parsed = read.features;

        const serverIdentityId = parsed.capabilities.serverIdentity.serverIdentityId;
        const value: ServerFeaturesSnapshot = {
            status: 'ready',
            features: parsed,
            serverIdentityId,
        };
        return publishSnapshot(value);
    }, { signal: observerSignal });
    return await waitForServerFeaturesSnapshot(observe, {
        waitBudgetMs: input.timeoutMs,
        signal: input.signal,
        force,
    });
}

export function resetServerFeaturesClientForTests(): void {
    for (const key of retryTimers.keys()) clearSnapshotRetry(key);
    cache.clear();
    etagByCacheKey.clear();
    authenticatedSnapshotKeys.clear();
    endpointCache.clear();
    transientRetryAtByHome.clear();
    pendingReads.clear();
    for (const key of getPersistenceStorage().getAllKeys()) {
        if (key.startsWith(PUBLIC_SNAPSHOT_STORAGE_PREFIX)) getPersistenceStorage().delete(key);
    }
    notifyServerFeaturesSnapshotChanged();
}

type HomeEndpointIdentityVerification =
    | Readonly<{ kind: 'verified'; hasPublishedReadiness: boolean }>
    /** `namesAnotherHome`: the reply named a different identity, rather than leaving its identity out. */
    | Readonly<{ kind: 'identity_mismatch'; namesAnotherHome?: true }>
    | Readonly<{ kind: 'unavailable'; observation: Exclude<ServerFeaturesSnapshot, { status: 'ready' }> }>;

/** Verifies the Home before a caller lends the selected endpoint its credential or tests readiness. */
export async function verifyHomeEndpointIdentity(target: Readonly<{
    canonicalServerUrl: string;
    runtimeOrigin: string;
    serverIdentityId: string;
    serverId?: string;
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    redirect?: 'error';
    reuseVerifiedHttps?: boolean;
    force?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
}>): Promise<HomeEndpointIdentityVerification> {
    throwIfAborted(target.signal);
    const serverIdentityId = target.serverIdentityId.trim();
    if (!serverIdentityId) return { kind: 'identity_mismatch' };
    const serverId = target.serverId ?? serverIdentityId;
    if (!target.homeCarrier && target.reuseVerifiedHttps && target.redirect === 'error') {
        const runtimeOrigin = resolveIndependentHttpsServerOrigin(target.runtimeOrigin);
        if (runtimeOrigin) {
            const published = readActiveHomeTransport(target);
            if (published?.carrier === 'https' && published.runtimeOrigin
                && published.verifiedHttpsBindingId === (target.certificateEndpoint?.bindingId ?? null)
                && resolveIndependentHttpsServerOrigin(published.runtimeOrigin) === runtimeOrigin) {
                return { kind: 'verified', hasPublishedReadiness: true };
            }
            // A stand-alone feature observation is scoped to the current native lease and binding.
            if (target.certificateEndpoint) {
                const key = getEndpointCacheKey(
                    normalizeExplicitEndpointUrl(target.canonicalServerUrl), runtimeOrigin,
                    undefined, serverId, target.certificateEndpoint, 'error',
                );
                const entry = endpointCache.get(key);
                if (entry?.kind === 'success' && endpointCache.isFresh(entry)
                    && entry.value.status === 'ready' && entry.value.serverIdentityId === serverIdentityId) {
                    return { kind: 'verified', hasPublishedReadiness: false };
                }
            }
        }
    }

    const observation = await probeServerFeaturesAtUrl({
        endpointUrl: target.canonicalServerUrl,
        runtimeOrigin: target.runtimeOrigin,
        serverId,
        force: target.force,
        timeoutMs: target.timeoutMs,
        redirect: target.redirect,
        homeCarrier: target.homeCarrier,
        certificateEndpoint: target.certificateEndpoint,
        signal: target.signal,
    });
    throwIfAborted(target.signal);
    if (observation.status !== 'ready') return { kind: 'unavailable', observation };
    if (observation.serverIdentityId !== serverIdentityId) {
        return { kind: 'identity_mismatch', ...(observation.serverIdentityId ? { namesAnotherHome: true as const } : {}) };
    }
    return { kind: 'verified', hasPublishedReadiness: false };
}

/**
 * Returns a verified ready snapshot only when it matches the exact target Home
 * and transport AND the canonical feature client still holds it as current
 * (fresh and not retained from a failed refresh). Otherwise returns null so the
 * caller falls back to a fresh probe.
 */
export function resolveCurrentVerifiedServerFeaturesSnapshotForTarget(params: Readonly<{
    verified: VerifiedHomeServerFeaturesObservation | null | undefined;
    endpointUrl: string;
    runtimeOrigin?: string | null;
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    serverId?: string;
    serverIdentityId?: string;
}>): Extract<ServerFeaturesSnapshot, { status: 'ready' }> | null {
    const verified = params.verified;
    if (!verified || verified.snapshot.status !== 'ready') return null;

    const targetEndpointUrl = normalizeExplicitEndpointUrl(params.endpointUrl);
    const verifiedEndpointUrl = normalizeExplicitEndpointUrl(verified.endpointUrl);
    const expectedIdentity = String(params.serverIdentityId ?? '').trim() || null;
    // A Home saved at the address it was reached at also has its main address; its identity below joins the two.
    if (!targetEndpointUrl || !verifiedEndpointUrl || (targetEndpointUrl !== verifiedEndpointUrl && !expectedIdentity)) {
        return null;
    }

    const targetRuntimeOrigin = resolveEffectiveProbeRuntimeOrigin(targetEndpointUrl, params.runtimeOrigin);
    const verifiedRuntimeOrigin = resolveEffectiveProbeRuntimeOrigin(verifiedEndpointUrl, verified.runtimeOrigin);
    if (targetRuntimeOrigin !== verifiedRuntimeOrigin) return null;

    const targetCarrierId = params.homeCarrier?.endpointId ?? null;
    const verifiedCarrierId = verified.homeCarrierEndpointId ?? null;
    if (targetCarrierId !== verifiedCarrierId) return null;

    const verifiedIdentity = String(
        verified.serverIdentityId
        ?? verified.snapshot.serverIdentityId
        ?? verified.snapshot.features.capabilities.serverIdentity.serverIdentityId
        ?? '',
    ).trim() || null;
    if (expectedIdentity && verifiedIdentity !== expectedIdentity) return null;

    if (verified.source === 'endpoint_probe') {
        const endpointKey = getEndpointCacheKey(
            verifiedEndpointUrl,
            verifiedRuntimeOrigin,
            params.homeCarrier,
            String(verified.serverId ?? expectedIdentity ?? '').trim() || undefined,
            params.certificateEndpoint,
        );
        const entry = endpointCache.get(endpointKey);
        if (
            entry?.kind !== 'success'
            || !endpointCache.isFresh(entry)
            || entry.value.status !== 'ready'
            || entry.value !== verified.snapshot
        ) {
            return null;
        }
        return verified.snapshot;
    }

    if (params.certificateEndpoint) return null;
    const cacheKey = getCacheKey(params.serverId ?? verified.serverId ?? expectedIdentity ?? undefined);
    if (transientRetryAtByHome.has(cacheKey)) return null;
    const entry = cache.get(cacheKey);
    if (
        entry?.kind !== 'success'
        || !cache.isFresh(entry)
        || entry.value.status !== 'ready'
        || entry.value !== verified.snapshot
    ) {
        return null;
    }
    const cachedUrl = normalizeExplicitEndpointUrl(publicSnapshotServerUrl(cacheKey));
    if (!cachedUrl || cachedUrl !== targetEndpointUrl) return null;
    return verified.snapshot;
}
