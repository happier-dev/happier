import { describe, expect, it } from 'vitest';

import { readConnectedAccountQuotaHttp } from '../connected-accounts/index.public.js';

const observedAtMs = Date.parse('2026-12-09T12:00:00Z');

describe('readConnectedAccountQuotaHttp', () => {
    it.each([
        [401, 'auth_failure', null],
        [403, 'network', 'subscription_required'],
        [429, 'provider_backoff', null],
        [503, 'provider_backoff', null],
    ] as const)('maps HTTP %s to a typed quota refusal with retry evidence', async (status, code, providerCode) => {
        const read = readConnectedAccountQuotaHttp({
            request: async () => ({ status, headers: { 'retry-after': '60' }, finalUrl: 'https://quota.example.test',
                body: new TextEncoder().encode('{"secret":"never disclose"}') }),
            observedAtMs, serviceName: 'Fixture',
            readProviderCode: response => response.status === 403 ? 'subscription_required' : undefined,
        });
        const error: unknown = await read.catch((cause: unknown) => cause);
        expect(error).toMatchObject({ status, quotaFetchErrorCode: code, providerCode, retryAfterMs: 60_000 });
        expect(String(error)).not.toContain('never disclose');
    });

    it('passes through the cancellation reason on a failed vendor request', async () => {
        const controller = new AbortController();
        const reason = new Error('owning operation cancelled');
        await expect(readConnectedAccountQuotaHttp({
            request: async () => {
                controller.abort(reason);
                throw new Error('connection closed');
            },
            observedAtMs,
            serviceName: 'Fixture',
            signal: controller.signal,
        })).rejects.toBe(reason);
    });
});
