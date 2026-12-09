import { describe, expect, it } from 'vitest';

import type { AnsiTextToken } from '../presentation/content/ansiTokens.js';
import type { FindTextRange } from '../presentation/find/findTypes.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import { AnsiText } from './AnsiText.js';
import { PluginUiProvider } from './PluginUiProvider.js';

function countArrayReads<T>(arr: readonly T[]): { proxy: readonly T[]; getReads: () => number } {
  let reads = 0;
  const proxy = new Proxy(arr as T[], {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        reads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, getReads: () => reads };
}

describe('AnsiText Find range sweep cost contract (W39-P1)', () => {
  it('sweeps T tokens and R Find ranges in O(T + R) instead of O(T * R) while preserving exact boundaries', () => {
    const T = 200;
    const tokens: AnsiTextToken[] = [];
    const rangesRaw: FindTextRange[] = [];
    let plainText = '';
    let offset = 0;
    for (let i = 0; i < T; i += 1) {
      const piece = `tok${String(i).padStart(3, '0')} `;
      tokens.push({
        text: piece,
        start: offset,
        end: offset + piece.length,
        style: i % 2 === 0 ? { foreground: '#ff0000' } : { bold: true },
      });
      rangesRaw.push({
        start: offset + 1,
        end: offset + 5,
        current: i === 100,
      });
      plainText += piece;
      offset += piece.length;
    }

    const trackedRanges = countArrayReads(rangesRaw);
    const context = createSurfaceContext();
    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <AnsiText testID="ansi" tokens={tokens} plainText={plainText} ranges={trackedRanges.proxy} />
      </PluginUiProvider>,
    );

    try {
      const root = mount.container.querySelector('[data-testid="ansi"]')!;
      expect(root.textContent).toBe(plainText);
      const current = root.querySelectorAll('[data-testid="find-match-current"]');
      expect(current).toHaveLength(1);
      expect(current[0]!.textContent).toBe('ok10');
    } finally {
      mount.unmount();
    }

    // On HEAD, ranges.filter() runs once per token -> 200 * 200 = 40,000 element reads.
    // With O(T + R) cursor sweep -> <= 1,000 reads (>=40x reduction).
    expect(trackedRanges.getReads()).toBeLessThanOrEqual(1_000);
  });

  it('preserves exact highlight precedence for overlapping, multi-token, and unsorted ranges', () => {
    const context = createSurfaceContext();
    const tokens: AnsiTextToken[] = [
      { text: 'alpha', start: 0, end: 5, style: { foreground: '#ff0000' } },
      { text: 'beta', start: 5, end: 9, style: { foreground: '#00ff00' } },
      { text: 'gamma', start: 9, end: 14, style: {} },
    ];
    const plainText = 'alphabetagamma';
    // Unsorted ranges: one spans across all 3 tokens (2..12), a current range overlaps inside (4..8).
    const ranges: FindTextRange[] = [
      { start: 4, end: 8, current: true },
      { start: 2, end: 12, current: false },
    ];

    const mount = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <AnsiText testID="ansi-overlap" tokens={tokens} plainText={plainText} ranges={ranges} />
      </PluginUiProvider>,
    );

    try {
      const root = mount.container.querySelector('[data-testid="ansi-overlap"]')!;
      expect(root.textContent).toBe(plainText);
      const currentNodes = Array.from(root.querySelectorAll('[data-testid="find-match-current"]'));
      // Spans token 0 [4..5)="a" and token 1 [5..8)="bet".
      expect(currentNodes.map((n) => n.textContent)).toEqual(['a', 'bet']);
    } finally {
      mount.unmount();
    }
  });
});
