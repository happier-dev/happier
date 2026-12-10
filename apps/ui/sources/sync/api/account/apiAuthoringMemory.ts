import {
    AUTHORING_MEMORY_ROUTE_V1,
    AuthoringMemoryListResponseV1Schema,
    AuthoringMemoryReadResponseV1Schema,
    AuthoringMemoryMutationResponseV1Schema,
    AuthoringMemoryMutationRequestV1Schema,
} from '@happier-dev/protocol/account/authoringMemory';
import type { AuthoringMemoryTransport } from '@/sync/engine/authoringMemory/authoringMemorySync';
import { RetryableServerResponseError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { LastUsedProfileSchema } from '@happier-dev/protocol/account/authoringMemory';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { resolveAccountStorageContext } from '@/sync/encryption/accountStorageContext';
import { createAuthoringMemoryCipher } from '@/sync/encryption/authoringMemoryEncryption';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createAuthoringMemorySync } from '@/sync/engine/authoringMemory/authoringMemorySync';

/** Reuses the reserved Account-row route shape with an exact Home/Account request. */
export function createApiAuthoringMemoryTransport(options: Readonly<{
    request(path: string, init?: RequestInit): Promise<Response>;
}>): AuthoringMemoryTransport {
    const inFlightReads = new Map<string, Promise<unknown>>();
    const conditionalCache = new Map<string, Readonly<{ etag: string; value: unknown }>>();

    async function readConditional<T>(targetPath: string, parse: (value: unknown) => T): Promise<T> {
        const existing = inFlightReads.get(targetPath);
        if (existing) return await (existing as Promise<T>);
        const task = (async () => {
            const cached = conditionalCache.get(targetPath);
            const response = await options.request(
                targetPath,
                cached ? { headers: { 'If-None-Match': cached.etag } } : undefined,
            );
            if (response.status === 304 && cached) {
                return cached.value as T;
            }
            if (!response.ok && response.status !== 409) {
                if (response.status === 401 || response.status === 403 || response.status === 404) {
                    conditionalCache.delete(targetPath);
                }
                const message = `Authoring memory request failed (${response.status})`;
                if (response.status === 503) throw new RetryableServerResponseError(response.status, message);
                throw new Error(message);
            }
            const parsed = parse(await response.json());
            const responseEtag = response.headers.get('etag');
            if (response.ok && responseEtag) {
                conditionalCache.set(targetPath, { etag: responseEtag, value: parsed });
            } else {
                conditionalCache.delete(targetPath);
            }
            return parsed;
        })();
        inFlightReads.set(targetPath, task);
        try { return await task; }
        finally { if (inFlightReads.get(targetPath) === task) inFlightReads.delete(targetPath); }
    }

    async function requestMutation(targetPath: string, init: RequestInit): Promise<unknown> {
        conditionalCache.clear();
        inFlightReads.clear();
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
            conditionalCache.clear();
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
    options: Pick<Parameters<typeof createAuthoringMemorySync>[0], 'apply' | 'isCurrent'>): Promise<ReturnType<typeof createAuthoringMemorySync>> {
    const { encryption } = await account.resolveAccountEncryption();
    const storage = await resolveAccountStorageContext(account.credentials, { encryption, request: account.request, usage: 'fresh-authority' });
    account.assertCurrent();
    return createAuthoringMemorySync({ ...options,
        transport: createApiAuthoringMemoryTransport({ request: account.request }),
        cipher: createAuthoringMemoryCipher({ mode: storage.mode,
            material: storage.mode === 'plain' ? null : resolveAccountScopedCryptoMaterialFromCredentials(account.credentials),
            randomBytes: getRandomBytes }),
    });
}

/** Exact selection evidence without bootstrapping or publishing unrelated memory rows. */
export async function readAuthoringMemoryLastUsedProfileInContext(
    account: LazyActionAccountContext, signal?: AbortSignal,
): Promise<string | null> {
    const assertCurrent = () => { signal?.throwIfAborted(); account.assertCurrent(); };
    assertCurrent();
    const request: typeof account.request = (path, init, options) => account.request(path,
        { ...init, signal }, { ...options, retry: 'none' });
    const { encryption } = await account.resolveAccountEncryption();
    const storage = await resolveAccountStorageContext(account.credentials, { encryption, request, usage: 'fresh-authority' });
    assertCurrent();
    const cipher = createAuthoringMemoryCipher({ mode: storage.mode,
        material: storage.mode === 'plain' ? null : resolveAccountScopedCryptoMaterialFromCredentials(account.credentials),
        randomBytes: getRandomBytes });
    const transport = createApiAuthoringMemoryTransport({ request });
    const row = await transport.read('lastUsedProfile');
    assertCurrent();
    return row.status === 'present' ? LastUsedProfileSchema.parse(cipher.open('lastUsedProfile', row.content)) : null;
}
