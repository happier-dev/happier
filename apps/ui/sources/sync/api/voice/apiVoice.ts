import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { HappyError } from '@/utils/errors/errors';
import {
    hostedVoiceBalanceSchema,
    hostedVoiceDeadlineCauseSchema,
    hostedVoicePurposeSchema,
    hostedVoiceSessionCompletionSchema,
    type HappierVoicePersonaId,
    type HostedVoiceBalance,
    type HostedVoiceDeadlineCause,
    type HostedVoiceFundingSplit,
    type HostedVoicePurpose,
} from '@happier-dev/protocol/voice/hostedVoice';

export type VoiceTokenResponse =
    | {
        allowed: true;
        token: string;
        leaseId: string;
        bindingNonce: string;
        expiresAtMs: number;
        endpointUrl?: string;
        reservedSeconds?: number;
        deadlineCause?: HostedVoiceDeadlineCause;
        purpose?: HostedVoicePurpose;
    }
    | {
        allowed: false;
        reason: string;
    };

function isVoiceTokenResponse(value: unknown): value is VoiceTokenResponse {
    if (!value || typeof value !== 'object') return false;
    const response = value as Record<string, unknown>;
    const { allowed, endpointUrl, reservedSeconds } = response;
    if (allowed === true) {
        return (
            typeof response.token === 'string' &&
            typeof response.leaseId === 'string' &&
            typeof response.bindingNonce === 'string' &&
            typeof response.expiresAtMs === 'number' &&
            (response.deadlineCause === undefined || hostedVoiceDeadlineCauseSchema.safeParse(response.deadlineCause).success) &&
            (response.purpose === undefined || hostedVoicePurposeSchema.safeParse(response.purpose).success) &&
            (endpointUrl === undefined || typeof endpointUrl === 'string') &&
            (reservedSeconds === undefined ||
                (typeof reservedSeconds === 'number' && Number.isSafeInteger(reservedSeconds) && reservedSeconds > 0))
        );
    }
    if (allowed === false) {
        return typeof response.reason === 'string';
    }
    return false;
}

const VOICE_BALANCE_CACHE_NAMESPACE = 'voice-balance-v1';
const VOICE_BALANCE_PATH = '/v1/voice/balance';

function resolveVoiceBalanceConditionalScope(params: Readonly<{
    credentials?: AuthCredentials;
    accountId?: string;
    serverId?: string | null;
    request?: object;
}>): ResolvedHttpConditionalScope | null {
    const token = params.credentials?.token;
    const accountId = params.accountId;
    if (!token && !accountId) return null;
    return resolveHttpConditionalScope({
        namespace: VOICE_BALANCE_CACHE_NAMESPACE,
        token,
        credentials: params.credentials,
        accountId,
        serverId: params.serverId,
        request: params.request,
    });
}

function homeUnreachable(): HappyError {
    return new HappyError(SERVER_UNREACHABLE_ERROR_CODE, true, { kind: 'network', code: SERVER_UNREACHABLE_ERROR_CODE });
}

export async function fetchHappierVoiceToken(
    credentials: AuthCredentials,
    opts?: { sessionId?: string | null; purpose?: HostedVoicePurpose; personaId?: HappierVoicePersonaId;
        signal?: AbortSignal; timeoutMs?: number; request?: ServerFetch },
): Promise<VoiceTokenResponse> {
    const timeoutMs = opts?.timeoutMs ?? 10_000;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    const upstreamSignal = opts?.signal;
    const onAbort = () => controller.abort();
    if (upstreamSignal) {
        if (upstreamSignal.aborted) {
            controller.abort();
        } else {
            upstreamSignal.addEventListener('abort', onAbort, { once: true });
        }
    }

    const balanceScope = resolveVoiceBalanceConditionalScope({ credentials, request: opts?.request });
    if (balanceScope) invalidateConditionalHttpCacheForScope(balanceScope);
    let response: Response;
    try {
        const sessionId = typeof opts?.sessionId === 'string' ? opts.sessionId.trim() : '';
        const body = {
            ...(sessionId ? { sessionId } : {}),
            ...(opts?.purpose ? { purpose: opts.purpose } : {}),
            ...(opts?.personaId ? { personaId: opts.personaId } : {}),
        };

        response = await (opts?.request ?? serverFetch)('/v1/voice/token', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: controller.signal,
        }, { includeAuth: false, retry: 'none' });
    } catch (error) {
        // Our own wait ran out: the Home never answered. A caller's cancel stays a cancel.
        if (controller.signal.aborted && !upstreamSignal?.aborted) throw homeUnreachable();
        throw error;
    } finally {
        if (balanceScope) invalidateConditionalHttpCacheForScope(balanceScope);
        clearTimeout(timeout);
        if (upstreamSignal) {
            upstreamSignal.removeEventListener('abort', onAbort);
        }
    }

    if (response.ok) {
        const parsed = await response.json().catch(() => null);
        if (isVoiceTokenResponse(parsed)) return parsed;
        throw new Error('Voice token request returned an invalid response');
    }

    // Expected denial modes (fail closed).
    if (response.status === 403 || response.status === 429 || response.status === 503) {
        const parsed = await response.json().catch(() => null);
        if (isVoiceTokenResponse(parsed)) return parsed;
        // The Home's request limit answers without a Voice reason.
        return { allowed: false, reason: response.status === 429 ? 'rate_limited' : 'upstream_error' };
    }

    // Only a proxy in front of the Home answers these.
    if (response.status === 502 || response.status === 504) throw homeUnreachable();

    throw new Error(`Voice token request failed: ${response.status}`);
}

