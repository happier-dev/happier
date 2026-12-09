import { describe, expect, it } from 'vitest';
import { projectDigitalOceanOptions } from './options.js';

function countArrayElementReads<T>(items: T[], onRead: () => void): T[] {
  return new Proxy(items, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) onRead();
      return Reflect.get(target, prop, receiver);
    },
  });
}

describe('machine-digitalocean options projection cost contract (W31-I)', () => {
  it('indexes region/size membership in O(S*R) instead of O(S^2*R) while preserving exact constraints and order', () => {
    const regionCount = 20;
    const sizeCount = 160;
    const regionSlugs = Array.from({ length: regionCount }, (_, i) => `reg-${String(i).padStart(2, '0')}`);
    const sizeSlugs = Array.from({ length: sizeCount }, (_, i) => `s-${String(i).padStart(3, '0')}`);

    let elementReads = 0;
    const count = () => { elementReads += 1; };

    const regions = regionSlugs.map((slug, rIdx) => ({
      slug,
      name: `Region ${rIdx}`,
      available: true,
      // Exclude one deterministic size per region to verify exact intersection semantics.
      sizes: countArrayElementReads(
        sizeSlugs.filter((_, sIdx) => (sIdx + rIdx) % 19 !== 0),
        count,
      ),
    }));

    const sizes = sizeSlugs.map((slug, sIdx) => ({
      slug,
      vcpus: 2,
      memory: 4096,
      disk: 80,
      available: true,
      prices: [],
      monthlyCapStatus: 'known' as const,
      regions: countArrayElementReads(
        regionSlugs.filter((_, rIdx) => (sIdx + rIdx) % 7 !== 0),
        count,
      ),
    }));

    const images = [{
      id: 1001,
      name: 'Ubuntu 24.04',
      distribution: 'Ubuntu',
      type: 'base',
      status: 'available',
      regions: regionSlugs.slice(0, 5),
      description: 'Ubuntu base',
    }];

    const result = projectDigitalOceanOptions({
      kind: 'available',
      regions,
      sizes,
      images,
    } as any);

    // O(S*R) indexing reads each region.sizes and size.regions entry once (~6,400 reads)
    // instead of O(S^2*R) nested .includes() scans (~250,000+ reads).
    expect(elementReads).toBeLessThanOrEqual(10_000);

    // Exact semantic verification for size -> location constraints and region order.
    const sizeConstraints = (result as any).constraints.filter(
      (c: any) => c.when.dimension === 'size',
    );
    expect(sizeConstraints).toHaveLength(sizeCount);
    const first = sizeConstraints[0];
    expect(first.when.optionIds).toEqual(['s-000']);
    const expectedForZero = regionSlugs.filter((_, rIdx) => rIdx % 19 !== 0 && rIdx % 7 !== 0);
    expect(first.requires.optionIds).toEqual(expectedForZero);
  });
});
