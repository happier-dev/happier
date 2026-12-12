import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  planHappierCollectionTransitionOffsets,
  resolveHappierCollectionTableColumns,
} from './collectionTable.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W88 Plugin UI collectionTable hot-path cost contract', () => {
  it('W9 (collectionTable): resolves columns without O(C^2) Array.splice/includes and plans transition offsets cleanly', () => {
    const columns = [
      { key: 'title', minWidth: 160, priority: 100, flex: true },
      ...Array.from({ length: 80 }, (_, i) => ({
        key: `col-${i}`,
        minWidth: 70,
        maxWidth: 120,
        priority: (i * 13) % 50,
      })),
    ];

    const spliceSpy = vi.spyOn(Array.prototype, 'splice');
    const includesSpy = vi.spyOn(Array.prototype, 'includes');

    const narrowed = resolveHappierCollectionTableColumns({
      columns,
      availableWidth: 900,
      gap: 8,
    });
    const grown = resolveHappierCollectionTableColumns({
      columns: columns.slice(0, 20),
      availableWidth: 4000,
      gap: 8,
    });

    const spliceCalls = spliceSpy.mock.calls.length;
    const includesCalls = includesSpy.mock.calls.length;
    spliceSpy.mockRestore();
    includesSpy.mockRestore();

    expect(narrowed.length).toBeGreaterThan(1);
    expect(narrowed.length).toBeLessThan(columns.length);
    expect(grown.length).toBe(20);
    // Before: 70 Array.prototype.splice calls + growable.includes O(C^2) scans!
    // After: 0 splice and 0 includes!
    expect(spliceCalls).toBe(0);
    expect(includesCalls).toBe(0);

    // Also verify planHappierCollectionTransitionOffsets parity
    const cells = Array.from({ length: 200 }, (_, i) => ({
      key: `cell-${i}`,
      table: i % 20 === 0 ? 32 : 40,
      list: i % 20 === 0 ? 32 : 56,
      header: i % 20 === 0,
    }));
    const plan = planHappierCollectionTransitionOffsets({
      cells,
      anchorKey: 'cell-105',
      scroll: { geometry: 'table', offset: 3600 },
      viewportHeight: 600,
    });
    expect(plan.offsets.get('cell-105')).toBeDefined();
  });
});
