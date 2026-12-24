import { describe, expect, it } from 'vitest';

import { parseProviderResetAt } from './quotaReset.js';

const NOW_MS = Date.UTC(2026, 10, 28, 12, 0, 0);

describe('parseProviderResetAt', () => {
  it('reads generic seconds and millisecond keys that providers put on the wire', () => {
    expect(parseProviderResetAt({ nowMs: NOW_MS, body: { retryAfterSeconds: 90 } }))
      .toEqual({ retryAfterMs: 90_000, resetAtMs: NOW_MS + 90_000 });
    expect(parseProviderResetAt({ nowMs: NOW_MS, body: { retry_after_seconds: '30' } }))
      .toEqual({ retryAfterMs: 30_000, resetAtMs: NOW_MS + 30_000 });
    expect(parseProviderResetAt({ nowMs: NOW_MS, body: { retry_after_ms: 1_250 } }))
      .toEqual({ retryAfterMs: 1_250, resetAtMs: null });
    expect(parseProviderResetAt({ nowMs: NOW_MS, body: { resetsAtMs: NOW_MS + 5_000 } }))
      .toEqual({ retryAfterMs: 5_000, resetAtMs: NOW_MS + 5_000 });
  });

  it('reads the approximate and server-delay text forms agents print', () => {
    // pi/omp Codex usage limit (openai-codex-responses.ts:1630): a tilde before the count.
    expect(parseProviderResetAt({ nowMs: NOW_MS,
      body: { message: 'You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min.' } }))
      .toEqual({ retryAfterMs: 42 * 60_000, resetAtMs: NOW_MS + 42 * 60_000 });
    // pi provider-retry.ts:51-53.
    expect(parseProviderResetAt({ nowMs: NOW_MS,
      body: { message: 'Server requested 18000s retry delay (max: 60s). Too many requests' } }))
      .toEqual({ retryAfterMs: 18_000_000, resetAtMs: NOW_MS + 18_000_000 });
    // agy acp account quota (observed 2026-11-27).
    expect(parseProviderResetAt({ nowMs: NOW_MS,
      body: { message: 'Individual quota reached. Resets in 142h7m6s.' } }))
      .toEqual({ retryAfterMs: ((142 * 60 + 7) * 60 + 6) * 1_000, resetAtMs: NOW_MS + ((142 * 60 + 7) * 60 + 6) * 1_000 });
  });

  it.each([
    // Recorded 2026-12-05T20:04:01Z; the trailing request id carries the server's own UTC+8 clock.
    ['5 hours', '[1308][Usage limit reached for 5 hour. Your limit will reset at 2026-12-06 07:54:52][2026120604040026a71c6a7dc7455d]',
      Date.UTC(2026, 11, 5, 23, 54, 52)],
    ['a week', 'Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-12-09 03:36:22', Date.UTC(2026, 11, 8, 19, 36, 22)],
    ['extra usage', 'Usage limit reached for the past 7 days. Insufficient balance for extra usage. Resets at 2026-12-09 03:36:22.',
      Date.UTC(2026, 11, 8, 19, 36, 22)],
  ])('reads a Z.ai reset for %s on the service clock, not in the zone of this computer', (_window, message, resetAtMs) => {
    const nowMs = Date.UTC(2026, 11, 5, 20, 4, 1);
    expect(parseProviderResetAt({ nowMs, body: { error: { message } } }))
      .toEqual({ retryAfterMs: resetAtMs - nowMs, resetAtMs });
  });

  it('reads keys named in milliseconds as milliseconds, never through the seconds heuristic', () => {
    const resetAtMs = 9_999_999_999;
    expect(parseProviderResetAt({ nowMs: 1_000, body: { resetsAtMs: resetAtMs } }))
      .toEqual({ retryAfterMs: resetAtMs - 1_000, resetAtMs });
  });

  it('reads Go duration syntax and Google reset fields embedded in provider error text', async () => {
    const { parseCompactDurationMs } = await import('./quotaTiming.js');
    expect(parseCompactDurationMs('4m42.5s')).toBe(282_500);
    expect(parseCompactDurationMs('1500us')).toBe(1);
    expect(parseCompactDurationMs('2500000ns')).toBe(2);
    expect(parseProviderResetAt({ nowMs: NOW_MS, body: { message: 'Individual quota reached. Resets in 4m42.5s.' } }))
      .toEqual({ retryAfterMs: 282_500, resetAtMs: NOW_MS + 282_500 });
    // Go-map rendering of google.rpc.ErrorInfo / RetryInfo details.
    expect(parseProviderResetAt({ nowMs: NOW_MS, body: {
      message: 'Error 429, Status: RESOURCE_EXHAUSTED, Details: [map[metadata:map[quotaResetDelay:1m30.5s] reason:QUOTA_EXHAUSTED]]' } }))
      .toEqual({ retryAfterMs: 90_500, resetAtMs: NOW_MS + 90_500 });
    // Pretty-printed HTTP JSON body.
    expect(parseProviderResetAt({ nowMs: NOW_MS, body: {
      message: '{\n "error": { "details": [{ "metadata": { "quotaResetTimeStamp": "2026-11-28T13:00:00Z" }, "reason": "QUOTA_EXHAUSTED" }] } }' } }))
      .toEqual({ retryAfterMs: 3_600_000, resetAtMs: NOW_MS + 3_600_000 });
  });
});

it('reads when the free requests of a day return, from the answer or from the UTC day it counts', () => {
  const nowMs = Date.UTC(2026, 11, 24, 11, 23);
  const message = 'Rate limit exceeded: free-models-per-day. Add 5 credits to unlock 1000 free model requests per day';
  expect(parseProviderResetAt({ nowMs, body: { message } }).resetAtMs).toBe(Date.UTC(2026, 11, 25));
  expect(parseProviderResetAt({ nowMs, body: { message }, headers: { 'X-RateLimit-Reset': '1798156800000' } }).resetAtMs)
    .toBe(Date.UTC(2026, 11, 25));
  expect(parseProviderResetAt({ nowMs, body: { message: 'Rate limit exceeded: free-models-per-min.' } }).resetAtMs).toBeNull();
});
