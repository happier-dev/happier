import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TrackedSession } from '@/daemon/types';
import { createRestartCompletionWaiters } from './completionWaiters';
import type { PlannedRunnerRestartIntent } from './types';

const tracked: TrackedSession = { pid: 42, startedBy: 'daemon', happySessionId: 'sess-1' };
const intent = { reason: 'version_runtime_refresh', tracked } satisfies PlannedRunnerRestartIntent;

describe('createRestartCompletionWaiters', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lets later requests join the in-flight completion of the same runner', async () => {
    const waiters = createRestartCompletionWaiters({ timeoutMs: 60_000 });
    expect(waiters.join('sess-1', 42)).toBeNull();

    const waiter = waiters.create('sess-1', 42, intent);
    const joined = waiters.join('sess-1', 42);
    expect(waiters.join('sess-1', 43)).toBeNull();

    waiters.settle('sess-1', 42, { ok: true });

    await expect(waiter.promise).resolves.toEqual({ ok: true });
    await expect(joined).resolves.toEqual({ ok: true });
    expect(waiters.join('sess-1', 42)).toBeNull();
  });

  it('reports whether any restart completion is still pending', async () => {
    const waiters = createRestartCompletionWaiters({ timeoutMs: 60_000 });
    expect(waiters.hasPending()).toBe(false);

    const settled = waiters.create('sess-1', 42, intent);
    const cancelled = waiters.create('sess-2', 43, { reason: 'version_runtime_refresh', tracked: { ...tracked, pid: 43 } });
    expect(waiters.hasPending()).toBe(true);

    waiters.settle('sess-1', 42, { ok: true });
    await settled.promise;
    expect(waiters.hasPending()).toBe(true);

    cancelled.cancel();
    await cancelled.promise;
    expect(waiters.hasPending()).toBe(false);
  });

  it('settles the original restart from its promoted runner and lets that runner join', async () => {
    const waiters = createRestartCompletionWaiters({ timeoutMs: 60_000 });
    const waiter = waiters.create('sess-1', 42, intent);
    const promoted = { ...tracked, pid: 43 };

    waiters.transferPid('sess-1', tracked, promoted);

    expect(waiters.join('sess-1', 42)).toBeNull();
    expect(waiters.join('sess-1', 43, { ...intent, tracked: promoted })).toBe(waiter.promise);
    waiters.settle('sess-1', 43, { ok: true });
    await expect(waiter.promise).resolves.toEqual({ ok: true });
  });

  it.each(['timeout', 'cancelled_before_signal'] as const)('clears the promoted completion on %s', async (reason) => {
    vi.useFakeTimers();
    const waiters = createRestartCompletionWaiters({ timeoutMs: 1_000 });
    const waiter = waiters.create('sess-1', 42, intent);
    await vi.advanceTimersByTimeAsync(500);
    const promoted = { ...tracked, pid: 43 };
    waiters.transferPid('sess-1', tracked, promoted);

    expect(waiter.tracked).toBe(promoted);
    if (reason === 'timeout') await vi.advanceTimersByTimeAsync(500);
    else waiter.cancel();

    expect(waiters.hasPending()).toBe(false);
    expect(waiters.join('sess-1', 43)).toBeNull();
    await expect(waiter.promise).resolves.toMatchObject({
      ok: false,
      status: 'partial_failure',
      diagnostics: { respawnTerminalReason: reason },
    });
  });

  it('settles a restart that never completes as a timed-out partial failure', async () => {
    vi.useFakeTimers();
    const waiters = createRestartCompletionWaiters({ timeoutMs: 1_000 });
    const waiter = waiters.create('sess-1', 42, intent);

    await vi.advanceTimersByTimeAsync(1_000);

    await expect(waiter.promise).resolves.toEqual({
      ok: false,
      status: 'partial_failure',
      diagnostics: { respawnTerminalReason: 'timeout', timeoutMs: 1_000 },
    });
    expect(waiters.join('sess-1', 42)).toBeNull();
  });

  it('resolves joiners with the cancellation when the creator never signals', async () => {
    const waiters = createRestartCompletionWaiters({ timeoutMs: 60_000 });
    const waiter = waiters.create('sess-1', 42, intent);
    const joined = waiters.join('sess-1', 42);

    waiter.cancel();

    const cancelled = {
      ok: false,
      status: 'partial_failure',
      diagnostics: { respawnTerminalReason: 'cancelled_before_signal' },
    };
    await expect(waiter.promise).resolves.toEqual(cancelled);
    await expect(joined).resolves.toEqual(cancelled);
    expect(waiters.join('sess-1', 42)).toBeNull();
  });
});
