import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getActiveServerHomeCarrier, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { LruMap } from '@/utils/cache/lruMap';

export type HttpConditionalTransportScope = Readonly<{
    serverId?: string;
    endpointUrl?: string;
    generation?: number | string;
    runtimeOrigin?: string;
    homeCarrierEndpointId?: string | null;
}>;

export type HttpConditionalCacheScopeParams = Readonly<{
    /** Namespace isolating distinct parsed response shapes (e.g. 'session-list', 'feed', 'friends'). */
    namespace: string;
    /** Account bearer token; hashed via SHA-256 and never stored raw in cache keys. */
    token?: string;
    /** Optional AuthCredentials used for bearer hashing and bound transport observation lookup. */
    credentials?: AuthCredentials;
    /** Optional explicit Account identifier (e.g. from ServerAccountScope / AccountSettingsScope). */
    accountId?: string;
    /** Optional explicit Home/server scope override. */
    serverId?: string | null;
    /** Optional explicit Home endpoint URL override. */
    endpointUrl?: string | null;
    /** Optional explicit Home transport generation override. */
    generation?: number | string;
    /** Optional request function carrying bound transport metadata (never keyed by function identity). */
    request?: object;
}>;

export type ConditionalHttpCacheEntry<T> = Readonly<{
    etag: string;
    value: T;
}>;

export type ResolvedHttpConditionalScope = Readonly<{
    namespace: string;
    scopeKey: string;
    serverId: string;
    accountId: string;
}>;

type StoredScopeMeta = Readonly<{
    namespace: string;
    serverId: string;
    accountId: string;
}>;

const MAX_CONDITIONAL_HTTP_CACHE_ENTRIES = 256;
const MAX_TOKEN_FINGERPRINT_CACHE_ENTRIES = 32;

const httpConditionalTransportScopeSymbol = Symbol('httpConditionalTransportScope');

const tokenFingerprintCache = new LruMap<string, string>({
    maxEntries: MAX_TOKEN_FINGERPRINT_CACHE_ENTRIES,
});

const conditionalEntries = new LruMap<string, ConditionalHttpCacheEntry<unknown>>({
    maxEntries: MAX_CONDITIONAL_HTTP_CACHE_ENTRIES,
});

const scopeMetaByCacheKey = new Map<string, StoredScopeMeta>();
const inFlightRequests = new Map<string, Promise<unknown>>();

