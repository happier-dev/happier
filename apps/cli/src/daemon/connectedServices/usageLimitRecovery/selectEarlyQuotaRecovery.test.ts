import { describe, expect, it } from 'vitest';
import {
  buildProviderAccountUsageRecordId,
  type ConnectedServiceQuotaMeterV1,
  type ProviderAccountUsageSnapshotV1,
} from '@happier-dev/protocol';

import { readQuotaRecoveryTrigger } from './selectEarlyQuotaRecovery';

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
});
