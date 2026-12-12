import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanceledError } from 'axios';
import { buildProviderAccountUsageRecordId, type ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';
import { UsageLimitRecoveryScheduler } from './UsageLimitRecoveryScheduler';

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
      pendingResetStarts: { withSession: async (_sessionId, run) => {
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

  it.each([
    { pass: 'incumbent', phase: 'quota read', reads: 3 },
    { pass: 'follow-up', phase: 'quota read', reads: 4 },
    { pass: 'follow-up', phase: 'requester currentness', reads: 3 },
    { pass: 'follow-up', phase: 'source authority HTTP', reads: 3 },
    { pass: 'follow-up', phase: 'issued release refusal', reads: 3 },
  ] as const)('keeps the independent Pending wake outcome during $phase cancellation in the $pass', async ({ pass, phase, reads }) => {
    vi.useFakeTimers(); vi.setSystemTime(500);
    const previous = snapshot(500, 1_000);
    const current = snapshot(1_000, 2_000);
    const reset = { source: { ref: { service: { pluginId: 'example', localId: 'service' }, accountId: 'account' }, bindingKind: 'account' } as const,
      recordId: previous.recordId, meterId: 'window', witness: { id: 'history', observedAtMs: 500 } };
    const incumbentRead = Promise.withResolvers<void>();
    const finishIncumbent = Promise.withResolvers<void>();
    const quotaEntered = Promise.withResolvers<void>();
    const finishQuota = Promise.withResolvers<void>();
    const quotaTick = new AbortController();
    const cancelled = new Error('quota tick cancelled');
    const cancelledHttp = new CanceledError('quota source authority read cancelled');
    const releaseRefused = Object.assign(new Error('authority_unavailable'), { code: 'authority_unavailable' });
    const released: string[] = [];
    let currentReads = 0;
    const blockQuota = async () => {
      quotaEntered.resolve();
      await finishQuota.promise;
    };
    const scheduler = new UsageLimitRecoveryScheduler({
      nowMs: () => Date.now(),
      pendingResetStarts: { withSession: async (_sessionId, run, signal) => {
        const ownedByQuotaTick = signal === quotaTick.signal;
        if (ownedByQuotaTick && phase === 'requester currentness') {
          await blockQuota();
          // The requester scope can finish without invoking its Session reader.
          if (quotaTick.signal.aborted) return;
        }
        await run({
          read: async () => released.length ? [] : [{ localId: 'pending', reset }],
          readAuthority: async () => {
            if (ownedByQuotaTick && phase === 'source authority HTTP') {
              await blockQuota();
              throw cancelledHttp;
            }
            return true;
          },
          readWitness: async () => previous,
          readCurrent: async () => {
            currentReads += 1;
            if (currentReads === 1) return previous;
            if (currentReads === 2 && pass === 'follow-up') {
              incumbentRead.resolve();
              await finishIncumbent.promise;
              return previous;
            }
            if (ownedByQuotaTick && phase === 'quota read') await blockQuota();
            return current;
          },
          release: async ({ localId }) => {
            if (ownedByQuotaTick && phase === 'issued release refusal') {
              await blockQuota();
              throw releaseRefused;
            }
            released.push(localId);
          },
        });
      } },
    });
    try {
      await scheduler.reconcilePendingResetStarts('session');
      vi.setSystemTime(1_000);
      const incumbent = pass === 'follow-up' ? scheduler.reconcilePendingResetStarts('session') : undefined;
      if (incumbent) await incumbentRead.promise;
      const tick = scheduler.reconcilePendingResetStartsForTrackedSessions(quotaTick.signal);
      if (!incumbent) await quotaEntered.promise;
      const independentSignal = incumbent ? new AbortController().signal : undefined;
      const pending = scheduler.reconcilePendingResetStarts('session', independentSignal, true);
      const settled = Promise.allSettled([tick, pending]);
      finishIncumbent.resolve();
      if (incumbent) await incumbent;
      await quotaEntered.promise;
      quotaTick.abort(cancelled);
      finishQuota.resolve();

      const [tickResult, pendingResult] = await settled;
      if (phase === 'issued release refusal') {
        expect(tickResult).toEqual({ status: 'rejected', reason: releaseRefused });
        expect(pendingResult).toEqual({ status: 'rejected', reason: releaseRefused });
        expect(released).toEqual([]);
      } else {
        expect(tickResult).toEqual({ status: 'rejected', reason: phase === 'source authority HTTP' ? cancelledHttp : cancelled });
        expect(pendingResult).toEqual({ status: 'fulfilled', value: undefined });
        expect(released).toEqual(['pending']);
      }
      expect(currentReads).toBe(reads);
    } finally {
      finishIncumbent.resolve();
      finishQuota.resolve();
      scheduler.dispose();
    }
  });

  it('only reads on Pending changes that can carry reset demand', async () => {
    const reads: string[] = [];
    const scheduler = new UsageLimitRecoveryScheduler({
      nowMs: () => 0,
      pendingResetStarts: { withSession: async sessionId => { reads.push(sessionId); } },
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
      pendingResetStarts: { withSession: async (_sessionId, run) => run({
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
    const scheduler = new UsageLimitRecoveryScheduler({ nowMs: () => Date.now(), pendingResetStarts: { withSession: async (_sessionId, run) => run({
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
    const previous = snapshot(500, 1_000);
    const reset = { source: { ref: { service: { pluginId: 'example', localId: 'service' }, accountId: 'account' }, bindingKind: 'account' } as const,
      recordId: previous.recordId, meterId: 'window', witness: { id: 'history', observedAtMs: 500 } };
    let rows = [{ localId: 'pending', reset }];
    let current = previous;
    let authorityCurrent = true;
    const released: string[] = [];
    const scheduler = new UsageLimitRecoveryScheduler({ nowMs: () => Date.now(), pendingResetStarts: { withSession: async (_sessionId, run) => run({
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
});
