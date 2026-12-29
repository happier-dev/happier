import { describe, expect, it } from 'vitest';

import {
  parseClaudeProviderTimestampMs,
  parseClaudeUsageLimitReset,
} from './reset.js';

describe('parseClaudeUsageLimitReset', () => {
  it('rejects finite retry evidence whose millisecond conversion overflows or loses precision', () => {
    expect(parseClaudeUsageLimitReset({
      nowMs: 0,
      headers: { 'retry-after': Number.MAX_VALUE },
    })).toEqual({
      retryAfterMs: null,
      resetAtMs: null,
    });
    expect(parseClaudeUsageLimitReset({
      nowMs: 0,
      headers: { 'x-ratelimit-reset-after': `${Number.MAX_SAFE_INTEGER}d` },
    })).toEqual({
      retryAfterMs: null,
      resetAtMs: null,
    });
    expect(parseClaudeProviderTimestampMs(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
    expect(parseClaudeUsageLimitReset({
      nowMs: 0,
      headers: { 'retry-after-ms': Number.MAX_VALUE },
    })).toEqual({
      retryAfterMs: null,
      resetAtMs: null,
    });
    expect(parseClaudeUsageLimitReset({
      nowMs: 0,
      headers: { 'x-ratelimit-reset-after': `${Number.MAX_SAFE_INTEGER}ms 1ms` },
    })).toEqual({
      retryAfterMs: null,
      resetAtMs: null,
    });
  });

  it('normalizes numeric provider reset epochs at the shared boundary', () => {
    const cases = [
      [1_700_000_000, 1_700_000_000_000],
      [1_700_000_000_000, 1_700_000_000_000],
      [1_000_000_000_000, 1_000_000_000_000],
      ['1700000000', 1_700_000_000_000],
      ['1700000000000', 1_700_000_000_000],
      ['100000000000', 100_000_000_000_000],
      ['1000000000000', 1_000_000_000_000],
    ] as const;

    for (const [value, expected] of cases) {
      expect(parseClaudeProviderTimestampMs(value)).toBe(expected);
    }
  });

  it.each([
    { now: '2026-12-29T15:06:14Z', stated: '4:06pm', reset: '2026-12-29T15:06:00Z' },
    { now: '2026-12-29T14:00:00Z', stated: '2am', reset: '2026-12-30T01:00:00Z' },
    { now: '2026-12-29T12:00:00Z', stated: '2am', reset: '2026-12-30T01:00:00Z' },
    { now: '2026-12-29T14:50:50.877Z', stated: '3:49pm', reset: '2026-12-29T14:49:00Z' },
    { now: '2026-12-29T14:50:50.877Z', stated: 'Dec 30 at 3:49pm', reset: '2026-12-30T14:49:00Z' },
    { now: '2026-12-29T14:50:50.877Z', stated: 'tomorrow at 3:49pm', reset: '2026-12-30T14:49:00Z' },
    { now: '2026-12-29T14:51:01Z', stated: '3:49pm', reset: '2026-12-30T14:49:00Z' },
    { now: '2026-12-29T23:00:50Z', stated: '11:59pm', reset: '2026-12-29T22:59:00Z' },
  ])('anchors $stated at $now to $reset', ({ now, stated, reset }) => {
    const nowMs = Date.parse(now);
    const resetAtMs = Date.parse(reset);
    expect(parseClaudeUsageLimitReset({
      nowMs,
      body: { result: `You've hit your 5-hour limit · resets ${stated} (Europe/Amsterdam)` },
    })).toEqual({ resetAtMs, retryAfterMs: Math.max(0, resetAtMs - nowMs) });
  });

  it('resolves a yearless dated reset to its nearest occurrence across the year boundary', () => {
    const nowMs = Date.UTC(2026, 11, 31, 23, 0);
    expect(parseClaudeUsageLimitReset({
      nowMs,
      body: { result: "You've hit your limit · resets Jan 1 at 1am (UTC)" },
    })).toEqual({
      retryAfterMs: 2 * 60 * 60 * 1000,
      resetAtMs: Date.UTC(2027, 0, 1, 1, 0),
    });
    // A dated reset that elapsed minutes ago stays in the current year.
    const justAfterMs = Date.UTC(2026, 10, 28, 17, 5);
    expect(parseClaudeUsageLimitReset({
      nowMs: justAfterMs,
      body: { result: "You've hit your limit · resets Nov 28 at 5pm (UTC)" },
    }).resetAtMs).toBe(Date.UTC(2026, 10, 28, 17, 0));
  });

  it('rejects a delay when its reset timestamp cannot be represented safely', () => {
    expect(parseClaudeUsageLimitReset({
      nowMs: Number.MAX_SAFE_INTEGER - 500,
      headers: { 'x-ratelimit-reset-after': '1' },
    })).toEqual({
      retryAfterMs: null,
      resetAtMs: null,
    });
  });

  it('keeps valid large, date, and negative retry evidence distinct', () => {
    const nowMs = Date.parse('2026-05-17T12:00:00.000Z');

    expect(parseClaudeUsageLimitReset({
      nowMs: 0,
      headers: { 'retry-after': Math.floor(Number.MAX_SAFE_INTEGER / 1_000) },
    })).toEqual({
      retryAfterMs: 9_007_199_254_740_000,
      resetAtMs: null,
    });
    expect(parseClaudeUsageLimitReset({
      nowMs,
      headers: { 'retry-after': 'Sun, 17 May 2026 12:00:10 GMT' },
    })).toEqual({
      retryAfterMs: 10_000,
      resetAtMs: Date.parse('2026-05-17T12:00:10.000Z'),
    });
    expect(parseClaudeUsageLimitReset({
      nowMs,
      headers: { 'retry-after': '-1' },
    })).toEqual({
      retryAfterMs: null,
      resetAtMs: null,
    });
  });
});
