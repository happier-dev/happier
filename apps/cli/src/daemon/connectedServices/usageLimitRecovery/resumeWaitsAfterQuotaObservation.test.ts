import { describe, expect, it, vi } from 'vitest';
import {
  buildProviderAccountUsageRecordId, buildUsageLimitIssueFingerprint,
  type ProviderAccountUsageSnapshotV1, type SessionRuntimeIssueV1, type SessionUsageLimitRecoveryV1,
} from '@happier-dev/protocol';

import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createProviderAccountUsageStore } from '../accountUsage/store';
import { isQuotaRecoveryObservation } from './selectEarlyQuotaRecovery';
import { resumeWaitsAfterQuotaObservation } from './resumeWaitsAfterQuotaObservation';

describe('resumeWaitsAfterQuotaObservation', () => {
  it('resumes every local matching wait when the account usage store sees an early reset', async () => {
    const now = Date.now();
    const issue: SessionRuntimeIssueV1 = {
      v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit',
      code: 'usage_limit', provider: 'claude', occurredAt: now - 10_000,
      usageLimit: { v: 1, resetAtMs: now + 60_000, retryAfterMs: null, quotaScope: 'account',
        recoverability: 'wait', effectiveMeterId: 'weekly' },
    };
    const recovery: SessionUsageLimitRecoveryV1 = {
      v: 1, status: 'waiting', issueFingerprint: buildUsageLimitIssueFingerprint(issue), armedAtMs: issue.occurredAt,
      resetAtMs: issue.usageLimit!.resetAtMs, nextCheckAtMs: issue.usageLimit!.resetAtMs,
      attemptCount: 0, maxAttempts: 3, lastProbeError: null, selectedAuth: { kind: 'native' }, resumePromptMode: 'standard',
    };
    const recordKey = { providerId: 'claude', accountSubjectId: 'provider-account', subjectKind: 'account', quotaScope: 'account' } as const;
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const snapshot: ProviderAccountUsageSnapshotV1 = {
      v: 1, recordId, recordKey, providerId: 'claude', accountSubject: { kind: 'providerSubject', id: recordKey.accountSubjectId },
      fetchedAtMs: now - 1_000, observedAtMs: now - 1_000, staleAfterMs: 60_000,
      source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
      meters: [{ meterId: 'weekly', label: 'Weekly', status: 'ok', unit: 'count', used: null,
        limit: null, utilizationPct: 10, resetsAt: now + 120_000, details: {} }],
    };
    const session = (id: string, options: {
      active?: boolean;
      status?: 'cancelled';
      record?: string;
      machineId?: string;
      selectedAuth?: SessionUsageLimitRecoveryV1['selectedAuth'];
    } = {}) =>
      createSessionRecordFixture({ id, active: options.active, latestTurnStatus: 'failed', lastRuntimeIssue: issue,
        encryptionMode: 'plain', metadata: JSON.stringify({
          machineId: options.machineId ?? 'machine-1',
          providerAccountUsageRefsV1: { v: 1, recordIds: [options.record ?? recordId], updatedAtMs: now },
          sessionUsageLimitRecoveryV1: { ...recovery, status: options.status ?? recovery.status,
            selectedAuth: options.selectedAuth ?? recovery.selectedAuth },
        }) });
    const resumed: string[] = [];
    const pending: Promise<void>[] = [];
    const onError = vi.fn();
    const store = createProviderAccountUsageStore({
      onSnapshotAdvanced: (previous, current) => {
        if (!isQuotaRecoveryObservation(previous, current)) return;
        pending.push(resumeWaitsAfterQuotaObservation({
          credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
          machineId: 'machine-1', host: 'localhost', homeDir: '/home/example',
          snapshot: current, store, isAvailable: () => true, onError,
          fetchPage: async () => ({
            sessions: [session('live', { active: true }), session('inactive', { active: false }),
              session('connected-profile', {
                selectedAuth: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'primary' },
              }),
              session('connected-group', {
                selectedAuth: { kind: 'group', serviceId: 'claude-subscription', groupId: 'main', profileId: 'primary' },
              }),
              session('cancelled', { status: 'cancelled' }), session('unrelated', { record: 'paug_v1_unrelated' }),
              session('elsewhere', { machineId: 'machine-2' })],
            hasNext: false, nextCursor: null,
          }),
          resume: async (row) => { resumed.push(row.id); },
        }));
      },
    });
    store.recordSnapshot({ ...snapshot, fetchedAtMs: now - 5_000, observedAtMs: now - 5_000,
      meters: snapshot.meters.map((meter) => ({ ...meter, utilizationPct: 100 })) });
    expect(pending).toHaveLength(0);
    store.recordSnapshot(snapshot);
    await Promise.all(pending);
    expect(onError).not.toHaveBeenCalled();
    expect(resumed).toEqual(['live', 'inactive', 'connected-profile', 'connected-group']);
  });
});
