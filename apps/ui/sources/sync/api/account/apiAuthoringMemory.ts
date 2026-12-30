import {
    AUTHORING_MEMORY_ROUTE_V1,
    AuthoringMemoryListResponseV1Schema,
    AuthoringMemoryStorageUnavailableV1Schema,
    AuthoringMemoryReadResponseV1Schema,
    AuthoringMemoryMutationResponseV1Schema,
    AuthoringMemoryMutationRequestV1Schema,
} from '@happier-dev/protocol/account/authoringMemory';
import type { AuthoringMemoryTransport } from '@/sync/engine/authoringMemory/authoringMemorySync';
import { RetryableServerResponseError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { LastUsedProfileSchema } from '@happier-dev/protocol/account/authoringMemory';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { createAuthoringMemoryCipher } from '@/sync/encryption/authoringMemoryEncryption';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { ServerFetchOptions } from '@/sync/http/client';
import { createAuthoringMemorySync } from '@/sync/engine/authoringMemory/authoringMemorySync';
import { homeDomainReadResponseError } from '@/sync/api/home/homeDomainHttpFailure';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    lendHttpConditionalTransportScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';

const AUTHORING_MEMORY_CACHE_NAMESPACE = 'authoring-memory';

/** Reuses the reserved Account-row route shape with an exact Home/Account request. */
export function createApiAuthoringMemoryTransport(options: Readonly<{
    request(path: string, init?: RequestInit): Promise<Response>;
    serverId?: string;
    accountId?: string;
    token?: string;
}>): AuthoringMemoryTransport {
    const resolveScope = () => resolveHttpConditionalScope({
        namespace: AUTHORING_MEMORY_CACHE_NAMESPACE,
        serverId: options.serverId,
        accountId: options.accountId,
        token: options.token,
        request: options.request,
    });

    async function readConditional<T>(targetPath: string, parse: (value: unknown) => T): Promise<T> {
        const scope = resolveScope();
        const cacheKey = buildHttpConditionalCacheKey(scope, targetPath);
        return await runCoalescedConditionalHttpRequest(cacheKey, async () => {
            const cached = readConditionalHttpCache<T>(cacheKey);
            const response = await options.request(
                targetPath,
                cached ? { headers: { 'If-None-Match': cached.etag } } : undefined,
            );
            if (response.status === 304 && cached) {
                return cached.value;
            }
            if (!response.ok && response.status !== 409) {
                if (response.status === 401 || response.status === 403 || response.status === 404) {
                    deleteConditionalHttpCacheEntry(cacheKey);
                }
                const message = `Authoring memory request failed (${response.status})`;
                const cause = await homeDomainReadResponseError(response, 'Authoring memory request failed', AuthoringMemoryStorageUnavailableV1Schema);
                if (response.status === 503) throw new RetryableServerResponseError(response.status, message, { cause });
                throw new Error(message, { cause });
            }
            const parsed = parse(await response.json());
            const responseEtag = response.headers?.get?.('etag')?.trim();
            if (response.ok && responseEtag) {
                writeConditionalHttpCache(scope, cacheKey, { etag: responseEtag, value: parsed });
            } else {
                deleteConditionalHttpCacheEntry(cacheKey);
            }
            return parsed;
        });
    }

    async function requestMutation(targetPath: string, init: RequestInit): Promise<unknown> {
        const invalidate = () => invalidateConditionalHttpCacheForScope(resolveScope());
        invalidate();
        try {
            const response = await options.request(targetPath, init);
            // CAS conflicts are typed successful domain outcomes, not transport retries.
            if (!response.ok && response.status !== 409) {
                const message = `Authoring memory request failed (${response.status})`;
                // List, read and mutate share the protocol's storage-unavailable response.
                if (response.status === 503) throw new RetryableServerResponseError(response.status, message);
                throw new Error(message);
            }
            return await response.json();
        } finally {
            invalidate();
        }
    }
    const path = (key: string) => `${AUTHORING_MEMORY_ROUTE_V1}/${encodeURIComponent(key)}`;
    return {
        list: async () => await readConditional(AUTHORING_MEMORY_ROUTE_V1, value => AuthoringMemoryListResponseV1Schema.parse(value)),
        read: async (key) => await readConditional(path(key), value => AuthoringMemoryReadResponseV1Schema.parse(value)),
        mutate: async (key, expectedRevision, content) => AuthoringMemoryMutationResponseV1Schema.parse(await requestMutation(path(key), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(AuthoringMemoryMutationRequestV1Schema.parse({ expectedRevision, content })),
        })),
    };
}

/** Addressed editors use the same memory domain without publishing into the focused Account. */
export async function createAuthoringMemorySyncInContext(account: LazyActionAccountContext,
    options: Pick<Parameters<typeof createAuthoringMemorySync>[0], 'apply' | 'isCurrent'> & Readonly<{ request?: typeof account.request }>,
): Promise<ReturnType<typeof createAuthoringMemorySync>> {
    const request = options.request ?? account.request;
    return createAuthoringMemorySync({ ...options,
        transport: createApiAuthoringMemoryTransport({
            request,
            serverId: account.serverId,
            accountId: account.accountId,
            token: account.credentials.token,
        }),
        resolveCipher: async usage => {
            account.assertCurrent();
            const { encryption } = await account.resolveAccountEncryption();
            const storage = await resolveAccountScopedStorageContext(account.credentials, {
                encryption, request, serverId: account.serverId, serverUrl: account.endpointUrl, usage, allowPredecessorHome: true,
            });
            account.assertCurrent();
            return createAuthoringMemoryCipher({ ...storage, randomBytes: getRandomBytes });
        },
    });
}

/** Exact selection evidence without bootstrapping or publishing unrelated memory rows. */
export async function readAuthoringMemoryLastUsedProfileInContext(
    account: LazyActionAccountContext, signal?: AbortSignal,
): Promise<string | null> {
    const assertCurrent = () => { signal?.throwIfAborted(); account.assertCurrent(); };
    assertCurrent();
    const rawRequest: typeof account.request = (path: string, init?: RequestInit, options?: ServerFetchOptions) => account.request(path,
        { ...init, signal }, { ...options, retry: 'none' });
    const request: typeof account.request = lendHttpConditionalTransportScope(rawRequest, account.request);
    const { encryption } = await account.resolveAccountEncryption();
    const storage = await resolveAccountScopedStorageContext(account.credentials, {
        encryption, request, serverId: account.serverId, serverUrl: account.endpointUrl, signal,
        usage: 'identity', allowPredecessorHome: true,
    });
    assertCurrent();
    const cipher = createAuthoringMemoryCipher({ ...storage, randomBytes: getRandomBytes });
    const transport = createApiAuthoringMemoryTransport({
        request,
        serverId: account.serverId,
        accountId: account.accountId,
        token: account.credentials.token,
    });
    const row = await transport.read('lastUsedProfile');
    assertCurrent();
    if (row.status !== 'present') return null;
    const remembered = LastUsedProfileSchema.parse(await cipher.open('lastUsedProfile', row.content));
    assertCurrent();
    return remembered;
}
