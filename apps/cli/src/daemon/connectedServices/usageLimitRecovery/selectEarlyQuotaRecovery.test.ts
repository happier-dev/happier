import { describe, expect, it } from 'vitest';
import type { ConnectedServiceQuotaMeterV1, SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';

import * as recovery from './selectEarlyQuotaRecovery';

describe('early quota recovery', () => {
  it('requires fresh headroom in the failed allowance before the old reset', () => {
    const meter: ConnectedServiceQuotaMeterV1 = {
      meterId: 'weekly', label: 'Weekly', status: 'ok', unit: 'count',
      used: null, limit: null, utilizationPct: 10, resetsAt: 50_000, details: {},
    };
    const intent: SessionUsageLimitRecoveryV1 = {
      v: 1, status: 'waiting', issueFingerprint: 'attempt', armedAtMs: 1_000,
      attemptCount: 0, maxAttempts: 3, resetAtMs: 40_000, nextCheckAtMs: 40_000,
      lastProbeError: null, selectedAuth: { kind: 'native' }, resumePromptMode: 'standard',
    };
    const input = {
      intent, meters: [meter], fetchedAtMs: 2_000, staleAfterMs: 60_000,
      nowMs: 3_000, occurredAtMs: 1_000, effectiveMeterId: 'weekly',
    };
    expect(recovery.provesEarlyQuotaRecovery(input)).toBe(true);
    expect(recovery.provesEarlyQuotaRecovery({ ...input, fetchedAtMs: 999 })).toBe(false);
    expect(recovery.provesEarlyQuotaRecovery({ ...input, meters: [{ ...meter, meterId: 'daily' }] })).toBe(false);
    expect(recovery.provesEarlyQuotaRecovery({ ...input, meters: [{ ...meter, utilizationPct: 100 }] })).toBe(false);
    expect(recovery.provesEarlyQuotaRecovery({ ...input,
      meters: [meter, { ...meter, meterId: 'daily', utilizationPct: 100 }],
    })).toBe(false);
    expect(recovery.provesEarlyQuotaRecovery({ ...input, intent: { ...intent, status: 'cancelled' } })).toBe(false);
    expect(recovery.provesEarlyQuotaRecovery({ ...input, intent: { ...intent, resumePromptMode: 'off' } })).toBe(false);
  });
});
