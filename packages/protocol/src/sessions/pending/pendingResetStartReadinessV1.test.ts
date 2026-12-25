import { describe, expect, it } from 'vitest';
import { buildProviderAccountUsageRecordId, type ProviderAccountUsageSnapshotV1 } from '../../connect/providerAccountUsagePrimitives.js';
import { evaluatePendingResetStartReadinessV1, evaluatePendingResetStartAdmissionV1 } from './pendingResetStartReadinessV1.js';

function snapshot(at: number, resetAt: number): ProviderAccountUsageSnapshotV1 {
  const recordKey = { providerId: 'test', accountSubjectId: 'account', subjectKind: 'account', quotaScope: 'account' } as const;
  return { v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'test',
    accountSubject: { kind: 'providerSubject', id: 'account' }, observedAtMs: at, fetchedAtMs: at,
    staleAfterMs: 1_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
    meters: [{ meterId: 'window', label: 'Window', used: 50, limit: 100, unit: 'requests',
      utilizationPct: 50, resetsAt: resetAt, windowDurationMs: 1_000, status: 'ok', details: {} }] };
}

function readinessInput() {
  const witness = snapshot(500, 1_000);
  const reset = { source: { ref: { service: { pluginId: 'example', localId: 'service' }, accountId: 'account' }, bindingKind: 'account' } as const,
    recordId: witness.recordId, meterId: 'window', witness: { id: 'history', observedAtMs: 500 } };
  return { reset, witness, current: snapshot(1_000, 2_000), nowMs: 1_000, authorityCurrent: true };
}

