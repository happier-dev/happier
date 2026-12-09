import { describe, expect, it } from 'vitest';
import type { DesignFrameV1 } from '../../artifacts/designWorkV1.js';
import type { DesignLayerV1 } from '../../artifacts/designMarkup.js';
import { designSelectionColors } from './designWorkProjection.js';

function buildDenseDesignFrame(elementCount: number): DesignFrameV1 {
  const nodes: Record<string, DesignLayerV1> = {};
  const childIds: string[] = [];
  for (let i = 0; i < elementCount; i += 1) {
    const id = `el-${i}`;
    childIds.push(id);
    nodes[id] = {
      kind: 'element',
      tag: 'div',
      namespace: 'html',
      attributes: {},
      styles:
        i % 3 === 0
          ? {
              color: 'var(--sc-foreground)',
              'background-color': 'var(--sc-card, #ffffff)',
              'border-color': '#1e2b25',
            }
          : i % 3 === 1
            ? {
                color: '#112233',
                background: 'rgba(10, 20, 30, 0.5)',
                'box-shadow': '0 2px 4px rgba(0, 0, 0, 0.1)',
              }
            : {
                display: 'flex',
                padding: '12px',
              },
      children: [],
    };
  }
  nodes['root'] = {
    kind: 'element',
    tag: 'section',
    namespace: 'html',
    attributes: {},
    styles: { 'background-color': 'var(--sc-background)' },
    children: childIds,
  };
  return {
    frameId: 'frame-1',
    frameRevision: 1,
    styles: {},
    stylesheet: '',
    layerTree: {
      roots: ['root'],
      nodes,
    },
  };
}

describe('W58-C designSelectionColors cost contract', () => {
  it('invokes stylesOf at most once per visited element (9x fewer cascade lookups) and preserves exact color counts', () => {
    const elementCount = 500;
    const frame = buildDenseDesignFrame(elementCount);
    const totalElements = elementCount + 1;

    let stylesOfCalls = 0;
    const stylesOf = (_id: string, layer: Extract<DesignLayerV1, { kind: 'element' }>) => {
      stylesOfCalls += 1;
      return layer.styles;
    };

    const result = designSelectionColors(frame, 'root', stylesOf);

    const samples: number[] = [];
    for (let run = 0; run < 5; run += 1) {
      const t0 = performance.now();
      for (let iter = 0; iter < 50; iter += 1) {
        designSelectionColors(frame, 'root');
      }
      samples.push(performance.now() - t0);
    }
    const sorted = [...samples].sort((a, b) => a - b);
    // eslint-disable-next-line no-console
    console.log(
      `[W58-C BENCH] designSelectionColors (${totalElements} elements): stylesOfCalls=${stylesOfCalls}, 50-iter median=${sorted[2]!.toFixed(2)}ms [${samples.map((s) => s.toFixed(2)).join(', ')}]`,
    );

    // Exact functional parity: tokens first, then raw colors by descending uses.
    const byValue = new Map(result.map((entry) => [entry.value, entry]));
    expect(byValue.get('--sc-background')).toEqual({ value: '--sc-background', token: '--sc-background', uses: 1 });
    expect(byValue.get('--sc-foreground')?.uses).toBe(167);
    expect(byValue.get('--sc-card')?.uses).toBe(167);
    expect(byValue.get('#1E2B25')?.uses).toBe(167);
    expect(byValue.get('#112233')?.uses).toBe(167);
    expect(byValue.get('RGBA(10, 20, 30, 0.5)')?.uses).toBe(167);
    expect(byValue.get('RGBA(0, 0, 0, 0.1)')?.uses).toBe(167);

    // Before: 9 * 501 = 4,509 calls (once per COLOR_PROPERTIES entry per element).
    // After: exactly 501 calls (once per element).
    expect(stylesOfCalls).toBe(totalElements);
  });
});
