import { describe, expect, it } from 'vitest';

import { TEAM_SHARED_USAGE_FIXTURE_RANGE as range, teamSharedUsageMemberFixture as member } from '@/dev/testkit/fixtures/teamSharedUsageFixtures';

import { isSharingMember, orderTeamSharedUsageMembers, readTeamSharedUsageFigure, teamSharedUsageSeries } from './teamSharedUsageModel';

const usages = (members: readonly ReturnType<typeof member>[]) => members.filter(isSharingMember).map((row) => row.usage);
const series = (members: readonly ReturnType<typeof member>[]) => teamSharedUsageSeries({ members, range, metric: 'cost',
  name: (accountId) => accountId, color: (index) => `#${index}`, otherColor: '#other' });

describe('what a Team shares, added up', () => {
  it('counts only the people who share and names the kind of money', () => {
    const rows = [member({ accountId: 'ada', days: [1, 2.5] }), member({ accountId: 'bo' }), member({ accountId: 'cy', days: [4] })];
    expect(readTeamSharedUsageFigure(usages(rows), 'cost')).toMatchObject({ value: 7.5, bound: 'exact', costKind: 'estimated', currency: 'USD' });
    expect(readTeamSharedUsageFigure(usages(rows), 'tokens')).toMatchObject({ value: 750_000, bound: 'exact' });
  });

  it('says at least when one member’s records are incomplete, and calls an unwitnessed period unknown instead of zero', () => {
    const complete = member({ accountId: 'ada', days: [3] });
    const incomplete = member({ accountId: 'bo', days: [2], coverage: { status: 'partial', reasons: ['unpriced_tokens'] } });
    const unknown = member({ accountId: 'cy', days: [], coverage: { status: 'unknown' } });
    expect(readTeamSharedUsageFigure(usages([complete, incomplete]), 'cost')).toMatchObject({ value: 5, bound: 'at_least' });
    expect(readTeamSharedUsageFigure(usages([unknown]), 'cost').value).toBeNull();
    expect(readTeamSharedUsageFigure(usages([complete, unknown]), 'cost')).toMatchObject({ value: 3, bound: 'at_least' });
    expect(readTeamSharedUsageFigure(usages([member({ accountId: 'di', days: [] })]), 'cost')).toMatchObject({ value: 0, bound: 'exact' });
  });

  it('puts who shares first, the largest amount leading, and keeps the Home’s order for the rest', () => {
    const rows = [member({ accountId: 'none-1' }), member({ accountId: 'small', days: [1] }), member({ accountId: 'none-2' }), member({ accountId: 'large', days: [9] })];
    expect(orderTeamSharedUsageMembers(rows, 'cost').map((row) => row.accountId)).toEqual(['large', 'small', 'none-1', 'none-2']);
  });

  it('draws one part per sharing member over every UTC day, with a day nobody used as 0', () => {
    const [ada, ...rest] = series([member({ accountId: 'ada', days: [1, null, 2] }), member({ accountId: 'bo' })]);
    expect(rest).toEqual([]);
    expect(ada!.points.map((point) => point.y)).toEqual([1, 0, 2, 0, 0, 0, 0, 0, 0, 0]);
    expect(ada!.points[0]!.id).toBe(String(range.startMs));
  });

  it('draws a long period as weeks without losing a day', () => {
    const [ada] = teamSharedUsageSeries({ members: [member({ accountId: 'ada', days: [1, 2, 3, null, 4, 5, 6, 7] })], range: { ...range, granularity: 'week' },
      metric: 'cost', name: (accountId) => accountId, color: () => '#1', otherColor: '#2' });
    expect(ada!.points).toHaveLength(2);
    expect(ada!.points.reduce((sum, point) => sum + (point.y ?? 0), 0)).toBe(28);
  });

  it('folds the smallest members into Other without losing their days', () => {
    const many = Array.from({ length: 12 }, (_, index) => member({ accountId: `m${index}`, days: [index + 1] }));
    const drawn = series(many);
    const other = drawn.at(-1)!;
    expect(drawn.length).toBeLessThan(many.length);
    expect(other.foldedMembers!.length + drawn.length - 1).toBe(many.length);
    expect(drawn.reduce((sum, row) => sum + (row.points[0]!.y ?? 0), 0)).toBe(78);
  });
});
