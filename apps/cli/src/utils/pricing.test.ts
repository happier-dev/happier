import { describe, expect, it } from 'vitest';

import { calculateCost } from './pricing';

const oneMillionEach = { input_tokens: 1_000_000, output_tokens: 1_000_000 } as Parameters<typeof calculateCost>[0];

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
});
