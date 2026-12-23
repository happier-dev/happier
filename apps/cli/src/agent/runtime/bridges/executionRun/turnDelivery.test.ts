import { describe, expect, it } from 'vitest';

import { isAbortLikeError, normalizeExecutionRunSendDelivery, resolveInFlightDeliveryAction } from '@/agent/runtime/bridges/executionRun/turnDelivery';

describe('turnDelivery', () => {
  it('defaults callers without a choice to add to turn', () => {
    expect(normalizeExecutionRunSendDelivery(undefined)).toBe('steer_if_supported');
    expect(normalizeExecutionRunSendDelivery('prompt')).toBe('prompt');
    expect(normalizeExecutionRunSendDelivery('interrupt')).toBe('interrupt');
    expect(normalizeExecutionRunSendDelivery('steer_if_supported')).toBe('steer_if_supported');
    expect(normalizeExecutionRunSendDelivery('steer')).toBe('steer');
    expect(normalizeExecutionRunSendDelivery('nope')).toBe('steer_if_supported');
  });

  it('resolves in-flight actions deterministically', () => {
    expect(resolveInFlightDeliveryAction({ delivery: 'prompt', hasSteer: true })).toBe('wait');
    expect(resolveInFlightDeliveryAction({ delivery: 'steer_if_supported', hasSteer: true })).toBe('steer');
    expect(resolveInFlightDeliveryAction({ delivery: 'steer_if_supported', hasSteer: false })).toBe('wait');
    expect(resolveInFlightDeliveryAction({ delivery: 'steer', hasSteer: false })).toBe('steer_unavailable');
    expect(resolveInFlightDeliveryAction({ delivery: 'interrupt', hasSteer: true })).toBe('cancel_and_send');
  });

  it('detects abort-like errors', () => {
    expect(isAbortLikeError(new Error('aborted'))).toBe(true);
    expect(isAbortLikeError(new Error('Cancelled by user'))).toBe(true);
    expect(isAbortLikeError(new Error('boom'))).toBe(false);

    const abortErr = Object.assign(new Error('anything'), { name: 'AbortError' });
    expect(isAbortLikeError(abortErr)).toBe(true);
  });
});
