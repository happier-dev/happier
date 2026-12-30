import { projectProviderAccountUsageQuotaReadV1 } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { buildProviderAccountUsageRecordId, PROVIDER_ACCOUNT_USAGE_DAY_MS,
  ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/providerAccountUsagePrimitives';

export function createUsageBestWeekHarnessQuota(endAtMs: number) {
  const recordKey = { providerId: 'example', accountSubjectId: 'personal', subjectKind: 'account', quotaScope: 'account' } as const;
  const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({
    v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'example',
    accountSubject: { kind: 'providerSubject', id: 'personal' }, observedAtMs: endAtMs, fetchedAtMs: endAtMs,
    staleAfterMs: PROVIDER_ACCOUNT_USAGE_DAY_MS, source: 'providerHttp', confidence: 'confirmed', planLabel: 'Studio',
    meters: [{ meterId: 'week', label: 'Weekly requests', used: 94, limit: 100, unit: 'requests',
      utilizationPct: 94, resetsAt: endAtMs, windowDurationMs: 7 * PROVIDER_ACCOUNT_USAGE_DAY_MS, status: 'ok', details: {} }],
  });
  return [projectProviderAccountUsageQuotaReadV1({
    input: { source: { ref: { service: { pluginId: 'example.usage', localId: 'usage' }, accountId: 'personal' }, bindingKind: 'account' } },
    current: null, history: { entries: [{ id: 'ended-week', observedAtMs: endAtMs, snapshot }], nextCursor: null },
    nowMs: endAtMs + 1,
  })];
}
