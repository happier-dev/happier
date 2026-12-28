import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { HappierCollectionRowContent } from './CollectionRowContent.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';

const FILLS = Object.freeze({ selected: '#e0e0e0', hover: '#f0f0f0' });

function row(engaged: boolean, options?: { onReview: () => void; lined: boolean }) {
  return (
    <HappierCollectionRowContent
      density="compact"
      fills={FILLS}
      hovered={engaged}
      title={
        <span data-testid="title">A long Session title that truncates</span>
      }
      trailingProps={{ testID: 'trailing' }}
      lines={options?.lined ? [{ key: 'detail', start: <span>Detail</span> }] : undefined}
      trailing={options
        ? <button data-testid="review" onClick={options.onReview}>Review request</button>
        : <span data-testid="status">●</span>}
      engagedTrailing={
        engaged
          ? {
              actionCount: 2,
              keepRestingControl: options != null,
              node: (
                <>
                  <button data-testid="pin">pin</button>
                  <button data-testid="more">more</button>
                </>
              ),
            }
          : null
      }
      renderContainer={(content, style) => (
        <div data-testid="press" style={style as never}>
          {content}
        </div>
      )}
    />
  );
}

describe('HappierCollectionRowContent engaged trailing (owner 2026-11-11)', () => {
  it.each([false, true])('keeps the review control visible and usable beside the actions (lined: %s)', async (lined) => {
    const onReview = vi.fn();
    const view = mountThroughReactNativeWeb(row(false, { onReview, lined }));
    try {
      const q = (id: string) => view.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
      const review = q('review');
      await view.render(row(true, { onReview, lined }));
      expect(q('review')).toBe(review);
      expect(review.closest('[aria-hidden="true"]')).toBeNull();
      expect(getComputedStyle(review.parentElement!).opacity).not.toBe('0');
      expect(q('trailing').contains(q('pin'))).toBe(true);
      // The action band starts to the left of the resting box. The browser test checks the actual hit boxes.
      expect(getComputedStyle(q('more').parentElement!).right).toBe('100%');
      await act(async () => { review.click(); });
      expect(onReview).toHaveBeenCalledOnce();
    } finally {
      view.unmount();
    }
  });

  it('swaps the status for the row actions at the far end, keeping the status box so the title never reflows', async () => {
    const view = mountThroughReactNativeWeb(row(false));
    try {
      const q = (id: string) =>
        view.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      const resting = () => q('status')!.parentElement!;
      expect(q('pin')).toBeNull();
      const restingSlotWidth = q('trailing')!.style.cssText;
      expect(getComputedStyle(resting()).opacity).not.toBe('0');

      await view.render(row(true));
      // Engaged: the actions are there, inside the trailing slot, pinned to its far end.
      expect(q('trailing')!.contains(q('pin'))).toBe(true);
      // The status is still laid out (same slot, same box) but hidden and out of the accessibility tree.
      expect(q('status')).not.toBeNull();
      expect(getComputedStyle(resting()).opacity).toBe('0');
      expect(resting().getAttribute('aria-hidden')).toBe('true');
      expect(q('trailing')!.style.cssText).toBe(restingSlotWidth);

      await view.render(row(false));
      expect(q('pin')).toBeNull();
      expect(getComputedStyle(resting()).opacity).not.toBe('0');
    } finally {
      view.unmount();
    }
  });
});

// DESIGN-ACCEPT-1116-D: a Session row's status holds a control of its own (the request peek). Tab reaches it, the
// row engages because keyboard focus is inside it, and the status used to fade out and leave the accessibility tree
// around the control that holds focus: an invisible, hidden focus stop. While focus is in the status it stays.
describe('HappierCollectionRowContent resting trailing that holds focus', () => {
  function focusRow(engaged: boolean) {
    return (
      <HappierCollectionRowContent
        density="compact"
        fills={FILLS}
        hovered={engaged}
        title={<span data-testid="title">Fix settings modal remount</span>}
        trailingProps={{ testID: 'trailing' }}
        trailing={<button data-testid="peek" aria-label="Review request">!</button>}
        engagedTrailing={engaged ? { actionCount: 1, node: <button data-testid="more">more</button> } : null}
      />
    );
  }

  it('keeps the status shown and in the accessibility tree while its own control holds focus', async () => {
    const view = mountThroughReactNativeWeb(focusRow(false));
    try {
      const q = (id: string) => view.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      const peek = q('peek')!;
      const resting = () => q('peek')!.parentElement!;
      await act(async () => {
        peek.focus();
      });
      // The consumer engages the row because keyboard focus is inside it.
      await view.render(focusRow(true));
      expect(document.activeElement).toBe(peek);
      expect(getComputedStyle(resting()).opacity).not.toBe('0');
      expect(resting().getAttribute('aria-hidden')).toBeNull();

      await act(async () => {
        peek.blur();
      });
      await view.render(focusRow(true));
      expect(getComputedStyle(resting()).opacity).toBe('0');
      expect(q('more')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });
});

describe('HappierCollectionRowContent mark at larger text (UI System ruling 2026-12-22)', () => {
  it('grows the mark column with the title and leaves it as it was at 1x', () => {
    const columnAt = (textScale: number | undefined) => {
      const view = mountThroughReactNativeWeb(
        <HappierCollectionRowContent density="compact" fills={FILLS} textScale={textScale}
          identity={<span data-testid="mark" />} title={<span>Session title</span>} />,
      );
      try {
        const column = view.container.querySelector<HTMLElement>('[data-testid="mark"]')!.parentElement!;
        return { width: Number.parseFloat(getComputedStyle(column).width), height: Number.parseFloat(getComputedStyle(column).height) };
      } finally { view.unmount(); }
    };
    const resting = columnAt(undefined);
    expect(columnAt(1)).toEqual(resting);
    expect(columnAt(2)).toEqual({ width: resting.width * 2, height: resting.height * 2 });
  });
});
