import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createManagedEndpointSupervisor } from './createManagedEndpointSupervisor.js';
import { DEFAULT_MANAGED_CONNECTION_POLICY } from './defaultManagedConnectionPolicy.js';
import { buildRetryLaterProbeResultFromResponse, parseRetryAfterMs } from './retryLaterProbeResult.js';

const NOW = Date.UTC(2026, 11, 23);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

it.each([
  ['a short wait', '2', 2_000],
  ['a year', '31536000', 60_000],
  ['more seconds than a number holds exactly', '9'.repeat(30), 60_000],
  ['a date a year ahead', new Date(NOW + 365 * 86_400_000).toUTCString(), 60_000],
  ['a date in the past', new Date(NOW - 1_000).toUTCString(), undefined],
  ['a negative wait', '-5', undefined],
  ['zero', '0', undefined],
  ['an unreadable value', 'soon', undefined],
])('reads %s', (_name, value, expected) => {
  expect(parseRetryAfterMs(new Headers({ 'Retry-After': value }))).toBe(expected);
});

it('asks again after the longest retry step when the answer announces a wait no timer can hold', async () => {
  const probeReadiness = vi.fn(async () => buildRetryLaterProbeResultFromResponse(
    { headers: new Headers({ 'Retry-After': '31536000' }) }, 'busy'));
  const supervisor = createManagedEndpointSupervisor({ ...DEFAULT_MANAGED_CONNECTION_POLICY, probeReadiness });
  await supervisor.start();

  await vi.advanceTimersByTimeAsync(59_999);
  expect(probeReadiness).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(probeReadiness).toHaveBeenCalledTimes(2);
  await supervisor.stop();
});
