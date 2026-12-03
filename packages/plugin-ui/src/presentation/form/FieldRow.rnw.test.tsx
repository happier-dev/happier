import { describe, expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import {
  HAPPIER_FIELD_ROW_METRICS,
  HappierField,
  HappierFieldRow,
} from './Fields.js';

const theme = createSurfaceContext().theme;

/** The two cells of a field row, in order. */
function cells(container: HTMLElement): HTMLElement[] {
  const row = container.querySelector<HTMLElement>('[data-testid="pair"]')!;
  return Array.from(row.children) as HTMLElement[];
}

/** The narrowest row both cells still share: their bases plus the gap between them. */
function sharedLineWidthPx(container: HTMLElement): number {
  const row = container.querySelector<HTMLElement>('[data-testid="pair"]')!;
  const [start, end] = cells(container).map((cell) =>
    Number.parseFloat(getComputedStyle(cell).flexBasis),
  );
  return start! + end! + Number.parseFloat(getComputedStyle(row).columnGap);
}

describe('field row', () => {
  it('pairs two fields on one line from the row breakpoint up and stacks them, each full width, below it', () => {
    const view = mountThroughReactNativeWeb(
      <HappierFieldRow testID="pair">
        <HappierField label="Start command" theme={theme} testID="start" />
        <HappierField label="Port" theme={theme} testID="port" />
      </HappierFieldRow>,
    );
    onTestFinished(() => view.unmount());
    const row = view.container.querySelector<HTMLElement>(
      '[data-testid="pair"]',
    )!;
    expect(getComputedStyle(row).flexWrap).toBe('wrap');
    expect(getComputedStyle(row).flexDirection).toBe('row');
    // Both fields share one line exactly while the row is at least the breakpoint wide; narrower, the second wraps.
    expect(sharedLineWidthPx(view.container)).toBe(
      HAPPIER_FIELD_ROW_METRICS.stackBelowWidthPx,
    );
    expect(Number.parseFloat(getComputedStyle(row).columnGap)).toBe(
      HAPPIER_FIELD_ROW_METRICS.columnGapPx,
    );
    // A field alone on its line takes the whole line.
    for (const cell of cells(view.container))
      expect(Number(getComputedStyle(cell).flexGrow)).toBeGreaterThan(0);
    expect(
      view.container.querySelector('[data-testid="start"]'),
    ).not.toBeNull();
    expect(view.container.querySelector('[data-testid="port"]')).not.toBeNull();
  });

  it('holds a compact first field (a kind select) to its own width beside a wide one, and still stacks below the breakpoint', () => {
    const view = mountThroughReactNativeWeb(
      <HappierFieldRow testID="pair" proportion="compactStart">
        <HappierField label="Kind" theme={theme} />
        <HappierField label="Address" theme={theme} />
      </HappierFieldRow>,
    );
    onTestFinished(() => view.unmount());
    const [start, end] = cells(view.container);
    expect(Number.parseFloat(getComputedStyle(start!).flexBasis)).toBe(
      HAPPIER_FIELD_ROW_METRICS.compactStartWidthPx,
    );
    expect(sharedLineWidthPx(view.container)).toBe(
      HAPPIER_FIELD_ROW_METRICS.stackBelowWidthPx,
    );
    // Sharing a line, the wide field takes the free room; alone on a line, the compact one still fills it.
    expect(Number(getComputedStyle(end!).flexGrow)).toBeGreaterThan(
      Number(getComputedStyle(start!).flexGrow) * 1000,
    );
    expect(Number(getComputedStyle(start!).flexGrow)).toBeGreaterThan(0);
  });
});
