import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import {
    parseRetryAfterHeader,
    QuotaFetchError,
    type ConnectedAccountRuntime,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { z } from 'zod';

const timestamp = z.number().int().nonnegative();
const allowance = z.number().nonnegative().nullable();
const HttpQuotaResponseV1 = z.strictObject({
    v: z.literal(1),
    observedAtMs: timestamp,
    windows: z.array(z.strictObject({
        id: z.string().trim().min(1),
        label: z.string().trim().min(1),
        unit: z.enum(['count', 'tokens', 'credits', 'usd', 'requests', 'unknown']),
        used: allowance,
        limit: allowance,
        remaining: allowance.optional(),
        remainingPct: z.number().min(0).max(100).nullable().optional(),
        resetsAtMs: timestamp.nullable(),
        windowDurationMs: z.number().int().positive().optional(),
    })).refine(windows => new Set(windows.map(window => window.id)).size === windows.length),
});

export function readHttpQuotaEndpoint(value: unknown): URL | null {
    if (typeof value !== 'string' || !URL.canParse(value)) return null;
    const url = new URL(value);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
    return url;
}

function parseResponse(body: Uint8Array): z.infer<typeof HttpQuotaResponseV1> {
    try {
        const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
        const parsed = HttpQuotaResponseV1.safeParse(decoded);
        if (parsed.success) return parsed.data;
    } catch { /* Parser exceptions may contain the raw response. */ }
    throw new QuotaFetchError('The HTTP quota response is invalid.', {
        quotaFetchErrorCode: 'malformed', providerCode: 'http_quota_invalid_response',
    });
}

export const readHttpQuota: NonNullable<ConnectedAccountRuntime['quota']> = async (context, options) => {
    const signal = options?.signal ?? context.signal;
    signal.throwIfAborted();
    const url = readHttpQuotaEndpoint(context.configuration.values.endpoint);
    if (!url) throw new QuotaFetchError('The HTTP quota endpoint is missing or invalid.', {
        quotaFetchErrorCode: 'malformed', providerCode: 'http_quota_endpoint_invalid',
    });
    const token = await context.configuration.getSecret('bearerToken', { signal });
    let response: Awaited<ReturnType<typeof context.services.http.request>>;
    try {
        response = await context.services.http.request({
            url: url.href,
            method: 'GET',
            headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            redirect: 'error',
        }, { signal });
    } catch (error) {
        signal.throwIfAborted();
        const code = isPluginError(error) ? error.code : null;
        if (code === 'plugin_fetch_redirect_refused') {
            throw new QuotaFetchError('The HTTP quota endpoint returned a redirect.', {
                quotaFetchErrorCode: 'network', providerCode: 'http_quota_redirect_refused',
            });
        }
        if (code === 'plugin_fetch_response_too_large') {
            throw new QuotaFetchError('The HTTP quota response exceeds the HTTP service size limit.', {
                quotaFetchErrorCode: 'malformed', providerCode: 'http_quota_response_too_large',
            });
        }
        throw new QuotaFetchError('The HTTP quota endpoint could not be reached.', {
            quotaFetchErrorCode: 'network', providerCode: 'http_quota_transport_failed',
        });
    }
    signal.throwIfAborted();
    const status = response.status;
    if (status < 200 || status >= 300) {
        const transient = status === 429 || (status >= 500 && status < 600);
        const retryAfter = transient ? Object.entries(response.headers)
            .find(([name]) => name.toLowerCase() === 'retry-after')?.[1] : undefined;
        throw new QuotaFetchError('The HTTP quota endpoint did not return quota.', {
            status,
            quotaFetchErrorCode: status === 401 ? 'auth_failure' : transient ? 'provider_backoff' : 'network',
            providerCode: status === 401 ? 'http_quota_unauthorized'
                : transient ? 'http_quota_temporarily_unavailable' : 'http_quota_http_failure',
            ...parseRetryAfterHeader(retryAfter, { nowMs: context.invokedAtMs }),
        });
    }
    const { observedAtMs, windows } = parseResponse(response.body);
    return { observedAtMs, limits: windows };
};
