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
  it('leaves room for Machine reads by the daemon while the fixture waits', async () => {
    vi.useFakeTimers();
    try {
      let reads = 0;
      const machineBudget = API_HOT_ENDPOINT_RATE_LIMIT_DEFAULTS.machines.defaultMax;
      const readyAt = Date.now() + 60_000;
      const waiting = waitForApi(() => {
        reads++;
        return Date.now() >= readyAt;
      }, { timeoutMs: 65_000 });

      await vi.advanceTimersByTimeAsync(60_000);
      await waiting;
      expect(reads).toBeLessThan(machineBudget);
    } finally {
      vi.useRealTimers();
    }
  });
});