function normalizeString(value: string | null | undefined): string {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizeEndpointUrl(value: string | null | undefined): string {
    const trimmed = normalizeString(value);
    if (!trimmed) return '';
    try {
        const parsed = new URL(trimmed);
        return parsed.toString().replace(/\/+$/, '');
    } catch {
        return trimmed.replace(/\/+$/, '');
    }
}

function fingerprintBearerToken(token: string): string {
    const cached = tokenFingerprintCache.get(token);
    if (cached !== undefined) return cached;
    const digest = bytesToHex(sha256(utf8ToBytes(token)));
    tokenFingerprintCache.set(token, digest);
    return digest;
}

/**
 * Attach stable Home/transport scope metadata to a request function so conditional
 * HTTP caching keys on stable scope values rather than function identity.
 */
export function bindHttpConditionalTransportScope<T extends object>(
    request: T,
    scope: HttpConditionalTransportScope,
): T {
    Object.defineProperty(request, httpConditionalTransportScopeSymbol, {
        value: scope,
        configurable: true,
    });
    return request;
}

/** Forward bound Home/transport scope metadata across a request wrapper. */
export function lendHttpConditionalTransportScope<T extends object>(
    forwarder: T,
    source: object | undefined,
): T {
    const scope = readHttpConditionalTransportScope(source);
    if (!scope) return forwarder;
    return bindHttpConditionalTransportScope(forwarder, scope);
}

export function readHttpConditionalTransportScope(
    request: object | undefined,
): HttpConditionalTransportScope | null {
    if (!request || !(httpConditionalTransportScopeSymbol in request)) return null;
    const value = (request as Record<PropertyKey, unknown>)[httpConditionalTransportScopeSymbol];
    return value && typeof value === 'object' ? (value as HttpConditionalTransportScope) : null;
}

/**
 * Resolve a stable value-based scope key from Account + Home/transport scope.
 * Never uses function/object reference identity, so callers that construct fresh
 * request wrappers per call still share validators within the same Account + Home
 * scope while Account or Home/generation switches immediately isolate.
 */
export function resolveHttpConditionalScope(
    params: HttpConditionalCacheScopeParams,
): ResolvedHttpConditionalScope {
    const token = normalizeString(params.token ?? params.credentials?.token);
    const tokenFingerprint = token ? fingerprintBearerToken(token) : '';
    const accountId = normalizeString(params.accountId);

    const bound = readHttpConditionalTransportScope(params.request);

    const active = getActiveServerSnapshot();
    const activeServerId = normalizeString(active.serverId);
    const activeServerUrl = normalizeEndpointUrl(active.serverUrl);
    const activeRuntimeOrigin = normalizeEndpointUrl(active.runtimeOrigin ?? active.serverUrl);
    const activeCarrierId = normalizeString(getActiveServerHomeCarrier()?.endpointId);

    const explicitServerId = normalizeString(params.serverId ?? bound?.serverId);
    const explicitEndpointUrl = normalizeEndpointUrl(params.endpointUrl ?? bound?.endpointUrl);

    const serverId = explicitServerId || activeServerId;
    const matchesActiveServer =
        (!explicitServerId || explicitServerId === activeServerId)
        && (!explicitEndpointUrl || explicitEndpointUrl === activeServerUrl);

    const endpointUrl = explicitEndpointUrl
        || (matchesActiveServer ? activeServerUrl : '');

    const rawGeneration =
        params.generation !== undefined
            ? params.generation
            : bound?.generation !== undefined
                ? bound.generation
                : matchesActiveServer
                    ? active.generation
                    : '';
    const generation = rawGeneration === '' ? '' : String(rawGeneration);

    const rawRuntimeOrigin = normalizeEndpointUrl(
        bound?.runtimeOrigin
        ?? (matchesActiveServer ? activeRuntimeOrigin : ''),
    );
    const runtimeOrigin = rawRuntimeOrigin || endpointUrl;

    const carrierId = normalizeString(
        bound?.homeCarrierEndpointId !== undefined
            ? bound.homeCarrierEndpointId
            : matchesActiveServer
                ? activeCarrierId
                : '',
    );

    const scopeKey = [
        params.namespace,
        `tok:${tokenFingerprint}`,
        `acct:${accountId}`,
        `srv:${serverId}`,
        `url:${endpointUrl}`,
        `gen:${generation}`,
        `org:${runtimeOrigin}`,
        `car:${carrierId}`,
    ].join('\0');

    return {
        namespace: params.namespace,
        scopeKey,
        serverId,
        accountId,
    };
}

export function buildHttpConditionalCacheKey(
    scope: ResolvedHttpConditionalScope | string,
    routeAndQuery: string,
): string {
    const scopeKey = typeof scope === 'string' ? scope : scope.scopeKey;
    return `${scopeKey}\0${routeAndQuery}`;
}

export function readConditionalHttpCache<T>(
    cacheKey: string,
): ConditionalHttpCacheEntry<T> | undefined {
    const entry = conditionalEntries.get(cacheKey);
    if (!entry) return undefined;
    return entry as ConditionalHttpCacheEntry<T>;
}

export function writeConditionalHttpCache<T>(
    scope: ResolvedHttpConditionalScope,
    cacheKey: string,
    entry: ConditionalHttpCacheEntry<T> | null,
): void {
    if (!entry) {
        deleteConditionalHttpCacheEntry(cacheKey);
        return;
    }
    conditionalEntries.set(cacheKey, entry);
    scopeMetaByCacheKey.set(cacheKey, {
        namespace: scope.namespace,
        serverId: scope.serverId,
        accountId: scope.accountId,
    });
    if (scopeMetaByCacheKey.size > MAX_CONDITIONAL_HTTP_CACHE_ENTRIES * 2) {
        for (const key of scopeMetaByCacheKey.keys()) {
            if (!conditionalEntries.has(key)) {
                scopeMetaByCacheKey.delete(key);
            }
        }
    }
}

export function deleteConditionalHttpCacheEntry(cacheKey: string): void {
    conditionalEntries.delete(cacheKey);
    scopeMetaByCacheKey.delete(cacheKey);
}

export function invalidateConditionalHttpCacheForServerAccount(
    namespace: string,
    serverId: string,
    accountId: string,
): void {
    const normalizedServerId = normalizeString(serverId);
    const normalizedAccountId = normalizeString(accountId);
    for (const [key, meta] of scopeMetaByCacheKey.entries()) {
        if (!conditionalEntries.has(key)) {
            scopeMetaByCacheKey.delete(key);
            continue;
        }
        if (
            meta.namespace === namespace
            && meta.serverId === normalizedServerId
            && meta.accountId === normalizedAccountId
        ) {
            conditionalEntries.delete(key);
            scopeMetaByCacheKey.delete(key);
        }
    }
}

/**
 * Coalesce concurrent in-flight GETs sharing the exact same stable (Account + Home/transport + route/query) key.
 */
export async function runCoalescedConditionalHttpRequest<T>(
    cacheKey: string,
    start: () => Promise<T>,
): Promise<T> {
    const existing = inFlightRequests.get(cacheKey);
    if (existing) {
        return await (existing as Promise<T>);
    }
    const task = start();
    inFlightRequests.set(cacheKey, task);
    try {
        return await task;
    } finally {
        if (inFlightRequests.get(cacheKey) === task) {
            inFlightRequests.delete(cacheKey);
        }
    }
}

export function resetHttpConditionalCacheForTests(): void {
    conditionalEntries.clear();
    scopeMetaByCacheKey.clear();
    inFlightRequests.clear();
    tokenFingerprintCache.clear();
}
