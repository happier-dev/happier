import { describe, expect, it } from 'vitest';
import { fitUsageStatFigureSize, resolveUsageStatCardLayout, resolveUsageStatCardSigilArea, USAGE_STAT_CARD_SIZES, USAGE_STAT_CARD_TYPE, type UsageStatCardFit } from './usageStatCardStyles';

const calm: UsageStatCardFit = {
  hasLead: false, hasComparisons: false, hasHeadline: true, mixes: [], panel: false, wrapsLabels: false,
};

describe('link-preview card fit', () => {
  it('keeps the full headline while the selection is light', () => {
    expect(resolveUsageStatCardLayout('link-preview', 0, 0, calm).headline).toBe(USAGE_STAT_CARD_TYPE.headline['link-preview']);
  });

  it('names every Agent of a mix that wraps onto a second line, beside four facts', () => {
    const fit: UsageStatCardFit = { ...calm, mixes: [['Muse 26%', 'Claude 25%', 'OpenCode 25%', 'Codex 25%']] };
    expect(resolveUsageStatCardLayout('link-preview', 4, 1, fit).mixRows).toBeGreaterThanOrEqual(4);
  });

  it('sets a monospaced headline at a size that keeps its unit on the same line', () => {
    const mixes = [['Muse 26%', 'Claude 25%', 'OpenCode 25%', 'Codex 25%']];
    const { headline } = resolveUsageStatCardLayout('link-preview', 4, 1,
      { ...calm, wrapsLabels: true, mixes, monoHeadline: { value: '3.1M', words: 'at leasttokens' } });
    expect(0.6 * ('3.1M'.length * headline + 'at leasttokens'.length * USAGE_STAT_CARD_TYPE.unit) + 20).toBeLessThanOrEqual(308);
  });

  it('folds the names that would need more lines than the image has', () => {
    const long = Array.from({ length: 5 }, (_, index) => `a-model-with-a-rather-long-name-${index} 20%`);
    const fit: UsageStatCardFit = { ...calm, hasLead: true, hasComparisons: true, mixes: [long] };
    expect(resolveUsageStatCardLayout('link-preview', 4, 1, fit).mixRows).toBeLessThan(5);
  });

  it('steps the headline and legend down as the selection grows, further in the styles that squeeze their labels', () => {
    const everything: UsageStatCardFit = { ...calm, hasComparisons: true,
      mixes: [0, 1].map(group => Array.from({ length: 6 }, (_, index) => `Model ${group}-${index} 16%`)) };
    const plain = resolveUsageStatCardLayout('link-preview', 5, 2, everything);
    const squeezed = resolveUsageStatCardLayout('link-preview', 5, 2, { ...everything, panel: true, wrapsLabels: true });
    expect(plain.headline).toBeLessThan(USAGE_STAT_CARD_TYPE.headline['link-preview']);
    expect(squeezed.headline).toBeLessThan(plain.headline);
    expect(squeezed.mixRows).toBeLessThanOrEqual(plain.mixRows ?? 0);
  });
});

describe('stat cells stay on one line', () => {
  it('sets up to five link-preview facts in one row, never three and one', () => {
    expect(resolveUsageStatCardLayout('link-preview', 4, 0, calm).columns).toBe(4);
    expect(resolveUsageStatCardLayout('link-preview', 5, 0, calm).columns).toBe(5);
  });

  // GO 344 RI D3: the grid balances to the fact count (3 + 2, 3 + 3), never four and an orphan.
  it('balances a square card\'s facts across its rows', () => {
    expect(resolveUsageStatCardLayout('square', 4, 0, calm).columns).toBe(4);
    expect(resolveUsageStatCardLayout('square', 5, 0, calm).columns).toBe(3);
    expect(resolveUsageStatCardLayout('square', 6, 0, calm).columns).toBe(3);
    expect(resolveUsageStatCardLayout('square', 5, 0, { ...calm, hasLead: true }).columns).toBe(3);
    expect(resolveUsageStatCardLayout('square', 2, 0, { ...calm, hasLead: true }).columns).toBe(2);
  });

  // GO 344 RI D7: Sigil's rings keep their own region; the body gives back room instead of setting text over them.
  it('keeps Sigil\'s rings in a region of their own above the body', () => {
    for (const format of ['square', 'story'] as const) {
      const area = resolveUsageStatCardSigilArea(format);
      expect(area.cy + area.radius).toBeLessThan(area.reserve);
      expect(area.reserve).toBeLessThan(USAGE_STAT_CARD_SIZES[format].height / 2);
      const plain = resolveUsageStatCardLayout(format, 5, 1, calm);
      const reserved = resolveUsageStatCardLayout(format, 5, 1, { ...calm, artReserve: area.reserve });
      expect(reserved.headline).toBeLessThan(plain.headline);
    }
  });

  it('fits a figure to its cell instead of wrapping "112.1 / M"', () => {
    const fitted = fitUsageStatFigureSize('112.1M', 30, 60);
    expect(fitted).toBeLessThan(30);
    expect(fitted * 0.62 * '112.1M'.length).toBeLessThanOrEqual(60);
    // A figure that already fits keeps the grid's size.
    expect(fitUsageStatFigureSize('12', 30, 120)).toBe(30);
  });
});
