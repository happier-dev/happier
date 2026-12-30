import { describe, expect, it } from 'vitest';

import { calculateCost } from './pricing';

const oneMillionEach = { input_tokens: 1_000_000, output_tokens: 1_000_000 };

describe('calculateCost', () => {
    it('prices dash-versioned API model ids by their own version', () => {
        expect(calculateCost(oneMillionEach, 'claude-opus-4-5-20251101').total).toBe(5 + 25);
        expect(calculateCost(oneMillionEach, 'claude-haiku-4-5-20251001').total).toBe(1 + 5);
        expect(calculateCost(oneMillionEach, 'claude-3-5-haiku-latest').total).toBeCloseTo(0.8 + 4);
    });

    it('keeps Opus 4 pricing for Opus 4 and 4.1 ids', () => {
        expect(calculateCost(oneMillionEach, 'claude-opus-4-20250514').total).toBe(15 + 75);
        expect(calculateCost(oneMillionEach, 'claude-opus-4-1-20250805').total).toBe(15 + 75);
    });

    it.each([
        ['claude-opus-4-6', 5, 25, 0.5],
        ['claude-opus-4-7-20260416', 5, 25, 0.5],
        ['claude-opus-4-8', 5, 25, 0.5],
        ['claude-opus-5', 5, 25, 0.5],
        ['claude-opus-5-5', 4, 20, 0.2],
        ['claude-opus-5-6', 4, 20, 0.2],
        ['claude-opus-5-6[1m]', 4, 20, 0.2],
        ['claude-5.5-opus', 4, 20, 0.2],
    ])('prices %s at the published standard API rates', (model, input, output, cacheRead) => {
        expect(calculateCost({ ...oneMillionEach, cache_read_input_tokens: 1_000_000 }, model)).toEqual({
            input: input + cacheRead,
            output,
            total: input + cacheRead + output,
        });
    });

    it('prices one-hour cache writes separately and keeps the five-minute estimate for aggregate-only usage', () => {
        const usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 2_000_000 };
        const mixedCacheUsage = {
            ...usage,
            cache_creation: { ephemeral_1h_input_tokens: 1_000_000, ephemeral_5m_input_tokens: 1_000_000 },
        };
        expect(calculateCost(mixedCacheUsage, 'claude-opus-4-5').total).toBe(10 + 6.25);
        expect(calculateCost(usage, 'claude-opus-4-5').total).toBe(2 * 6.25);
    });
});
