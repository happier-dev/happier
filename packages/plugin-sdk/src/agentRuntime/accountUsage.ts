import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import type { ProviderAccountSubscriptionV1 } from '@happier-dev/protocol/connect/accountSubscription';
import type { ConnectedServiceQuotaMeterV1 } from '@happier-dev/protocol/connect/connected-service-schemas';

/** Freshness for runtime allowance observations without a vendor-supplied freshness horizon. */
export const DEFAULT_AGENT_RUNTIME_QUOTA_FRESHNESS_MS = 5 * 60_000;

export type AgentAccountUsageRecordKey = Readonly<{
  providerId: string;
  accountSubjectId: string;
  subjectKind:
    | 'account'
    | 'workspace'
    | 'organization'
    | 'tenant'
    | 'subscription'
    | 'project'
    | 'modelFamily'
    | 'unknown';
  quotaScope:
    | 'account'
    | 'workspace'
    | 'organization'
    | 'project'
    | 'model'
    | 'provider'
    | 'unknown';
  quotaScopeId?: string;
}>;

export type AgentAccountUsageQuotaSource =
  | 'provider_api'
  | 'background_fetch'
  | 'runtime_event'
  | 'runtime_probe'
  | 'in_band_snapshot'
  | 'in_band_provider_snapshot'
  | 'manual_refresh'
  | 'user_probe'
  | 'cached'
  | 'unknown';

export type AgentAccountUsageQuotaConfidence =
  | 'exact'
  | 'derived'
  | 'estimated'
  | 'stale'
  | 'unknown';

export type AgentAccountUsageRecoveryCredit = Readonly<{
  id?: string;
  kind: 'usage_limit_reset' | 'rate_limit_reset' | 'quota_reset' | 'unknown';
  status:
    | 'available'
    | 'redeeming'
    | 'redeemed'
    | 'expired'
    | 'unavailable'
    | 'unknown';
  providerResetType?: string;
  appliesToProviderLimitId?: string | null;
  grantedAtMs?: number | null;
  expiresAtMs?: number | null;
  redeemStartedAtMs?: number | null;
  redeemedAtMs?: number | null;
  title?: string | null;
  description?: string | null;
}>;

export type AgentAccountUsageRecoveryCredits = Readonly<{
  availableCount: number;
  totalCount?: number;
  nextExpiresAtMs?: number | null;
  source?: AgentAccountUsageQuotaSource;
  confidence?: AgentAccountUsageQuotaConfidence;
  credits: AgentAccountUsageRecoveryCredit[];
}>;

/** Provider-observed subscription attached to the same account-usage record. */
export type AgentAccountUsageSubscription = Readonly<{
  status: 'subscribed' | 'none' | 'unavailable';
  renewal: 'on' | 'off' | 'unknown';
  observedAtMs: number;
  staleAfterMs: number;
  currentPeriodStartAtMs?: number;
  currentPeriodEndAtMs?: number;
  monetaryFacts?: ProviderAccountSubscriptionV1['monetaryFacts'];
  lastRefreshError?: Readonly<{
    observedAtMs: number;
    code: 'network' | 'malformed' | 'provider_backoff' | 'auth_failure' | 'missing_auth';
    status?: number;
  }>;
}>;

