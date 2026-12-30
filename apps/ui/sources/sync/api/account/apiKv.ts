import { ACCOUNT_KV_LEGACY_MUTATION_BATCH_MAX, AccountKvMutationRequestSchema } from '@happier-dev/protocol/account/accountJsonKv';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { backoff } from '@/utils/timing/time';
import { HappyError } from '@/utils/errors/errors';
import { createNotAuthenticatedError, isAuthenticationResponseStatus } from '@/sync/runtime/connectivity/authErrors';
import { RetryableServerResponseError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { createServerFetchForActiveServer, type ServerFetch, type ServerFetchOptions } from '@/sync/http/client';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';

async function readTerminalKvResponseError(
    response: Response,
    fallback: string,
    classify?: (message: string) => Error | undefined,
): Promise<Error> {
    const payload: unknown = await response.json().catch(() => undefined);
    if (isAuthenticationResponseStatus(response.status)) {
        const denial = readActionCredentialScopeDeniedHttpFailureV1(response.status, payload);
        if (denial) {
            return Object.assign(createActionExecuteFailureError(denial), { status: response.status, retryable: false });
        }
        return createNotAuthenticatedError(response.status);
    }
    const message = payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
        ? payload.error : '';
    return classify?.(message) ?? new HappyError(message || fallback, false);
}

//
// Types
//

export interface KvItem {
    key: string;
    value: string;
    version: number;
}

export interface KvListParams {
    prefix?: string;
    afterKey?: string;
    limit?: number;
    retry?: 'default' | 'none';
    request?: ServerFetch;
}

export interface KvListResponse {
    items: KvItem[];
}

export interface KvBulkGetRequest {
    keys: string[];
}

export interface KvBulkGetResponse {
    values: KvItem[];
}

export interface KvMutation {
    key: string;
    value: string | null;  // null to delete
    version: number;       // -1 for new keys
}

export interface KvMutateRequest {
    mutations: KvMutation[];
}

export interface KvMutateSuccessResponse {
    success: true;
    results: Array<{
        key: string;
        version: number;
    }>;
}

export interface KvMutateErrorResponse {
    success: false;
    errors: Array<{
        key: string;
        error: 'version-mismatch';
        version: number;
        value: string | null;
    }>;
}

export type KvMutateResponse = KvMutateSuccessResponse | KvMutateErrorResponse;

//
// API Functions
//

/**
 * Read one optional value through the bulk route, where an absent key is a
 * successful empty result rather than a browser resource error.
 */
export async function kvGet(
    credentials: AuthCredentials,
    key: string,
    options: Pick<KvListParams, 'request' | 'retry'> = {},
): Promise<KvItem | null> {
    const { values } = await kvBulkGet(credentials, [key], options);
    return values.find(item => item.key === key) ?? null;
}

/**
 * List key-value pairs with optional prefix filter
 */
export async function kvList(
    credentials: AuthCredentials,
    params: KvListParams = {}
): Promise<KvListResponse> {
    const request = params.request ?? createServerFetchForActiveServer();
    const queryParams = new URLSearchParams();
    if (params.prefix) {
        queryParams.append('prefix', params.prefix);
    }
    if (params.limit !== undefined) {
        queryParams.append('limit', params.limit.toString());
    }
    if (params.afterKey !== undefined) queryParams.append('afterKey', params.afterKey);

    const url = queryParams.toString()
        ? `/v1/kv?${queryParams.toString()}`
        : '/v1/kv';

    const run = async () => {
        const response = await request(url, {
            headers: {
                'Authorization': `Bearer ${credentials.token}`
            }
        }, { includeAuth: false, retry: params.retry });

        if (!response.ok) {
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                throw await readTerminalKvResponseError(response, 'Failed to list KV items');
            }
            throw new Error(`Failed to list KV items: ${response.status}`);
        }

        const data = await response.json() as KvListResponse;
        return data;
    };

    if (params.retry === 'none') {
        return await run();
    }

    return await backoff(run);
}

export const ACCOUNT_KV_BULK_READ_MAX = 100;

const bulkReads = createScopedResolutionSingleFlight<KvBulkGetResponse>();

/** A committed KV observation separates new demand from any pre-change response. */
export function invalidateAccountKvBulkReads(credentials: AuthCredentials): void {
    bulkReads.invalidate(resolveAuthCredentialsScopeKey(credentials));
}

/**
 * Get multiple values by keys (up to 100)
 */
