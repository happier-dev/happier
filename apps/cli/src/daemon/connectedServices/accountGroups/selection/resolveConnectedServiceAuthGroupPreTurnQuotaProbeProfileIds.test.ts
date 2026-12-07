import { describe, expect, it } from 'vitest';

import { resolveConnectedServiceAuthGroupPreTurnQuotaProbeProfileIds } from './resolveConnectedServiceAuthGroupPreTurnQuotaProbeProfileIds';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1 } from './selectConnectedServiceAuthGroupCandidate';

describe('resolveConnectedServiceAuthGroupPreTurnQuotaProbeProfileIds', () => {
  it('probes a profile whose retained quota observation is dated in the future', () => {
    expect(resolveConnectedServiceAuthGroupPreTurnQuotaProbeProfileIds({
      activeProfileId: 'active',
      members: [{ profileId: 'active', priority: 1, createdAtMs: 1, enabled: true }],
      memberStatesByProfileId: new Map([[
        'active',
        { quotaSnapshot: { capturedAtMs: 10_000, effectiveMeterId: 'weekly', effectiveRemainingPercent: 0 } },
      ]]),
      policy: {
        ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
        preTurnProbeMode: 'when_stale',
      },
      nowMs: 1_000,
      quotaFreshnessMs: 60_000,
      allowCurrentProfileRetry: true,
    })).toEqual(['active']);
  });

  it('probes a recently captured snapshot whose exhausted allowance has since reset', () => {
    const resolve = (nowMs: number, capturedAtMs = 1_000) => resolveConnectedServiceAuthGroupPreTurnQuotaProbeProfileIds({
      activeProfileId: 'active',
      members: [{ profileId: 'active', priority: 1, createdAtMs: 1, enabled: true }],
      memberStatesByProfileId: new Map([[
        'active',
        {
          quotaSnapshot: {
            capturedAtMs,
            effectiveMeterId: 'session',
            effectiveRemainingPercent: 0,
            exhausted: true,
            meters: [{ meterId: 'session', limitCategory: 'usage_limit', remainingPct: 0, resetAtMs: 5_000, providerLimitId: null }],
          },
        },
      ]]),
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1, preTurnProbeMode: 'when_stale' },
      nowMs,
      quotaFreshnessMs: 60_000,
      allowCurrentProfileRetry: true,
    });
    expect(resolve(4_000)).toEqual([]);
    expect(resolve(5_000)).toEqual(['active']);
    expect(resolve(5_000, 5_000)).toEqual([]);
    expect(resolve(7_000, 6_000)).toEqual([]);
  });
});
