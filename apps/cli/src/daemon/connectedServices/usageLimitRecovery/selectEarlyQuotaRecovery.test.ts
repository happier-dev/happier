import { describe, expect, it } from 'vitest';
import {
  buildProviderAccountUsageRecordId,
  type ConnectedServiceAuthGroupV1,
  type ConnectedServiceQuotaMeterV1,
  type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';

import { createProviderAccountUsageStore } from '../accountUsage/store';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1 } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { listQuotaUsablePoolMembers, readQuotaRecoveryTrigger } from './selectEarlyQuotaRecovery';

describe('early quota recovery observation', () => {
  it('selects an improved allowance even when an unrelated allowance is exhausted', () => {
    const weekly: ConnectedServiceQuotaMeterV1 = {
      meterId: 'weekly', providerLimitId: 'shared', label: 'Weekly', status: 'ok', unit: 'count',
      used: null, limit: null, utilizationPct: 10, resetsAt: 50_000, details: {},
    };
    const unrelated = { ...weekly, meterId: 'other', providerLimitId: 'other-model', utilizationPct: 100 };
    const recordKey = { providerId: 'codex', accountSubjectId: 'account-a', subjectKind: 'account', quotaScope: 'account' } as const;
    const snapshot: ProviderAccountUsageSnapshotV1 = {
      v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'codex',
      accountSubject: { kind: 'providerSubject', id: 'account-a' }, source: 'runtimeSignal', confidence: 'confirmed',
      state: 'loaded_data', fetchedAtMs: 2_000, observedAtMs: 2_000, staleAfterMs: 60_000,
      meters: [weekly, unrelated],
    };
    const previous = { ...snapshot, fetchedAtMs: 1_000, meters: [{ ...weekly, utilizationPct: 100 }, unrelated] };
    const trigger = readQuotaRecoveryTrigger(previous, snapshot, 3_000);
    expect(trigger?.('shared')).toBe(true);
    expect(trigger?.('other-model')).toBe(false);
    expect(trigger?.(null)).toBe(true);
    expect(readQuotaRecoveryTrigger({ ...previous, meters: [{ ...weekly, utilizationPct: 20 }, unrelated] },
      snapshot, 3_000)).toBeNull();
    expect(readQuotaRecoveryTrigger(snapshot, snapshot, 3_000)).toBeNull();
    expect(readQuotaRecoveryTrigger(previous, snapshot, 70_000)).toBeNull();
  });

  describe('pool members served by the recovered account', () => {
    const serviceId = 'claude-subscription' as const;
    const recordKey = { providerId: 'claude', accountSubjectId: 'account-b', subjectKind: 'account', quotaScope: 'account' } as const;
    const meter = (id: string, utilizationPct: number | null): ConnectedServiceQuotaMeterV1 => ({
      meterId: id, providerLimitId: id, label: id, status: utilizationPct === null ? 'unavailable' : 'ok', unit: 'count',
      used: null, limit: null, utilizationPct, resetsAt: null, details: {},
    });
    const observe = (meters: ConnectedServiceQuotaMeterV1[]) => {
      const store = createProviderAccountUsageStore();
      const snapshot: ProviderAccountUsageSnapshotV1 = {
        v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'claude',
        accountSubject: { kind: 'providerSubject', id: 'account-b' }, source: 'runtimeSignal', confidence: 'confirmed',
        state: 'loaded_data', fetchedAtMs: 2_000, observedAtMs: 2_000, staleAfterMs: 60_000, meters,
      };
      store.recordSnapshot(snapshot, { sources: [{ serviceId, profileId: 'B', bindingKind: 'profile' }] });
      return { accountUsageStore: store, snapshot };
    };
    const pool = (enabled = true): ConnectedServiceAuthGroupV1 => ({
      v: 1, serviceId, groupId: 'pool', displayName: null, activeProfileId: 'A', generation: 1, runtimeStateRevision: 0,
      state: { v: 1 }, createdAt: 1, updatedAt: 1,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V1,
        quotaLimitSelection: { mode: 'selected', providerLimitIds: ['five_hour', 'seven_day'] } },
      members: ['A', 'B'].map((profileId, priority) => ({ v: 1, serviceId, groupId: 'pool', profileId, priority,
        enabled: profileId === 'A' || enabled, state: { v: 1 }, createdAt: 1, updatedAt: 1 })),
    });

    it.each([
      { usage: 'an idle five-hour window', meters: [meter('five_hour', null), meter('seven_day', 0)], members: ['B'] },
      { usage: 'a spent limit the pool ignores', meters: [meter('seven_day', 0), meter('seven_day_opus', 100)], members: ['B'] },
      { usage: 'a spent limit the pool uses', meters: [meter('five_hour', 0), meter('seven_day', 100)], members: [] },
    ])('lists them by the limits the pool uses, with $usage', ({ meters, members }) => {
      expect(listQuotaUsablePoolMembers({ group: pool(), ...observe(meters) })).toEqual(members);
    });

    it('leaves out a member the user turned off', () => {
      expect(listQuotaUsablePoolMembers({ group: pool(false), ...observe([meter('seven_day', 0)]) })).toEqual([]);
    });
  });
});
