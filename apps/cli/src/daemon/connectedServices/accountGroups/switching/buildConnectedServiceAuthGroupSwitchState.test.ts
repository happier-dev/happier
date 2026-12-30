import type { ConnectedServiceAuthGroupV1 } from '@happier-dev/protocol';
import { buildProviderAccountUsageRecordId, buildQualifiedPluginContributionKey, type ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol';
import { describe, expect, it } from 'vitest';
import { ConnectedServiceAuthGroupPolicyV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';

import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '../quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import { buildConnectedServiceAuthGroupRuntimeStateFromMeters } from '../quotas/projection';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, selectConnectedServiceAuthGroupCandidate } from '../selection/selectConnectedServiceAuthGroupCandidate';
import { createProviderAccountUsageStore } from '../../accountUsage/store';
import { buildConnectedServiceAuthGroupSwitchStateFromAccountUsage } from './buildConnectedServiceAuthGroupSwitchStateFromAccountUsage';
import {
  buildConnectedServiceAuthGroupSwitchState,
  mergePersistedMemberRuntimeState,
} from './buildConnectedServiceAuthGroupSwitchState';

describe('buildConnectedServiceAuthGroupSwitchState', () => {
  it('chooses expiring usable quota through qualified account-usage sources and persisted member state', () => {
    const serviceId = buildQualifiedPluginContributionKey({ pluginId: 'example.connected-accounts', localId: 'subscription' });
    const store = createProviderAccountUsageStore();
    for (const [profileId, remainingPct] of [['early', 40], ['fresh', 95]] as const) {
      const recordKey = { providerId: 'claude', accountSubjectId: profileId, subjectKind: 'subscription', quotaScope: 'account' } as const;
      const snapshot: ProviderAccountUsageSnapshotV1 = {
        v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'claude',
        accountSubject: { kind: 'providerSubject', id: profileId },
        fetchedAtMs: 1_000, observedAtMs: 1_000, staleAfterMs: 300_000, source: 'runtimeSignal', confidence: 'confirmed', state: 'loaded_data',
        meters: [{ meterId: 'weekly', label: 'Weekly', used: null, limit: null, unit: 'unknown',
          remainingPct, utilizationPct: 100 - remainingPct, status: 'ok', details: {},
          windowDurationMs: 604_800_000, resetsAt: 30_000 }],
        ...(profileId === 'early' ? { subscription: { status: 'subscribed', renewal: 'off',
          observedAtMs: 900, staleAfterMs: 300_000, currentPeriodEndAtMs: 5_000 } } : {}),
      };
      store.recordSnapshot(snapshot, { sources: [{ serviceId, profileId, bindingKind: 'group_member', groupId: 'team', groupGeneration: 4 }] });
    }
    const result = buildConnectedServiceAuthGroupSwitchStateFromAccountUsage({ accountUsageStore: store,
      group: { serviceId, groupId: 'team', activeProfileId: null, generation: 4,
        policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
        members: ['early', 'fresh'].map((profileId, priority) => ({ profileId, priority, enabled: true,
          createdAt: priority, state: { credentialHealthStatus: 'connected' } })),
      },
    });
    expect(result).not.toBeNull();
    expect(selectConnectedServiceAuthGroupCandidate({ ...result!.state, nowMs: 1_000, }).selected?.profileId).toBe('early');
  });

  it('preserves the failure reset when a healthy snapshot reports the next quota window', () => {
    const reading = buildConnectedServiceAuthGroupRuntimeStateFromMeters({
      capturedAtMs: 11_000,
      staleAfterMs: 60_000,
      meters: [{ meterId: 'weekly', label: 'Weekly', used: null, limit: null, unit: 'unknown',
        utilizationPct: 40, remainingPct: 60, resetsAt: 20_000, status: 'ok', details: {} }],
    });
    expect(mergePersistedMemberRuntimeState(reading, {
      providerResetsAtMs: 10_000,
      lastFailureKind: 'usage_limit',
      lastFailureProviderLimitId: 'weekly',
      lastObservedAtMs: 9_000,
    })).toMatchObject({
      providerResetsAtMs: 10_000,
      lastFailureKind: 'usage_limit',
      lastFailureProviderLimitId: 'weekly',
      lastObservedAtMs: 9_000,
    });
  });

  it('preserves persisted limiter evidence used by candidate selection after restart', () => {
    const group: ConnectedServiceAuthGroupV1 = {
      v: 1,
      serviceId: 'openai-codex',
      groupId: 'main',
      displayName: null,
      policy: ConnectedServiceAuthGroupPolicyV1Schema.parse({ claudeCodeAutoContinueAtUsageLimit: true }),
      activeProfileId: 'primary',
      generation: 2,
      runtimeStateRevision: 0,
      state: {},
      createdAt: 1,
      updatedAt: 2,
      members: [
        {
          v: 1,
          serviceId: 'openai-codex',
          groupId: 'main',
          profileId: 'primary',
          priority: 1,
          enabled: true,
          createdAt: 1,
          updatedAt: 2,
          state: {
            quotaExhaustedUntilMs: 10_000,
            rateLimitedUntilMs: null,
            lastFailureKind: 'usage_limit',
            lastObservedAtMs: 8_000,
            providerResetsAtMs: 12_000,
          },
        },
      ],
    };

    const state = buildConnectedServiceAuthGroupSwitchState({
      group,
      runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      nowMs: 9_000,
    });

    expect(state.policy).toMatchObject({ v: 2, nativeUsageLimitContinuation: true });

    expect(state.memberStatesByProfileId.get('primary')).toMatchObject({
      quotaExhaustedUntilMs: 10_000,
      rateLimitedUntilMs: null,
      lastFailureKind: 'usage_limit',
      lastObservedAtMs: 8_000,
      providerResetsAtMs: 12_000,
    });
  });

  describe('explicit user selection of the active member', () => {
    // Logged incident (agy pool, 2026-11-28): a member remembered `quota_exhausted` from agy's
    // "Resets in" message; the user upgraded its plan and switched the pool to it, and every later
    // pre-turn decision still treated it as exhausted.
    const failureObservedAtMs = 1_000;
    const selectedAtMs = 5_000;
    const rememberedRetryAtMs = 50_000;
    const limiterState = {
      quotaExhaustedUntilMs: rememberedRetryAtMs,
      cooldownUntilMs: rememberedRetryAtMs,
      lastFailureKind: 'usage_limit',
      lastObservedAtMs: failureObservedAtMs,
    };
    function build(input: Readonly<{
      lastSwitchReason: string;
      activeState: ConnectedServiceAuthGroupV1['members'][number]['state'];
    }>) {
      const member = (profileId: string, priority: number, state: ConnectedServiceAuthGroupV1['members'][number]['state']) => ({
        v: 1 as const, serviceId: 'openai-codex' as const, groupId: 'main', profileId, priority, enabled: true,
        state, createdAt: priority, updatedAt: priority,
      });
      return buildConnectedServiceAuthGroupSwitchState({
        group: {
          v: 1, serviceId: 'openai-codex', groupId: 'main', displayName: null,
          policy: ConnectedServiceAuthGroupPolicyV1Schema.parse({}),
          activeProfileId: 'primary', generation: 2, runtimeStateRevision: 0,
          state: { lastSwitchReason: input.lastSwitchReason, lastSwitchAt: selectedAtMs },
          createdAt: 1, updatedAt: 2,
          members: [member('primary', 1, input.activeState), member('backup', 2, limiterState)],
        },
        runtimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
        nowMs: 6_000,
      });
    }

    it('overrides limiter cooldowns remembered before the selection and reports the override', () => {
      const state = build({ lastSwitchReason: 'manual', activeState: limiterState });
      const active = state.memberStatesByProfileId.get('primary');
      expect(active?.quotaExhaustedUntilMs ?? null).toBeNull();
      expect(active?.cooldownUntilMs ?? null).toBeNull();
      expect(active?.lastFailureKind ?? null).toBeNull();
      expect(state.userSelectedActiveProfile).toEqual({ profileId: 'primary', overriddenRetryAtMs: rememberedRetryAtMs });
      expect(state.memberStatesByProfileId.get('backup')).toMatchObject({
        quotaExhaustedUntilMs: rememberedRetryAtMs, lastFailureKind: 'usage_limit',
      });
    });

    it('applies a limiter failure observed after the selection', () => {
      const state = build({ lastSwitchReason: 'manual', activeState: { ...limiterState, lastObservedAtMs: selectedAtMs + 1 } });
      expect(state.memberStatesByProfileId.get('primary')).toMatchObject({ quotaExhaustedUntilMs: rememberedRetryAtMs });
      expect(state.userSelectedActiveProfile).toBeUndefined();
    });

    it('keeps remembered cooldowns after an automatic switch', () => {
      const state = build({ lastSwitchReason: 'usage_limit', activeState: limiterState });
      expect(state.memberStatesByProfileId.get('primary')).toMatchObject({ quotaExhaustedUntilMs: rememberedRetryAtMs });
      expect(state.userSelectedActiveProfile).toBeUndefined();
    });
  });
});
