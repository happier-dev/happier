import { describe, expect, it } from 'vitest';
import { summarizeUsageExecutionSources } from './usageSourceSummary.js';

describe('summarizeUsageExecutionSources', () => {
    it('retains zero contribution references for execution facts without detail', () => {
        const rows = Array.from({ length: 512 }, (_, index) => ({
            tokens: { total: 1 },
            sourceContext: { execution: index % 2 === 0 ? 'happier' as const : 'outside' as const },
        }));
        const rowIdentities = new Set<unknown>(rows);
        const push = Array.prototype.push;
        let retainedReferences = 0;
        Array.prototype.push = function (this: unknown[], ...values: unknown[]) {
            for (const value of values) if (rowIdentities.has(value)) retainedReferences++;
            return push.apply(this, values);
        };
        const facts = (() => {
            try { return summarizeUsageExecutionSources(rows, { includeContributions: false }); }
            finally { Array.prototype.push = push; }
        })();
        expect(retainedReferences, 'contribution references retained by the facts-only summary').toBe(0);
        expect(facts).toEqual({ coverage: 'complete', totalTokens: 512, tokenCategories: { input: null, cacheRead: null, cacheWrite: null }, groups: [
            { execution: 'happier', tokens: 256, share: 0.5 },
            { execution: 'outside', tokens: 256, share: 0.5 },
        ] });
        expect(summarizeUsageExecutionSources(rows).groups[0]!.contributions).toEqual(rows.filter((_, index) => index % 2 === 0));
    });
    it('adds reported totals and parts-only floors while retaining their provenance', () => {
        const result = summarizeUsageExecutionSources([
            { tokens: { total: 1000, input: 20 }, sourceContext: { execution: 'happier' as const } },
            { tokens: { total: null, input: 100, output: 50 }, sourceContext: { execution: 'outside' as const } },
            { tokens: { total: null }, sourceContext: { execution: 'outside' as const } },
            { tokens: { total: 0, input: 500 }, sourceContext: { execution: 'unknown' as const } },
        ]);
        expect(result).toMatchObject({ totalTokens: 1150, tokensFromParts: true, groups: [
            { execution: 'happier', tokens: 1000, share: 1000 / 1150 },
            { execution: 'outside', tokens: 150, share: 150 / 1150, tokensFromParts: true },
            { execution: 'unknown', tokens: 0, share: 0 },
        ] });
        expect(result.groups[0]).not.toHaveProperty('tokensFromParts');
    });
    it('retains unknown totals and known-only subtotals without attributing an invented zero', () => {
        const unknown = { tokens: { total: null }, sourceContext: { execution: 'outside' as const } };
        expect(summarizeUsageExecutionSources([unknown])).toMatchObject({ totalTokens: null, groups: [{ tokens: null, share: null }] });
        expect(summarizeUsageExecutionSources([unknown, { ...unknown, tokens: { total: 7 } }])).toMatchObject({ totalTokens: 7,
            coverage: 'complete', groups: [{ tokens: 7, share: 1 }] });
    });
    it('weights shares by tokens and retains unknown execution independently of native capture', () => {
        const result = summarizeUsageExecutionSources([
            { tokens: { total: 20 }, sourceContext: { path: 'native' as const, execution: 'happier' as const } },
            { tokens: { total: 30 }, sourceContext: { path: 'runtime' as const, execution: 'outside' as const } },
            { tokens: { total: 50 } },
        ]);
        expect(result).toMatchObject({ coverage: 'partial', totalTokens: 100, groups: [
            { execution: 'happier', tokens: 20, share: 0.2 },
            { execution: 'outside', tokens: 30, share: 0.3 },
            { execution: 'unknown', tokens: 50, share: 0.5 },
        ] });
        expect(summarizeUsageExecutionSources(undefined)).toEqual({ coverage: 'unknown', totalTokens: null, groups: [] });
        expect(summarizeUsageExecutionSources([])).toEqual({ coverage: 'complete', totalTokens: 0, groups: [] });
        expect(summarizeUsageExecutionSources([{ tokens: { total: 50 } }])).toMatchObject({ coverage: 'unknown',
            totalTokens: 50, groups: [{ execution: 'unknown', tokens: 50, share: 1 }] });
        expect(summarizeUsageExecutionSources([{ tokens: { total: 0 },
            sourceContext: { path: 'runtime', execution: 'happier' } }])).toMatchObject({
            totalTokens: 0, groups: [{ execution: 'happier', tokens: 0, share: null }],
        });
    });
});
