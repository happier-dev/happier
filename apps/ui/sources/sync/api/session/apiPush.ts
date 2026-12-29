import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';
import { backoff } from '@/utils/timing/time';
import { HappyError } from '@/utils/errors/errors';
import { createServerFetchForActiveServer, serverFetch } from '@/sync/http/client';
import { runtimeFetchWithServerReachability } from '@/sync/runtime/connectivity/serverReachabilityRuntimeFetch';
import { createServerRequestForExplicitServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { homeTransportFields, type HomeTransportFields } from '@/sync/runtime/homeCarrier';
import { z } from 'zod/mini';
import { PushTokenSchema, PushTokenRegisterResponseSchema, PushTokensResponseSchema, PushTokensRemoteAlertProjectionV2Schema, type PushTokensRemoteAlertProjectionV2 } from '@happier-dev/protocol/push/pushTokenRegistration';
import type { DeviceRemoteAlertPolicyV1 } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';

const PUSH_TOKENS_CACHE_NAMESPACE = 'push-tokens-v1';

function requestPushHome(serverUrl: string, token: string, transport: HomeTransportFields) {
    const runtimeOrigin = (transport.runtimeOrigin ?? '').trim().replace(/\/+$/, '');
    return createServerRequestForExplicitServerScope({
        serverUrl, token, ...homeTransportFields({ ...transport, runtimeOrigin }),
    });
}

function resolvePushTokensConditionalScope(params: Readonly<{
    credentials: AuthCredentials;
    serverId?: string;
    endpointUrl?: string;
    accountId?: string;
    request?: object;
}>) {
    const endpointUrl = (params.endpointUrl ?? '').trim().replace(/\/+$/, '');
    const serverId = (params.serverId ?? '').trim();
    return resolveHttpConditionalScope({
        namespace: PUSH_TOKENS_CACHE_NAMESPACE,
        token: params.credentials.token,
        credentials: params.credentials,
        accountId: params.accountId,
        ...(serverId ? { serverId } : {}),
        ...(endpointUrl ? { endpointUrl } : {}),
        ...(params.request ? { request: params.request } : {}),
    });
}

export async function registerPushToken(
    credentials: AuthCredentials,
    token: string,
    opts: HomeTransportFields & Readonly<{ serverId?: string; apiEndpoint?: string; clientServerUrl?: string; retry?: 'default' | 'none'; remoteAlerts?: { registrationId: string; policy: DeviceRemoteAlertPolicyV1 | null } }> = {},
): Promise<void> {
    const API_ENDPOINT = (opts.apiEndpoint ?? '').trim().replace(/\/+$/, '');
    const CLIENT_SERVER_URL = (opts.clientServerUrl ?? '').trim().replace(/\/+$/, '');
    const path = '/v1/push-tokens';
    // Explicit endpoint registrations retain their target-scoped credential recovery.
    const focusedRequest = API_ENDPOINT ? null : createServerFetchForActiveServer();

    const run = async () => {
        const endpointCredentials = (() => {
            if (!API_ENDPOINT) return null;
            const serverId = String(opts.serverId ?? '').trim();
            if (!serverId) return null;
            return TokenStorage.getCredentialsForServerUrl(API_ENDPOINT, { serverId });
        })();

        const resolvedCredentials = endpointCredentials ? await endpointCredentials.catch(() => null) : null;
        const effectiveCredentials = resolvedCredentials ?? credentials;

        const doFetch = API_ENDPOINT
            ? requestPushHome(API_ENDPOINT, effectiveCredentials.token, opts)
            : (p: string, init: RequestInit) => focusedRequest!(p, init, { includeAuth: false });

        const cacheScope = resolvePushTokensConditionalScope({
            credentials: effectiveCredentials,
            serverId: opts.serverId,
            endpointUrl: API_ENDPOINT,
            request: focusedRequest ?? undefined,
        });
        invalidateConditionalHttpCacheForScope(cacheScope);
        let response: Response;
        try {
            response = await doFetch(path, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${effectiveCredentials.token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ token, ...(CLIENT_SERVER_URL ? { clientServerUrl: CLIENT_SERVER_URL } : {}), ...(opts.remoteAlerts === undefined ? {} : { remoteAlerts: opts.remoteAlerts }) }),
            });
        } finally {
            invalidateConditionalHttpCacheForScope(cacheScope);
        }

        if (!response.ok) {
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                let message = 'Failed to register push token';
                try {
                    const error = await response.json();
                    if (error?.error) message = error.error;
                } catch {
                    // ignore
                }
                throw new HappyError(message, false);
            }
            throw new Error(`Failed to register push token: ${response.status}`);
        }

        if (response.status === 204) {
            return;
        }

        let rawBody = '';
        try {
            rawBody = await response.text();
        } catch {
            rawBody = '';
        }

        // Some proxies return an empty body on 2xx; treat that as success.
        if (!rawBody.trim()) {
            return;
        }

        let data: unknown = null;
        try {
            data = JSON.parse(rawBody) as unknown;
        } catch {
            throw new Error('Failed to register push token');
        }

        if (!PushTokenRegisterResponseSchema.safeParse(data).success) {
            throw new Error('Failed to register push token');
        }
    };

    if (opts.retry === 'none') {
        await run();
        return;
    }

    await backoff(run);
}

