import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import {
    hostedVoiceBalanceSchema,
    hostedVoiceDeadlineCauseSchema,
    hostedVoicePurposeSchema,
    type HappierVoicePersonaId,
    type HostedVoiceBalance,
    type HostedVoiceDeadlineCause,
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
    } finally {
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
        return { allowed: false, reason: 'upstream_error' };
    }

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
    options?: { signal?: AbortSignal; request?: ServerFetch },
): Promise<HostedVoiceBalance> {
    const response = await (options?.request ?? serverFetch)('/v1/voice/balance', {
        method: 'GET',
        ...(credentials ? { headers: { Authorization: `Bearer ${credentials.token}` } } : {}),
        signal: options?.signal,
    }, { includeAuth: credentials === undefined, retry: 'none' });
    if (!response.ok) throw new HostedVoiceBalanceRequestError(response.status);
    return hostedVoiceBalanceSchema.parse(await response.json());
}

export { fetchHostedVoiceBalance as fetchHappierVoiceBalance };

async function postHappierVoiceSessionLifecycle(
    credentials: AuthCredentials,
    path: '/v1/voice/session/complete' | '/v1/voice/session/release',
    params: { leaseId: string; providerConversationId?: string },
    errorPrefix: string,
    options?: { timeoutMs?: number; request?: ServerFetch },
): Promise<void> {
    const timeoutMs = options?.timeoutMs ?? 5000;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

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
    } finally {
        clearTimeout(timer);
    }
}

export async function completeHappierVoiceSession(
    credentials: AuthCredentials,
    params: { leaseId: string; providerConversationId: string },
    options?: { timeoutMs?: number; request?: ServerFetch },
): Promise<void> {
    return postHappierVoiceSessionLifecycle(
        credentials,
        '/v1/voice/session/complete',
        params,
        'Voice session complete failed',
        options,
    );
}

export async function releaseHappierVoiceSession(
    credentials: AuthCredentials,
    params: { leaseId: string },
    options?: { timeoutMs?: number; request?: ServerFetch },
): Promise<void> {
    return postHappierVoiceSessionLifecycle(
        credentials,
        '/v1/voice/session/release',
        params,
        'Voice session release failed',
        options,
    );
}
