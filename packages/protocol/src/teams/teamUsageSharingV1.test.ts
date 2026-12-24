import { describe, expect, it } from 'vitest';

import { TeamSharedUsageInputV1Schema } from './teamUsageSharingV1.js';

describe('the period a Team can ask shared usage for', () => {
  const days = { v: 1, teamId: 'team', firstDay: '2026-11-02', lastDay: '2026-11-04' } as const;
  const accepts = (input: object) => TeamSharedUsageInputV1Schema.safeParse(input).success;

  it('is whole UTC days, so no question is fine enough to single out one turn', () => {
    expect(TeamSharedUsageInputV1Schema.parse(days)).toEqual(days);
    expect(accepts({ ...days, lastDay: days.firstDay })).toBe(true);
    for (const finer of [
      { firstDay: '2026-11-02T10:00:00Z' }, { lastDay: '2026-11-02T10:00' }, { firstDay: Date.UTC(2026, 10, 2) },
      { dateRange: { startMs: 1, endMs: 2 } }, { timeZoneOffsetMinutes: 1 }, { timeZoneOffsetMinutes: 0 },
    ]) expect(accepts({ ...days, ...finer }), JSON.stringify(finer)).toBe(false);
  });

  it('is named, real and in order', () => {
    expect(accepts({ v: 1, teamId: 'team' })).toBe(false);
    expect(accepts({ ...days, firstDay: '2026-02-30' })).toBe(false);
    expect(accepts({ ...days, firstDay: '2026-11-05' })).toBe(false);
  });
});
