import { describe, expect, it } from 'vitest';

import { readWidgetFrameCaptionNamed, readWidgetFrameScopeSaidByPage } from '@/components/widgets/widgetCatalog';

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
    // Human loop's Tide names its encoding; at 390 its held card was 14 px short of the settled one (USAGE-UI-HELD-R4).
    expect(readWidgetFrameCaptionNamed(usage('usage_human_loop') as never, { style: { kind: 'value', value: 'tide' } }, true)).toBe(true);
    expect(readWidgetFrameCaptionNamed(usage('usage_human_loop') as never, {}, true)).toBe(false);
  });

  it('holds nothing for a card that never names anything, or for a widget that is not a Usage card', () => {
    expect(readWidgetFrameCaptionNamed(usage('usage_sources') as never, {}, false)).toBe(false);
    expect(readWidgetFrameCaptionNamed(usage('machine_vitals') as never, {}, false)).toBe(false);
  });
});

// The frame held the phone caption line by one rule (the card follows any page slot) and the card dropped its period by
// another (its period equals the chip's): a card pinned to the chip's own value, or one following the page's agents but
// pinned to another period, moved 14 px when its body disagreed (USAGE-UI-HELD-R3 residual). One decision serves both.
describe('readWidgetFrameScopeSaidByPage', () => {
  const page = { layoutId: 'overview', periodKey: JSON.stringify({ relative: '30days' }), session: null, metric: 'tokens' as const,
    basisSaid: false, costBasisKind: null };
  const slots = { period: {}, agents: {}, session: {} };
  const follows = { 'query.period': { kind: 'context' as const, slot: 'period' }, 'query.agents': { kind: 'context' as const, slot: 'agents' } };
  const daily = usage('usage_daily') as never;

  it('is said when the card follows the chip\'s period, and the frame then holds no line for a scope card', () => {
    expect(readWidgetFrameScopeSaidByPage(daily, follows, slots, page)).toBe(true);
    expect(readWidgetFrameCaptionNamed(daily, follows, readWidgetFrameScopeSaidByPage(daily, follows, slots, page))).toBe(false);
  });

  it('is not said for a card pinned to its own period, even one equal to the chip, nor one that only follows other slots', () => {
    const pinned = { 'query.period': { kind: 'value' as const, value: { relative: '30days' } }, 'query.agents': follows['query.agents'] };
    expect(readWidgetFrameScopeSaidByPage(daily, pinned, slots, page)).toBe(false);
    expect(readWidgetFrameCaptionNamed(daily, pinned, false)).toBe(true);
  });

  it('is not said for a card pinned to its own Session, on a page with no period chip, or off the page', () => {
    expect(readWidgetFrameScopeSaidByPage(daily, { ...follows, 'query.session': { kind: 'value', value: 'session-2' } }, slots, page)).toBe(false);
    expect(readWidgetFrameScopeSaidByPage(daily, follows, slots, { ...page, periodKey: null })).toBe(false);
    expect(readWidgetFrameScopeSaidByPage(daily, follows, undefined, null)).toBe(false);
    expect(readWidgetFrameScopeSaidByPage(usage('machine_vitals') as never, follows, slots, page)).toBe(false);
  });
});
