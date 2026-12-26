import type { ManagedServiceResponse } from '@happier-dev/plugin-sdk/managed-services';

import { readProviderBrokerGenerationRouteV1 } from './requestPolicyV1';

/** The native HTTP refusal for a pool with no remaining usage. */
export function connectedAccountPoolUsageLimitResponse(protocol: string, resetAtMs: number | null): ManagedServiceResponse {
    const reset = resetAtMs === null ? null : new Date(resetAtMs);
    // Claude can retain only the error text. Its native usage-limit parser recognizes the pipe timestamp.
    const limit = readProviderBrokerGenerationRouteV1(protocol)?.kind === 'anthropic_messages' && resetAtMs !== null
        ? `Connected account pool usage limit reached | ${resetAtMs}.`
        : 'Connected account pool usage limit reached.';
    const body = JSON.stringify({ type: 'error', error: {
        type: 'rate_limit_error', code: 'usage_limit', limit_category: 'usage_limit', reset_at_ms: resetAtMs,
        message: reset ? `${limit} Try again after ${reset.toISOString()}.` : limit,
    } });
    return {
        ok: false, status: 429, statusText: 'Too Many Requests',
        headers: { 'content-type': 'application/json', 'x-should-retry': 'false',
            ...(reset ? { 'retry-after': reset.toUTCString() } : {}) },
        body: new Response(body).body,
    };
}