export class HostedVoiceBalanceRequestError extends Error {
    constructor(readonly status: number) {
        super(`Voice balance request failed: ${status}`);
        this.name = 'HostedVoiceBalanceRequestError';
    }
}

export async function fetchHostedVoiceBalance(
    credentials?: AuthCredentials,
    options?: { signal?: AbortSignal; request?: ServerFetch; accountId?: string; serverId?: string | null },
): Promise<HostedVoiceBalance> {
    const request = options?.request ?? serverFetch;
    const scope = resolveVoiceBalanceConditionalScope({
        credentials,
        accountId: options?.accountId,
        serverId: options?.serverId,
        request: options?.request,
    });
    if (!scope) {
        const response = await request(VOICE_BALANCE_PATH, {
            method: 'GET',
            ...(credentials ? { headers: { Authorization: `Bearer ${credentials.token}` } } : {}),
            signal: options?.signal,
        }, { includeAuth: credentials === undefined, retry: 'none' });
        if (!response.ok) throw new HostedVoiceBalanceRequestError(response.status);
        return hostedVoiceBalanceSchema.parse(await response.json());
    }
    const cacheKey = buildHttpConditionalCacheKey(scope, VOICE_BALANCE_PATH);
    return await runCoalescedConditionalHttpRequest(cacheKey, async (sharedSignal, isCurrent) => {
        const cached = readConditionalHttpCache<HostedVoiceBalance>(cacheKey);
        const headers: Record<string, string> = {
            ...(credentials ? { Authorization: `Bearer ${credentials.token}` } : {}),
            ...(cached ? { 'If-None-Match': cached.etag } : {}),
        };
        const response = await request(VOICE_BALANCE_PATH, {
            method: 'GET',
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
            signal: sharedSignal,
        }, { includeAuth: credentials === undefined, retry: 'none' });
        if (response.status === 304) {
            if (cached) {
                const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                if (isCurrent() && nextEtag !== cached.etag) {
                    writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                }
                return cached.value;
            }
            deleteConditionalHttpCacheEntry(cacheKey);
            throw new HostedVoiceBalanceRequestError(304);
        }
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                invalidateConditionalHttpCacheForScope(scope);
            } else if (isCurrent() && response.status === 404) {
                writeConditionalHttpCache(scope, cacheKey, null);
            }
            throw new HostedVoiceBalanceRequestError(response.status);
        }
        const parsed = hostedVoiceBalanceSchema.parse(await response.json());
        if (isCurrent()) {
            const etag = response.headers?.get?.('etag')?.trim();
            writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed } : null);
        }
        return parsed;
    }, options?.signal);
}

export { fetchHostedVoiceBalance as fetchHappierVoiceBalance };

async function postHappierVoiceSessionLifecycle(
    credentials: AuthCredentials,
    path: '/v1/voice/session/complete' | '/v1/voice/session/release',
    params: { leaseId: string; providerConversationId?: string } | { endRunning: true },
    errorPrefix: string,
    options?: { timeoutMs?: number; request?: ServerFetch },
): Promise<HostedVoiceFundingSplit | undefined> {
    const timeoutMs = options?.timeoutMs ?? 5000;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const balanceScope = resolveVoiceBalanceConditionalScope({ credentials, request: options?.request });
    if (balanceScope) invalidateConditionalHttpCacheForScope(balanceScope);
    try {
        const response = await (options?.request ?? serverFetch)(path, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(params),
            signal: controller.signal,
        }, { includeAuth: false, retry: 'none' });

        if (!response.ok) {
            // Avoid including raw response bodies in error messages: these errors are often shipped to
            // telemetry/log sinks, and response bodies can contain PII or internal details.
            throw new Error(`${errorPrefix} (${response.status})`);
        }
        if (path === '/v1/voice/session/complete') {
            // Older Homes can acknowledge completion without providing settlement details.
            const parsed = hostedVoiceSessionCompletionSchema.safeParse(await response.json().catch(() => undefined));
            if (parsed.success) return parsed.data.fundingSplit;
        }
    } finally {
        if (balanceScope) invalidateConditionalHttpCacheForScope(balanceScope);
        clearTimeout(timer);
    }
}

export async function completeHappierVoiceSession(
    credentials: AuthCredentials,
    params: { leaseId: string; providerConversationId: string },
    options?: { timeoutMs?: number; request?: ServerFetch },
): Promise<HostedVoiceFundingSplit | undefined> {
    return postHappierVoiceSessionLifecycle(
        credentials,
        '/v1/voice/session/complete',
        params,
        'Voice session complete failed',
        options,
    );
}

/** Lets go of one lease, or ends every call this Account still has running, wherever it runs. */
export async function releaseHappierVoiceSession(
    credentials: AuthCredentials,
    params: { leaseId: string } | { endRunning: true },
    options?: { timeoutMs?: number; request?: ServerFetch },
): Promise<void> {
    await postHappierVoiceSessionLifecycle(
        credentials,
        '/v1/voice/session/release',
        params,
        'Voice session release failed',
        options,
    );
}
