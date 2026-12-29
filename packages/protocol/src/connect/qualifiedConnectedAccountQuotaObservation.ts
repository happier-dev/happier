import type { PluginConnectedAccountDescriptorContributionV2 } from './pluginConnectedAccountAuthenticationV2.js';
import { buildQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import type { QualifiedConnectedAccountProfileV4 } from './qualifiedConnectedAccountsV4.js';
import { buildQualifiedConnectedAccountLocalSubjectId, type QualifiedConnectedAccountRef } from './qualifiedConnectedAccountPersistence.js';
import { readConnectedServiceQuotaMeterExhaustion } from './connectedServiceQuotaLimitSelection.js';
import type { ConnectedServiceQuotaMeterV1, ConnectedServiceQuotaRecoveryCreditDetailsByIdV1,
    ConnectedServiceQuotaRecoveryCreditsV1 } from './connectedServiceSchemas.js';
import type { ProviderAccountSubscriptionV1 } from './accountSubscription.js';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema,
    type ProviderAccountUsageRecordKeyV1, type ProviderAccountUsageSnapshotV1 } from './providerAccountUsagePrimitives.js';

/** The facts returned by the qualified service's existing quota callback. */
export type QualifiedConnectedAccountQuotaObservation = Readonly<{
    observedAtMs: number;
    providerOrganizationId?: string;
    planLabel?: string | null;
    subscription?: ProviderAccountSubscriptionV1;
    recoveryCredits?: ConnectedServiceQuotaRecoveryCreditsV1;
    recoveryCreditDetails?: ConnectedServiceQuotaRecoveryCreditDetailsByIdV1;
    limits: readonly (Readonly<{ id: string; resetsAtMs?: number | null }>
        & Partial<Pick<ConnectedServiceQuotaMeterV1, 'label' | 'providerLimitId' | 'used' | 'limit' | 'remaining'
            | 'remainingPct' | 'utilizationPct' | 'unit' | 'status' | 'isExhausted' | 'details' | 'confidence'
            | 'windowDurationMs' | 'modelId' | 'scope' | 'limitScope'>>
        & Readonly<{ modelFamilies?: readonly string[] }>)[];
}>;

export type QualifiedProviderAccountUsageIdentity = Pick<ProviderAccountUsageSnapshotV1,
    'recordId' | 'recordKey' | 'providerId' | 'accountSubject'>;

/** Shared identity for quota probes, connection completion and native runtime observations. */
export function buildProviderAccountUsageIdentityFromQualifiedAccount(input: Readonly<{
    ref: QualifiedConnectedAccountRef;
    providerIdentity?: QualifiedConnectedAccountProfileV4['providerIdentity'];
    usageIdentity?: PluginConnectedAccountDescriptorContributionV2['usageIdentity'];
    providerOrganizationId?: string | null;
}>): QualifiedProviderAccountUsageIdentity {
    const providerId = input.usageIdentity?.providerId ?? buildQualifiedPluginContributionKey(input.ref.service);
    const providerAccountId = input.providerIdentity?.accountId?.trim() ?? '';
    const accountSubjectId = providerAccountId || buildQualifiedConnectedAccountLocalSubjectId(input.ref);
    // A provider account keeps its observed organization scope. An account naming only its organization (a Vercel team
    // token) keys identity-free usage to the organization stored on that account, whatever one probe reported, so its
    // source initialization and every acquisition share one record per team; Home's ownership check
    // (protocol isProviderAccountUsageIdentityMatch) admits exactly that organization.
    const providerOrganizationId = providerAccountId
        ? input.providerOrganizationId?.trim()
        : input.providerIdentity?.organizationId?.trim();
    const recordKey: ProviderAccountUsageRecordKeyV1 = {
        providerId, accountSubjectId,
        subjectKind: providerAccountId ? 'account' : 'unknown',
        quotaScope: providerOrganizationId ? 'organization' : 'account',
        ...(providerOrganizationId ? { quotaScopeId: providerOrganizationId } : {}),
    };
    return {
        providerId, recordKey, recordId: buildProviderAccountUsageRecordId(recordKey),
        accountSubject: providerAccountId
            ? { kind: 'providerSubject', id: accountSubjectId }
            : { kind: 'provisionalLocalSubject', id: accountSubjectId,
                mergeKey: accountSubjectId },
    };
}

