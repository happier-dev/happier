import { describe, expect, it } from 'vitest';

import type { UsageBuiltinWidgetIdV1 } from '@happier-dev/protocol/widgets';

import { isUsageCardScopeSaidByPage, isUsageWidgetCaptionNamed, readUsageWidgetCaptionKind } from './usageWidgetCaption';

const captionNamed = (id: UsageBuiltinWidgetIdV1, scopeSaid: boolean, style?: string) =>
  isUsageWidgetCaptionNamed(readUsageWidgetCaptionKind(id, style), scopeSaid);

// At 390 the frame held a caption line for every Usage card, and the cards with nothing to say there (Cost facts,
// Period summary, Daily, Efficiency on the page) shrank 14 px when their bodies released it (USAGE-UI-HELD round 2).
describe('Usage widget caption kind', () => {
  it('holds the line for a card that always names what it shows', () => {
    expect(captionNamed('usage_rhythm', true)).toBe(true);
    expect(captionNamed('usage_recap', true)).toBe(true);
  });

  it('holds no line for a card that only names a scope the page already says', () => {
    for (const id of ['usage_cost_facts', 'usage_period_summary', 'usage_daily', 'usage_efficiency'] as const)
      expect(captionNamed(id, true)).toBe(false);
    // Off the page (Home, a board) or pinned to its own period, the card names its period itself.
    expect(captionNamed('usage_daily', false)).toBe(true);
  });

  it('holds a followed Score and Crew caption before evidence arrives', () => {
    expect(captionNamed('usage_score', true)).toBe(true);
    expect(captionNamed('usage_breakdowns', true, 'crew')).toBe(true);
    expect(captionNamed('usage_breakdowns', true)).toBe(false);
  });

  it('follows the Style a card draws', () => {
    expect(captionNamed('usage_rhythm', true, 'ninetyPlanets')).toBe(false);
    expect(captionNamed('usage_outcomes', true, 'shipped')).toBe(true);
    // Human loop's Tide names its encoding; at 390 its held card was 14 px short of the settled one (USAGE-UI-HELD-R4).
    expect(captionNamed('usage_human_loop', true, 'tide')).toBe(true);
    expect(captionNamed('usage_human_loop', true)).toBe(false);
  });

  it('holds nothing for a card that never names anything', () => {
    expect(captionNamed('usage_sources', false)).toBe(false);
  });
});

// The frame held the phone caption line by one rule (the card follows any page slot) and the card dropped its period by
// another (its period equals the chip's): a card pinned to the chip's own value, or one following the page's agents but
// pinned to another period, moved 14 px when its body disagreed (USAGE-UI-HELD-R3 residual). One decision serves both.
describe('isUsageCardScopeSaidByPage', () => {
  const page = { layoutId: 'overview', periodKey: JSON.stringify({ relative: '30days' }), session: null, metric: 'tokens' as const,
    basisSaid: false, costBasisKind: null };
  const slots = {
    period: { label: 'Period', value: { label: '30 days', value: { relative: '30days' } } },
    agents: { label: 'Agents', value: null },
    session: { label: 'Session', value: null },
  };
  const follows = { 'query.period': { kind: 'context' as const, slot: 'period' }, 'query.agents': { kind: 'context' as const, slot: 'agents' } };

  it('is said when the card follows the chip\'s period, and the frame then holds no line for a scope card', () => {
    expect(isUsageCardScopeSaidByPage(follows, slots, page)).toBe(true);
    expect(captionNamed('usage_daily', isUsageCardScopeSaidByPage(follows, slots, page))).toBe(false);
  });

  it('is not said for a card pinned to its own period, even one equal to the chip, nor one that only follows other slots', () => {
    const pinned = { 'query.period': { kind: 'value' as const, value: { relative: '30days' } }, 'query.agents': follows['query.agents'] };
    expect(isUsageCardScopeSaidByPage(pinned, slots, page)).toBe(false);
    expect(captionNamed('usage_daily', false)).toBe(true);
  });

  it('keeps naming a group pin whether it matches the toolbar or the toolbar changes', () => {
    const pinned = { ...slots, period: { ...slots.period, group: true as const } };
    expect(isUsageCardScopeSaidByPage(follows, pinned, page)).toBe(false);
    expect(isUsageCardScopeSaidByPage(follows, pinned, { ...page, periodKey: JSON.stringify({ relative: '7days' }) })).toBe(false);
    const aliased = { ...slots, period: { ...pinned.period, groupAlias: 'period' } };
    expect(isUsageCardScopeSaidByPage(follows, aliased, page)).toBe(true);
    const groupedSession = { ...follows, 'query.session': { kind: 'context' as const, slot: 'session' } };
    const ownSession = { ...slots, session: { label: 'Session', group: true as const, value: { label: 'Other', value: 'other' } } };
    expect(isUsageCardScopeSaidByPage(groupedSession, ownSession, page)).toBe(false);
  });

  it('is not said for a card pinned to its own Session, on a page with no period chip, or off the page', () => {
    expect(isUsageCardScopeSaidByPage({ ...follows, 'query.session': { kind: 'value', value: 'session-2' } }, slots, page)).toBe(false);
    expect(isUsageCardScopeSaidByPage(follows, slots, { ...page, periodKey: null })).toBe(false);
    expect(isUsageCardScopeSaidByPage(follows, undefined, null)).toBe(false);
  });
});
