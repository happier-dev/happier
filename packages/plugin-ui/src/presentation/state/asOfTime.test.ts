import { describe, expect, it, vi } from 'vitest';

import { formatHappierAsOfTime, resolveHappierFreshnessText } from './asOfTime.js';

describe('resolveHappierFreshnessText: one text policy for host and plugin freshness lines', () => {
  const formatAsOf = (time: string) => `As of ${time}`;
  const now = new Date(2026, 8, 29, 11, 0).getTime();
  const asOf = new Date(2026, 8, 29, 10, 42).getTime();

  it('tells the time in the viewer\'s own locale clock, the way every other time on the page does', () => {
    const afternoon = new Date(2026, 8, 29, 15, 30).getTime();
    // An hour reads as people say it: "3:30 PM", never "03:30 PM".
    expect(formatHappierAsOfTime(afternoon, now, 'en-US')).toBe('3:30 PM');
    expect(formatHappierAsOfTime(afternoon, now, 'de')).toBe('15:30');
    expect(formatHappierAsOfTime(afternoon, new Date(2026, 8, 30).getTime(), 'en-US')).toBe('Sep 29, 3:30 PM');
  });

  it('follows the local clock and calendar after a change of time zone', () => {
    const read = new Date('2026-09-29T22:42:00Z');
    const tomorrow = new Date('2026-10-01T10:00:00Z').getTime();
    const locale = 'en-GB';
    try {
      vi.stubEnv('TZ', 'America/Los_Angeles');
      expect(formatHappierAsOfTime(read.getTime(), tomorrow, locale)).toBe('29 Sept, 15:42');
      vi.stubEnv('TZ', 'Europe/Amsterdam');
      expect(read.getTimezoneOffset()).toBe(-120);
      expect(formatHappierAsOfTime(read.getTime(), tomorrow, locale)).toBe('30 Sept, 0:42');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('uses the new zone when a different season already cached the same offset', () => {
    const summerRead = Date.parse('2026-07-07T04:30:00Z');
    const winterRead = Date.parse('2026-11-07T04:30:00Z');
    const now = Date.parse('2026-11-08T12:00:00Z');
    try {
      vi.stubEnv('TZ', 'America/New_York');
      expect(formatHappierAsOfTime(summerRead, now, 'en-GB')).toBe('7 Jul, 0:30');
      vi.stubEnv('TZ', 'America/Halifax');
      expect(formatHappierAsOfTime(winterRead, now, 'en-GB')).toBe('7 Nov, 0:30');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('says the year of a moment in another year, before or after', () => {
    const newYear = new Date(2027, 0, 3, 9, 0).getTime();
    expect(formatHappierAsOfTime(newYear, now, 'en-US')).toBe('Jan 3, 2027, 9:00 AM');
    expect(formatHappierAsOfTime(now, newYear, 'en-US')).toBe('Sep 29, 2026, 11:00 AM');
  });

  it('says when the retained content was read, then why it may be behind', () => {
    expect(resolveHappierFreshnessText({ asOf, now, reason: 'devbox isn’t answering', formatAsOf }))
      .toMatch(/^As of 10:42.* · devbox isn’t answering$/u);
  });

  it('keeps the read time while a reconnect is in flight, and says the reason alone without one', () => {
    expect(resolveHappierFreshnessText({ asOf, now, reason: 'Reconnecting…', formatAsOf }))
      .toMatch(/^As of 10:42.* · Reconnecting…$/u);
    expect(resolveHappierFreshnessText({ asOf: null, reason: 'Reconnecting…', formatAsOf })).toBe('Reconnecting…');
  });

  it('offers separable clauses without changing the existing joined string API', () => {
    const input = { asOf, now, reason: 'devbox isn’t answering', formatAsOf, locale: 'en-GB' };
    const parts = resolveHappierFreshnessText({ ...input, parts: true });
    expect(parts).toEqual({ asOf: 'As of 10:42', reason: input.reason, text: resolveHappierFreshnessText(input) });
    expect(resolveHappierFreshnessText({ ...input, asOf: null, parts: true }))
      .toEqual({ asOf: null, reason: input.reason, text: input.reason });
  });
});
