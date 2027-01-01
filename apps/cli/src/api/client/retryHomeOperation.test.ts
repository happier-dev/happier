import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import { AxiosError, AxiosHeaders } from 'axios';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { exchangeAfterHomeReconnect, readAfterHomeReconnect, retryHomeOperation, type HomeReadConnection } from './retryHomeOperation';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function homeConnection() {
  type State = ReturnType<HomeReadConnection['read']>;
  let state: State = { phase: 'online', lastConnectedAt: 1 };
  const listeners = new Set<(state: State) => void>();
  const connection: HomeReadConnection = {
    read: () => state,
    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },
  };
  return {
    connection,
    change(next: State) {
      state = next;
      for (const listener of listeners) listener(next);
    },
  };
}

describe('startup Home read recovery', () => {
  const backoffMs = DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs;
  const reset = Object.assign(new Error('HTTP connection reset'), { code: 'ECONNRESET' });

  it('retries a reset after the existing backoff when the socket stays online', async () => {
    vi.useFakeTimers();
    const home = homeConnection();
    const controller = new AbortController();
    const read = vi.fn().mockRejectedValueOnce(reset).mockResolvedValue('ready');
    const result = readAfterHomeReconnect(home.connection, controller.signal, read);
    void result.catch(() => {});
    try {
      await vi.advanceTimersByTimeAsync(backoffMs - 1);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(2);
      await expect(result).resolves.toBe('ready');
    } finally {
      controller.abort();
      await result.catch(() => {});
    }
  });

  it('backs off persistent HTTP resets, waits through an offline transition, and stops on cancellation', async () => {
    vi.useFakeTimers();
    const home = homeConnection();
    const controller = new AbortController();
    const read = vi.fn().mockRejectedValue(reset);
    const result = readAfterHomeReconnect(home.connection, controller.signal, read);
    void result.catch(() => {});
    try {
      await vi.advanceTimersByTimeAsync(backoffMs * 2);
      expect(read).toHaveBeenCalledTimes(3);
      home.change({ phase: 'offline' });
      await vi.advanceTimersByTimeAsync(backoffMs * 2);
      expect(read).toHaveBeenCalledTimes(3);
      home.change({ phase: 'online', lastConnectedAt: 2 });
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(4);
      controller.abort();
      await expect(result).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(backoffMs * 2);
      expect(read).toHaveBeenCalledTimes(4);
    } finally {
      controller.abort();
      await result.catch(() => {});
    }
  });
});

describe.each([
  { name: 'startup read', exchange: readAfterHomeReconnect },
  { name: 'exact exchange', exchange: exchangeAfterHomeReconnect },
])('$name during HTTP interruption', ({ exchange }) => {
  it.each([
    { name: 'connection reset', error: Object.assign(new Error('HTTP connection reset'), { code: 'ECONNRESET' }) },
    { name: 'timeout', error: Object.assign(new Error('HTTP request timed out'), { code: 'ETIMEDOUT' }) },
    ...[502, 503, 504].map(status => ({ name: `proxy HTTP ${status}`, error: createHttpStatusError(status, 'Home unavailable') })),
  ])('repeats after $name with the managed connection still online', async ({ error }) => {
    vi.useFakeTimers();
    const home = homeConnection();
    const controller = new AbortController();
    const request = vi.fn().mockRejectedValueOnce(error).mockResolvedValue('recorded');
    const result = exchange(home.connection, controller.signal, request);
    void result.catch(() => {});
    try {
      await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs);
      expect(request).toHaveBeenCalledTimes(2);
      await expect(result).resolves.toBe('recorded');
    } finally {
      controller.abort();
      await result.catch(() => {});
    }
  });

  it.each([
    { name: 'plain HTTP 500', error: createHttpStatusError(500, 'Internal error') },
    { name: 'HTTP 503 with a carried refusal', error: createHttpStatusError(503, 'Home refused', 'transaction_unavailable') },
    { name: 'HTTP 503 with a JSON refusal', error: new AxiosError('Home refused', 'ERR_BAD_RESPONSE', undefined, undefined, {
      status: 503, statusText: 'Service Unavailable', data: { error: 'transaction_unavailable' },
      headers: {}, config: { headers: new AxiosHeaders() },
    }) },
  ])('propagates $name immediately', async ({ error }) => {
    vi.useFakeTimers();
    const home = homeConnection();
    const controller = new AbortController();
    const request = vi.fn().mockRejectedValueOnce(error).mockResolvedValue('should not run');
    const rejection = vi.fn();
    const result = exchange(home.connection, controller.signal, request).catch(rejection);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(rejection).toHaveBeenCalledWith(error);
      expect(request).toHaveBeenCalledOnce();
    } finally {
      controller.abort();
      await result;
    }
  });
});

describe('post-claim Home recovery', () => {
  it('redelivers repeatable work until success within a cancellable operation without a separate deadline', async () => {
    const controller = new AbortController();
    const request = vi.fn().mockRejectedValueOnce(createHttpStatusError(503, 'Home unavailable')).mockResolvedValue('recorded');
    await expect(retryHomeOperation({ signal: controller.signal, pollIntervalMs: 0 }, request)).resolves.toBe('recorded');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 409])('does not replay an authoritative refusal (HTTP %s)', async status => {
    const refusal = createHttpStatusError(status, 'Home refused enrollment');
    // Substitute only the Home request boundary; the retry policy is real.
    const request = vi.fn(async () => { throw refusal; });
    await expect(retryHomeOperation({ deadlineMs: Date.now() + 60_000, pollIntervalMs: 1000 }, request))
      .rejects.toBe(refusal);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('uses the remaining lifetime and preserves the last Home failure when it expires', async () => {
    // Vitest's global fake timers do not advance node:timers/promises. Keep
    // that real boundary and control only the clock observed by the owner.
    let nowMs = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    const unavailable = createHttpStatusError(503, 'Home unavailable');
    const request = vi.fn(async () => { nowMs += 2; throw unavailable; });
    await expect(retryHomeOperation({ deadlineMs: 3, pollIntervalMs: 1000 }, request))
      .rejects.toBe(unavailable);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('cancels recovery without dispatching another Home request', async () => {
    const controller = new AbortController();
    const request = vi.fn(async () => {
      controller.abort();
      throw createHttpStatusError(503, 'Home unavailable');
    });
    await expect(retryHomeOperation({ deadlineMs: Date.now() + 60_000,
      pollIntervalMs: 1000, signal: controller.signal }, request)).rejects.toMatchObject({ name: 'AbortError' });
    expect(request).toHaveBeenCalledTimes(1);
  });
});
