import { describe, expect, it } from 'vitest';

import { TEAM_SHARED_USAGE_FIXTURE_RANGE as range, teamSharedUsageMemberFixture as member } from '@/dev/testkit/fixtures/teamSharedUsageFixtures';

import type { TeamSharedUsageNames } from '@/sync/ops/teams/teamUsageNames';

import { addTeamSharedUsageAmounts, isSharingMember, orderTeamSharedUsageMembers, readTeamSharedUsageAgentWeekChanges, readTeamSharedUsageCache, readTeamSharedUsageFigure, teamSharedUsageProjectRows, teamSharedUsageSeries, teamSharedUsageSessionRows, teamSharedUsageUnpricedBuckets } from './teamSharedUsageModel';

const usages = (members: readonly ReturnType<typeof member>[]) => members.filter(isSharingMember).map((row) => row.usage);
const series = (members: readonly ReturnType<typeof member>[]) => teamSharedUsageSeries({ members, range, metric: 'cost',
  name: (accountId) => accountId, color: (index) => `#${index}`, otherColor: '#other' });

describe('what a Team shares, added up', () => {
  it('counts only the people who share and names the kind of money', () => {
    const rows = [member({ accountId: 'ada', days: [1, 2.5] }), member({ accountId: 'bo' }), member({ accountId: 'cy', days: [4] })];
    expect(readTeamSharedUsageFigure(usages(rows), 'cost')).toMatchObject({ value: 7.5, bound: 'exact', costKind: 'estimated', currency: 'USD' });
    expect(readTeamSharedUsageFigure(usages(rows), 'tokens')).toMatchObject({ value: 750_000, bound: 'exact' });
  });

  it('calculates cache hit over the contributors who report all three input fields, even with incomplete history', () => {
    const contribution = (accountId: string, input: number, cacheRead: number, cacheWrite: number | null) => {
      const { usage } = member({ accountId, days: [1], coverage: { status: 'partial', reasons: ['incomplete_history'] } });
      return { ...usage!, totals: { ...usage!.totals, tokens: { ...usage!.totals.tokens, input, cacheRead, cacheWrite } } };
    };
    const ada = contribution('ada', 100, 100, 0);
    const bo = contribution('bo', 100, 0, 100);
    const missingCacheWrite = contribution('cy', 900, 600, null);
    expect(readTeamSharedUsageCache([ada, bo, missingCacheWrite])).toBe(25);
    expect(readTeamSharedUsageCache([missingCacheWrite])).toBeNull();
  });

  it('says at least when one member’s records are incomplete, and calls an unwitnessed period unknown instead of zero', () => {
    const complete = member({ accountId: 'ada', days: [3] });
    const incomplete = member({ accountId: 'bo', days: [2], coverage: { status: 'partial', reasons: ['incomplete_history'] } });
    // Every record has its money, so a model without a list price takes nothing from it.
    const priceless = member({ accountId: 'eve', days: [2], coverage: { status: 'partial', reasons: ['unpriced_tokens'] } });
    const unknown = member({ accountId: 'cy', days: [], coverage: { status: 'unknown' } });
    expect(readTeamSharedUsageFigure(usages([complete, incomplete]), 'cost')).toMatchObject({ value: 5, bound: 'at_least' });
    expect(readTeamSharedUsageFigure(usages([complete, priceless]), 'cost')).toMatchObject({ value: 5, bound: 'exact' });
    expect(readTeamSharedUsageFigure(usages([unknown]), 'cost').value).toBeNull();
    expect(readTeamSharedUsageFigure(usages([complete, unknown]), 'cost')).toMatchObject({ value: 3, bound: 'at_least' });
    expect(readTeamSharedUsageFigure(usages([member({ accountId: 'di', days: [] })]), 'cost')).toMatchObject({ value: 0, bound: 'exact' });
  });

  it('counts a charge once when it settles on a day without new work', () => {
    const ada = member({ accountId: 'ada', days: [3, 1.25, null] });
    const [workDay, chargeDay] = ada.usage!.days;
    const noTokens = { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null };
    const settled = { ...ada, usage: { ...ada.usage!, days: [workDay!, { ...chargeDay!, eventCount: 0, tokens: noTokens }] } };
    expect(series([settled])[0]!.points.map((point) => point.y)).toEqual([3, 1.25, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(addTeamSharedUsageAmounts(settled.usage.days, 'cost')).toMatchObject({ value: 4.25, bound: 'exact', costKind: 'estimated' });
    expect(readTeamSharedUsageFigure([settled.usage], 'cost').value).toBe(4.25);
    // A period that holds only the charge, from a source that nothing else is known about.
    const onlyCharge = { ...settled.usage, days: settled.usage.days.slice(1), totals: { ...settled.usage.totals, ...settled.usage.days[1]! },
      coverage: { ...settled.usage.coverage, status: 'unknown' as const, reasons: ['unknown_source' as const] } };
    expect(readTeamSharedUsageFigure([onlyCharge], 'cost')).toMatchObject({ value: 1.25, bound: 'partial' });
    const unpricedWork = { ...settled, usage: { ...settled.usage, days: settled.usage.days.map((day) => day.eventCount === 0 ? day
      : { ...day, cost: { ...day.cost, estimatedUsd: null, reportedUsd: null } }) } };
    expect(teamSharedUsageUnpricedBuckets([unpricedWork], { ...range, granularity: 'week' })).toEqual([]);
  });

  it('calls a recorded amount partial when nothing says how complete its source is', () => {
    const complete = member({ accountId: 'ada', days: [3] });
    const report = member({ accountId: 'bo', days: [2], coverage: { status: 'unknown', reasons: ['unknown_source'] } });
    for (const metric of ['tokens', 'cost'] as const) {
      expect(readTeamSharedUsageFigure(usages([report]), metric)).toMatchObject({ value: metric === 'cost' ? 2 : 200_000, bound: 'partial' });
      expect(readTeamSharedUsageFigure(usages([complete, report]), metric)).toMatchObject({ value: metric === 'cost' ? 5 : 500_000, bound: 'partial' });
    }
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

  it('marks only recorded work without a price as unpriced, not a day without records', () => {
    const day = range.startMs + 86_400_000;
    const unknown = member({ accountId: 'ada', days: [3, 2], coverage: { status: 'unknown' } });
    const unpriced = { ...unknown, usage: { ...unknown.usage!, days: unknown.usage!.days.map((entry, index) => index === 1
      ? { ...entry, cost: { ...entry.cost, estimatedUsd: null, reportedUsd: null } } : entry) } };
    expect(teamSharedUsageUnpricedBuckets([unpriced], range)).toEqual([String(day)]);
    expect(teamSharedUsageUnpricedBuckets([unpriced, member({ accountId: 'bo', days: [1, 1] })], range)).toEqual([]);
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

describe('changes in the Team’s Agent amounts', () => {
  const week = (amount: number, complete: boolean) => {
    const coverage = { status: complete ? 'complete' : 'partial', range: { complete } } as const;
    const { usage } = member({ accountId: 'ada', days: [amount], coverage });
    return { coverage: usage!.coverage, agents: usage!.agents };
  };
  const changes = (current: ReturnType<typeof week>, previous: ReturnType<typeof week>) => {
    const row = member({ accountId: 'ada', level: 'totals', days: [1] });
    return readTeamSharedUsageAgentWeekChanges([{ ...row, usage: { ...row.usage!, agentWeeks: { current, previous } } }], 'cost');
  };

  it('counts Totals shares and only shows the change a lower bound can prove', () => {
    expect(changes(week(3, false), week(2, true)).get('codex')).toBe('▲ 50%');
    expect(changes(week(1, false), week(2, true)).has('codex')).toBe(false);
    expect(changes(week(3, true), week(2, false)).has('codex')).toBe(false);
  });
});

describe('the names behind what a Team shares', () => {
  const repository = { kind: 'github', deployment: 'https://github.com', repository: 'invented/harbor' } as const;
  const lines = (rows: ReturnType<typeof teamSharedUsageSessionRows>) => rows.map((row) =>
    [row.kind, row.name, row.accountIds.join('+'), addTeamSharedUsageAmounts(row.amounts, 'cost').value]);

  it('adds two members up only where both work in one repository, and accounts for every amount in words', () => {
    const members = [
      member({ accountId: 'ada', days: [10], projects: { harbor: 0.4, 'harbor-old': 0.1, notes: 0.3, unknown: 0.2 } }),
      member({ accountId: 'bo', days: [20], projects: { b1: 0.75, b2: 0.25 } }),
      member({ accountId: 'cy', days: [8], projects: { c1: 0.5, c2: 0.5 } }),
      member({ accountId: 'di', days: [3] }),
      member({ accountId: 'ed' }),
    ];
    const names: TeamSharedUsageNames = {
      // An older key of the same Project counts for it.
      ada: { projects: { harbor: { name: 'Harbor', anchor: 'harbor', repository }, 'harbor-old': { name: 'Harbor', anchor: 'harbor', repository }, notes: { name: 'Notes', anchor: 'notes' } } },
      bo: { projects: { b1: { name: 'harbor-app', anchor: 'b1', repository }, b2: { name: 'Notes', anchor: 'b2' } } },
      cy: { projects: 'waiting' },
    };
    const rows = teamSharedUsageProjectRows(members, names, 'cost');
    expect(lines(rows)).toEqual([
      ['named', 'Harbor', 'ada+bo', 20], ['named', 'Notes', 'bo', 5], ['named', 'Notes', 'ada', 3],
      ['waiting', null, 'cy', 8], ['without_project', null, 'ada', 2], ['totals_only', null, 'di', 3],
    ]);
    expect(rows.reduce((sum, row) => sum + addTeamSharedUsageAmounts(row.amounts, 'cost').value!, 0)).toBe(41);
  });

  it('keeps a Project and a Session apart whose names were not written yet', () => {
    const ada = member({ accountId: 'ada', days: [10], projects: { harbor: 0.6, fresh: 0.4 }, sessions: { one: 0.5, two: 0.3, late: 0.2 } });
    expect(lines(teamSharedUsageProjectRows([ada], { ada: { projects: { harbor: { name: null, anchor: 'harbor' } } } }, 'cost')))
      .toEqual([['named', null, 'ada', 6], ['waiting', null, 'ada', 4]]);
    const titles = { two: { title: 'Paint the pier', version: 1 }, one: { title: null, version: 1 } };
    expect(lines(teamSharedUsageSessionRows('ada', ada.usage!, titles, 'cost')))
      .toEqual([['named', null, 'ada', 5], ['named', 'Paint the pier', 'ada', 3], ['waiting', null, 'ada', 2]]);
    expect(lines(teamSharedUsageSessionRows('ada', ada.usage!, 'unreadable', 'cost'))).toEqual([['unreadable', null, 'ada', 10]]);
  });
});