const PushTokenDeleteResponseSchema = z.object({
    success: z.literal(true),
});

export type PushToken = z.infer<typeof PushTokenSchema>;

type PushTokenRegistrationProjection = Readonly<{
    tokens: readonly PushToken[];
    remoteAlerts: PushTokensRemoteAlertProjectionV2 | null;
}>;

type PushRegistrationReadOptions = Readonly<{
    signal?: AbortSignal;
    accountId?: string;
    readTransport?: CapturedServerReadTransport;
    fresh?: boolean;
}>;

export async function fetchPushTokenRegistrationProjection(
    credentials: AuthCredentials,
    request: (path: string, init?: RequestInit) => Promise<Response>,
    options: PushRegistrationReadOptions = {},
): Promise<PushTokenRegistrationProjection> {
    const path = '/v1/push-tokens?projectionVersion=2';
    const { accountId, readTransport } = options;
    const scope = resolvePushTokensConditionalScope({ credentials, accountId, request: readTransport ?? request });
    const cacheKey = buildHttpConditionalCacheKey(scope, path);
    return await runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal, isCurrent) => {
        const cached = readConditionalHttpCache<PushTokenRegistrationProjection>(cacheKey);
        const init = {
            method: 'GET',
            signal: sharedSignal,
            headers: {
                Authorization: `Bearer ${credentials.token}`,
                ...(cached ? { 'If-None-Match': cached.etag } : {}),
            },
        };
        const consume = async (response: Response) => {
            if (response.status === 304) {
                if (cached) {
                    const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                    if (isCurrent() && nextEtag !== cached.etag) {
                        writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                    }
                    return cached.value;
                }
                deleteConditionalHttpCacheEntry(cacheKey);
                throw new Error('Failed to confirm push registration: 304');
            }
            if (!response.ok) {
                if (response.status === 401 || response.status === 403) {
                    invalidateConditionalHttpCacheForScope(scope);
                } else if (isCurrent() && response.status === 404) {
                    writeConditionalHttpCache(scope, cacheKey, null);
                }
                throw new Error(`Failed to confirm push registration: ${response.status}`);
            }
            const body: unknown = await response.json().catch(() => null);
            const remoteAlerts = PushTokensRemoteAlertProjectionV2Schema.safeParse(body);
            let result: PushTokenRegistrationProjection;
            if (remoteAlerts.success) {
                result = { tokens: remoteAlerts.data.tokens, remoteAlerts: remoteAlerts.data };
            } else {
                const ordinary = PushTokensResponseSchema.safeParse(body);
                if (!ordinary.success) throw new Error('Failed to parse push registration projection');
                result = { tokens: ordinary.data.tokens, remoteAlerts: null };
            }
            if (isCurrent()) {
                const etag = response.headers?.get?.('etag')?.trim();
                writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: result } : null);
            }
            return result;
        };
        return readTransport
            ? await readTransport.read(path, init, undefined, consume)
            : await consume(await request(path, init));
    }, options.signal, { fresh: options.fresh });
}

export async function fetchPushTokensRemoteAlertProjection(
    credentials: AuthCredentials,
    request: (path: string, init?: RequestInit) => Promise<Response>,
    options?: PushRegistrationReadOptions,
): Promise<PushTokensRemoteAlertProjectionV2 | null> {
    return fetchPushTokenRegistrationProjection(credentials, request, options).then(result => result.remoteAlerts).catch(() => null);
}

