import { describe, expect, it } from 'vitest';

import { withUnrepresentedRaw } from './rawRetention';

function countOwnPropertyReads<T extends Record<string, unknown>>(
  target: T,
  watchedKeys: ReadonlySet<string>,
): Readonly<{ proxy: T; reads: () => number }> {
  let count = 0;
  const proxy = new Proxy(target, {
    get(obj, prop, receiver) {
      if (typeof prop === 'string' && watchedKeys.has(prop)) {
        count += 1;
      }
      return Reflect.get(obj, prop, receiver);
    },
  });
  return { proxy, reads: () => count };
}

describe('withUnrepresentedRaw hot-path cost contract', () => {
  it('does not read or clone unrelated canonical keys when raw is a small record', () => {
    let unrelatedNestedReads = 0;
    const canonicalBase: Record<string, unknown> = {
      path: 'src/index.ts',
      _happier: { v: 3, canonicalToolName: 'Read', rawToolName: 'Read' },
      file: { content: 'line\n'.repeat(1000) },
    };
    const unrelatedKeys = new Set<string>(['_happier', 'file']);
    for (let i = 0; i < 120; i += 1) {
      const key = `normalizedOnly_${i}`;
      const nestedObj: Record<string, unknown> = {};
      Object.defineProperty(nestedObj, 'nested', {
        enumerable: true,
        get() {
          unrelatedNestedReads += 1;
          return `payload-${i}`;
        },
      });
      canonicalBase[key] = nestedObj;
      unrelatedKeys.add(key);
    }

    const tracked = countOwnPropertyReads(canonicalBase, unrelatedKeys);
    const fullyRepresented = withUnrepresentedRaw(tracked.proxy, {
      path: 'src/index.ts',
    });
    expect(fullyRepresented).not.toHaveProperty('_raw');
    // Fully represented raw returns canonical directly with zero unrelated reads.
    expect(tracked.reads()).toBe(0);
    expect(unrelatedNestedReads).toBe(0);

    const withResidual = withUnrepresentedRaw(tracked.proxy, {
      path: 'src/index.ts',
      vendorExtra: 'keep-me',
    });
    expect(withResidual._raw).toEqual({ vendorExtra: 'keep-me' });
    // Unrelated nested objects are never cloned; top-level keys are read only once for shallow spread.
    expect(unrelatedNestedReads).toBe(0);
    expect(tracked.reads()).toBe(unrelatedKeys.size);
  });

  it('visits shared nested leaves once instead of re-scanning with isDeepStrictEqual at every depth', () => {
    let leafReads = 0;
    const makeNested = (depth: number, countReads: boolean): Record<string, unknown> => {
      if (depth === 0) {
        const leaf: Record<string, unknown> = {};
        for (let i = 0; i < 20; i += 1) {
          const val = `value-${i}`;
          if (countReads) {
            Object.defineProperty(leaf, `k${i}`, {
              enumerable: true,
              get() {
                leafReads += 1;
                return val;
              },
            });
          } else {
            leaf[`k${i}`] = val;
          }
        }
        return leaf;
      }
      return { child: makeNested(depth - 1, countReads) };
    };

    const raw = {
      nested: makeNested(5, false),
      uniqueTop: 'residual',
    };
    const canonical: Record<string, unknown> = {
      _happier: { v: 3 },
      nested: makeNested(5, true),
    };

    const result = withUnrepresentedRaw(canonical, raw);
    expect(result._raw).toEqual({ uniqueTop: 'residual' });
    // Each of the 20 nested leaves in canonical should be read exactly once (not 6x).
    expect(leafReads).toBe(20);
  });

  it('does not traverse unrelated canonical keys for primitive raw inputs', () => {
    let unrelatedNestedReads = 0;
    const canonicalBase: Record<string, unknown> = {
      stdout: 'hello world',
      _happier: { v: 3 },
    };
    const unrelatedKeys = new Set<string>(['_happier']);
    for (let i = 0; i < 100; i += 1) {
      const key = `extra_${i}`;
      const nestedObj: Record<string, unknown> = {};
      Object.defineProperty(nestedObj, 'payload', {
        enumerable: true,
        get() {
          unrelatedNestedReads += 1;
          return i;
        },
      });
      canonicalBase[key] = nestedObj;
      unrelatedKeys.add(key);
    }
    const tracked = countOwnPropertyReads(canonicalBase, unrelatedKeys);

    const matched = withUnrepresentedRaw(tracked.proxy, 'hello world');
    expect(matched).not.toHaveProperty('_raw');
    expect(tracked.reads()).toBe(0);
    expect(unrelatedNestedReads).toBe(0);

    const unmatched = withUnrepresentedRaw(tracked.proxy, 'different');
    expect(unmatched._raw).toBe('different');
    expect(unrelatedNestedReads).toBe(0);
    expect(tracked.reads()).toBe(unrelatedKeys.size);
  });

  it('preserves maxObjectKeys truncation boundary when canonical exceeds 200 keys', () => {
    const canonical: Record<string, unknown> = {};
    for (let i = 0; i < 210; i += 1) {
      canonical[`k${i}`] = i;
    }
    const result = withUnrepresentedRaw(canonical, { k0: 0, k205: 205 });
    // k0 is within first 200 keys so it is represented; k205 is beyond maxObjectKeys so it stays in _raw.
    expect(result._raw).toEqual({ k205: 205 });
  });
});
