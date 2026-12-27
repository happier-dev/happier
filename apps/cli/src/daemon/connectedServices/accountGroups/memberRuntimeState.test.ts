import type {
  ConnectedServiceAuthGroupMemberStateV1,
  ConnectedServiceAuthGroupV1,
  ConnectedServiceId,
} from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

import { ConnectedServiceAuthGroupRuntimeStateRevisionConflictError } from '@/api/connectedServices/connectedServiceCredentialApi';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1 } from './selection/selectConnectedServiceAuthGroupCandidate';
import {
  buildObservedFailureMemberRuntimeState,
  persistMemberRuntimeStateWithPositiveEvidence,
  reconcileMemberRuntimeStateWithFreshQuotaEvidence,
  reconcileMemberRuntimeStateWithPositiveEvidence,
} from './memberRuntimeState';
import { mergePersistedMemberRuntimeState } from './switching/buildConnectedServiceAuthGroupSwitchState';

it('restores a missing usage limiter without replacing a newer persisted rate-limit observation', () => {
  const existing = mergePersistedMemberRuntimeState(null, {
    v: 1,
    lastFailureKind: 'rate_limit',
    lastFailureProviderLimitId: 'session',
    lastObservedPlanType: 'team',
    lastObservedAtMs: 20_000,
    rateLimitedUntilMs: 40_000,
  });
  const failure = {
    reason: 'usage_limit',
    providerLimitId: 'weekly',
    planType: 'free',
    observedAtMs: 10_000,
    retryAtMs: 30_000,
    policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
  };
  const recovered = buildObservedFailureMemberRuntimeState({ ...failure, existing });
  expect(recovered).toMatchObject({
    lastFailureKind: 'rate_limit',
    lastFailureProviderLimitId: 'session',
    lastObservedPlanType: 'team',
    lastObservedAtMs: 20_000,
    rateLimitedUntilMs: 40_000,
    quotaExhaustedUntilMs: 30_000,
  });
  expect(buildObservedFailureMemberRuntimeState({ ...failure, existing: recovered })).toEqual(recovered);
});

it('keeps an unidentified usage window blocked across rate recovery', () => {
  // The replay restored the usage deadline while keeping the newer rate observation.
  const state = {
    lastFailureKind: 'rate_limit',
    lastFailureProviderLimitId: 'session',
    lastObservedAtMs: 20_000,
    quotaExhaustedUntilMs: 90_000,
    rateLimitedUntilMs: 80_000,
  };
  const quotaSnapshot = {
    capturedAtMs: 52_000,
    meters: [{ meterId: 'session', providerLimitId: 'session',
      limitCategory: 'usage_limit' as const, remainingPct: 80, resetAtMs: null }],
  };
  const evidence = { state, quotaSnapshot, nowMs: 52_000, policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, quotaFreshnessMs: 60_000 };
  expect(reconcileMemberRuntimeStateWithFreshQuotaEvidence(evidence)).toBe(state);

  const usableRate = { meterId: 'minute', providerLimitId: 'minute',
    limitCategory: 'rate_limit' as const, remainingPct: 80, resetAtMs: null };
  const mixedEvidence = { ...evidence, quotaSnapshot: { ...quotaSnapshot,
    meters: [...quotaSnapshot.meters, usableRate] } };
  const rateRecovered = reconcileMemberRuntimeStateWithFreshQuotaEvidence(mixedEvidence);
  expect(rateRecovered).toEqual({ quotaExhaustedUntilMs: 90_000 });
  expect(reconcileMemberRuntimeStateWithFreshQuotaEvidence({
    ...mixedEvidence, state: rateRecovered, nowMs: 90_000,
  })).toBe(rateRecovered);
  expect(reconcileMemberRuntimeStateWithFreshQuotaEvidence({
    ...mixedEvidence, state: rateRecovered, nowMs: 90_000,
    quotaSnapshot: { ...quotaSnapshot, capturedAtMs: 90_000 },
  })).toEqual({});
});

