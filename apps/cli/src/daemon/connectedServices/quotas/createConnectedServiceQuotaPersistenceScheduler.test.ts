import { afterEach, describe, expect, it, vi } from 'vitest';

import { createKeyedBackoffTracker } from '../../../api/connection/scheduling/createKeyedBackoffTracker';
import { createConnectedServiceQuotaPersistenceScheduler } from './createConnectedServiceQuotaPersistenceScheduler';

type TestPayload = Readonly<{
  materialFingerprint: string;
  value: string;
}>;

function createDeferred<T>(): Readonly<{
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

describe('createConnectedServiceQuotaPersistenceScheduler', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function createScheduler(input: Readonly<{
    now: () => number;
    run: (key: string, payload: TestPayload) => Promise<void>;
    maxKeys?: number;
    maxConsecutiveFailures?: number;
    shouldRetry?: (error: unknown) => boolean;
    shouldPauseAfterFailure?: (error: unknown) => boolean;
    onEvent?: (event: Readonly<{ type: string; key: string; reason?: string }>) => void;
  }>) {
    return createConnectedServiceQuotaPersistenceScheduler<string, TestPayload>({
      run: input.run,
      maxConcurrent: 1,
      minKeyIntervalMs: 0,
      maxKeys: input.maxKeys ?? 10,
      maxKeyAgeMs: 60_000,
      maxPendingPayloadAgeMs: 60_000,
      maxConsecutiveFailures: input.maxConsecutiveFailures ?? 5,
      now: input.now,
      backoff: createKeyedBackoffTracker({
        baseDelayMs: 1,
        maxDelayMs: 1,
        jitterRatio: 0,
        now: input.now,
      }),
      shouldRetry: input.shouldRetry ?? (() => true),
      shouldPauseAfterFailure: input.shouldPauseAfterFailure,
      onEvent: input.onEvent,
    });
  }

  it('stops automatic retries after five retryable failures and gives each fresh same-fingerprint observation one attempt', async () => {
    vi.useFakeTimers();
    let nowMs = 0;
    const attempts: string[] = [];
    const scheduler = createScheduler({
      now: () => nowMs,
      run: async (_key, payload) => {
        attempts.push(payload.materialFingerprint);
        if (payload.materialFingerprint === 'fp-old') throw new Error('retryable');
      },
    });

    expect(scheduler.enqueue('profile', { materialFingerprint: 'fp-old', value: 'first' }).type).toBe('accepted');
    await vi.advanceTimersByTimeAsync(0);
    for (let index = 1; index < 5; index += 1) {
      nowMs += 1;
      await vi.advanceTimersByTimeAsync(1);
    }

    expect(attempts).toEqual(['fp-old', 'fp-old', 'fp-old', 'fp-old', 'fp-old']);
    nowMs += 10;
    await vi.advanceTimersByTimeAsync(10);
    expect(attempts).toHaveLength(5);

    expect(scheduler.enqueue('profile', { materialFingerprint: 'fp-old', value: 'same-material' }).type).toBe('accepted');
    await vi.advanceTimersByTimeAsync(0);
    nowMs += 10;
    await vi.advanceTimersByTimeAsync(10);
    // The fresh observation failed once and is paused again without automatic retries.
    expect(attempts).toEqual(['fp-old', 'fp-old', 'fp-old', 'fp-old', 'fp-old', 'fp-old']);

    expect(scheduler.enqueue('profile', { materialFingerprint: 'fp-new', value: 'changed-material' }).type).toBe('accepted');
    nowMs += 1;
    await vi.advanceTimersByTimeAsync(1);

    expect(attempts).toEqual(['fp-old', 'fp-old', 'fp-old', 'fp-old', 'fp-old', 'fp-old', 'fp-new']);
  });

  it('writes an unchanged observation once the relay recovers after the retry budget paused it', async () => {
    vi.useFakeTimers();
    let nowMs = 0;
    let relayUp = false;
    const writes: string[] = [];
    const scheduler = createScheduler({
      now: () => nowMs,
      run: async (_key, payload) => {
        if (!relayUp) throw new Error('relay unavailable');
        writes.push(payload.value);
      },
    });

    scheduler.enqueue('profile', { materialFingerprint: 'fp', value: 'first-read' });
    await vi.advanceTimersByTimeAsync(0);
    for (let index = 1; index < 5; index += 1) {
      nowMs += 1;
      await vi.advanceTimersByTimeAsync(1);
    }

    relayUp = true;
    expect(scheduler.enqueue('profile', { materialFingerprint: 'fp', value: 'next-read' }).type).toBe('accepted');
    await vi.advanceTimersByTimeAsync(0);

    expect(writes).toEqual(['next-read']);
  });

  it('lets a newer same-fingerprint observation replace a retry that is still pending', async () => {
    vi.useFakeTimers();
    let nowMs = 0;
    let failNext = true;
    const writes: string[] = [];
    const scheduler = createScheduler({
      now: () => nowMs,
      run: async (_key, payload) => {
        if (failNext) {
          failNext = false;
          throw new Error('retryable');
        }
        writes.push(payload.value);
      },
    });

    scheduler.enqueue('profile', { materialFingerprint: 'fp', value: 'older-capture' });
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.hasPendingWork('profile')).toBe(true);

    expect(scheduler.enqueue('profile', { materialFingerprint: 'fp', value: 'newer-capture' }).type).toBe('coalesced');
    const flushed = scheduler.flushAll(1_000);
    nowMs += 1;
    await vi.runAllTimersAsync();

    await expect(flushed).resolves.toEqual({ timedOut: false, drained: true });
    expect(writes).toEqual(['newer-capture']);
  });

  it('reports a resumed write evicted before it starts and does not force the next payload', async () => {
    vi.useFakeTimers();
    let nowMs = 0;
    const busy = createDeferred<void>();
    const events: string[] = [];
    const attempts: string[] = [];
    const scheduler = createScheduler({
      now: () => nowMs,
      maxKeys: 2,
      maxConsecutiveFailures: 2,
      onEvent: (event) => {
        if (event.type === 'suppressed') events.push(`${event.key}:${event.reason}`);
      },
      run: async (key, payload) => {
        if (key === 'busy') {
          await busy.promise;
          return;
        }
        attempts.push(payload.value);
        throw new Error('retryable');
      },
    });
    try {
      scheduler.enqueue('profile', { materialFingerprint: 'fp-a', value: 'a' });
      await vi.advanceTimersByTimeAsync(0);
      nowMs += 1;
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toEqual(['a', 'a']);

      nowMs += 1;
      scheduler.enqueue('busy', { materialFingerprint: 'busy', value: 'busy' });
      await vi.advanceTimersByTimeAsync(0);
      nowMs += 1;
      expect(scheduler.resumePendingKey('profile')).toBe(true);
      nowMs += 1;
      scheduler.enqueue('other', { materialFingerprint: 'other', value: 'other' });

      expect(events).toContain('profile:max_keys');

      busy.resolve();
      await vi.advanceTimersByTimeAsync(0);
      scheduler.cancelKey('other');
      attempts.length = 0;
      nowMs += 1;
      scheduler.enqueue('profile', { materialFingerprint: 'fp-b', value: 'b' });
      await vi.advanceTimersByTimeAsync(0);
      nowMs += 1;
      await vi.advanceTimersByTimeAsync(1);

      // An ordinary write keeps its own retry budget.
      expect(attempts).toEqual(['b', 'b']);
    } finally {
      scheduler.dispose();
    }
  });

  it('allows an explicit flush to retry the paused payload once', async () => {
    vi.useFakeTimers();
    let nowMs = 0;
    let shouldFail = true;
    const attempts: string[] = [];
    const scheduler = createScheduler({
      now: () => nowMs,
      run: async (_key, payload) => {
        attempts.push(payload.value);
        if (shouldFail) throw new Error('retryable');
      },
    });

    scheduler.enqueue('profile', { materialFingerprint: 'fp', value: 'initial' });
    await vi.advanceTimersByTimeAsync(0);
    for (let index = 1; index < 5; index += 1) {
      nowMs += 1;
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(attempts).toEqual(['initial', 'initial', 'initial', 'initial', 'initial']);

    shouldFail = false;
    const flushedPromise = scheduler.flushKey('profile', 1_000);
    await vi.runAllTimersAsync();
    const flushed = await flushedPromise;

    expect(flushed).toBe(true);
    expect(attempts).toEqual(['initial', 'initial', 'initial', 'initial', 'initial', 'initial']);
  });

  it('resumes the same paused write after another key releases capacity', async () => {
    vi.useFakeTimers();
    let unavailable = true;
    const releaseCapacity = createDeferred<void>();
    const writes: string[] = [];
    const scheduler = createScheduler({
      now: () => Date.now(), maxKeys: 1, maxConsecutiveFailures: 1,
      run: async (key, payload) => {
        if (key === 'other') await releaseCapacity.promise;
        else if (unavailable) throw new Error('relay unavailable');
        writes.push(payload.value);
      },
    });
    try {
      scheduler.enqueue('profile', { materialFingerprint: 'fp', value: 'original' });
      await vi.advanceTimersByTimeAsync(0);
      scheduler.enqueue('other', { materialFingerprint: 'other', value: 'held' });
      scheduler.resumePendingKey('profile');
      releaseCapacity.resolve();
      await vi.advanceTimersByTimeAsync(0);

      unavailable = false;
      scheduler.resumePendingKey('profile');
      await vi.advanceTimersByTimeAsync(0);
      expect(writes).toEqual(['held', 'original']);
    } finally { scheduler.dispose(); }
  });

  it('suppresses same-fingerprint work after a non-retryable failure without blocking flush', async () => {
    vi.useFakeTimers();
    let nowMs = 0;
    const attempts: string[] = [];
    const scheduler = createScheduler({
      now: () => nowMs,
      shouldRetry: () => false,
      run: async (_key, payload) => {
        attempts.push(payload.value);
        throw new Error('non-retryable');
      },
    });

    expect(scheduler.enqueue('profile', { materialFingerprint: 'fp-old', value: 'first' }).type).toBe('accepted');
    await vi.runAllTimersAsync();
    expect(attempts).toEqual(['first']);

    expect(scheduler.enqueue('profile', { materialFingerprint: 'fp-old', value: 'same-material' })).toEqual({
      type: 'suppressed',
      reason: 'paused_after_nonretryable_failure',
    });
    const flushed = scheduler.flushAll(25);
    await vi.advanceTimersByTimeAsync(25);
    await expect(flushed).resolves.toEqual({ timedOut: false, drained: true });
    expect(attempts).toEqual(['first']);

    expect(scheduler.enqueue('profile', { materialFingerprint: 'fp-new', value: 'changed-material' }).type).toBe('accepted');
    await vi.runAllTimersAsync();
    expect(attempts).toEqual(['first', 'changed-material']);
  });

  it('does not pause same-fingerprint work when a non-retryable failure is explicitly non-pausing', async () => {
    vi.useFakeTimers();
    let nowMs = 0;
    let shouldFail = true;
    const attempts: string[] = [];
    const nonPausingError = new Error('mode unavailable');
    const scheduler = createScheduler({
      now: () => nowMs,
      shouldRetry: (error) => error !== nonPausingError,
      shouldPauseAfterFailure: (error) => error !== nonPausingError,
      maxConsecutiveFailures: 1,
      run: async (_key, payload) => {
        attempts.push(payload.value);
        if (shouldFail) throw nonPausingError;
      },
    });

    expect(scheduler.enqueue('profile', { materialFingerprint: 'fp', value: 'initial' }).type).toBe('accepted');
    await vi.runAllTimersAsync();
    expect(attempts).toEqual(['initial']);

    shouldFail = false;
    expect(scheduler.enqueue('profile', { materialFingerprint: 'fp', value: 'same-material' }).type).toBe('accepted');
    await vi.runAllTimersAsync();

    expect(attempts).toEqual(['initial', 'same-material']);
  });

  it('reports timeout state when in-flight persistence has not drained', async () => {
    vi.useFakeTimers();
    let nowMs = 0;
    const never = createDeferred<void>();
    const scheduler = createScheduler({
      now: () => nowMs,
      run: async () => {
        await never.promise;
      },
    });

    scheduler.enqueue('profile', { materialFingerprint: 'fp', value: 'initial' });
    const flushed = scheduler.flushAll(25);
    await vi.advanceTimersByTimeAsync(25);

    await expect(flushed).resolves.toEqual({ timedOut: true, drained: false });
  });

  it('bounds paused same-fingerprint payload retention by maxKeys', async () => {
    vi.useFakeTimers();
    let nowMs = 0;
    const scheduler = createScheduler({
      now: () => nowMs,
      maxKeys: 3,
      maxConsecutiveFailures: 1,
      run: async () => {
        throw new Error('retryable');
      },
    });

    for (let index = 0; index < 10; index += 1) {
      scheduler.enqueue(`profile-${index}`, { materialFingerprint: `fp-${index}`, value: `value-${index}` });
      await vi.runAllTimersAsync();
      nowMs += 1;
    }

    expect(scheduler.getStats().retainedKeyCount).toBeLessThanOrEqual(3);
  });
});
