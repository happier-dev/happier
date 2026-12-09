import { describe, expect, it } from 'vitest';

import { getTmuxUtilities } from './factory';

describe('getTmuxUtilities all-day cache bound', () => {
  it('evicts least-recently-used TmuxUtilities entries across hundreds of distinct session environments', () => {
    const first = getTmuxUtilities('allday-session-0', { HAPPIER_SESSION_ID: '0' }, '/tmp/sock-0');
    // Immediate repeat hit returns the same cached instance.
    expect(getTmuxUtilities('allday-session-0', { HAPPIER_SESSION_ID: '0' }, '/tmp/sock-0')).toBe(first);

    let last = first;
    for (let i = 1; i <= 200; i += 1) {
      last = getTmuxUtilities(`allday-session-${i}`, { HAPPIER_SESSION_ID: String(i) }, `/tmp/sock-${i}`);
    }

    // Most recently used entry remains cached.
    expect(getTmuxUtilities('allday-session-200', { HAPPIER_SESSION_ID: '200' }, '/tmp/sock-200')).toBe(last);

    // Oldest entry was evicted rather than retained forever with its captured environment snapshot.
    const recreated = getTmuxUtilities('allday-session-0', { HAPPIER_SESSION_ID: '0' }, '/tmp/sock-0');
    expect(recreated).not.toBe(first);
  });
});