describe('Pending reset start readiness', () => {
  it('uses the witnessed reset clock for waking and canonical windows for jittered observations', () => {
    const input = readinessInput();
    const witness = snapshot(500, 1_100);
    const current = snapshot(750, 1_020);
    expect(evaluatePendingResetStartAdmissionV1({ ...input, witness, current, nowMs: 750 })).toEqual({ status: 'available', resetAtMs: 1_100 });
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness, current, nowMs: 750 }))
      .toEqual({ status: 'waiting', reason: 'before_reset', nextCheckAtMs: 1_100 });
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness, current: snapshot(1_100, 1_900), nowMs: 1_100 }))
      .toEqual({ status: 'ready' });
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness, current: snapshot(1_100, 1_200), nowMs: 1_100 }))
      .toEqual({ status: 'waiting', reason: 'window_changed' });
  });
  it('keeps an old hold pinned through jitter, but distinguishes an early reset and the next five-hour window', () => {
    const input = readinessInput();
    const duration = 18_000_000;
    const resetAtMs = 2 * duration;
    const at = resetAtMs - 10_000;
    const read = (observedAtMs: number, resetsAt: number): ProviderAccountUsageSnapshotV1 => {
      const reading = snapshot(observedAtMs, resetsAt);
      return { ...reading, meters: reading.meters.map(meter => ({ ...meter, windowDurationMs: duration })) };
    };
    const witness = read(at, resetAtMs);
    const held = { ...input, witness, reset: { ...input.reset, witness: { ...input.reset.witness, observedAtMs: at } } };
    expect(evaluatePendingResetStartReadinessV1({ ...held, nowMs: resetAtMs - 1_000,
      current: read(resetAtMs - 1_000, resetAtMs + 4_000) }))
      .toEqual({ status: 'waiting', reason: 'before_reset', nextCheckAtMs: resetAtMs });
    expect(evaluatePendingResetStartReadinessV1({ ...held, nowMs: resetAtMs,
      current: read(resetAtMs, resetAtMs + 4_000) })).toEqual({ status: 'waiting', reason: 'window_changed' });
    const early = read(resetAtMs - 4_000, resetAtMs - 4_000 + duration);
    expect(evaluatePendingResetStartAdmissionV1({ ...held, nowMs: early.observedAtMs, current: early }))
      .toEqual({ status: 'unavailable', reason: 'window_changed' });
    expect(evaluatePendingResetStartReadinessV1({ ...held, nowMs: resetAtMs,
      current: read(resetAtMs, resetAtMs - 4_000 + duration) })).toEqual({ status: 'ready' });
    expect(evaluatePendingResetStartReadinessV1({ ...held, nowMs: resetAtMs + 1_000,
      current: read(resetAtMs + 1_000, resetAtMs + 1_000 + duration) })).toEqual({ status: 'ready' });
  });

  it('admits a new hold only for a current witnessed future window, never stale or elapsed input', () => {
    const input = readinessInput();
    expect(evaluatePendingResetStartAdmissionV1({ ...input, current: input.witness, nowMs: 750 })).toEqual({ status: 'available', resetAtMs: 1_000 });
    expect(evaluatePendingResetStartAdmissionV1({ ...input, current: { ...input.witness, staleAfterMs: 100 }, nowMs: 750 })).toMatchObject({ status: 'unavailable', reason: 'quota_stale' });
    expect(evaluatePendingResetStartAdmissionV1(input)).toMatchObject({ status: 'unavailable', reason: 'window_changed' });
    expect(evaluatePendingResetStartAdmissionV1({ ...input, current: input.witness, nowMs: 750, witness: null })).toMatchObject({ status: 'unavailable', reason: 'witness_unavailable' });
  });
  it('projects the same opened witness decision without persisting protected reset dates', () => {
    const input = readinessInput();
    const witness = input.witness;
    expect(evaluatePendingResetStartReadinessV1({ ...input, authorityCurrent: false })).toEqual({ status: 'waiting', reason: 'authority_unavailable' });
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness: null })).toEqual({ status: 'waiting', reason: 'witness_unavailable' });
    expect(evaluatePendingResetStartReadinessV1({ ...input, current: witness, nowMs: 500 })).toEqual({ status: 'waiting', reason: 'before_reset', nextCheckAtMs: 1_000 });
    expect(evaluatePendingResetStartReadinessV1({ ...input, current: witness })).toEqual({ status: 'waiting', reason: 'reset_not_observed' });
    expect(evaluatePendingResetStartReadinessV1(input)).toEqual({ status: 'ready' });
    expect(evaluatePendingResetStartReadinessV1({ ...input, current: { ...input.current, staleAfterMs: 10_000 }, nowMs: 2_000 })).toEqual({ status: 'waiting', reason: 'window_expired' });
  });
  it('refuses a historical witness from a different accepted observation', () => {
    const input = readinessInput();
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness: { ...input.witness, fetchedAtMs: 501 } })).toEqual({ status: 'waiting', reason: 'witness_unavailable' });
  });
  it('does not leave an admitted reset-start hold waiting through every fresh window after a missed reset', () => {
    const input = readinessInput();
    expect(evaluatePendingResetStartAdmissionV1({ ...input, current: input.witness, nowMs: 750 }))
      .toEqual({ status: 'available', resetAtMs: 1_000 });
    // The same hold is releasable if the device observes its intended window.
    expect(evaluatePendingResetStartReadinessV1(input)).toEqual({ status: 'ready' });

    // Recorded snapshots after sleeping through that whole window are fresh,
    // comparable observations, not stale quota or a changed entitlement.
    const resumedSnapshots = [snapshot(2_000, 3_000), snapshot(3_000, 4_000), snapshot(4_000, 5_000)];
    const resumedDecisions = resumedSnapshots.map(current => evaluatePendingResetStartReadinessV1({
      ...input, current, nowMs: current.observedAtMs,
    }));
    // Owner ruling 2026-10-30: send at the next fresh comparable window,
    // without changing the original hold's witness or creating another timer.
    expect(resumedDecisions).toEqual(resumedSnapshots.map(() => ({ status: 'ready' })));
    const current = resumedSnapshots[0]!;
    expect(evaluatePendingResetStartReadinessV1({ ...input, current, nowMs: 2_000, authorityCurrent: false }))
      .toEqual({ status: 'waiting', reason: 'authority_unavailable' });
    expect(evaluatePendingResetStartReadinessV1({ ...input, current: { ...current, staleAfterMs: 100 }, nowMs: 2_200 }))
      .toEqual({ status: 'waiting', reason: 'quota_stale' });
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness: { ...input.witness, planLabel: 'Basic' },
      current: { ...current, planLabel: 'Pro' }, nowMs: 2_000 }))
      .toEqual({ status: 'waiting', reason: 'entitlement_changed' });
    expect(evaluatePendingResetStartReadinessV1({ ...input, current: { ...current,
      meters: current.meters.map(meter => ({ ...meter, limit: 200 })) }, nowMs: 2_000 }))
      .toEqual({ status: 'waiting', reason: 'denominator_changed' });
    expect(evaluatePendingResetStartReadinessV1({ ...input, current: { ...current,
      observedAtMs: 1_500, fetchedAtMs: 2_000 }, nowMs: 2_000 }))
      .toEqual({ status: 'waiting', reason: 'window_changed' });
  });
  it('releases the original hold after an observed renewal with a separate billing clock', () => {
    const input = readinessInput();
    const witness = { ...input.witness, planLabel: 'Pro', subscription: {
      status: 'subscribed' as const, renewal: 'on' as const, observedAtMs: 500, staleAfterMs: 1_000,
      currentPeriodEndAtMs: 2_500,
    } };
    expect(evaluatePendingResetStartAdmissionV1({ ...input, witness, current: witness, nowMs: 750 }))
      .toEqual({ status: 'available', resetAtMs: 1_000 });

    // Codex reports a billing end without a billing start, independently of its quota resets.
    const current = { ...snapshot(3_250, 4_000), planLabel: 'Pro', subscription: {
      ...witness.subscription, observedAtMs: 3_250, currentPeriodEndAtMs: 9_000,
    } };
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness, current, nowMs: 3_250 }))
      .toEqual({ status: 'ready' });
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness, current: { ...current, planLabel: 'Basic' }, nowMs: 3_250 }))
      .toEqual({ status: 'waiting', reason: 'entitlement_changed' });
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness, current: { ...current,
      subscription: { ...current.subscription, observedAtMs: 2_450 },
    }, nowMs: 3_250 })).toEqual({ status: 'waiting', reason: 'entitlement_changed' });
  });
  it('refuses a historical observation that did not load usage', () => {
    const input = readinessInput();
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness: { ...input.witness, state: 'loaded_empty' } })).toEqual({ status: 'waiting', reason: 'witness_unavailable' });
  });
  it('projects stale current usage before reset while retaining the actual future reset wake', () => {
    const input = readinessInput();
    expect(evaluatePendingResetStartReadinessV1({ ...input, current: { ...input.witness, staleAfterMs: 100 }, nowMs: 750 })).toEqual({ status: 'waiting', reason: 'quota_stale', nextCheckAtMs: 1_000 });
  });
  it('projects changed entitlement before reset while retaining the actual future reset wake', () => {
    const input = readinessInput();
    expect(evaluatePendingResetStartReadinessV1({ ...input, witness: { ...input.witness, planLabel: 'Basic' },
      current: { ...input.witness, planLabel: 'Pro' }, nowMs: 750 })).toEqual({ status: 'waiting', reason: 'entitlement_changed', nextCheckAtMs: 1_000 });
  });
  it('withholds a geometric rollover extending beyond a witnessed non-renewing entitlement end', () => {
    const input = readinessInput();
    const subscription = { status: 'subscribed' as const, renewal: 'off' as const,
      observedAtMs: 500, staleAfterMs: 1_000, currentPeriodEndAtMs: 1_000 };
    expect(evaluatePendingResetStartReadinessV1({ ...input,
      witness: { ...input.witness, subscription }, current: { ...input.current, subscription },
    })).toEqual({ status: 'waiting', reason: 'entitlement_changed' });
  });
  it('does not treat a recent fetch of a pre-reset provider observation as an observed rollover', () => {
    const input = readinessInput();
    expect(evaluatePendingResetStartReadinessV1({ ...input,
      current: { ...input.current, observedAtMs: 500, fetchedAtMs: 1_000 },
    })).toEqual({ status: 'waiting', reason: 'reset_not_observed' });
  });
  it('withholds a stale provider observation even when its record was fetched recently', () => {
    const input = readinessInput();
    expect(evaluatePendingResetStartReadinessV1({ ...input,
      current: { ...input.current, observedAtMs: 0, fetchedAtMs: 1_000, staleAfterMs: 500 },
    })).toEqual({ status: 'waiting', reason: 'quota_stale' });
  });
});
