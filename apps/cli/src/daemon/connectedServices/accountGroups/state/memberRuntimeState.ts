import { clearConnectedServiceAuthGroupMemberRuntimeBlockers } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { compareConnectedServiceQuotaObservationRecency, isConnectedServiceQuotaObservationFresh } from '@happier-dev/protocol/connect/quotaObservationTime';
import type { ConnectedServiceAuthGroupMemberStateV1, ConnectedServiceQuotaSnapshotV1 } from '@happier-dev/protocol';

import { buildConnectedServiceAuthGroupRuntimeStateFromMeters } from '../quotas/projection';
import {
  connectedServiceAuthGroupMetersProveRemainingQuota as metersProveRemainingQuota,
  connectedServiceAuthGroupSnapshotProvesQuotaUsable as snapshotProvesQuotaUsable,
  connectedServiceAuthGroupSnapshotProvesRateLimitUsable as snapshotProvesRateLimitUsable,
  isConnectedServiceAuthGroupRateLimitMeter as isRateLimitMeter,
  isConnectedServiceAuthGroupUsageMeter as isQuotaMeter,
  resolveConnectedServiceAuthGroupQuotaUsability,
} from '../quotas/quotaUsability';
import type {
  ConnectedServiceAuthGroupMemberRuntimeState,
  ConnectedServiceAuthGroupPolicyV2,
  ConnectedServiceAuthGroupQuotaSnapshot,
} from '../selection/selectConnectedServiceAuthGroupCandidate';

export const CONFIRMED_ACCOUNT_USAGE_REFUSAL = 'usage_limit_reached';
export const ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING = 'usage_limit_cleared_by_reading';

export function clearAccountUsageRefusal(
  state: ConnectedServiceAuthGroupMemberStateV1, observedAtMs: number,
): ConnectedServiceAuthGroupMemberStateV1 {
  if ((state.lastFailureCode !== CONFIRMED_ACCOUNT_USAGE_REFUSAL
    && state.lastFailureCode !== ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING)
    || (state.lastObservedAtMs ?? observedAtMs) >= observedAtMs) return state;
  const {
    lastFailureCode, lastObservedAtMs, lastFailureKind, lastFailureProviderLimitId,
    providerResetsAtMs, quotaExhaustedUntilMs, usageLimitEarlyRetryBackoffMs, ...cleared
  } = state;
  return cleared;
}

function numberOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function snapshotProvesRuntimeUsable(
  snapshot: ConnectedServiceAuthGroupQuotaSnapshot,
): boolean {
  if (snapshot.exhausted || snapshot.planUnavailable) return false;
  const allowanceMeters = (snapshot.meters ?? []).filter((meter) => isQuotaMeter(meter) || isRateLimitMeter(meter));
  if (allowanceMeters.length > 0) return metersProveRemainingQuota(allowanceMeters);
  const remaining =
    numberOrNull(snapshot.effectiveRemainingPercent);
  return remaining !== null && remaining > 0;
}

function isSnapshotNewerThanFailure(
  snapshot: ConnectedServiceAuthGroupQuotaSnapshot,
  state: ConnectedServiceAuthGroupMemberRuntimeState | null,
  nowMs: number,
): boolean {
  const lastObservedAtMs = numberOrNull(state?.lastObservedAtMs);
  return lastObservedAtMs === null || compareConnectedServiceQuotaObservationRecency({
    existingObservedAtMs: lastObservedAtMs,
    incomingObservedAtMs: snapshot.capturedAtMs,
    nowMs,
  }) === 'incoming_newer';
}

export function projectConnectedServiceQuotaSnapshotToAuthGroupQuotaEvidence(
  snapshot: ConnectedServiceQuotaSnapshotV1,
): ConnectedServiceAuthGroupQuotaSnapshot {
  return buildConnectedServiceAuthGroupRuntimeStateFromMeters({
    capturedAtMs: snapshot.fetchedAt,
    staleAfterMs: snapshot.staleAfterMs,
    meters: snapshot.meters,
  }).quotaSnapshot!;
}

export function canProbeAccountUsageRefusal(input: Readonly<{
  state: ConnectedServiceAuthGroupMemberRuntimeState;
  quotaSnapshot: ConnectedServiceAuthGroupQuotaSnapshot | null;
  policy: ConnectedServiceAuthGroupPolicyV2;
  nowMs: number;
}>): boolean {
  const { state } = input;
  if (state.lastFailureCode !== CONFIRMED_ACCOUNT_USAGE_REFUSAL
    && state.lastFailureCode !== ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING) return false;
  // A later reading must show room on the same refused allowance as the first.
  const refused = { ...state, lastFailureKind: 'usage_limit' as const, lastFailureCode: CONFIRMED_ACCOUNT_USAGE_REFUSAL };
  return reconcileMemberRuntimeStateWithFreshQuotaEvidence({ ...input, state: refused })?.lastFailureCode
    === ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING;
}

