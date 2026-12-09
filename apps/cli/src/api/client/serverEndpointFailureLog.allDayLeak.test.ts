import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  logServerEndpointFailure,
  resetServerEndpointFailureLogSamplingForTests,
} from './serverEndpointFailureLog';

function createRetryable503Error(): Error & { response: { status: number; data: unknown; headers: Record<string, string> } } {
  const error = new Error('Request failed with status 503') as Error & {
    response: { status: number; data: unknown; headers: Record<string, string> };
  };
  error.response = { status: 503, data: { error: 'unavailable' }, headers: {} };
  return error;
}

describe('logServerEndpointFailure all-day sampling map bound', () => {
  beforeEach(() => {
    resetServerEndpointFailureLogSamplingForTests();
  });

  it('bounds retained transient failure keys instead of growing unboundedly across distinct operations', () => {
    const logger = { debug: vi.fn() };
    const error = createRetryable503Error();

    expect(logServerEndpointFailure({
      logger,
      operation: 'op-0',
      error,
      nowMs: 1_000,
    }).logged).toBe(true);

    for (let i = 1; i <= 500; i += 1) {
      expect(logServerEndpointFailure({
        logger,
        operation: `op-${i}`,
        error,
        nowMs: 1_100,
      }).logged).toBe(true);
    }

    // Most recent key remains throttled within the sampling window.
    expect(logServerEndpointFailure({
      logger,
      operation: 'op-500',
      error,
      nowMs: 1_200,
    }).logged).toBe(false);

    // Oldest key was evicted by the bounded LRU cap rather than retained forever.
    expect(logServerEndpointFailure({
      logger,
      operation: 'op-0',
      error,
      nowMs: 1_200,
    }).logged).toBe(true);
  });

  it('prunes expired sampling entries so stale keys do not crowd out active failures', () => {
    const logger = { debug: vi.fn() };
    const error = createRetryable503Error();

    // Fill with 500 keys at t = 1_000.
    for (let i = 0; i < 500; i += 1) {
      logServerEndpointFailure({ logger, operation: `stale-${i}`, error, nowMs: 1_000 });
    }

    // Advance well past the 60s sampling window and record 10 active keys.
    for (let i = 0; i < 10; i += 1) {
      expect(logServerEndpointFailure({
        logger,
        operation: `active-${i}`,
        error,
        nowMs: 200_000,
      }).logged).toBe(true);
    }

    // All 10 active keys remain throttled inside their window.
    for (let i = 0; i < 10; i += 1) {
      expect(logServerEndpointFailure({
        logger,
        operation: `active-${i}`,
        error,
        nowMs: 205_000,
      }).logged).toBe(false);
    }
  });
});
