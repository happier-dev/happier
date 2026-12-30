import { describe, expect, it, vi } from 'vitest';

import { API_HOT_ENDPOINT_RATE_LIMIT_DEFAULTS } from '../../../../apps/server/sources/app/api/utils/apiRateLimitDefaults';
import { waitFor, waitForApi } from '../../src/testkit/timing';

describe('testkit: timing.waitFor', () => {
  it('supports fail-fast mode for deterministic predicate errors', async () => {
    let attempts = 0;

    await expect(
      waitFor(
        async () => {
          attempts++;
          throw new Error('deterministic-boom');
        },
        { timeoutMs: 500, intervalMs: 1, failFast: true },
      ),
    ).rejects.toThrow('deterministic-boom');

    expect(attempts).toBe(1);
  });

  it('includes last predicate error context on timeout', async () => {
    await expect(
      waitFor(
        async () => {
          throw new Error('still-initializing');
        },
        { timeoutMs: 25, intervalMs: 1 },
      ),
    ).rejects.toThrow('still-initializing');
  });
});

describe('testkit: waiting for an API read', () => {
  it.each([['waitForApi', waitForApi], ['waitFor', waitFor]] as const)('leaves room for Machine reads by the daemon while the fixture waits (%s)', async (_name, wait) => {
    vi.useFakeTimers();
    try {
      let reads = 0;
      const budget = Math.min(API_HOT_ENDPOINT_RATE_LIMIT_DEFAULTS.machines.defaultMax,
        API_HOT_ENDPOINT_RATE_LIMIT_DEFAULTS['sessions.list'].defaultMax);
      const readyAt = Date.now() + 60_000;
      const waiting = wait(() => {
        reads++;
        return Date.now() >= readyAt;
      }, { timeoutMs: 65_000 });

      await vi.advanceTimersByTimeAsync(60_000);
      await waiting;
      expect(reads).toBeLessThan(budget);
    } finally {
      vi.useRealTimers();
    }
  });

  it('notices a quick change at once and keeps an interval the test chose', async () => {
    vi.useFakeTimers();
    try {
      const startedAt = Date.now();
      let noticedAt = 0;
      const quick = waitFor(() => Date.now() - startedAt >= 1_000).then(() => { noticedAt = Date.now() - startedAt; });
      await vi.advanceTimersByTimeAsync(3_000);
      await quick;
      expect(noticedAt).toBeLessThanOrEqual(1_050);

      let reads = 0;
      const chosen = expect(waitFor(() => { reads += 1; return false; }, { timeoutMs: 10_000, intervalMs: 100 }))
        .rejects.toThrow('Timed out');
      await vi.advanceTimersByTimeAsync(10_000);
      await chosen;
      expect(reads).toBe(100);
    } finally {
      vi.useRealTimers();
    }
  });
});