export async function kvBulkGet(
    credentials: AuthCredentials,
    keys: string[],
    options: Pick<KvListParams, 'request' | 'retry'> = {},
): Promise<KvBulkGetResponse> {
    if (keys.length === 0) {
        return { values: [] };
    }

    if (keys.length > ACCOUNT_KV_BULK_READ_MAX) {
        throw new Error(`Cannot bulk get more than ${ACCOUNT_KV_BULK_READ_MAX} keys at once`);
    }

    const active = getActiveServerSnapshot();
    const request = options.request ?? createServerFetchForActiveServer(active);
    // Custom requests can capture different Homes, credentials or cancellation
    // guards. Only that exact request owner can share its physical response.
    const scope = [resolveAuthCredentialsScopeKey(credentials), options.request ?? 'focused', String(active.generation)];
    const body = JSON.stringify({ keys });
    const run = () => bulkReads.run(JSON.stringify([body, options.retry ?? 'default']), async (signal) => {
        const response = await request('/v1/kv/bulk', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                'Content-Type': 'application/json'
            },
            body,
            signal
        }, { includeAuth: false, recoveryRead: 'unbounded', ...(options.retry ? { retry: options.retry } : {}) });

        if (!response.ok) {
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                throw await readTerminalKvResponseError(response, 'Failed to bulk get KV values');
            }
            throw new RetryableServerResponseError(response.status, `Failed to bulk get KV values: ${response.status}`);
        }

        const data = await response.json() as KvBulkGetResponse;
        return data;
    }, { scope });
    return options.retry === 'none' ? await run() : await backoff(run);
}

export const ACCOUNT_KV_HOME_UPDATE_REQUIRED = 'account_kv_home_update_required';

/**
 * Atomically mutate multiple key-value pairs
 * Supports create, update, and delete operations
 * Uses optimistic concurrency control with version numbers
 */
export async function kvMutate(
    credentials: AuthCredentials,
    mutations: KvMutation[],
    options: Pick<ServerFetchOptions, 'retry' | 'onIssued'> & Pick<KvListParams, 'request'> = {},
): Promise<KvMutateResponse> {
    if (mutations.length === 0) {
        return { success: true, results: [] };
    }

    const request = options.request ?? createServerFetchForActiveServer();
    const run = async () => {
        const response = await request('/v1/kv', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ mutations })
        }, { includeAuth: false, ...(options.retry ? { retry: options.retry } : {}),
            ...(options.onIssued ? { onIssued: options.onIssued } : {}) });

        if (response.status === 409) {
            const data = await response.json() as KvMutateErrorResponse | { error: string };
            if ('errors' in data) return data;
            // The Account's write form changed: the Home stored nothing and names no conflicting row.
            throw new HappyError(data.error, false, { status: 409, code: data.error });
        }

        if (!response.ok) {
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                throw await readTerminalKvResponseError(response, 'Failed to mutate KV values', (message) => {
                    // Older Homes reject the count in request validation, before any write.
                    if (response.status === 400 && message === 'invalid-params'
                        && mutations.length > ACCOUNT_KV_LEGACY_MUTATION_BATCH_MAX
                        && AccountKvMutationRequestSchema.safeParse({ mutations }).success) {
                        return new HappyError(ACCOUNT_KV_HOME_UPDATE_REQUIRED, false, {
                            status: response.status, code: ACCOUNT_KV_HOME_UPDATE_REQUIRED, effectAttempted: false,
                        });
                    }
                    return undefined;
                });
            }
            throw new Error(`Failed to mutate KV values: ${response.status}`);
        }

        invalidateAccountKvBulkReads(credentials);
        const data = await response.json() as KvMutateSuccessResponse;
        return data;
    };
    return options.retry === 'none' ? await run() : await backoff(run);
}

//
// Helper Functions
//

/**
 * Set a single key-value pair
 * Creates new key if version is -1, updates existing if version matches
 */
export async function kvSet(
    credentials: AuthCredentials,
    key: string,
    value: string,
    version: number = -1
): Promise<number> {
    const result = await kvMutate(credentials, [{
        key,
        value,
        version
    }]);

    if (result.success === false) {
        const error = result.errors[0];
        throw new Error(`Failed to set key "${key}": ${error.error} (current version: ${error.version})`);
    }

    return result.results[0].version;
}

/**
 * Delete a single key
 */
export async function kvDelete(
    credentials: AuthCredentials,
    key: string,
    version: number
): Promise<void> {
    const result = await kvMutate(credentials, [{
        key,
        value: null,
        version
    }]);

    if (result.success === false) {
        const error = result.errors[0];
        throw new Error(`Failed to delete key "${key}": ${error.error} (current version: ${error.version})`);
    }
}

/**
 * Get keys with a specific prefix
 */
export async function kvGetByPrefix(
    credentials: AuthCredentials,
    prefix: string,
    limit: number = 100
): Promise<KvItem[]> {
    const response = await kvList(credentials, { prefix, limit });
    return response.items;
}
