import { expect, it } from 'vitest';

import { readProviderLimitFailure } from './providerLimitFailure';

const read = (status: number, error: unknown, headers: Record<string, string> = {}) =>
  readProviderLimitFailure({ status, headers, readBody: async () => JSON.stringify({ error }) });

it('reports the limit a refused request names, with the wait the vendor gives', async () => {
  await expect(read(402, { code: 402, metadata: { limit_source: 'openrouter_credits', reason: 'weight_exceeds_budget' } }))
    .resolves.toMatchObject({ evidence: { limitCategory: 'usage_limit', providerCode: 'openrouter_credits:weight_exceeds_budget' } });
  await expect(read(403, { code: 403, metadata: { scope: 'key_limit', limit_source: 'openrouter_key_limit', resets_at: '2026-01-02T00:00:00Z' } }))
    .resolves.toMatchObject({ evidence: { providerCode: 'openrouter_key_limit', resetAtMs: Date.UTC(2026, 0, 2) } });
  // OpenRouter's answer of 2026-12-24 to an account whose free requests of the day are used up.
  await expect(read(429, { code: 429, message: 'Rate limit exceeded: free-models-per-day.', metadata: {
    headers: { 'X-RateLimit-Limit': '50', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '1798156800000' },
    limit_source: 'openrouter_free_tier_daily' } }, { 'x-ratelimit-reset': '1798156800000' }))
    .resolves.toMatchObject({ evidence: { providerCode: 'openrouter_free_tier_daily', resetAtMs: Date.UTC(2026, 11, 25) } });
  await expect(read(429, {}, { 'retry-after': '8' }))
    .resolves.toMatchObject({ evidence: { limitCategory: 'rate_limit', retryAfterMs: 8_000 } });
});

it('leaves a refusal that names no limit of the Account alone', async () => {
  await expect(read(402, { code: 402, message: 'Payment required' })).resolves.toBeNull();
  await expect(read(403, { code: 'model_not_allowed' })).resolves.toBeNull();
  await expect(read(401, { code: 'invalid_api_key' })).resolves.toBeNull();
});
