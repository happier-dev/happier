import { describe, expect, it, vi } from 'vitest';

import { mapWithConcurrency, readProjectionInspectionWidth } from './concurrency.ts';

describe('bundled Plugin projection concurrency', () => {
  it('ignores malformed and oversized inspection hints while accepting a bounded publication width', () => {
    for (const raw of [undefined, '', '-1', '1.5', 'Infinity', '105']) {
      expect(readProjectionInspectionWidth(raw)).toBe(2);
    }
    for (const width of [1, 2, 3, 4]) expect(readProjectionInspectionWidth(String(width))).toBe(width);
  });

  it('overlaps independent work without exceeding the configured bound', async () => {
    const releases: Array<() => void> = [];
    let active = 0;
    let maximumActive = 0;
    const started: number[] = [];

    const resultPromise = mapWithConcurrency([1, 2, 3], 2, async (value) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      started.push(value);
      await new Promise<void>((resolve) => releases.push(resolve));
      active -= 1;
      return value * 10;
    });

    await vi.waitFor(() => expect(started).toEqual([1, 2]));
    expect(maximumActive).toBe(2);
    releases.shift()?.();
    await vi.waitFor(() => expect(started).toEqual([1, 2, 3]));
    releases.splice(0).forEach((release) => release());

    await expect(resultPromise).resolves.toEqual([10, 20, 30]);
    expect(maximumActive).toBe(2);
  });
});