it.each([
  { evidence: 'an idle window without a reading', fiveHour: null, sevenDay: 100, cleared: true },
  { evidence: 'a spent readable window', fiveHour: 0, sevenDay: 100, cleared: false },
  { evidence: 'no readable window at all', fiveHour: null, sevenDay: null, cleared: false },
])('judges an unidentified usage block by its readable windows: $evidence', ({ fiveHour, sevenDay, cleared }) => {
  const meter = (id: string, remainingPct: number | null) => ({
    meterId: id, providerLimitId: id, limitCategory: 'usage_limit' as const,
    remainingPct, reliable: remainingPct !== null, resetAtMs: null,
  });
  const usageFailure = { lastFailureKind: 'usage_limit', lastObservedAtMs: 1_000,
    quotaExhaustedUntilMs: 90_000_000, providerResetsAtMs: 90_000_000 };
  const evidence = {
    policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, quotaFreshnessMs: 60_000,
    quotaSnapshot: { capturedAtMs: 80_000, meters: [meter('five_hour', fiveHour), meter('seven_day', sevenDay)] },
    nowMs: 80_000,
  };
  expect(reconcileMemberRuntimeStateWithFreshQuotaEvidence({ ...evidence, state: usageFailure }))
    .toEqual(cleared ? {} : usageFailure);
  // The same readings settle a leftover deadline whose failure kind is no longer known.
  const leftover = { quotaExhaustedUntilMs: 70_000 };
  expect(reconcileMemberRuntimeStateWithFreshQuotaEvidence({ ...evidence, state: leftover }))
    .toEqual(cleared ? {} : leftover);
});

it('clears an independent rate deadline while a known usage window is still blocked', () => {
  const state = {
    lastFailureKind: 'usage_limit',
    lastFailureProviderLimitId: 'weekly',
    lastObservedAtMs: 20_000,
    quotaExhaustedUntilMs: 90_000,
    rateLimitedUntilMs: 80_000,
  };
  expect(reconcileMemberRuntimeStateWithFreshQuotaEvidence({
    state,
    quotaSnapshot: {
      capturedAtMs: 52_000,
      meters: [{ meterId: 'minute', providerLimitId: 'minute',
        limitCategory: 'rate_limit', remainingPct: 80, resetAtMs: null }],
    },
    nowMs: 52_000, policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, quotaFreshnessMs: 60_000,
  })).toEqual({
    lastFailureKind: 'usage_limit', lastFailureProviderLimitId: 'weekly',
    lastObservedAtMs: 20_000, quotaExhaustedUntilMs: 90_000,
  });
});

it('retains the newer exclusion when replaying an older rejection of the same model', () => {
  const failure = {
    existing: null,
    policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
    reason: 'plan',
    limitCategory: 'plan_invalid',
    quotaScope: 'model',
    providerLimitId: 'gpt-5.6-sol',
    retryAtMs: null,
    planType: null,
    observedAtMs: 20_000,
  };
  const newer = buildObservedFailureMemberRuntimeState(failure);
  expect(buildObservedFailureMemberRuntimeState({
    ...failure, existing: newer, observedAtMs: 1_000,
  })).toEqual(newer);
});

it.each(['plan', 'permission_denied'])('preserves the newer account-wide plan deadline on older %s replay', reason => {
  const failure = {
    existing: null, policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
    reason,
    limitCategory: 'plan_invalid',
    quotaScope: 'provider',
    retryAtMs: null,
    planType: null,
    observedAtMs: 20_000,
  };
  const newer = buildObservedFailureMemberRuntimeState(failure);
  expect(buildObservedFailureMemberRuntimeState({
    ...failure, existing: newer, observedAtMs: 1_000,
  })).toEqual(newer);
});

