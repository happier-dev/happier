import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildProviderAccountUsageRecordId, type ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';
import { UsageLimitRecoveryScheduler } from './UsageLimitRecoveryScheduler';

vi.mock('node:timers', async load => ({
  ...await load<typeof import('node:timers')>(),
  setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
  clearTimeout: (timer: Parameters<typeof clearTimeout>[0]) => globalThis.clearTimeout(timer),
}));

const noTimedHolds = { readTimed: async () => [], releaseTimed: async () => { throw new Error('Nothing is held here'); } };

function snapshot(at: number, resetsAt: number): ProviderAccountUsageSnapshotV1 {
  const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account', quotaScope: 'account' } as const;
  return {
    v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'test',
    accountSubject: { kind: 'providerSubject', id: 'account' }, observedAtMs: at, fetchedAtMs: at,
    staleAfterMs: 1_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
    meters: [{ meterId: 'window', label: 'Window', used: 50, limit: 100, unit: 'requests',
      utilizationPct: 50, resetsAt, windowDurationMs: 1_000, status: 'ok', details: {} }],
  };
}

describe('UsageLimitRecoveryScheduler Pending reset demand', () => {
  afterEach(() => vi.useRealTimers());

  it('coalesces a burst of concurrent pending reset wakes into one follow-up read', async () => {
    let enterSession: (() => void) | undefined;
    let releaseSession: (() => void) | undefined;
    const entered = new Promise<void>(resolve => { enterSession = resolve; });
    const released = new Promise<void>(resolve => { releaseSession = resolve; });
    let passes = 0;
    const scheduler = new UsageLimitRecoveryScheduler({
      nowMs: () => 0,
      pendingResetStarts: { ...noTimedHolds, withSession: async (_sessionId, run) => {
        passes++;
        enterSession?.();
        await released;
        await run({
          read: async () => [],
          readAuthority: async () => true,
          readWitness: async () => null,
          readCurrent: async () => null,
          release: async () => {},
        });
      } },
    });
    try {
      const first = scheduler.reconcilePendingResetStarts('session');
      await entered;
      const following = Array.from({ length: 5 }, () => scheduler.reconcilePendingResetStarts('session'));
      releaseSession?.();
      await first;
      await Promise.all(following);
      expect(passes).toBe(2);
    } finally { releaseSession?.(); scheduler.dispose(); }
  });

  it('only reads on Pending changes that can carry reset demand', async () => {
    const reads: string[] = [];
    const scheduler = new UsageLimitRecoveryScheduler({
      nowMs: () => 0,
      pendingResetStarts: { ...noTimedHolds, withSession: async sessionId => { reads.push(sessionId); } },
    });
    try {
      await scheduler.reconcilePendingResetStarts('ordinary-send', undefined, false);
      await scheduler.reconcilePendingResetStarts('reset', undefined, true);
      await scheduler.reconcilePendingResetStarts('older-home');
      expect(reads).toEqual(['reset', 'older-home']);
    } finally { scheduler.dispose(); }
  });

  it.each([1_000, 2_000, 3_000])('releases the original Pending hold at fresh window %s, including after a missed reset and billing renewal', async resumedAt => {
    vi.useFakeTimers(); vi.setSystemTime(500);
    const subscription = { status: 'subscribed' as const, renewal: 'on' as const,
      observedAtMs: 500, staleAfterMs: 1_000, currentPeriodEndAtMs: 2_500 };
    const previous = { ...snapshot(500, 1_000), planLabel: 'Pro', subscription };
    const reset = { source: { ref: { service: { pluginId: 'example', localId: 'service' }, accountId: 'account' }, bindingKind: 'account' } as const,
      recordId: previous.recordId, meterId: 'window', witness: { id: 'history', observedAtMs: 500 } };
    let rows = [{ localId: 'pending', reset }];
    let current = previous;
    const released: string[] = [];
    const resumed: string[] = [];
    const scheduler = new UsageLimitRecoveryScheduler({
      nowMs: () => Date.now(), resume: async () => { resumed.push('resume'); },
      pendingResetStarts: { ...noTimedHolds, withSession: async (_sessionId, run) => run({
        read: async () => rows,
        readAuthority: async () => true,
        readWitness: async () => previous,
        readCurrent: async () => current,
        release: async ({ localId }) => { released.push(localId); rows = []; },
      }) },
    });
    await scheduler.reconcilePendingResetStarts('session');
    await vi.advanceTimersByTimeAsync(500);
    expect(released).toEqual([]);
    vi.setSystemTime(resumedAt);
    current = { ...snapshot(resumedAt, resumedAt + 1_000), planLabel: previous.planLabel,
      subscription: { ...subscription, observedAtMs: resumedAt,
        currentPeriodEndAtMs: resumedAt >= subscription.currentPeriodEndAtMs ? 9_000 : subscription.currentPeriodEndAtMs } };
    await scheduler.reconcilePendingResetStartsForTrackedSessions();
    expect(released).toEqual(['pending']);
    expect(resumed).toEqual([]);
    expect(scheduler.read('session')).toBeNull();
    await scheduler.reconcilePendingResetStarts('session');
    expect(released).toEqual(['pending']);
    scheduler.dispose();
  });

  it.each(['retired', 'expired', 'stale'] as const)('does not release when %s while reading the current quota', async reason => {
    vi.useFakeTimers(); vi.setSystemTime(1_000);
    const previous = snapshot(500, 1_000);
    const current = snapshot(1_000, 2_000);
    current.staleAfterMs = reason === 'expired' ? 10_000 : reason === 'stale' ? 100 : 1_000;
    const reset = { source: { ref: { service: { pluginId: 'example', localId: 'service' }, accountId: 'account' }, bindingKind: 'account' } as const,
      recordId: previous.recordId, meterId: 'window', witness: { id: 'history', observedAtMs: 500 } };
    let enterAuthority: (() => void) | undefined;
    let releaseAuthority: (() => void) | undefined;
    const authorityEntered = new Promise<void>(resolve => { enterAuthority = resolve; });
    const released: string[] = [];
    const scheduler = new UsageLimitRecoveryScheduler({ nowMs: () => Date.now(), pendingResetStarts: { ...noTimedHolds, withSession: async (_sessionId, run) => run({
      read: async () => [{ localId: 'pending', reset }], readAuthority: async () => true,
      readWitness: async () => previous,
      readCurrent: async () => {
        enterAuthority?.();
        await new Promise<void>(resolve => { releaseAuthority = resolve; });
        return current;
      },
      release: async ({ localId }) => { released.push(localId); },
    }) } });
    try {
      const reconciling = scheduler.reconcilePendingResetStarts('session');
      await authorityEntered;
      if (reason === 'retired') scheduler.dispose();
      else vi.setSystemTime(reason === 'expired' ? 2_000 : 1_200);
      releaseAuthority?.();
      await reconciling;
      expect(released).toEqual([]);
    } finally { releaseAuthority?.(); scheduler.dispose(); }
  });

  it.each(['withdrawn', 'stale', 'changed_window', 'expired_next_window', 'changed_entitlement', 'changed_denominator', 'unavailable_meter', 'wrong_witness', 'authority_lost', 'retired'] as const)('withholds release for %s demand', async reason => {
    vi.useFakeTimers(); vi.setSystemTime(500);
    const previous = { ...snapshot(500, 1_000), planLabel: 'first' };
    const reset = { source: { ref: { service: { pluginId: 'example', localId: 'service' }, accountId: 'account' }, bindingKind: 'account' } as const,
      recordId: previous.recordId, meterId: 'window', witness: { id: 'history', observedAtMs: 500 } };
    let rows = [{ localId: 'pending', reset }];
    let current: ProviderAccountUsageSnapshotV1 = previous;
    let authorityCurrent = true;
    const released: string[] = [];
    const scheduler = new UsageLimitRecoveryScheduler({ nowMs: () => Date.now(), pendingResetStarts: { ...noTimedHolds, withSession: async (_sessionId, run) => run({
      read: async () => rows, readWitness: async () => reason === 'wrong_witness' ? { ...previous, fetchedAtMs: 501 } : previous, readCurrent: async () => current,
      readAuthority: async () => authorityCurrent,
      release: async ({ localId }) => { released.push(localId); },
    }) } });
    await scheduler.reconcilePendingResetStarts('session');
    current = snapshot(reason === 'stale' ? 0 : 1_000, reason === 'changed_window' ? 3_000 : 2_000);
    if (reason === 'expired_next_window') { current.staleAfterMs = 10_000; vi.setSystemTime(2_000); }
    if (reason === 'changed_entitlement') current.planLabel = 'different';
    if (reason === 'changed_denominator') current.meters[0]!.limit = 200;
    if (reason === 'unavailable_meter') current.meters[0]!.status = 'unavailable';
    if (reason === 'withdrawn') rows = [];
    if (reason === 'authority_lost') authorityCurrent = false;
    if (reason === 'retired') scheduler.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(released).toEqual([]);
    scheduler.dispose();
  });

  it('still waits for its own person\'s hold when the Home can\'t name other people\'s, but not after a cancellation', async () => {
    vi.useFakeTimers(); vi.setSystemTime(500);
    let current = snapshot(500, 1_000);
    const reset = { source: { ref: { service: { pluginId: 'example', localId: 'service' }, accountId: 'account' }, bindingKind: 'account' } as const,
      recordId: current.recordId, meterId: 'window', witness: { id: 'history', observedAtMs: 500 } };
    const witness = current;
    const errors: unknown[] = []; const released: string[] = []; const opened: string[] = [];
    const failure = new Error('unknown event');
    let cancelled: AbortController | undefined;
    const scheduler = new UsageLimitRecoveryScheduler({ nowMs: () => Date.now(), pendingResetStarts: { ...noTimedHolds,
      readTimed: async () => { cancelled?.abort(); throw failure; }, onError: error => { errors.push(error); },
      withSession: async (sessionId, run) => { opened.push(sessionId); await run({ read: async () => [{ localId: 'own', reset }], readAuthority: async () => true,
        readWitness: async () => witness, readCurrent: async () => current, release: async ({ localId }) => { released.push(localId); } }); } } });
    try {
      cancelled = new AbortController();
      await expect(scheduler.reconcilePendingResetStarts('session', cancelled.signal, true)).rejects.toMatchObject({ name: 'AbortError' });
      expect({ opened, errors }).toEqual({ opened: [], errors: [] });
      cancelled = undefined;
      await scheduler.reconcilePendingResetStarts('session', undefined, true);
      expect(errors).toEqual([failure]);
      current = snapshot(1_000, 2_000);
      await vi.advanceTimersByTimeAsync(500);
      expect(released).toEqual(['own']);
    } finally { scheduler.dispose(); }
  });

  it('goes by the time alone for messages other people hold here, and asks the Home again before it repeats a failed release', async () => {
    vi.useFakeTimers(); vi.setSystemTime(500);
    let held = [{ sessionId: 'guest', localId: 'cancelled', resetAtMs: 1_000 }, { sessionId: 'guest', localId: 'kept', resetAtMs: 1_000 },
      { sessionId: 'other-guest', localId: 'later', resetAtMs: 9_000 }];
    const asked: unknown[] = []; const released: string[] = []; const errors: unknown[] = [];
    let online = false;
    const scheduler = new UsageLimitRecoveryScheduler({ nowMs: () => Date.now(), pendingResetStarts: {
      withSession: async sessionId => { throw new Error(`opened ${sessionId}`); },
      readTimed: async sessionId => { asked.push(sessionId); return held.filter(hold => !sessionId || hold.sessionId === sessionId); },
      releaseTimed: async ({ localId }) => { if (!online) throw new Error('offline'); released.push(localId); },
      onError: error => { errors.push(error); } } });
    try {
      await scheduler.reconcileTimedPendingResetStarts();
      await scheduler.reconcilePendingResetStarts('guest', undefined, true);
      expect(asked).toEqual([undefined, 'guest']);
      await vi.advanceTimersByTimeAsync(499);
      await scheduler.reconcilePendingResetStartsForTrackedSessions();
      expect({ errors, asked: asked.length }).toEqual({ errors: [], asked: 2 });
      await vi.advanceTimersByTimeAsync(60);
      expect(errors).toHaveLength(2);
      held = held.slice(1); online = true;
      await scheduler.reconcilePendingResetStartsForTrackedSessions();
      expect(released).toEqual(['kept']);
      await scheduler.reconcilePendingResetStartsForTrackedSessions();
      expect(asked).toHaveLength(3);
    } finally { scheduler.dispose(); }
    held = []; await vi.advanceTimersByTimeAsync(20_000);
    expect(released).toEqual(['kept']);
  });
});