export function reconcileMemberRuntimeStateWithFreshQuotaEvidence(params: Readonly<{
  state: ConnectedServiceAuthGroupMemberRuntimeState | null;
  quotaSnapshot: ConnectedServiceAuthGroupQuotaSnapshot | null;
  policy: ConnectedServiceAuthGroupPolicyV2;
  nowMs: number;
  authenticatedProbe?: boolean;
  refutedUsageLimit?: Readonly<{ providerLimitId?: string | null }>;
}>): ConnectedServiceAuthGroupMemberRuntimeState | null {
  const state = params.state;
  const quotaSnapshot = params.quotaSnapshot;
  if (!state || !quotaSnapshot || !isSnapshotNewerThanFailure(quotaSnapshot, state, params.nowMs)) return state;
  if (!isConnectedServiceQuotaObservationFresh({ observedAtMs: quotaSnapshot.capturedAtMs,
    nowMs: params.nowMs, maxAgeMs: quotaSnapshot.staleAfterMs })) return state;
  if (quotaSnapshot.planUnavailable) return state;
  const lastObservedAtMs = numberOrNull(state.lastObservedAtMs);
  const lastFailureWasUsage = state.lastFailureKind === 'usage_limit';
  const lastFailureWasRate = state.lastFailureKind === 'rate_limit';
  const noFailureKind = state.lastFailureKind === undefined || state.lastFailureKind === null;
  const quotaRetryAtMs = numberOrNull(state.quotaExhaustedUntilMs);
  const hasRateBlocker = numberOrNull(state.rateLimitedUntilMs) !== null;
  const hadConfirmedRefusal = state.lastFailureCode === CONFIRMED_ACCOUNT_USAGE_REFUSAL;
  const wasClearedByReading = state.lastFailureCode === ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING;
  const failureLimitId = lastFailureWasUsage || wasClearedByReading ? state.lastFailureProviderLimitId?.trim() : null;
  const matchingQuotaMeters = (quotaSnapshot.meters ?? []).filter(meter => isQuotaMeter(meter)
    && (!failureLimitId || meter.providerLimitId === failureLimitId));
  // A reliable meter can identify an otherwise undated refusal's window by its reset and duration.
  let refusalWindowEnd = numberOrNull(state.providerResetsAtMs);
  if (hadConfirmedRefusal && refusalWindowEnd === null && lastObservedAtMs !== null) {
    for (const meter of matchingQuotaMeters) {
      const reset = numberOrNull(meter.resetAtMs);
      const duration = numberOrNull(meter.windowDurationMs);
      if (meter.reliable === false || reset === null || duration === null
        || reset - duration > lastObservedAtMs || reset <= lastObservedAtMs) continue;
      refusalWindowEnd = Math.min(refusalWindowEnd ?? reset, reset);
    }
  }
  // An observation captured before either boundary may still reflect the refused allowance.
  const capturedDuringCooldown = quotaRetryAtMs !== null
    && lastObservedAtMs !== null && lastObservedAtMs <= params.nowMs
    && (refusalWindowEnd === null || quotaSnapshot.capturedAtMs < refusalWindowEnd)
    && quotaSnapshot.capturedAtMs < lastObservedAtMs + Math.max(params.policy.cooldownMs, state.usageLimitEarlyRetryBackoffMs ?? 0);
  // Included quota must prove headroom on the refused window. Provider credits can pay for spent usage allowances.
  const refutedUsageLimit = params.refutedUsageLimit;
  const matchingRefutation = refutedUsageLimit && (failureLimitId || null) === (refutedUsageLimit.providerLimitId?.trim() || null);
  const quotaUsable = lastFailureWasUsage
    ? (!capturedDuringCooldown || matchingRefutation) && !quotaSnapshot.exhausted && (
      metersProveRemainingQuota(matchingQuotaMeters) || resolveConnectedServiceAuthGroupQuotaUsability(quotaSnapshot) === 'credits_only'
    )
    : (noFailureKind || (lastFailureWasRate && quotaRetryAtMs !== null))
      && (quotaRetryAtMs === null || quotaSnapshot.capturedAtMs >= quotaRetryAtMs)
      && snapshotProvesQuotaUsable(quotaSnapshot);
  if (refutedUsageLimit && (!lastFailureWasUsage || !matchingRefutation || !quotaUsable)) return state;
  const clearedRefusal = quotaUsable && (hadConfirmedRefusal || wasClearedByReading)
    && (refusalWindowEnd === null || refusalWindowEnd > params.nowMs)
    ? { lastFailureCode: ACCOUNT_USAGE_REFUSAL_CLEARED_BY_READING,
        lastObservedAtMs: state.lastObservedAtMs,
        ...(failureLimitId ? { lastFailureProviderLimitId: failureLimitId } : {}),
        ...(refusalWindowEnd === null ? {} : { providerResetsAtMs: refusalWindowEnd }),
        ...(state.usageLimitEarlyRetryBackoffMs === undefined ? {} : { usageLimitEarlyRetryBackoffMs: state.usageLimitEarlyRetryBackoffMs }) }
    : null;
  const rateUsable = !refutedUsageLimit && (lastFailureWasRate || noFailureKind || (lastFailureWasUsage && hasRateBlocker))
    && snapshotProvesRateLimitUsable(quotaSnapshot);
  if (
    params.authenticatedProbe
    && ((!lastFailureWasUsage && quotaRetryAtMs === null) || quotaUsable)
    && (quotaRetryAtMs === null || !hasRateBlocker || rateUsable)
    && snapshotProvesRuntimeUsable(quotaSnapshot)
  ) {
    const cleared = clearConnectedServiceAuthGroupMemberRuntimeBlockers(state);
    if (lastFailureWasUsage || lastFailureWasRate || wasClearedByReading) {
      delete cleared.providerResetsAtMs;
    }
    // A generic authenticated quota response proves neither entitlement nor success for a rejected model.
    return { ...cleared, ...clearedRefusal,
      ...(state.modelUnavailableUntilMsByModelId ? { modelUnavailableUntilMsByModelId: state.modelUnavailableUntilMsByModelId } : {}),
      ...(state.autoDisabledReason ? { autoDisabledReason: state.autoDisabledReason } : {}),
    };
  }

  if (hadConfirmedRefusal && !quotaUsable && !rateUsable
    && refusalWindowEnd !== null && refusalWindowEnd !== state.providerResetsAtMs) {
    return { ...state, providerResetsAtMs: refusalWindowEnd,
      quotaExhaustedUntilMs: Math.min(quotaRetryAtMs ?? refusalWindowEnd, refusalWindowEnd) };
  }
  if (!quotaUsable && !rateUsable) return state;

  const next: {
    -readonly [Key in keyof ConnectedServiceAuthGroupMemberRuntimeState]: ConnectedServiceAuthGroupMemberRuntimeState[Key];
  } = { ...state };
  let changed = false;
  if (quotaUsable) {
    if ((wasClearedByReading || hadConfirmedRefusal) && !clearedRefusal) {
      delete next.lastFailureCode;
      delete next.lastFailureProviderLimitId;
      delete next.lastObservedAtMs;
      delete next.usageLimitEarlyRetryBackoffMs;
      changed = true;
    }
    if (next.quotaExhaustedUntilMs !== undefined) {
      delete next.quotaExhaustedUntilMs;
      changed = true;
    }
    if (lastFailureWasUsage) {
      delete next.lastFailureKind;
      delete next.lastFailureProviderLimitId;
      delete next.lastObservedAtMs;
      changed = true;
    }
  }
  if (rateUsable) {
    if (next.rateLimitedUntilMs !== undefined) {
      delete next.rateLimitedUntilMs;
      changed = true;
    }
    if (lastFailureWasRate) {
      delete next.lastFailureKind;
      delete next.lastFailureProviderLimitId;
      delete next.lastObservedAtMs;
      changed = true;
    }
  }
  if ((quotaUsable && (lastFailureWasUsage || noFailureKind))
    || (rateUsable && (lastFailureWasRate || noFailureKind))) {
    for (const key of ['cooldownStartedAtMs', 'cooldownUntilMs', 'exhaustedUntilMs'] as const) {
      if (next[key] !== undefined) {
        delete next[key];
        changed = true;
      }
    }
  }
  if (clearedRefusal) {
    if (hadConfirmedRefusal) Object.assign(next, clearedRefusal);
  } else if ((quotaUsable || rateUsable) && next.providerResetsAtMs !== undefined) {
    delete next.providerResetsAtMs;
    changed = true;
  }
  return changed ? next : state;
}
