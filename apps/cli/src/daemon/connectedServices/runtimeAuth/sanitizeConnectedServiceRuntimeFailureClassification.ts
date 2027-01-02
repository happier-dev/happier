import { UsageLimitRecoveryAdmissionV1Schema } from '@happier-dev/protocol/teams/managedDefaults';
import { ConnectedServiceCredentialRevisionV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import { readConnectedServiceLimitCategoryV1 } from '@happier-dev/protocol/connect/connected-service-limit-category';
import { readSessionRuntimeFailureCause, SessionRuntimeUsageLimitDetailsV1Schema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import type { ConnectedAccountServiceKey } from '@happier-dev/protocol';

import type { ConnectedServiceChildSelection } from '../connectedServiceChildEnvironment';

import {
  ConnectedServiceRuntimeAuthFailureKindSchema,
  type ConnectedServiceRuntimeAuthFailureKind,
  type ConnectedServiceRuntimeFailureClassification,
  type ConnectedServiceRuntimeLimitCategory,
  type ConnectedServiceRuntimeQuotaScope,
} from './types';

const SAFE_STRING_MAX_LENGTH = 512;
const SAFE_ACTION_URL_MAX_LENGTH = 2_048;

const QUOTA_SCOPES = new Set<ConnectedServiceRuntimeQuotaScope>([
  'account',
  'workspace',
  'organization',
  'model',
  'provider',
  'unknown',
]);

const SOURCES = new Set<ConnectedServiceRuntimeFailureClassification['source']>([
  'structured_provider_error',
  'stable_provider_message',
  'provider_runtime_marker',
]);

const SECRETISH_VALUE_PATTERN =
  /\b(access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|authorization|bearer|secret|password|credential)\b/i;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized.length > 0 ? normalized : null;
}

function readBoundedString(value: unknown, maxLength = SAFE_STRING_MAX_LENGTH): string | null {
  const normalized = readNonEmptyString(value);
  if (!normalized || normalized.length > maxLength) return null;
  return normalized;
}

function readSafeProviderString(value: unknown): string | null {
  const normalized = readBoundedString(value);
  if (!normalized || SECRETISH_VALUE_PATTERN.test(normalized)) return null;
  return normalized;
}

function readNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return readBoundedString(value);
}

function readNullableSafeProviderString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return readSafeProviderString(value);
}

function readNullableTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.trunc(value));
}

function readNullableNonNegativeInteger(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim().length > 0
      ? Number(value)
      : null;
  if (numeric === null || !Number.isFinite(numeric) || numeric < 0) return null;
  return Math.trunc(numeric);
}

function readKind(value: unknown): ConnectedServiceRuntimeAuthFailureKind | null {
  const parsed = ConnectedServiceRuntimeAuthFailureKindSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Sole runtime-auth classification service-key ingress. Current writers emit
 * canonical qualified Plugin contribution keys; released bundled scalar ids
 * normalize through the protocol-owned legacy normalizer (provenance and
 * removal condition are documented there). Malformed, non-canonical, and
 * unknown scalar ids reject the whole classification so callers observe a
 * typed invalid-classification outcome instead of a silent identity change.
 */
function readServiceKeyIngress(value: unknown): ConnectedAccountServiceKey | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > SAFE_STRING_MAX_LENGTH) return null;
  return readBuiltInLegacyConnectedAccountServiceKeyIngress(normalized);
}

function readLimitCategory(value: unknown): ConnectedServiceRuntimeLimitCategory | undefined {
  return readConnectedServiceLimitCategoryV1(value) ?? undefined;
}

function readQuotaScope(value: unknown): ConnectedServiceRuntimeQuotaScope | undefined {
  return typeof value === 'string' && QUOTA_SCOPES.has(value as ConnectedServiceRuntimeQuotaScope)
    ? value as ConnectedServiceRuntimeQuotaScope
    : undefined;
}

function readSource(value: unknown): ConnectedServiceRuntimeFailureClassification['source'] | null {
  return typeof value === 'string' && SOURCES.has(value as ConnectedServiceRuntimeFailureClassification['source'])
    ? value as ConnectedServiceRuntimeFailureClassification['source']
    : null;
}

function readSafeAction(
  value: unknown,
): NonNullable<ConnectedServiceRuntimeFailureClassification['action']> | null {
  if (!isRecord(value) || value.kind !== 'open_url') return null;
  const rawUrl = readBoundedString(value.url, SAFE_ACTION_URL_MAX_LENGTH);
  if (!rawUrl || SECRETISH_VALUE_PATTERN.test(rawUrl)) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const labelKey = readSafeProviderString(value.labelKey);
  return { kind: 'open_url', ...(labelKey ? { labelKey } : {}), url: parsed.toString() };
}

