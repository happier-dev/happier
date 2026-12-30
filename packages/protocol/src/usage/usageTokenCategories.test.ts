import { expect, it } from 'vitest';
import { readUsagePricingTokenCategories, resolveObservedUsageTokenCategories, resolveUsageTokenCategories } from './usageTokenCategories.js';

it('does not treat unmeasured categories as disjoint zeroes', () => {
  const tokens = { input: 100, output: 20, cacheRead: null, cacheWrite: 0, reasoning: 0, total: null };
  expect(resolveUsageTokenCategories(tokens, { inputIncludesCache: true })).toBeNull();
  expect(resolveUsageTokenCategories({ ...tokens, cacheRead: 0 }, { inputIncludesCache: true })).toEqual({ ...tokens, cacheRead: 0 });
});

it('projects inclusive counters once without changing vendor total', () => {
  const tokens = { input: 100, output: 20, cacheRead: 30, cacheWrite: 0, reasoning: 5, total: 120 };
  expect(resolveUsageTokenCategories(tokens, { inputIncludesCache: true, outputIncludesReasoning: true })).toEqual({ ...tokens, input: 70, output: 15 });
  expect(tokens.input).toBe(100);
});

it('preserves explicitly disjoint input and refuses unknown overlapping counters', () => {
  const tokens = { input: 70, output: 20, cacheRead: 30, cacheWrite: 0, reasoning: 0, total: 120 };
  expect(resolveUsageTokenCategories(tokens, { inputIncludesCache: false })).toEqual(tokens);
  expect(resolveUsageTokenCategories(tokens, null)).toBeNull();
  expect(resolveUsageTokenCategories({ ...tokens, cacheRead: 0 }, null)).toEqual({ ...tokens, cacheRead: 0 });
});

it('refuses impossible inclusive token categories rather than pricing invented extra tokens', () => {
  const tokens = { input: 100, output: 20, cacheRead: 150, cacheWrite: 0, reasoning: 5, total: 120 };
  expect(resolveUsageTokenCategories(tokens, { inputIncludesCache: true, outputIncludesReasoning: true })).toBeNull();
});

it('keeps an output that includes an unmeasured reasoning part whole, and only when the producer declares that', () => {
  const tokens = { input: 100, output: 20, cacheRead: 30, cacheWrite: 10, reasoning: null, total: 160 };
  const priced = (outputIncludesReasoning?: boolean) => readUsagePricingTokenCategories({ tokens,
    tokenCategories: resolveObservedUsageTokenCategories(tokens, { inputIncludesCache: false,
      ...(outputIncludesReasoning === undefined ? {} : { outputIncludesReasoning }) }) });
  expect(priced(true)).toEqual(tokens);
  expect(priced(false)).toBeNull();
  expect(priced()).toBeNull();
});

it('keeps measured inputs when nothing says whether the output includes its reasoning', () => {
  const tokens = { input: 12, output: 5, reasoning: 7, cacheRead: 0, cacheWrite: 0, total: 24 };
  expect(resolveObservedUsageTokenCategories(tokens, null)).toEqual({ ...tokens, output: null, reasoning: null });
  expect(resolveUsageTokenCategories(tokens, null)).toBeNull();
});
