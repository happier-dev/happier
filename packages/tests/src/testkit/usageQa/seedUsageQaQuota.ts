import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomBytes } from 'node:crypto';

import { buildQualifiedPluginContributionKey, sealProviderAccountUsageSnapshot } from '@happier-dev/protocol';
import {
  buildProviderAccountUsageDaySummaryV1,
  PROVIDER_ACCOUNT_USAGE_DAY_MS,
  PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING,
  ProviderAccountUsageDaySummaryResponseV1Schema,
  ProviderAccountUsageDaySummaryWriteV1Schema,
  sealProviderAccountUsageDaySummaryV1,
} from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import {
  buildProviderAccountUsageRecordId,
  ProviderAccountUsageSnapshotV1Schema,
} from '@happier-dev/protocol/connect/providerAccountUsagePrimitives';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import {
  QualifiedConnectedAccountCredentialMutationSuccessV4Schema,
  QualifiedConnectedAccountCredentialWriteV4Schema,
  QualifiedProviderAccountUsageWriteSuccessV4Schema,
  QualifiedProviderAccountUsageWriteV4Schema,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { AccountScopedCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';

const predecessorUsageWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

const USAGE_QA_QUOTA_PATH = '/v4/connect/qualified/provider-account-usage';

const HOUR = 3_600_000;
const PLAN_FIXTURES = [
  { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, mode: 'api-key', label: 'Codex Studio', plan: 'Pro', price: 200 },
  { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, mode: 'setup-token', label: 'Claude Research', plan: 'Max', price: 100 },
] as const;

export async function seedUsageQaQuota(input: Readonly<{
  request: <T>(path: string, method?: string, body?: unknown) => Promise<T>;
  material: AccountScopedCryptoMaterial | null;
  nowMs: number;
}>) {
  const { material, nowMs, request } = input;
  const day = PROVIDER_ACCOUNT_USAGE_DAY_MS;
  const dayStartAtMs = Math.floor(nowMs / day) * day - 2 * day;
  const range = { startAtMs: dayStartAtMs, endAtMs: dayStartAtMs + day };
  return await Promise.all(PLAN_FIXTURES.map(async ({ service, mode, label, plan, price }, index) => {
    const ref = { service, accountId: `usage-qa-${index}` };
    const source = { ref, bindingKind: 'account' as const };
    const organizationId = `usage-qa-org-${index}`;
    const payload = { v: 1 as const, values: { token: 'synthetic-usage-qa-no-provider-access' } };
    const content = material
      ? sealQualifiedConnectedAccountContentEnvelope({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'credential', accountMode: 'e2ee', material, randomBytes, payload })
      : { t: 'plain' as const, v: payload };
    const credential = QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(await request(
      '/v4/connect/qualified/credential', 'POST', QualifiedConnectedAccountCredentialWriteV4Schema.parse({
        ref, expectedCredentialRevision: null, authenticationModeId: mode,
        content, metadata: { displayName: label, scopes: [], providerIdentity: { accountId: null, organizationId } },
      }),
    ));
    const providerId = buildQualifiedPluginContributionKey(ref.service);
    const recordKey = {
      providerId, accountSubjectId: buildQualifiedConnectedAccountLocalSubjectId(ref),
      subjectKind: 'unknown' as const, quotaScope: 'organization' as const, quotaScopeId: organizationId,
    };
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    const period = { startAtMs: dayStartAtMs - 20 * day, endAtMs: dayStartAtMs + 10 * day };
    const historical = [dayStartAtMs + HOUR, dayStartAtMs + 2 * HOUR, dayStartAtMs + 3 * HOUR];
    const current = [nowMs - 2 * HOUR, nowMs - HOUR, nowMs];
    const observations = [...historical, ...current];
    const snapshots = observations.map((observedAtMs, observation) => {
      const inCurrentWindow = observation >= historical.length;
      const used = 13 * ((observation % historical.length) + 1) + index * 6;
      const resetAtMs = inCurrentWindow ? nowMs + 2 * HOUR : dayStartAtMs + 5 * HOUR;
      return ProviderAccountUsageSnapshotV1Schema.parse({
        v: 1, recordId, recordKey, providerId, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data',
        accountSubject: { kind: 'provisionalLocalSubject', id: recordKey.accountSubjectId, mergeKey: ref.accountId },
        accountLabel: label, planLabel: plan, observedAtMs, fetchedAtMs: observedAtMs, staleAfterMs: 6 * HOUR,
        subscription: { status: 'subscribed', renewal: 'on', observedAtMs, staleAfterMs: 6 * HOUR,
          currentPeriodStartAtMs: period.startAtMs, currentPeriodEndAtMs: period.endAtMs,
          monetaryFacts: [{ kind: 'paid', amount: price, currency: 'USD', period,
            source: { kind: 'provider', id: 'usage-qa-plan', version: '1' }, effectiveAtMs: period.startAtMs, asOfMs: observedAtMs }] },
        meters: [{ meterId: 'five-hour', label: 'Five-hour', used, limit: 100, remaining: 100 - used,
          usedPct: used, remainingPct: 100 - used, utilizationPct: used, unit: 'count', status: 'ok',
          limitScope: 'account', confidence: 'exact', resetsAt: resetAtMs, resetAtMs, windowDurationMs: 5 * HOUR,
          details: { limitCategory: 'usage_limit' } }],
      });
    });
    for (const snapshot of snapshots) {
      const receipt = QualifiedProviderAccountUsageWriteSuccessV4Schema.parse(await request(
        USAGE_QA_QUOTA_PATH, 'POST', QualifiedProviderAccountUsageWriteV4Schema.parse({
          source, recordId, recordKey, status: 'ok', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
          expectedCredentialRevision: credential.credentialRevision,
          expectedConfigurationRevision: credential.configurationRevision ?? null,
          ...(material ? { payloadMode: 'sealed_account_scoped_v1',
            sealedPayload: sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy, material, snapshot, randomBytes }) }
            : { payloadMode: 'plain_json_v1', snapshot }),
        }),
      ));
      if (receipt.source?.status !== 'linked') throw new Error('Usage QA quota ownership was not linked');
    }

    const read = ProviderAccountUsageDaySummaryResponseV1Schema.parse(await request(
      USAGE_QA_QUOTA_PATH + '/day-summaries?' + new URLSearchParams({
        query: JSON.stringify({ recordId, range, includeMissingDays: true, includeCoverage: true }),
      }),
    ));
    const coverage = read.missingDays.find(row => row.dayStartAtMs === dayStartAtMs)?.coverage;
    const historicalSnapshots = snapshots.slice(0, historical.length);
    if (coverage?.observationCount !== historicalSnapshots.length) throw new Error('Usage QA quota day coverage disagrees with signed history');
    const summary = buildProviderAccountUsageDaySummaryV1({ recordId, dayStartAtMs, snapshots: historicalSnapshots });
    await request(USAGE_QA_QUOTA_PATH + '/day-summaries', 'PUT', ProviderAccountUsageDaySummaryWriteV1Schema.parse({
      recordId, dayStartAtMs, payload: {
        v: 1, clockBoundsVersion: 1, coverage,
        ...(material ? { encoding: PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING,
          content: sealProviderAccountUsageDaySummaryV1({ writePolicy: predecessorUsageWritePolicy, summary, material, randomBytes }) }
          : { content: { t: 'plain', v: summary } }),
      },
    }));
    return { source, recordId, dayStartAtMs, expectedUsed: snapshots.map(snapshot => snapshot.meters[0].used) };
  }));
}