export type AgentAccountUsageMeter = Readonly<{
  meterId: string;
  label: string;
  used: number | null;
  limit: number | null;
  remaining?: number | null;
  remainingPct?: number | null;
  usedPct?: number | null;
  resetAtMs?: number | null;
  resetSource?:
    | 'header'
    | 'body'
    | 'provider_event'
    | 'provider_probe'
    | 'in_band_snapshot'
    | 'computed'
    | 'provider'
    | 'retry_after'
    | 'manual'
    | 'unknown';
  providerLimitId?: string;
  windowDurationMs?: number;
  modelId?: string | null;
  /** Model families whose models share this window; ids from the service's `metadata.usageModelFamilies`. */
  modelFamilies?: ConnectedServiceQuotaMeterV1['modelFamilies'];
  isExhausted?: boolean;
  isSoftLimited?: boolean;
  isCapacityLimited?: boolean;
  unit: 'count' | 'tokens' | 'credits' | 'usd' | 'requests' | 'unknown';
  utilizationPct: number | null;
  resetsAt: number | null;
  status: 'ok' | 'unavailable' | 'estimated';
  source?: AgentAccountUsageQuotaSource;
  scope?:
    | 'primary'
    | 'secondary'
    | 'daily'
    | 'weekly'
    | 'monthly'
    | 'five_hour'
    | 'seven_day'
    | 'session'
    | 'rolling'
    | 'model'
    | 'requests'
    | 'tokens'
    | 'unknown';
  limitScope?:
    | 'account'
    | 'workspace'
    | 'organization'
    | 'model'
    | 'provider'
    | 'session'
    | 'unknown';
  confidence?: AgentAccountUsageQuotaConfidence;
  details: Readonly<{
    note?: string | null;
    code?: string;
    rawScope?: string;
    remainingPct?: number | null;
    scope?: AgentAccountUsageMeter['scope'];
    providerLimitId?: string;
    limitCategory?:
      | 'usage_limit'
      | 'rate_limit'
      | 'capacity'
      | 'temporary_throttle'
      | 'auth_invalid'
      | 'plan_invalid'
      | 'validation_failed'
      | 'disabled'
      | 'unknown';
  }>;
}>;

export type AgentAccountUsageDiagnostic = Readonly<{
  kind:
    | 'unavailable'
    | 'provider_http'
    | 'runtime_signal'
    | 'projection'
    | 'validation'
    | 'storage'
    | 'unknown';
  code?: string;
  message?: string;
  status?: number;
  headers?: Record<string, string>;
  observedAtMs?: number;
}>;

/**
 * Provider-neutral account-usage observation accepted by the Agent runtime host.
 * The host owns validation and persistence; this type is only the author-facing DTO.
 */
export type AgentAccountUsageSnapshot = Readonly<{
  v: 1;
  recordKey: AgentAccountUsageRecordKey;
  providerId: string;
  accountSubject: Readonly<{
    kind: 'providerSubject' | 'provisionalLocalSubject';
    id: string;
    mergeKey?: string;
  }>;
  observedAtMs: number;
  fetchedAtMs: number;
  staleAfterMs: number;
  source:
    | 'runtimeSignal'
    | 'providerHttp'
    | 'proxy'
    | 'connectedServiceProbe'
    | 'cached'
    | 'manual'
    | 'unknown';
  confidence: 'confirmed' | 'estimated' | 'unknown';
  state:
    | 'not_loaded'
    | 'loaded_empty'
    | 'loaded_data'
    | 'stale_data'
    | 'error_last_known_good';
  planLabel?: string | null;
  accountLabel?: string | null;
  subscription?: AgentAccountUsageSubscription;
  recoveryCredits?: AgentAccountUsageRecoveryCredits;
  recoveryCreditDetails?: import('@happier-dev/protocol/connect/connected-service-schemas').ConnectedServiceQuotaRecoveryCreditDetailsByIdV1;
  meters: AgentAccountUsageMeter[];
  diagnostics?: AgentAccountUsageDiagnostic[];
}>;

/** Build the provisional observation submitted by a Session-scoped native allowance reader. */
export function buildAgentSessionAccountUsageSnapshot(input: Readonly<{
  providerId: string;
  sessionId: string;
  observedAtMs: number;
  fetchedAtMs: number;
  meters: AgentAccountUsageMeter[];
  planLabel?: string;
}>): AgentAccountUsageSnapshot {
  const { providerId, sessionId, observedAtMs, fetchedAtMs, meters, planLabel } = input;
  return {
    v: 1,
    providerId,
    recordKey: { providerId, accountSubjectId: sessionId, subjectKind: 'unknown', quotaScope: 'account' },
    accountSubject: { kind: 'provisionalLocalSubject', id: sessionId },
    observedAtMs,
    fetchedAtMs,
    staleAfterMs: DEFAULT_AGENT_RUNTIME_QUOTA_FRESHNESS_MS,
    source: 'runtimeSignal',
    confidence: 'confirmed',
    state: meters.length > 0 ? 'loaded_data' : 'loaded_empty',
    ...(planLabel === undefined ? {} : { planLabel }),
    meters,
  };
}

/** Builds the explicit record identity required only by provisional-to-stable adoption. */
export function buildAgentAccountUsageRecordId(recordKey: AgentAccountUsageRecordKey): string {
  return buildProviderAccountUsageRecordId(recordKey);
}