export function projectQualifiedConnectedAccountQuotaMeters(
  limits: QualifiedConnectedAccountQuotaObservation['limits'],
): ConnectedServiceQuotaMeterV1[] {
  return limits.map((limit) => {
    const used =
      typeof limit.used === 'number' && Number.isFinite(limit.used)
        ? limit.used
        : null;
    const remaining =
      typeof limit.remaining === 'number'
      && Number.isFinite(limit.remaining)
        ? limit.remaining
        : null;
    const total = typeof limit.limit === 'number' && Number.isFinite(limit.limit)
      ? limit.limit
      : used !== null && remaining !== null ? used + remaining : null;
    const hasPositiveTotal =
      total !== null && Number.isFinite(total) && total > 0;
    const usedPct = typeof limit.utilizationPct === 'number' && Number.isFinite(limit.utilizationPct)
      ? Math.min(100, Math.max(0, limit.utilizationPct))
      : hasPositiveTotal && used !== null ? Math.min(100, Math.max(0, (used / total) * 100)) : null;
    const remainingPct = typeof limit.remainingPct === 'number' && Number.isFinite(limit.remainingPct)
      ? Math.min(100, Math.max(0, limit.remainingPct))
      : hasPositiveTotal && remaining !== null ? Math.min(100, Math.max(0, (remaining / total) * 100)) : null;
    const resetsAt =
      typeof limit.resetsAtMs === 'number'
      && Number.isInteger(limit.resetsAtMs)
      && limit.resetsAtMs >= 0
        ? limit.resetsAtMs
        : null;
    const meter = {
      meterId: limit.id,
      label: limit.label ?? limit.id,
      used,
      limit: total,
      remaining,
      remainingPct,
      usedPct,
      resetAtMs: resetsAt,
      resetSource: resetsAt === null ? 'unknown' as const : 'provider' as const,
      providerLimitId: limit.providerLimitId ?? limit.id,
      ...(limit.windowDurationMs === undefined ? {} : { windowDurationMs: limit.windowDurationMs }),
      ...(limit.modelId === undefined ? {} : { modelId: limit.modelId }),
      ...(limit.modelFamilies?.length ? { modelFamilies: [...limit.modelFamilies] } : {}),
      unit: limit.unit ?? 'unknown' as const,
      utilizationPct: usedPct,
      resetsAt,
      status: limit.status ?? (used !== null || remaining !== null || usedPct !== null || remainingPct !== null
        ? 'ok' as const : 'unavailable' as const),
      source: 'provider_api' as const,
      scope: limit.scope ?? 'unknown' as const,
      limitScope: limit.limitScope ?? 'account' as const,
      confidence: limit.confidence ?? 'exact' as const,
      details: {
        ...limit.details,
        providerLimitId: limit.providerLimitId ?? limit.id,
        remainingPct,
      },
    };
    const isExhausted = readConnectedServiceQuotaMeterExhaustion({ ...meter, isExhausted: limit.isExhausted });
    return { ...meter, ...(isExhausted === undefined ? {} : { isExhausted }) };
  });
}

export function buildProviderAccountUsageSnapshotFromPluginConnectedAccountQuota(
  input: Readonly<{
    profile: Pick<QualifiedConnectedAccountProfileV4, 'ref' | 'providerIdentity' | 'displayName'>;
    quota: QualifiedConnectedAccountQuotaObservation;
    staleAfterMs: number;
    usageIdentity?: PluginConnectedAccountDescriptorContributionV2['usageIdentity'];
  }>,
): ProviderAccountUsageSnapshotV1 {
  const identity = buildProviderAccountUsageIdentityFromQualifiedAccount({
    ref: input.profile.ref, providerIdentity: input.profile.providerIdentity,
    usageIdentity: input.usageIdentity, providerOrganizationId: input.quota.providerOrganizationId,
  });
  const observedAtMs = Math.trunc(input.quota.observedAtMs);
  const meters = projectQualifiedConnectedAccountQuotaMeters(input.quota.limits);
  return ProviderAccountUsageSnapshotV1Schema.parse({
    v: 1,
    ...identity,
    observedAtMs,
    fetchedAtMs: observedAtMs,
    staleAfterMs: Math.max(1, Math.trunc(input.staleAfterMs)),
    source: 'providerHttp',
    confidence: 'confirmed',
    state: meters.length > 0 ? 'loaded_data' : 'loaded_empty',
    accountLabel: input.profile.displayName ?? null,
    ...(input.quota.planLabel === undefined ? {} : { planLabel: input.quota.planLabel }),
    ...(input.quota.subscription ? { subscription: input.quota.subscription } : {}),
    ...(input.quota.recoveryCredits ? { recoveryCredits: input.quota.recoveryCredits } : {}),
    ...(input.quota.recoveryCreditDetails ? { recoveryCreditDetails: input.quota.recoveryCreditDetails } : {}),
    meters,
  });
}
