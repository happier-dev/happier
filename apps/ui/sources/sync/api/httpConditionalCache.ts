import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { getActiveServerHomeCarrier, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { readHomeAccountReadRevision, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { LruMap } from '@/utils/cache/lruMap';

export type HttpConditionalTransportScope = Readonly<{
    credentialScopeKey?: string;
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
    endpointUrl: string;
    accountId: string;
    tokenFingerprint: string;
}>;

type StoredScopeMeta = Readonly<{
    namespace: string;
    serverId: string;
    endpointUrl: string;
    accountId: string;
    tokenFingerprint: string;
}>;

type InFlightConditionalRequest = {
    promise: Promise<unknown>;
    controller: AbortController;
    activeWaiters: number;
    /** The Home's read revision when this request left. */
    readRevision: number;
};

function createAbortError(): Error {
    if (typeof DOMException === 'function') {
        return new DOMException('The operation was aborted.', 'AbortError');
    }
    const error = new Error('The operation was aborted.');
    error.name = 'AbortError';
    return error;
}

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
const inFlightRequests = new Map<string, InFlightConditionalRequest>();
let homeCredentialMutationUnsubscribe: (() => void) | null = null;

function ensureHomeCredentialChangeObserver(): void {
    if (homeCredentialMutationUnsubscribe !== null) return;
    homeCredentialMutationUnsubscribe = subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (!accountLeft) return;
        invalidateConditionalHttpCacheForServer({
            serverId: event.serverId,
            endpointUrl: event.serverUrl,
            token: event.previousCredentials?.token ?? null,
        });
    });
}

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
    isCurrent?: () => boolean,
): T {
    const scope = readHttpConditionalTransportScope(source);
    if (!scope) return forwarder;
    if (!isCurrent) return bindHttpConditionalTransportScope(forwarder, scope);
    Object.defineProperty(forwarder, httpConditionalTransportScopeSymbol, {
        get: () => isCurrent() ? scope : null,
        configurable: true,
    });
    return forwarder;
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
        endpointUrl,
        accountId,
        tokenFingerprint,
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

function parseScopeMetaFromCacheKey(cacheKey: string): StoredScopeMeta | null {
    const parts = cacheKey.split('\0');
    if (parts.length < 5) return null;
    const namespace = parts[0]!;
    const tok = parts[1]!;
    const acct = parts[2]!;
    const srv = parts[3]!;
    const url = parts[4]!;
    if (!tok.startsWith('tok:') || !acct.startsWith('acct:') || !srv.startsWith('srv:') || !url.startsWith('url:')) {
        return null;
    }
    return {
        namespace,
        tokenFingerprint: tok.slice(4),
        accountId: acct.slice(5),
        serverId: srv.slice(4),
        endpointUrl: url.slice(4),
    };
}

function matchesConditionalScope(
    meta: StoredScopeMeta,
    scope: ResolvedHttpConditionalScope,
): boolean {
    if (meta.namespace !== scope.namespace || meta.serverId !== scope.serverId) {
        return false;
    }
    return scope.accountId && meta.accountId
        ? meta.accountId === scope.accountId
        : scope.tokenFingerprint && meta.tokenFingerprint
            ? meta.tokenFingerprint === scope.tokenFingerprint
            : meta.accountId === scope.accountId && meta.tokenFingerprint === scope.tokenFingerprint;
}

function clearConditionalHttpCacheEntry(cacheKey: string): void {
    conditionalEntries.delete(cacheKey);
    scopeMetaByCacheKey.delete(cacheKey);
}

export function writeConditionalHttpCache<T>(
    scope: ResolvedHttpConditionalScope,
    cacheKey: string,
    entry: ConditionalHttpCacheEntry<T> | null,
): void {
    if (!entry) {
        clearConditionalHttpCacheEntry(cacheKey);
        return;
    }
    ensureHomeCredentialChangeObserver();
    conditionalEntries.set(cacheKey, entry);
    scopeMetaByCacheKey.set(cacheKey, {
        namespace: scope.namespace,
        serverId: scope.serverId,
        endpointUrl: scope.endpointUrl,
        accountId: scope.accountId,
        tokenFingerprint: scope.tokenFingerprint,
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
    clearConditionalHttpCacheEntry(cacheKey);
    inFlightRequests.delete(cacheKey);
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
            clearConditionalHttpCacheEntry(key);
        }
    }
    retireConditionalHttpReadsForServerAccount(namespace, serverId, accountId);
}

/**
 * A read begun after a change must not join one begun before it: borrowers of the earlier read keep
 * its answer, and the next caller starts a fresh request. Stored validators stay usable.
 */
export function retireConditionalHttpReadsForServerAccount(
    namespace: string,
    serverId: string,
    accountId: string,
): void {
    const normalizedServerId = normalizeString(serverId);
    const normalizedAccountId = normalizeString(accountId);
    for (const key of inFlightRequests.keys()) {
        const meta = parseScopeMetaFromCacheKey(key);
        if (
            meta
            && meta.namespace === namespace
            && meta.serverId === normalizedServerId
            && meta.accountId === normalizedAccountId
        ) {
            inFlightRequests.delete(key);
        }
    }
}

/**
 * Invalidate all conditional cache entries belonging to one resolved (namespace + Home + Account/bearer) scope.
 * Preserves isolation for sibling Accounts on the same Home even when only bearer fingerprints are available.
 */
export function invalidateConditionalHttpCacheForScope(
    scope: ResolvedHttpConditionalScope,
): void {
    // A read begun after a write must not join one begun before it: its borrowers keep the old
    // answer, and the next caller starts a fresh request.
    for (const [key, meta] of scopeMetaByCacheKey.entries()) {
        if (!conditionalEntries.has(key)) {
            scopeMetaByCacheKey.delete(key);
            continue;
        }
        if (matchesConditionalScope(meta, scope)) {
            clearConditionalHttpCacheEntry(key);
        }
    }
    for (const key of inFlightRequests.keys()) {
        const meta = parseScopeMetaFromCacheKey(key);
        if (meta && matchesConditionalScope(meta, scope)) {
            inFlightRequests.delete(key);
        }
    }
}

/**
 * Evict all conditional cache entries and in-flight requests across every namespace for a Home
 * or departed bearer credential (Account create, restore, switch, key rotation, or sign-out).
 */
export function invalidateConditionalHttpCacheForServer(
    params: Readonly<{
        serverId?: string | null;
        endpointUrl?: string | null;
        token?: string | null;
    }>,
): void {
    const normalizedServerId = normalizeString(params.serverId);
    const normalizedEndpointUrl = normalizeEndpointUrl(params.endpointUrl);
    const normalizedToken = normalizeString(params.token);
    const tokenFp = normalizedToken ? fingerprintBearerToken(normalizedToken) : '';
    if (!normalizedServerId && !normalizedEndpointUrl && !tokenFp) return;

    const matches = (meta: StoredScopeMeta): boolean =>
        (normalizedServerId !== '' && meta.serverId === normalizedServerId)
        || (normalizedEndpointUrl !== '' && meta.endpointUrl === normalizedEndpointUrl)
        || (tokenFp !== '' && meta.tokenFingerprint === tokenFp);

    for (const [key, meta] of scopeMetaByCacheKey.entries()) {
        if (!conditionalEntries.has(key)) {
            scopeMetaByCacheKey.delete(key);
            continue;
        }
        if (matches(meta)) {
            clearConditionalHttpCacheEntry(key);
        }
    }
    for (const key of inFlightRequests.keys()) {
        const meta = parseScopeMetaFromCacheKey(key);
        if (meta && matches(meta)) {
            inFlightRequests.delete(key);
        }
    }
}

/**
 * Coalesce concurrent in-flight GETs sharing the exact same stable (Account + Home/transport + route/query) key.
 * When callers pass per-caller AbortSignals, aborting one borrower rejects only that borrower; the underlying
 * shared transport is retired as soon as every borrower has left.
 * A request that left before this Home's latest write or push takes no new borrowers: it can carry the older row.
 * Invalidation drops the matching in-flight entry so fresh callers start a new request and `isCurrent()` returns
 * false for the retired read so a late response does not refill the cache.
 */
export async function runCoalescedConditionalHttpRequest<T>(
    cacheKey: string,
    start: (sharedSignal: AbortSignal, isCurrent: () => boolean) => Promise<T>,
    signal?: AbortSignal,
    options?: Readonly<{ fresh?: boolean }>,
): Promise<T> {
    if (signal?.aborted) {
        throw signal.reason ?? createAbortError();
    }
    ensureHomeCredentialChangeObserver();
    const serverId = parseScopeMetaFromCacheKey(cacheKey)?.serverId;
    const readRevision = serverId ? readHomeAccountReadRevision(serverId) : 0;
    let entry = options?.fresh ? undefined : inFlightRequests.get(cacheKey);
    if (!entry || entry.readRevision !== readRevision) {
        const controller = new AbortController();
        const created: InFlightConditionalRequest = {
            promise: Promise.resolve(),
            controller,
            activeWaiters: 1,
            readRevision,
        };
        inFlightRequests.set(cacheKey, created);
        const isCurrent = () => inFlightRequests.get(cacheKey) === created;
        let task: Promise<T>;
        try {
            task = start(controller.signal, isCurrent);
        } catch (error) {
            if (inFlightRequests.get(cacheKey) === created) {
                inFlightRequests.delete(cacheKey);
            }
            throw error;
        }
        created.promise = task;
        task.finally(() => {
            if (inFlightRequests.get(cacheKey) === created) {
                inFlightRequests.delete(cacheKey);
            }
        }).catch(() => {});
        entry = created;
    } else {
        entry.activeWaiters += 1;
    }

    if (!signal) {
        try {
            return await (entry.promise as Promise<T>);
        } finally {
            entry.activeWaiters = Math.max(0, entry.activeWaiters - 1);
        }
    }

    const currentEntry = entry;
    return await new Promise<T>((resolve, reject) => {
        let settled = false;
        const releaseWaiter = (abortReason?: unknown) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            currentEntry.activeWaiters = Math.max(0, currentEntry.activeWaiters - 1);
            if (
                abortReason !== undefined
                && currentEntry.activeWaiters === 0
            ) {
                if (inFlightRequests.get(cacheKey) === currentEntry) {
                    inFlightRequests.delete(cacheKey);
                }
                currentEntry.controller.abort(abortReason);
            }
        };
        const onAbort = () => {
            const reason = signal.reason ?? createAbortError();
            releaseWaiter(reason);
            reject(reason);
        };
        if (signal.aborted) {
            onAbort();
            return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        (currentEntry.promise as Promise<T>).then(
            (value) => {
                if (settled) return;
                releaseWaiter();
                resolve(value);
            },
            (error) => {
                if (settled) return;
                releaseWaiter();
                reject(error);
            },
        );
    });
}

export function resetHttpConditionalCacheForTests(): void {
    homeCredentialMutationUnsubscribe?.();
    homeCredentialMutationUnsubscribe = null;
    conditionalEntries.clear();
    scopeMetaByCacheKey.clear();
    inFlightRequests.clear();
    tokenFingerprintCache.clear();
}
