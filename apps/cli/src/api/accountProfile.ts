import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { createHash } from 'node:crypto';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders, readCliClientUpgradeRequired } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';
import { AccountSelfProfileV1Schema, AccountProfileResponseSchema } from '@happier-dev/protocol/account/profile';
import type { AccountSelfProfileV1 } from '@happier-dev/protocol/account/profile';
import type { AccountProfileResponse } from '@happier-dev/protocol';
import { CLIENT_UPGRADE_REQUIRED_HTTP_STATUS } from '@happier-dev/protocol/clientCompatibility/upgradeRequiredV1';

import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus } from './client/httpStatusError';
import { resolveServerHttpBaseUrl } from './client/serverHttpBaseUrl';

const accountProfileAnswer = answerReader(AccountProfileResponseSchema);

const ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT_V1 = 'application/json;happier-account-profile-projection=connected-accounts-v1';

type AccountProfileProjection = 'full' | 'self' | 'connected-accounts';

type AccountProfileReadOptions = Readonly<{ token: string; signal?: AbortSignal;
    authorizeRequest?: (request: Readonly<{ method: string; path: string }>) => Readonly<Record<string, string>> | null;
}>;

type ConditionalProfileCacheEntry = Readonly<{
    etag: string;
    value: AccountProfileResponse | AccountSelfProfileV1;
}>;

const conditionalProfileCache = new Map<string, ConditionalProfileCacheEntry>();
const inFlightProfileReads = new Map<string, Promise<AccountProfileResponse | AccountSelfProfileV1>>();

export function resetAccountProfileHttpCacheForTests(): void {
    conditionalProfileCache.clear();
    inFlightProfileReads.clear();
}

function resolveProfileCacheKey(serverUrl: string, token: string, projection: AccountProfileProjection): string {
    const tokenDigest = createHash('sha256').update(token).digest('hex');
    return `${serverUrl}|${tokenDigest}|${projection}`;
}

function readEtagHeader(headers: unknown): string | null {
    if (!headers || typeof headers !== 'object') return null;
    const record = headers as Record<string, unknown>;
    const raw = record.etag ?? record.ETag;
    if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim();
    if (Array.isArray(raw) && typeof raw[0] === 'string' && raw[0].trim().length > 0) return raw[0].trim();
    return null;
}

export function fetchAccountProfile(opts: AccountProfileReadOptions & { projection: 'self' }): Promise<AccountSelfProfileV1>;
export function fetchAccountProfile(opts: AccountProfileReadOptions & { projection?: 'full' | 'connected-accounts' }): Promise<AccountProfileResponse>;
export function fetchAccountProfile(opts: AccountProfileReadOptions & { projection?: AccountProfileProjection }): Promise<AccountProfileResponse | AccountSelfProfileV1>;
export async function fetchAccountProfile(opts: AccountProfileReadOptions & { projection?: AccountProfileProjection }): Promise<AccountProfileResponse | AccountSelfProfileV1> {
    const projection: AccountProfileProjection = opts.projection ?? 'full';
    const isSelfProjection = projection === 'self';
    const isConnectedAccountsProjection = projection === 'connected-accounts';
    const serverBaseUrl = resolveServerHttpBaseUrl().replace(/\/+$/, '');
    const cacheable = !opts.authorizeRequest;
    const cacheKey = cacheable ? resolveProfileCacheKey(serverBaseUrl, opts.token, projection) : null;

    if (cacheKey && !opts.signal) {
        const inFlight = inFlightProfileReads.get(cacheKey);
        if (inFlight) return await inFlight;
    }

    const execute = async (): Promise<AccountProfileResponse | AccountSelfProfileV1> => {
        const authorization = opts.authorizeRequest
            ? opts.authorizeRequest({ method: 'GET', path: isSelfProjection ? '/v1/account/profile?projection=self' : '/v1/account/profile' })
            : { Authorization: `Bearer ${opts.token}` };
        if (!authorization) throw createAuthenticationHttpStatusError(403, 'Account profile authorization unavailable');
        const cached = cacheKey ? conditionalProfileCache.get(cacheKey) : undefined;
        const response = await axios.get(`${serverBaseUrl}/v1/account/profile`, {
            headers: {
                ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                ...authorization,
                'Content-Type': 'application/json',
                ...(isConnectedAccountsProjection ? { Accept: ACCOUNT_PROFILE_CONNECTED_ACCOUNTS_ACCEPT_V1 } : {}),
                ...(cached ? { 'If-None-Match': cached.etag } : {}),
            },
            ...(isSelfProjection ? { params: { projection: 'self' } } : {}),
            timeout: 15_000,
            ...(opts.signal ? { signal: opts.signal } : {}),
            validateStatus: () => true,
        });
        if (response.status === 304 && cached) {
            return cached.value;
        }
        if (isAuthenticationStatus(response.status)) {
            if (cacheKey) conditionalProfileCache.delete(cacheKey);
            throw createAuthenticationHttpStatusError(response.status, `Authentication failed while fetching account profile (${response.status})`, response.data);
        }
        if (response.status < 200 || response.status >= 300) {
            const upgrade = response.status === CLIENT_UPGRADE_REQUIRED_HTTP_STATUS
                ? readCliClientUpgradeRequired(response.data) : null;
            if (upgrade) {
                throw Object.assign(createHttpStatusError(response.status, 'Account profile requires a client upgrade', upgrade.error), {
                    data: upgrade,
                });
            }
            throw createHttpStatusError(response.status, `Failed to fetch account profile (${response.status})`);
        }
        const parsed = isSelfProjection
            ? AccountSelfProfileV1Schema.parse(response.data)
            : accountProfileAnswer.parse(response.data);
        if (cacheKey) {
            const etag = readEtagHeader(response.headers);
            if (etag) {
                conditionalProfileCache.set(cacheKey, { etag, value: parsed });
            } else {
                conditionalProfileCache.delete(cacheKey);
            }
        }
        return parsed;
    };

    if (!cacheKey || opts.signal) {
        return await execute();
    }
    const task = execute();
    inFlightProfileReads.set(cacheKey, task);
    try {
        return await task;
    } finally {
        if (inFlightProfileReads.get(cacheKey) === task) {
            inFlightProfileReads.delete(cacheKey);
        }
    }
}
