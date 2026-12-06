import { describe, expect, it } from 'vitest';

import { readWidgetFrameCaptionNamed } from '@/components/widgets/widgetCatalog';

const usage = (id: string) => ({ kind: 'builtin' as const, id });

// At 390 the frame held a caption line for every Usage card, and the cards with nothing to say there (Cost facts,
// Period summary, Daily, Efficiency on the page) shrank 14 px when their bodies released it (USAGE-UI-HELD round 2).
describe('readWidgetFrameCaptionNamed', () => {
  it('holds the line for a card that always names what it shows', () => {
    expect(readWidgetFrameCaptionNamed(usage('usage_rhythm') as never, {}, true)).toBe(true);
    expect(readWidgetFrameCaptionNamed(usage('usage_recap') as never, {}, true)).toBe(true);
  });

  it('holds no line for a card that only names a scope the page already says', () => {
    for (const id of ['usage_cost_facts', 'usage_period_summary', 'usage_daily', 'usage_efficiency'])
      expect(readWidgetFrameCaptionNamed(usage(id) as never, {}, true)).toBe(false);
    // Off the page (Home, a board) or pinned to its own period, the card names its period itself.
    expect(readWidgetFrameCaptionNamed(usage('usage_daily') as never, {}, false)).toBe(true);
  });

  it('follows the Style a card draws', () => {
    expect(readWidgetFrameCaptionNamed(usage('usage_rhythm') as never, { style: { kind: 'value', value: 'ninetyPlanets' } }, true)).toBe(false);
    expect(readWidgetFrameCaptionNamed(usage('usage_outcomes') as never, { style: { kind: 'value', value: 'shipped' } }, true)).toBe(true);
  });

  it('holds nothing for a card that never names anything, or for a widget that is not a Usage card', () => {
    expect(readWidgetFrameCaptionNamed(usage('usage_sources') as never, {}, false)).toBe(false);
    expect(readWidgetFrameCaptionNamed(usage('machine_vitals') as never, {}, false)).toBe(false);
  });
});
