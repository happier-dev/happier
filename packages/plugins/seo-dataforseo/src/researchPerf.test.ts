import { describe, expect, it } from 'vitest';
import { measureMentions } from './research.js';
import type { Client } from './reads.js';

describe('DataForSEO performance cost contracts', () => {
    it('measureMentions runs AI visibility queries with bounded concurrency while preserving order and totals', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const queries = Array.from({ length: 12 }, (_, i) => `query-${i}`);
        const client: Client = async (_path, input) => {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            try {
                await new Promise<void>(resolve => setImmediate(resolve));
                const target = input.target as Array<{ keyword?: string }>;
                const keyword = target[1]?.keyword ?? '';
                const idx = Number(keyword.replace('query-', ''));
                return [{ total_count: idx % 3 === 0 ? 0 : idx }];
            } finally {
                inFlight -= 1;
            }
        };

        const result = await measureMentions(
            { domain: 'example.com', queries, platform: 'google', locationCode: 2840, languageCode: 'en' },
            client,
            new AbortController().signal,
        );

        expect(result.runs.map(run => run.query)).toEqual(queries);
        expect(result.successfulRuns).toBe(12);
        expect(result.range).toEqual({ min: 0, max: 11 });
        expect(maxInFlight).toBeGreaterThanOrEqual(4);
        expect(maxInFlight).toBeLessThanOrEqual(8);
    });
});