describe('buildObservedFailureMemberRuntimeState', () => {
  it('keeps the newer observation when replaying a usage failure without provider timing', () => {
    const failure = {
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, cooldownMs: 60_000 },
      reason: 'usage_limit',
      retryAtMs: null,
      observedAtMs: 1_000,
      planType: null,
    };
    const existing = { lastFailureKind: 'rate_limit', lastObservedAtMs: 2_000, rateLimitedUntilMs: 3_000 };
    expect(buildObservedFailureMemberRuntimeState({ ...failure, existing })).toEqual(existing);
  });

  it('keeps the failing usage window with its blocker', () => {
    expect(buildObservedFailureMemberRuntimeState({
      existing: null,
      policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
      reason: 'usage_limit',
      providerLimitId: 'five_hour',
      retryAtMs: 100_000,
      planType: null,
      observedAtMs: 1_000,
    })).toMatchObject({ lastFailureProviderLimitId: 'five_hour' });
  });
  it('does not shrink a known hard-limit block when a same-failure report lacks reset timing', () => {
    const state = buildObservedFailureMemberRuntimeState({
      existing: {
        quotaExhaustedUntilMs: 7_000_000,
        providerResetsAtMs: 7_000_000,
        lastFailureKind: 'usage_limit',
        lastFailureProviderLimitId: 'seven_day',
      },
      policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
      reason: 'usage_limit',
      providerLimitId: null,
      retryAtMs: 30_000,
      planType: null,
      observedAtMs: 2_000,
    });

    expect(state).toMatchObject({
      quotaExhaustedUntilMs: 7_000_000,
      providerResetsAtMs: 7_000_000,
      lastFailureKind: 'usage_limit',
    });
  });

  it.each([
    { order: 'the unnamed report last', named: 1_000, unnamed: 1_400, namedFirst: true },
    { order: 'the unnamed report first', named: 1_400, unnamed: 1_000, namedFirst: false },
    { order: 'an older named report persisted last', named: 1_000, unnamed: 1_400, namedFirst: false },
  ])('keeps the failing window when a provider reports one rejection twice, with $order', ({ named, unnamed, namedFirst }) => {
    const rejection = {
      policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, reason: 'usage_limit', planType: null,
      retryAtMs: 7_000_000, providerResetsAtMs: 7_000_000,
    };
    const reports = [
      { ...rejection, providerLimitId: 'seven_day', observedAtMs: named },
      { ...rejection, providerLimitId: null, observedAtMs: unnamed },
    ];
    const [first, second] = namedFirst ? reports : [...reports].reverse();
    expect(buildObservedFailureMemberRuntimeState({
      ...second!, existing: buildObservedFailureMemberRuntimeState({ ...first!, existing: null }),
    })).toMatchObject({
      lastFailureKind: 'usage_limit', lastFailureProviderLimitId: 'seven_day',
      lastObservedAtMs: 1_400, quotaExhaustedUntilMs: 7_000_000,
    });
  });

  it.each([
    { difference: 'a different reset', providerResetsAtMs: 9_000_000 },
    { difference: 'no reset', providerResetsAtMs: null },
  ])('does not borrow the earlier window for an unnamed failure with $difference', ({ providerResetsAtMs }) => {
    expect(buildObservedFailureMemberRuntimeState({
      existing: {
        quotaExhaustedUntilMs: 7_000_000, providerResetsAtMs: 7_000_000, lastObservedAtMs: 1_000,
        lastFailureKind: 'usage_limit', lastFailureProviderLimitId: 'seven_day',
      },
      policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, reason: 'usage_limit', providerLimitId: null,
      retryAtMs: providerResetsAtMs, providerResetsAtMs, planType: null, observedAtMs: 2_000,
    }).lastFailureProviderLimitId).toBeUndefined();
  });

  it('cools down an unsupported ChatGPT model for 24 hours without blocking other models', () => {
    expect(buildObservedFailureMemberRuntimeState({
      existing: null,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, cooldownMs: 45_000 },
      reason: 'plan',
      limitCategory: 'plan_invalid',
      quotaScope: 'model',
      providerLimitId: 'gpt-5.6-sol',
      retryAtMs: null,
      planType: null,
      observedAtMs: 1_000,
    })).toEqual({
      lastFailureKind: 'plan',
      lastFailureCode: 'model_not_entitled',
      lastObservedAtMs: 1_000,
      modelUnavailableUntilMsByModelId: {
        'gpt-5.6-sol': 86_401_000,
      },
    });
  });

  it('marks the exact model-entitlement failure for persistent disable when the pool opts in', () => {
    expect(buildObservedFailureMemberRuntimeState({
      existing: null,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, autoDisablePlanInvalidAccounts: true },
      reason: 'plan',
      limitCategory: 'plan_invalid',
      quotaScope: 'model',
      providerLimitId: 'gpt-5.6-sol',
      retryAtMs: null,
      planType: null,
      observedAtMs: 1_000,
    })).toMatchObject({
      autoDisabledReason: 'model_not_entitled',
      lastFailureCode: 'model_not_entitled',
    });
  });

  it('gives generic plan-invalid failures a 24-hour account cooldown without auto-disabling', () => {
    const state = buildObservedFailureMemberRuntimeState({
      existing: null,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, autoDisablePlanInvalidAccounts: true },
      reason: 'permission_denied',
      limitCategory: 'plan_invalid',
      quotaScope: 'provider',
      providerLimitId: null,
      retryAtMs: null,
      planType: null,
      observedAtMs: 1_000,
    });

    expect(state).toMatchObject({ planUnavailableUntilMs: 86_401_000 });
    expect(state).not.toHaveProperty('autoDisabledReason');
  });
});

