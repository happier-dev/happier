import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildOpenCodeThinkingModelOptionsFromVariants } from './thinking.js';

const ORIGINAL_MAP = globalThis.Map;

afterEach(() => {
  vi.stubGlobal('Map', ORIGINAL_MAP);
  vi.restoreAllMocks();
});

describe('W62 opencode thinking options perf cost contract', () => {
  it('allocates zero Maps per call when sorting thinking variants', () => {
    let mapConstructions = 0;
    class SpyMap<K, V> extends ORIGINAL_MAP<K, V> {
      constructor(entries?: readonly (readonly [K, V])[] | null) {
        mapConstructions += 1;
        super(entries);
      }
    }
    vi.stubGlobal('Map', SpyMap);

    const variants = {
      high: { reasoningEffort: 'high' },
      minimal: { reasoningEffort: 'minimal' },
      custom: { reasoningEffort: 'custom' },
      low: { reasoningEffort: 'low' },
      medium: { reasoningEffort: 'medium' },
      max: { reasoningEffort: 'max' },
    };

    for (let i = 0; i < 50; i += 1) {
      const result = buildOpenCodeThinkingModelOptionsFromVariants(variants, 'high');
      expect(result?.[0]?.currentValue).toBe('high');
      expect(result?.[0]?.options.map((o) => o.value)).toEqual([
        'minimal',
        'low',
        'medium',
        'high',
        'max',
        'custom',
      ]);
    }
    expect(mapConstructions).toBe(0);
  });
});
