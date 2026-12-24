import { describe, expect, it } from 'vitest';

import { TeamUsageProjectNamesV1Schema } from './teamUsageNamesV1.js';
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

describe('the names shared with a Team', () => {
  it('hold a repository\'s resolved identity, never an address with a user name or password', () => {
    const accepts = (deployment: string) => TeamUsageProjectNamesV1Schema.safeParse({ key: { name: 'Lantern', anchor: 'key',
      repository: { kind: 'github', deployment, repository: 'quiet-harbor/lantern' } } }).success;
    expect(accepts('https://github.com')).toBe(true);
    expect(accepts('https://person:secret@github.com')).toBe(false);
  });
});
