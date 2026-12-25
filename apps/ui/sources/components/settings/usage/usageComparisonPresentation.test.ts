import { expect, it } from 'vitest';
import { usageComparison } from './usageComparisonPresentation';

const change = (current: number | null, previous: number | null) => usageComparison(current, previous, { current: 'exact', previous: 'exact' });

it('keeps valid small bases, shows scale as a multiple, and omits unknown or empty bases', () => {
  expect(change(0.0092, 0.01)).toMatchObject({ value: '▼ 8%' });
  expect(change(2, 1)).toMatchObject({ value: '▲ 2×' });
  expect(change(22_804, 100)).toMatchObject({ value: '▲ 228×' });
  expect(change(0, 1)).toMatchObject({ value: '▼ 100%' });
  for (const [current, previous] of [[1, 0], [1, null], [null, 1], [Infinity, 1], [1, NaN]] as const)
    expect(change(current, previous)).toBeNull();
});

it('claims only the changes that a total which is not exact leaves true', () => {
  const floor = { current: 'at_least', previous: 'exact' } as const;
  expect(usageComparison(3, 1, floor)).toMatchObject({ value: '▲ 3×' });
  expect(usageComparison(1, 2, floor)).toBeNull();
  // A rate can move either way.
  expect(usageComparison(3, 1, floor, true)).toBeNull();
  for (const bound of ['partial', 'unknown'] as const) expect(usageComparison(3, 1, { current: bound, previous: 'exact' })).toBeNull();
  for (const bound of ['at_least', 'partial', 'unknown'] as const) expect(usageComparison(3, 1, { current: 'exact', previous: bound })).toBeNull();
});