export async function fetchPushTokens(
    credentials: AuthCredentials,
    opts: Readonly<{ apiEndpoint?: string; request?: (path: string, init?: RequestInit) => Promise<Response> }> = {},
): Promise<PushToken[]> {
    const API_ENDPOINT = (opts.apiEndpoint ?? '').trim().replace(/\/+$/, '');
    const path = '/v1/push-tokens';
    const doFetch = opts.request ?? (API_ENDPOINT
        ? (p: string, init: RequestInit) => runtimeFetchWithServerReachability({
            serverUrl: API_ENDPOINT,
            token: credentials.token,
            url: `${API_ENDPOINT}${p}`,
            init,
        })
        : (p: string, init: RequestInit) => serverFetch(p, init, { includeAuth: false }));

    const scope = resolvePushTokensConditionalScope({
        credentials,
        endpointUrl: API_ENDPOINT,
        request: opts.request,
    });
    const cacheKey = buildHttpConditionalCacheKey(scope, path);
    const tokens = await runCoalescedConditionalHttpRequest(cacheKey, async (_sharedSignal, isCurrent) => {
        const cached = readConditionalHttpCache<readonly PushToken[]>(cacheKey);
        const response = await doFetch(path, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                'Content-Type': 'application/json',
                ...(cached ? { 'If-None-Match': cached.etag } : {}),
            },
        });

        if (response.status === 304) {
            if (cached) {
                const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                if (isCurrent() && nextEtag !== cached.etag) {
                    writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                }
                return cached.value;
            }
            deleteConditionalHttpCacheEntry(cacheKey);
            throw new Error('Failed to load push tokens: 304');
        }

        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                invalidateConditionalHttpCacheForScope(scope);
            } else if (isCurrent() && response.status === 404) {
                writeConditionalHttpCache(scope, cacheKey, null);
            }
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                throw new HappyError('Failed to load push tokens', false);
            }
            throw new Error(`Failed to load push tokens: ${response.status}`);
        }

        const parsed = PushTokensResponseSchema.safeParse(await response.json());
        if (!parsed.success) {
            throw new Error('Failed to parse push tokens response');
        }

        if (isCurrent()) {
            const etag = response.headers?.get?.('etag')?.trim();
            writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed.data.tokens } : null);
        }

        return parsed.data.tokens;
    });

    return [...tokens];
}

export async function deletePushToken(
    credentials: AuthCredentials,
    token: string,
    opts: HomeTransportFields & Readonly<{ apiEndpoint?: string; request?: (path: string, init?: RequestInit) => Promise<Response> }> = {},
): Promise<void> {
    const API_ENDPOINT = (opts.apiEndpoint ?? '').trim().replace(/\/+$/, '');
    const encodedToken = encodeURIComponent(String(token ?? '').trim());
    if (!encodedToken) {
        throw new Error('Missing push token');
    }

    const path = `/v1/push-tokens/${encodedToken}`;
    const doFetch = opts.request ?? (API_ENDPOINT
        ? requestPushHome(API_ENDPOINT, credentials.token, opts)
        : (p: string, init: RequestInit) => serverFetch(p, init, { includeAuth: false }));

    const cacheScope = resolvePushTokensConditionalScope({
        credentials,
        endpointUrl: API_ENDPOINT,
        request: opts.request,
    });
    invalidateConditionalHttpCacheForScope(cacheScope);
    let response: Response;
    try {
        response = await doFetch(path, {
            method: 'DELETE',
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
            },
        });
    } finally {
        invalidateConditionalHttpCacheForScope(cacheScope);
    }

    if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
            throw new HappyError('Failed to delete push token', false);
        }
        throw new Error(`Failed to delete push token: ${response.status}`);
    }

    let json: unknown = null;
    try {
        json = await response.json();
    } catch {
        json = null;
    }

    if (PushTokenDeleteResponseSchema.safeParse(json).success) {
        return;
    }

    if (response.status === 204) {
        return;
    }

    // Some proxies return an empty body on 200; treat that as success.
    if (response.status === 200 && json == null) {
        return;
    }

    throw new Error('Failed to delete push token');
}