function group(state: ConnectedServiceAuthGroupMemberStateV1, runtimeStateRevision = 0): ConnectedServiceAuthGroupV1 {
  return {
    v: 1,
    serviceId: 'openai-codex' as ConnectedServiceId,
    groupId: 'group-1',
    displayName: 'Group 1',
    activeProfileId: 'primary',
    generation: 7,
    runtimeStateRevision,
    state: { v: 1 },
    policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
    members: [
      {
        v: 1,
        serviceId: 'openai-codex' as ConnectedServiceId,
        groupId: 'group-1',
        profileId: 'primary',
        priority: 1,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
        state,
      },
      {
        v: 1,
        serviceId: 'openai-codex' as ConnectedServiceId,
        groupId: 'group-1',
        profileId: 'backup',
        priority: 2,
        enabled: true,
        createdAt: 2,
        updatedAt: 2,
        state: { v: 1 },
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('persistMemberRuntimeStateWithPositiveEvidence', () => {
  it('clears matching member runtime-state with newer positive evidence and expected generation', async () => {
    const persisted = group({
      v: 1,
      authInvalidUntilMs: 10_000,
      credentialHealthStatus: 'needs_reauth',
      lastFailureKind: 'auth_failed',
      lastObservedAtMs: 1_000,
    });
    const api = {
      getConnectedServiceAuthGroup: vi.fn(async () => persisted),
      updateConnectedServiceAuthGroupRuntimeState: vi.fn(async () => persisted),
    };

    await persistMemberRuntimeStateWithPositiveEvidence({
      api,
      serviceId: 'openai-codex' as ConnectedServiceId,
      groupId: 'group-1',
      profileId: 'primary',
      generation: 7,
      evidence: { kind: 'successful_turn', observedAtMs: 2_000 },
      normalizePolicy: () => DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
    });

    expect(api.updateConnectedServiceAuthGroupRuntimeState).toHaveBeenCalledWith({
      serviceId: 'openai-codex',
      groupId: 'group-1',
      expectedGeneration: 7,
      expectedRuntimeStateRevision: 0,
      memberStates: [{ profileId: 'primary', state: { v: 1 } }],
    });
  });

  it('re-reads and recomputes after a runtime-state revision conflict', async () => {
    const blocker = {
      v: 1,
      authInvalidUntilMs: 10_000,
      lastFailureKind: 'auth_failed',
      lastObservedAtMs: 1_000,
    } satisfies ConnectedServiceAuthGroupMemberStateV1;
    const first = group(blocker, 0);
    const concurrent = group({ ...blocker, providerResetsAtMs: 20_000 }, 1);
    const api = {
      getConnectedServiceAuthGroup: vi.fn()
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(concurrent),
      updateConnectedServiceAuthGroupRuntimeState: vi.fn()
        .mockRejectedValueOnce(new ConnectedServiceAuthGroupRuntimeStateRevisionConflictError(1))
        .mockResolvedValueOnce(group({ v: 1 }, 2)),
    };

    await expect(persistMemberRuntimeStateWithPositiveEvidence({
      api,
      serviceId: 'openai-codex',
      groupId: 'group-1',
      profileId: 'primary',
      generation: 7,
      evidence: { kind: 'successful_turn', observedAtMs: 2_000 },
      normalizePolicy: () => DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
    })).resolves.toBe(true);

    expect(api.getConnectedServiceAuthGroup).toHaveBeenCalledTimes(2);
    expect(api.updateConnectedServiceAuthGroupRuntimeState).toHaveBeenNthCalledWith(2, expect.objectContaining({
      expectedRuntimeStateRevision: 1,
      memberStates: [{
        profileId: 'primary',
        state: { v: 1, providerResetsAtMs: 20_000 },
      }],
    }));
  });

  it('logs the cleared-blocker kinds at the clear point without emitting any state VALUES (QA2-F01/RR-8)', async () => {
    const persisted = group({
      v: 1,
      authInvalidUntilMs: 987_654,
      credentialHealthStatus: 'needs_reauth',
      lastFailureKind: 'auth_failed',
      lastObservedAtMs: 1_000,
    });
    const api = {
      getConnectedServiceAuthGroup: vi.fn(async () => persisted),
      updateConnectedServiceAuthGroupRuntimeState: vi.fn(async () => persisted),
    };
    const debug = vi.fn();

    const cleared = await persistMemberRuntimeStateWithPositiveEvidence({
      api,
      serviceId: 'openai-codex' as ConnectedServiceId,
      groupId: 'group-1',
      profileId: 'primary',
      generation: 7,
      evidence: { kind: 'successful_turn', observedAtMs: 2_000 },
      normalizePolicy: () => DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
      logger: { debug },
    });

    expect(cleared).toBe(true);
    expect(debug).toHaveBeenCalledTimes(1);
    expect(debug.mock.calls[0]?.[1]).toMatchObject({
      serviceId: 'openai-codex',
      groupId: 'group-1',
      profileId: 'primary',
      evidenceKind: 'successful_turn',
    });
    const clearedKinds = (debug.mock.calls[0]?.[1] as { clearedBlockerKinds: string[] }).clearedBlockerKinds;
    expect(clearedKinds).toEqual(
      expect.arrayContaining(['authInvalidUntilMs', 'credentialHealthStatus', 'lastFailureKind', 'lastObservedAtMs']),
    );
    // Values-never-logged: the blocker VALUE (the reauth deadline) must never appear in diagnostics.
    expect(JSON.stringify(debug.mock.calls)).not.toContain('987654');
  });

  it('does not log when nothing is cleared (no positive-evidence change)', async () => {
    const persisted = group({ v: 1, lastObservedAtMs: 5_000 });
    const api = {
      getConnectedServiceAuthGroup: vi.fn(async () => persisted),
      updateConnectedServiceAuthGroupRuntimeState: vi.fn(async () => persisted),
    };
    const debug = vi.fn();

    await persistMemberRuntimeStateWithPositiveEvidence({
      api,
      serviceId: 'openai-codex' as ConnectedServiceId,
      groupId: 'group-1',
      profileId: 'primary',
      generation: 7,
      // Evidence not newer than the last observation → no clear, no persist, no log.
      evidence: { kind: 'successful_turn', observedAtMs: 4_000 },
      normalizePolicy: () => DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
      logger: { debug },
    });

    expect(api.updateConnectedServiceAuthGroupRuntimeState).not.toHaveBeenCalled();
    expect(debug).not.toHaveBeenCalled();
  });

  it('does not clear stale generations', async () => {
    const persisted = group({
      v: 1,
      authInvalidUntilMs: 10_000,
      credentialHealthStatus: 'needs_reauth',
      lastFailureKind: 'auth_failed',
      lastObservedAtMs: 1_000,
    });
    const api = {
      getConnectedServiceAuthGroup: vi.fn(async () => persisted),
      updateConnectedServiceAuthGroupRuntimeState: vi.fn(async () => persisted),
    };

    await persistMemberRuntimeStateWithPositiveEvidence({
      api,
      serviceId: 'openai-codex' as ConnectedServiceId,
      groupId: 'group-1',
      profileId: 'primary',
      generation: 6,
      evidence: { kind: 'successful_turn', observedAtMs: 2_000 },
      normalizePolicy: () => DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
    });

    expect(api.updateConnectedServiceAuthGroupRuntimeState).not.toHaveBeenCalled();
  });
});

describe('reconcileMemberRuntimeStateWithPositiveEvidence', () => {
  it.each([
    { name: 'same window after cooldown', meterId: 'five_hour', capturedAtMs: 31_000, nowMs: 31_000, clears: true },
    { name: 'different positive window', meterId: 'seven_day', capturedAtMs: 31_000, nowMs: 31_000, clears: false },
    { name: 'same window during cooldown', meterId: 'five_hour', capturedAtMs: 30_999, nowMs: 31_000, clears: false },
    { name: 'stale same window', meterId: 'five_hour', capturedAtMs: 31_000, nowMs: 91_000, clears: false },
    { name: 'future same window', meterId: 'five_hour', capturedAtMs: 31_001, nowMs: 31_000, clears: false },
  ])('admits quota positive evidence only for $name', ({ meterId, capturedAtMs, nowMs, clears }) => {
    const state = {
      lastFailureKind: 'usage_limit',
      lastFailureProviderLimitId: 'five_hour',
      lastObservedAtMs: 1_000,
      quotaExhaustedUntilMs: 500_000,
      providerResetsAtMs: 500_000,
      authInvalidUntilMs: 500_000,
    };
    const reconciled = reconcileMemberRuntimeStateWithFreshQuotaEvidence({
      quotaFreshnessMs: 60_000,
      state,
      quotaSnapshot: {
        capturedAtMs,
        effectiveRemainingPercent: 98,
        meters: [{ meterId, providerLimitId: meterId, limitCategory: 'usage_limit', remainingPct: 98, resetAtMs: 500_000 }],
      },
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, cooldownMs: 30_000 },
      nowMs,
    });
    if (clears) expect(reconciled).toEqual({ authInvalidUntilMs: 500_000 });
    else expect(reconciled).toBe(state);
  });

  it('retains model exclusions when a successful turn carries no model entitlement proof', () => {
    expect(reconcileMemberRuntimeStateWithPositiveEvidence({
      state: { lastObservedAtMs: 1_000, lastFailureCode: 'model_not_entitled',
        modelUnavailableUntilMsByModelId: { unsupported: 86_401_000 }, autoDisabledReason: 'model_not_entitled' },
      evidence: { kind: 'successful_turn', observedAtMs: 2_000 },
      policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, nowMs: 2_000,
    })).toMatchObject({
      modelUnavailableUntilMsByModelId: { unsupported: 86_401_000 }, autoDisabledReason: 'model_not_entitled',
    });
  });
  const allBlockers = {
    authInvalidUntilMs: 10_000,
    capacityLimitedUntilMs: 10_000,
    cooldownStartedAtMs: 1_000,
    cooldownUntilMs: 10_000,
    credentialHealthStatus: 'needs_reauth' as const,
    exhaustedUntilMs: 10_000,
    lastFailureKind: 'usage_limit',
    lastObservedAtMs: 1_000,
    planUnavailableUntilMs: 10_000,
    quotaExhaustedUntilMs: 10_000,
    rateLimitedUntilMs: 10_000,
    validationBlockedUntilMs: 10_000,
  };

  it('uses an exact successful provider turn to clear every older provider blocker', () => {
    expect(reconcileMemberRuntimeStateWithPositiveEvidence({
      state: allBlockers,
      evidence: { kind: 'successful_turn', observedAtMs: 2_000 },
      policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
      nowMs: 2_000,
    })).toEqual({});
  });

  it.each(['successful_spawn', 'account_adoption'] as const)(
    'does not let local %s progress erase provider failure state',
    (kind) => {
      expect(reconcileMemberRuntimeStateWithPositiveEvidence({
        state: allBlockers,
        evidence: { kind, observedAtMs: 2_000 },
        policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
        nowMs: 2_000,
      })).toBe(allBlockers);
    },
  );

  it.each(['credential_refresh', 'oauth_token_callback'] as const)(
    'lets %s clear an older authentication failure without erasing unrelated quota or capacity blockers',
    (kind) => {
      const state = {
        ...allBlockers,
        lastFailureKind: 'auth_failed',
      };
      expect(reconcileMemberRuntimeStateWithPositiveEvidence({
        state,
        evidence: { kind, observedAtMs: 2_000 },
        policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
        nowMs: 2_000,
      })).toEqual({
        capacityLimitedUntilMs: 10_000,
        planUnavailableUntilMs: 10_000,
        quotaExhaustedUntilMs: 10_000,
        rateLimitedUntilMs: 10_000,
        validationBlockedUntilMs: 10_000,
      });
    },
  );

  it('does not use generic headroom to clear an exact usage-limit failure without a matching usage meter', () => {
    expect(reconcileMemberRuntimeStateWithFreshQuotaEvidence({
      quotaFreshnessMs: 60_000,
      state: allBlockers,
      quotaSnapshot: {
        capturedAtMs: 2_000,
        effectiveMeterId: 'generic',
        effectiveRemainingPercent: 99,
      },
      policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
      nowMs: 2_000,
    })).toBe(allBlockers);
  });

  it('uses a matching fresh usage meter only for the quota failure class', () => {
    expect(reconcileMemberRuntimeStateWithFreshQuotaEvidence({
      quotaFreshnessMs: 60_000,
      state: allBlockers,
      quotaSnapshot: {
        capturedAtMs: 31_000,
        effectiveMeterId: 'weekly',
        effectiveRemainingPercent: 80,
        meters: [{
          meterId: 'weekly',
          limitCategory: 'usage_limit',
          remainingPct: 80,
          resetAtMs: null,
          providerLimitId: 'weekly',
        }],
      },
      policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
      nowMs: 31_000,
    })).toEqual({
      authInvalidUntilMs: 10_000,
      capacityLimitedUntilMs: 10_000,
      credentialHealthStatus: 'needs_reauth',
      planUnavailableUntilMs: 10_000,
      rateLimitedUntilMs: 10_000,
      validationBlockedUntilMs: 10_000,
    });
  });

  it('lets current quota evidence supersede a failure timestamp poisoned by a future clock', () => {
    expect(reconcileMemberRuntimeStateWithFreshQuotaEvidence({
      quotaFreshnessMs: 60_000,
      state: {
        lastFailureKind: 'usage_limit',
        lastObservedAtMs: 100_000,
        quotaExhaustedUntilMs: 200_000,
      },
      quotaSnapshot: {
        capturedAtMs: 10_000,
        effectiveMeterId: 'weekly',
        effectiveRemainingPercent: 80,
        meters: [{
          meterId: 'weekly',
          limitCategory: 'usage_limit',
          remainingPct: 80,
          resetAtMs: null,
          providerLimitId: 'weekly',
        }],
      },
      policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
      nowMs: 10_000,
    })).toEqual({});
  });
});