function readRecoveryAction(
  value: unknown,
): NonNullable<ConnectedServiceRuntimeFailureClassification['recoveryAction']> | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'provider_state_sharing_required') return { kind: 'provider_state_sharing_required' };
  if (value.kind === 'quota_recovery_required') return { kind: 'quota_recovery_required' };
  return null;
}

function readConnectedServiceRecovery(value: unknown): ConnectedServiceRuntimeFailureClassification['connectedServiceRecovery'] | undefined {
  return value === 'available' || value === 'unavailable' ? value : undefined;
}

export function sanitizeConnectedServiceRuntimeFailureClassification(
  value: unknown,
  options: Readonly<{ retainAdmittedPreference?: true }> = {},
): ConnectedServiceRuntimeFailureClassification | null {
  if (!isRecord(value)) return null;
  const kind = readKind(value.kind);
  const serviceId = readServiceKeyIngress(value.serviceId);
  const source = readSource(value.source);
  if (!kind || !serviceId || !source) return null;

  const rateLimits = isRecord(value.rateLimits) ? value.rateLimits : null;
  const limitCategorySource = value.limitCategory === undefined ? rateLimits?.limitCategory : value.limitCategory;
  const limitCategory = readLimitCategory(limitCategorySource);
  const retryAfterMs = readNullableTimestampMs(value.retryAfterMs);
  const quotaScopeSource = value.quotaScope === undefined ? rateLimits?.quotaScope : value.quotaScope;
  const quotaScope = readQuotaScope(quotaScopeSource);
  const providerLimitIdSource = value.providerLimitId === undefined ? rateLimits?.providerLimitId : value.providerLimitId;
  const providerLimitId = readNullableSafeProviderString(providerLimitIdSource);
  const httpStatus = value.httpStatus;
  const sourceProviderAccountId = readNullableSafeProviderString(value.sourceProviderAccountId);
  const sourceProviderOrganizationId = readNullableSafeProviderString(value.sourceProviderOrganizationId);
  const providerReportedOrganizationId = readNullableSafeProviderString(value.providerReportedOrganizationId);
  const sourceAccountLabel = sourceProviderAccountId
    ? readNullableSafeProviderString(value.sourceAccountLabel)
    : null;
  const failingAccessTokenFingerprint = readNullableSafeProviderString(value.failingAccessTokenFingerprint);
  const groupGeneration = readNullableNonNegativeInteger(value.groupGeneration);
  const expectedCredentialRevision = ConnectedServiceCredentialRevisionV1Schema.safeParse(
    value.expectedCredentialRevision,
  );
  const actionSource = value.action === undefined ? rateLimits?.action : value.action;
  const action = readSafeAction(actionSource);
  const recoveryAction = readRecoveryAction(value.recoveryAction);
  const connectedServiceRecovery = readConnectedServiceRecovery(value.connectedServiceRecovery);

  const usageLimitRecoveryPreference = options.retainAdmittedPreference && kind === 'usage_limit'
    ? UsageLimitRecoveryAdmissionV1Schema.safeParse(value.usageLimitRecoveryPreference) : null;
  const rejectedInput = isRecord(value.rejectedInput) ? value.rejectedInput : null;
  const rejectedLocalId = readPendingLocalId(rejectedInput?.localId);
  const refusalTime = rejectedInput?.occurredAt;
  if (value.rejectedInput !== undefined && ((kind !== 'usage_limit' && kind !== 'auth_expired' && kind !== 'refresh_failed') || !rejectedLocalId
    || typeof refusalTime !== 'number' || !Number.isSafeInteger(refusalTime) || refusalTime < 0)) return null;

  return {
    kind,
    ...(usageLimitRecoveryPreference?.success ? { usageLimitRecoveryPreference: usageLimitRecoveryPreference.data } : {}),
    ...(rejectedLocalId && typeof refusalTime === 'number'
      ? { rejectedInput: { localId: rejectedLocalId, occurredAt: refusalTime } } : {}),
    ...(kind === 'auth_expired' && typeof httpStatus === 'number' && Number.isInteger(httpStatus)
      && httpStatus >= 100 && httpStatus <= 599 ? { httpStatus } : {}),
    ...(kind === 'auth_expired' && source === 'structured_provider_error' && value.providerAccessWithdrawn === true
      ? { providerAccessWithdrawn: true as const } : {}),
    ...(readBoundedString(value.runtimeIssueFingerprint) ? { runtimeIssueFingerprint: readBoundedString(value.runtimeIssueFingerprint) } : {}),
    ...(limitCategory ? { limitCategory } : {}),
    serviceId,
    profileId: readNullableString(value.profileId),
    groupId: readNullableString(value.groupId),
    resetsAtMs: readNullableTimestampMs(value.resetsAtMs),
    ...(value.retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(quotaScope ? { quotaScope } : {}),
    ...(kind === 'usage_limit' && quotaScope === 'unknown'
      && source === 'stable_provider_message' && value.pendingQuotaScope === 'account'
      ? { pendingQuotaScope: 'account' as const } : {}),
    ...(providerLimitIdSource === undefined ? {} : { providerLimitId }),
    ...(value.sourceProviderAccountId === null ? { sourceProviderAccountId: null }
      : sourceProviderAccountId ? { sourceProviderAccountId } : {}),
    ...(value.sourceProviderOrganizationId === null ? { sourceProviderOrganizationId: null }
      : sourceProviderAccountId && sourceProviderOrganizationId ? { sourceProviderOrganizationId } : {}),
    ...(value.providerReportedOrganizationId === undefined ? {} : { providerReportedOrganizationId }),
    ...(sourceProviderAccountId && value.sourceAccountLabel !== undefined ? { sourceAccountLabel } : {}),
    ...(failingAccessTokenFingerprint ? { failingAccessTokenFingerprint } : {}),
    ...(groupGeneration === null ? {} : { groupGeneration }),
    ...(expectedCredentialRevision.success
      ? { expectedCredentialRevision: expectedCredentialRevision.data }
      : {}),
    ...(actionSource === undefined ? {} : { action }),
    planType: readNullableSafeProviderString(value.planType),
    ...(connectedServiceRecovery ? { connectedServiceRecovery } : {}),
    rateLimits: null,
    source,
    ...(value.recoveryAction === undefined ? {} : { recoveryAction }),
  };
}

export function readConnectedServiceRuntimeFailureFromDiagnostic(
  diagnostic: unknown,
): ConnectedServiceRuntimeFailureClassification | null {
  if (!isRecord(diagnostic)) return null;
  const details = isRecord(diagnostic.details) ? diagnostic.details : null;
  const classification = diagnostic.runtimeAuthClassification ?? details?.runtimeAuthClassification;
  if (!isRecord(classification)) return null;
  const { rejectedInput: _hostOnly, ...providerFailure } = classification;
  return sanitizeConnectedServiceRuntimeFailureClassification({
    ...providerFailure,
    httpStatus: readSessionRuntimeFailureCause(diagnostic)?.httpStatus,
  });
}

export type ConnectedServiceFailureSelection =
  | Pick<Extract<ConnectedServiceChildSelection, { kind: 'profile' }>, 'kind' | 'serviceId' | 'profileId' | 'credentialRevision'>
  | Pick<Extract<ConnectedServiceChildSelection, { kind: 'group' }>, 'kind' | 'serviceId' | 'groupId' | 'activeProfileId' | 'credentialRevision'>
    & Readonly<{ generation: number | null }>;

/** Bind terminal usage or sign-in evidence to the exact account this runtime admitted. */
export function classifySelectedConnectedServiceRuntimeFailure(
  diagnostic: unknown,
  selections: Iterable<ConnectedServiceFailureSelection>,
  agentServiceIds: readonly ConnectedAccountServiceKey[],
  options?: Readonly<{ allowScopedSignInRefusal?: boolean; refusedInput?: true }>,
): ConnectedServiceRuntimeFailureClassification | null {
  const declared = readConnectedServiceRuntimeFailureFromDiagnostic(diagnostic);
  if (!isRecord(diagnostic) || !isRecord(diagnostic.details)) return declared;

  const details = diagnostic.details;
  const cause = options?.allowScopedSignInRefusal || options?.refusedInput ? readSessionRuntimeFailureCause(diagnostic) : null;
  const providerAccessWithdrawn = cause?.phase === 'authentication' && cause.failureReason === 'authentication_required';
  const declaredSignInRefusal = declared?.kind === 'auth_expired' && (options?.refusedInput || declared.groupId === null);
  if (cause?.httpStatus === 401
    && (declared ? declaredSignInRefusal && providerAccessWithdrawn
      : options?.refusedInput ? providerAccessWithdrawn : cause.phase === 'authentication' || agentServiceIds.length === 1)) {
    // Bind exact refusal evidence to the account that served the request.
    const [selection, ambiguous] = Array.from(selections).filter(entry =>
      agentServiceIds.includes(entry.serviceId) && (!declared || declared.serviceId === entry.serviceId));
    const profileId = selection?.kind === 'group' ? selection.activeProfileId : selection?.profileId;
    const groupId = selection?.kind === 'group' ? selection.groupId : null;
    if (selection && profileId && !ambiguous && (selection.kind === 'profile' || options?.refusedInput)
      && (declared?.profileId == null || declared.profileId === profileId)
      && (declared?.groupId == null || declared.groupId === groupId)
      && (declared?.expectedCredentialRevision == null || declared.expectedCredentialRevision === selection.credentialRevision)) {
      return sanitizeConnectedServiceRuntimeFailureClassification({
        ...declared,
        kind: 'auth_expired',
        httpStatus: cause.httpStatus,
        limitCategory: 'auth_invalid',
        serviceId: selection.serviceId,
        profileId,
        groupId,
        ...(selection.kind === 'group' ? { groupGeneration: selection.generation } : {}),
        expectedCredentialRevision: selection.credentialRevision,
        source: 'structured_provider_error',
        ...(providerAccessWithdrawn ? { providerAccessWithdrawn: true } : {}),
      });
    }
    return declared;
  }
  if (declared && (declared.kind !== 'usage_limit' || declared.groupId !== null
    || declared.connectedServiceRecovery === 'unavailable')) return declared;
  const usage = SessionRuntimeUsageLimitDetailsV1Schema.safeParse(details.usageLimit);
  if (!usage.success || usage.data.limitCategory !== 'usage_limit') return declared;

  const limit = usage.data;
  // Launch selections also contain optional system-tool accounts. Infer an
  // unnamed service only for an Agent with a single declared model service.
  const serviceId = limit.connectedService?.serviceId ?? declared?.serviceId
    ?? (agentServiceIds.length === 1 ? agentServiceIds[0] : undefined);
  if (!serviceId || !agentServiceIds.includes(serviceId)) return declared;
  const [selection, ambiguous] = Array.from(selections).filter(selection => selection.serviceId === serviceId);
  if (!selection || ambiguous
    || (declared?.profileId && (declared.serviceId !== serviceId
      || declared.profileId !== (selection.kind === 'group' ? selection.activeProfileId : selection.profileId)))
    || (declared?.expectedCredentialRevision && declared.expectedCredentialRevision !== selection.credentialRevision)) return declared;
  // Terminal text describes the failure but cannot prove the selected member's current allowance.
  const requiresQuotaReading = limit.quotaScope === 'unknown'
    || (details.usageLimitEvidence === 'terminal_text'
      && (limit.quotaScope === 'account' || limit.quotaScope === 'organization' || limit.quotaScope === 'workspace'));
  return sanitizeConnectedServiceRuntimeFailureClassification({
    ...declared,
    kind: 'usage_limit',
    limitCategory: limit.limitCategory,
    serviceId: selection.serviceId,
    profileId: selection.kind === 'group' ? selection.activeProfileId : selection.profileId,
    groupId: selection.kind === 'group' ? selection.groupId : null,
    groupGeneration: selection.kind === 'group' ? selection.generation : null,
    expectedCredentialRevision: selection.credentialRevision,
    resetsAtMs: limit.resetAtMs,
    retryAfterMs: limit.retryAfterMs,
    quotaScope: requiresQuotaReading ? 'unknown' : limit.quotaScope,
    ...(requiresQuotaReading && selection.kind === 'group' ? { pendingQuotaScope: 'account' } : {}),
    providerLimitId: limit.providerLimitId,
    planType: limit.planType,
    action: limit.action,
    source: requiresQuotaReading ? 'stable_provider_message' : 'structured_provider_error',
  });
}

/** Whether this running Session is the source of a connected-account failure report. */
export function hasConnectedServiceInputReportSource({
  selections, modelSourceRefusal, issue, declaredServiceIds,
}: Readonly<{
  selections: readonly ConnectedServiceChildSelection[];
  modelSourceRefusal?: ConnectedServiceRuntimeFailureClassification;
  issue?: SessionRuntimeIssueV1;
  declaredServiceIds: () => readonly ConnectedAccountServiceKey[];
}>): boolean {
  if (selections.some(selection => selection.kind === 'group') || modelSourceRefusal?.groupId) return true;
  if (!issue) return selections.length > 0 || Boolean(modelSourceRefusal?.profileId);
  const classification = classifySelectedConnectedServiceRuntimeFailure(
    { details: { usageLimit: issue.usageLimit } }, selections, declaredServiceIds(),
  );
  return classification?.quotaScope === 'account'
    || (issue.usageLimit?.limitCategory === 'usage_limit' && modelSourceRefusal?.quotaScope === 'account');
}
