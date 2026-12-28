import { readCodexSpendLimitCode } from '@happier-dev/protocol/agents/codex/spendLimit';
import { parseTimestampMs } from '@happier-dev/plugin-sdk';
import { classifyProviderLimitEvidence, CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/plugin-sdk/connected-accounts';
import { readCodexAppServerErrorPayload } from '../../../../runtime/appServer/turns/errorPayload.js';
import { CODEX_OPENAI_API_KEY_SERVICE_ID } from '../../../../runtime/connectedAccountKeys.js';
import { readCodexUsageLimitRecoveryEvidence } from '../../quota/rateLimitSnapshot.js';

type ProviderLimitCategory = ReturnType<typeof classifyProviderLimitEvidence>['category'];

export type CodexConnectedServiceRuntimeFailureKind =
  | 'usage_limit'
  | 'rate_limit'
  | 'temporary_throttle'
  | 'capacity'
  | 'auth_expired'
  | 'account_changed'
  | 'refresh_failed'
  | 'permission_denied'
  | 'plan'
  | 'unknown';

export type CodexConnectedServiceRuntimeFailureClassification = Readonly<{
  kind: CodexConnectedServiceRuntimeFailureKind;
  limitCategory?: ProviderLimitCategory;
  serviceId: string;
  profileId: string | null;
  groupId: string | null;
  resetsAtMs: number | null;
  retryAfterMs: number | null;
  connectedServiceRecovery?: 'available' | 'unavailable';
  providerAccessWithdrawn?: true;
  quotaScope?: 'provider' | 'model' | 'account';
  providerLimitId?: string | null;
  planType: string | null;
  sourceProviderAccountId?: string | null;
  sourceAccountLabel?: string | null;
  failingAccessTokenFingerprint?: string | null;
  groupGeneration?: number | null;
  expectedCredentialRevision?: string | null;
  rateLimits: unknown | null;
  source: 'structured_provider_error' | 'stable_provider_message' | 'provider_runtime_marker';
  recoveryAction?: CodexConnectedServiceRecoveryAction | null;
}>;

export type CodexConnectedServiceRecoveryAction =
  | Readonly<{ kind: 'provider_state_sharing_required' }>
  | Readonly<{ kind: 'quota_recovery_required' }>;

export type CodexConnectedServiceGenericRuntimeIssueSource =
  | 'usage_limit'
  | 'auth_error'
  | 'permission_blocked'
  | 'other'
  | null;

export type ClassifyCodexConnectedServiceAuthFailureInput = Readonly<{
  providerErrorPath: boolean;
  error: unknown;
  serviceId: string;
  profileId: string | null;
  groupId: string | null;
  nowMs?: number | null;
  /** Limits Codex reported during the failed turn. Its usage-limit error itself carries no reset time. */
  turnRateLimits?: unknown;
  genericRuntimeIssueSource?: CodexConnectedServiceGenericRuntimeIssueSource;
  sourceAccountIdentity?: Readonly<{
    providerAccountId?: string | null;
    accountLabel?: string | null;
    credentialFingerprint?: string | null;
    groupGeneration?: string | number | null;
    credentialRevision?: string | null;
  }> | null;
}>;

const CODEX_ACCOUNT_CHANGED_MESSAGE =
  'Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readCredentialFingerprint(value: unknown): string | null {
  const fingerprint = readString(value);
  return fingerprint && /^sha256:[a-f0-9]{8}$/u.test(fingerprint) ? fingerprint : null;
}

function readErrorRecord(value: unknown): Record<string, unknown> | null {
  const root = isRecord(value) ? value : null;
  const direct = isRecord(root?.error) ? root.error : null;
  const turn = isRecord(root?.turn) ? root.turn : null;
  const turnError = isRecord(turn?.error) ? turn.error : null;
  const data = isRecord(root?.data) ? root.data : null;
  const dataDirect = isRecord(data?.error) ? data.error : null;
  const dataTurn = isRecord(data?.turn) ? data.turn : null;
  const dataTurnError = isRecord(dataTurn?.error) ? dataTurn.error : null;
  return direct ?? turnError ?? dataDirect ?? dataTurnError ?? data ?? root;
}

function readErrorText(value: unknown): string {
  if (typeof value === 'string') return value;
  const record = readErrorRecord(value);
  if (!record) return value instanceof Error ? value.message : '';
  return [
    value instanceof Error ? value.message : null,
    record.message,
    record.additionalDetails,
    record.additional_details,
    record.error,
    record.code,
    record.codexErrorInfo,
    record.codex_error_info,
  ]
    .filter((part): part is string => typeof part === 'string')
    .join(' ');
}

function isStructuredUsageLimitCode(value: string | null): boolean {
  const evidence = classifyProviderLimitEvidence({ code: value });
  return evidence.category === 'usage_limit' && evidence.confidence === 'high';
}

function readStructuredAuthExpiry(value: string | null): 'withdrawn' | 'expired' | null {
  const normalized = value?.replace(/[_\-\s]/gu, '').toLowerCase() ?? null;
  if (normalized === 'tokenrevoked') return 'withdrawn';
  const expired = normalized === 'tokeninvalidated'
    || normalized === 'invalidgrant'
    || normalized === 'refreshtokenexpired'
    || normalized === 'unauthenticated'
    || normalized === 'unauthorized'
    || normalized === 'authenticationrequired';
  return expired ? 'expired' : null;
}

/** Codex's native errors have no code field: it ends the formatted message with the code OpenAI returned. */
function readNativeAuthErrorCode(message: unknown): string | null {
  return typeof message === 'string' ? /, auth error code: ([a-z0-9_]+)$/iu.exec(message.trim())?.[1] ?? null : null;
}

function isStructuredRefreshFailureCode(value: string | null): boolean {
  return value === 'refresh_token_invalidated'
    || value === 'refresh_token_reused'
    || value === 'refresh_token_revoked'
    // The host's own answer once the vendor has refused the renewal for good.
    || value === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
}

function containsOauthTokenInvalidatedMessage(text: string): boolean {
  return /\binvalidated\s+oauth\s+token\b/iu.test(text);
}

export function isCodexWorkspaceRoutingUnauthorizedFailure(value: unknown): boolean {
  return /(?:^|\s)workspace routing discovery unauthorized \(401\)(?:$|\s|[.,;])/iu.test(
    readErrorText(value),
  );
}

function containsRefreshTokenFailureMessage(text: string): boolean {
  return /\brefresh\s+token\s+has\s+already\s+been\s+used\b/iu.test(text)
    || /\brefresh\s+token\s+(?:(?:has\s+been|was)\s+)?(?:invalidated|revoked)\b/iu.test(text);
}

function readAccountUnavailableModel(text: string): string | null {
  return /The\s+['"]([^'"]+)['"]\s+model\s+is\s+not\s+supported\s+when\s+using\s+Codex\s+with\s+a\s+ChatGPT\s+account\./iu.exec(text)?.[1]?.trim()
    || /\bmodel\s+['"]([^'"]+)['"]\s+is\s+not\s+(?:enabled\b|available\s+for\s+(?:your|this|the)\s+account\b)/iu.exec(text)?.[1]?.trim()
    || /\b['"]?([a-z0-9][a-z0-9._:/-]*)['"]?\s+model\s+is\s+not\s+available\s+for\s+(?:your|this|the)\s+account\b/iu.exec(text)?.[1]?.trim()
    || null;
}

function containsTemporaryThrottleMessage(text: string): boolean {
  return /\btemporar(?:y|ily)\s+limiting\s+requests\b/iu.test(text)
    && /\bnot\s+your\s+usage\s+limit\b/iu.test(text);
}

/** Codex keeps OpenAI's sentence, but drops the retry header, when a rate limit arrives inside the answer. */
function readRateLimitSentencePauseMs(text: string): number | null {
  const match = /\btry\s+again\s+in\s+(?:(\d+)m\s*)?(\d+(?:\.\d+)?)\s*(ms|s)\b/iu.exec(text);
  if (!match) return null;
  const minutesMs = Number(match[1] ?? 0) * 60_000;
  const remainingMs = Number(match[2]) * (match[3]?.toLowerCase() === 'ms' ? 1 : 1000);
  const pauseMs = Math.ceil(minutesMs + remainingMs);
  return Number.isFinite(pauseMs) ? pauseMs : null;
}

function containsStableUsageLimitMessage(text: string): boolean {
  return /\byou(?:['\u2019]ve|\s+have)\s+hit\s+your\s+usage\s+limit\b/iu.test(text)
    && /\btry\s+again\s+at\b/iu.test(text);
}

// An unqualified limit is for the ChatGPT account. The next sentence varies by plan.
function readAccountUsageLimitScope(text: string): 'account' | undefined {
  return /\byou(?:['\u2019]ve|\s+have)\s+hit\s+your\s+usage\s+limit\./iu.test(text)
    ? 'account'
    : undefined;
}

function readResetAtMs(value: unknown): number | null {
  if (typeof value === 'number') return parseTimestampMs(value);
  const text = readString(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function readDurationMs(value: unknown): number | null {
  const text = readString(value);
  const numeric = typeof value === 'number' ? value : text !== null ? Number(text) : null;
  if (numeric === null || !Number.isFinite(numeric) || numeric < 0) return null;
  return Math.trunc(numeric);
}

function readDurationSecondsAsMs(value: unknown): number | null {
  const text = readString(value);
  const numeric = typeof value === 'number' ? value : text !== null ? Number(text) : null;
  if (numeric === null || !Number.isFinite(numeric) || numeric < 0) return null;
  return Math.trunc(numeric * 1000);
}

function readNonNegativeInteger(value: unknown): number | null {
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim().length > 0
      ? Number(value)
      : null;
  if (numeric === null || !Number.isFinite(numeric) || numeric < 0) return null;
  return Math.trunc(numeric);
}

function readRetryAfterMs(record: Record<string, unknown> | null): number | null {
  const explicitMs = readDurationMs(record?.retryAfterMs ?? record?.retry_after_ms);
  if (explicitMs !== null) return explicitMs;
  return readDurationSecondsAsMs(record?.retryAfter ?? record?.retry_after ?? record?.['retry-after']);
}

function readProviderResetAtMs(record: Record<string, unknown> | null): number | null {
  return readDurationMs(record?.resetsAtMs)
    ?? readResetAtMs(record?.resetsAt ?? record?.resets_at);
}

function buildClassification(
  input: ClassifyCodexConnectedServiceAuthFailureInput,
  params: Readonly<{
    kind: CodexConnectedServiceRuntimeFailureKind;
    limitCategory?: CodexConnectedServiceRuntimeFailureClassification['limitCategory'];
    resetsAtMs?: number | null;
    retryAfterMs?: number | null;
    quotaScope?: CodexConnectedServiceRuntimeFailureClassification['quotaScope'];
    providerLimitId?: string | null;
    planType?: string | null;
    rateLimits?: unknown | null;
    source: CodexConnectedServiceRuntimeFailureClassification['source'];
    recoveryAction?: CodexConnectedServiceRecoveryAction | null;
  }>,
): CodexConnectedServiceRuntimeFailureClassification {
  const sourceProviderAccountId = readString(input.sourceAccountIdentity?.providerAccountId);
  const sourceAccountLabel = sourceProviderAccountId
    ? readString(input.sourceAccountIdentity?.accountLabel)
    : null;
  const failingAccessTokenFingerprint = sourceProviderAccountId
    ? readCredentialFingerprint(input.sourceAccountIdentity?.credentialFingerprint)
    : null;
  const groupGeneration = readNonNegativeInteger(input.sourceAccountIdentity?.groupGeneration);
  const rawCredentialRevision = input.sourceAccountIdentity?.credentialRevision;
  const expectedCredentialRevision = typeof rawCredentialRevision === 'string'
    && /^csr_[A-Za-z0-9_-]{22,64}$/u.test(rawCredentialRevision)
    ? rawCredentialRevision
    : null;
  const hasTimedProfileRetry = params.kind === 'temporary_throttle'
    && input.profileId !== null && params.retryAfterMs != null;
  return {
    kind: params.kind,
    ...(params.limitCategory ? { limitCategory: params.limitCategory } : {}),
    serviceId: input.serviceId,
    profileId: input.profileId,
    groupId: input.groupId,
    resetsAtMs: params.resetsAtMs ?? null,
    retryAfterMs: params.retryAfterMs ?? null,
    connectedServiceRecovery: input.serviceId === CODEX_OPENAI_API_KEY_SERVICE_ID && !input.groupId && !hasTimedProfileRetry
      ? 'unavailable' : 'available',
    ...(params.quotaScope ? { quotaScope: params.quotaScope } : {}),
    ...(params.providerLimitId ? { providerLimitId: params.providerLimitId } : {}),
    planType: params.planType ?? null,
    ...(sourceProviderAccountId ? { sourceProviderAccountId } : {}),
    ...(sourceProviderAccountId && sourceAccountLabel ? { sourceAccountLabel } : {}),
    ...(failingAccessTokenFingerprint ? { failingAccessTokenFingerprint } : {}),
    ...(groupGeneration === null ? {} : { groupGeneration }),
    ...(expectedCredentialRevision === null ? {} : { expectedCredentialRevision }),
    rateLimits: params.rateLimits ?? null,
    source: params.source,
    ...(params.recoveryAction && input.serviceId !== CODEX_OPENAI_API_KEY_SERVICE_ID
      ? { recoveryAction: params.recoveryAction } : {}),
  };
}

/**
 * A sanitized host diagnostic cannot carry the provider text that names the
 * refused model, so the Codex turn-failure producer retains that bounded
 * model-entitlement evidence in its details. Other kinds keep their own codes.
 */
function readRetainedModelEntitlementEvidence(value: unknown): Readonly<{
  providerLimitId: string;
  profileId: string | null;
  groupId: string | null;
  groupGeneration: number | null;
  credentialRevision: string | null;
  source: CodexConnectedServiceRuntimeFailureClassification['source'];
}> | null {
  const details = isRecord(value) && isRecord(value.details) ? value.details : null;
  const evidence = isRecord(details?.runtimeAuthClassification) ? details.runtimeAuthClassification : null;
  const providerLimitId = readString(evidence?.providerLimitId);
  if (!evidence || !providerLimitId || evidence.kind !== 'plan'
    || evidence.limitCategory !== 'plan_invalid' || evidence.quotaScope !== 'model') return null;
  return {
    providerLimitId,
    profileId: readString(evidence.profileId),
    groupId: readString(evidence.groupId),
    groupGeneration: readNonNegativeInteger(evidence.groupGeneration),
    credentialRevision: readString(evidence.expectedCredentialRevision),
    source: evidence.source === 'stable_provider_message' ? 'stable_provider_message' : 'structured_provider_error',
  };
}

const codexUsageLimitRecoveryAction = { kind: 'quota_recovery_required' } as const;

export function isCodexAuthenticationError(error: unknown): boolean {
  const classification = classifyCodexConnectedServiceAuthFailure({
    providerErrorPath: true,
    error,
    serviceId: 'openai-codex',
    profileId: null,
    groupId: null,
  });
  return classification?.kind === 'auth_expired'
    || classification?.kind === 'account_changed'
    || classification?.kind === 'refresh_failed';
}

export function isCodexNativeBillingQuotaFailure(codexErrorInfo: string | null, message: string | null): boolean {
  return codexErrorInfo === 'usageLimitExceeded' && message === 'Quota exceeded. Check your plan and billing details.';
}

export function classifyCodexConnectedServiceAuthFailure(
  input: ClassifyCodexConnectedServiceAuthFailureInput,
): CodexConnectedServiceRuntimeFailureClassification | null {
  const record = readErrorRecord(input.error);
  const codexErrorInfo = readString(record?.codexErrorInfo ?? record?.codex_error_info);
  const structuredCode = readString(record?.code ?? record?.type ?? record?.reason) ?? readNativeAuthErrorCode(record?.message);
  const text = readErrorText(input.error);
  if (input.providerErrorPath && containsTemporaryThrottleMessage(text)) {
    return buildClassification(input, {
      kind: 'temporary_throttle',
      limitCategory: 'rate_limit',
      retryAfterMs: readRetryAfterMs(record),
      source: record ? 'structured_provider_error' : 'stable_provider_message',
    });
  }

  // This enum is a short pause of the vendor unless its sentence names a usage limit.
  if (input.providerErrorPath && codexErrorInfo === 'rateLimitExceeded' && !/\busage\s+limit\b/iu.test(text)) {
    if (/\b(?:requests|tokens)\s+per\s+(?:day|month)\b/iu.test(text)) return null;
    return buildClassification(input, {
      kind: 'temporary_throttle',
      limitCategory: 'rate_limit',
      retryAfterMs: readRetryAfterMs(record) ?? readRateLimitSentencePauseMs(text),
      source: 'structured_provider_error',
    });
  }

  // The native enum also carries a plan admission refusal. Keep its explanation
  // on the failed turn instead of scheduling a quota reset that cannot occur.
  if (codexErrorInfo === 'usageLimitExceeded'
    && readString(record?.message)?.startsWith('To use Codex with your ChatGPT plan, upgrade to Plus:')) return null;

  // Native spend enums and an unqualified usage limit refer to the installed credential.
  const spendLimit = readCodexSpendLimitCode(codexErrorInfo) !== undefined;
  const nativeCredentialLimit = spendLimit
    || (codexErrorInfo === 'rateLimitExceeded' && !/\busage\s+limit\s+for\b/iu.test(text))
    || isCodexNativeBillingQuotaFailure(codexErrorInfo, readString(record?.message));
  if (nativeCredentialLimit || isStructuredUsageLimitCode(codexErrorInfo) || isStructuredUsageLimitCode(structuredCode)) {
    return buildClassification(input, {
      kind: 'usage_limit',
      limitCategory: 'usage_limit',
      quotaScope: nativeCredentialLimit ? 'account' : readAccountUsageLimitScope(text),
      // An exhausted rolling quota window does not tell us when a spend cap clears.
      resetsAtMs: spendLimit ? null : readProviderResetAtMs(record)
        ?? readCodexUsageLimitRecoveryEvidence(input.turnRateLimits, input.nowMs ?? Date.now())?.resetAtMs,
      retryAfterMs: readRetryAfterMs(record),
      planType: readString(record?.planType ?? record?.plan_type),
      rateLimits: record?.rateLimits ?? record?.rate_limits ?? null,
      source: 'structured_provider_error',
      recoveryAction: codexUsageLimitRecoveryAction,
    });
  }

  if (input.providerErrorPath
    && /\brate limit reached\b[^\r\n]*?\b(?:requests|tokens)\s+per\s+min(?:ute)?\b/iu.test(text)) {
    const payload = readCodexAppServerErrorPayload(input.error);
    const retryAfterMs = readRetryAfterMs(record) ?? readRateLimitSentencePauseMs(text);
    if (payload?.httpStatus === 429 && retryAfterMs !== null
      && !isStructuredUsageLimitCode(payload.upstreamErrorCode ?? null)
      && !isStructuredUsageLimitCode(payload.upstreamErrorType ?? null)) {
      return buildClassification(input, {
        kind: 'temporary_throttle',
        limitCategory: 'rate_limit',
        retryAfterMs,
        source: 'structured_provider_error',
      });
    }
  }

  const retainedModelRefusal = input.providerErrorPath ? readRetainedModelEntitlementEvidence(input.error) : null;
  if (retainedModelRefusal) {
    return buildClassification({
      ...input,
      profileId: retainedModelRefusal.profileId ?? input.profileId,
      groupId: retainedModelRefusal.groupId ?? input.groupId,
      sourceAccountIdentity: {
        ...input.sourceAccountIdentity,
        groupGeneration: retainedModelRefusal.groupGeneration,
        credentialRevision: retainedModelRefusal.credentialRevision,
      },
    }, {
      kind: 'plan',
      limitCategory: 'plan_invalid',
      quotaScope: 'model',
      providerLimitId: retainedModelRefusal.providerLimitId,
      source: retainedModelRefusal.source,
    });
  }

  const unsupportedModel = readAccountUnavailableModel(text);
  if (input.providerErrorPath && unsupportedModel) {
    return buildClassification(input, {
      kind: 'plan',
      limitCategory: 'plan_invalid',
      quotaScope: 'model',
      providerLimitId: unsupportedModel,
      source: record ? 'structured_provider_error' : 'stable_provider_message',
    });
  }

  if (
    input.providerErrorPath
    && (
      classifyProviderLimitEvidence(codexErrorInfo === 'serverOverloaded'
        ? { code: 'server_overloaded' }
        : input.error).category === 'capacity'
      || /\bapplication\s+network\s+permission\s+was\s+revoked\b/iu.test(text)
    )
  ) {
    return buildClassification(input, {
      kind: 'capacity',
      limitCategory: 'capacity',
      quotaScope: 'provider',
      retryAfterMs: readRetryAfterMs(record),
      resetsAtMs: readProviderResetAtMs(record),
      source: record ? 'structured_provider_error' : 'stable_provider_message',
    });
  }

  if (input.providerErrorPath && containsStableUsageLimitMessage(text)) {
    return buildClassification(input, {
      kind: 'usage_limit',
      limitCategory: 'usage_limit',
      quotaScope: readAccountUsageLimitScope(text),
      resetsAtMs: readProviderResetAtMs(record),
      retryAfterMs: readRetryAfterMs(record),
      source: 'stable_provider_message',
      recoveryAction: codexUsageLimitRecoveryAction,
    });
  }

  if (isStructuredRefreshFailureCode(codexErrorInfo) || isStructuredRefreshFailureCode(structuredCode) || containsRefreshTokenFailureMessage(text)) {
    return buildClassification(input, {
      kind: 'refresh_failed',
      limitCategory: 'auth_invalid',
      source: record ? 'structured_provider_error' : 'stable_provider_message',
    });
  }

  if (text.includes(CODEX_ACCOUNT_CHANGED_MESSAGE)) {
    return buildClassification(input, {
      kind: 'account_changed',
      limitCategory: 'auth_invalid',
      source: record ? 'structured_provider_error' : 'stable_provider_message',
    });
  }

  const codexAuthExpiry = readStructuredAuthExpiry(codexErrorInfo);
  const structuredAuthExpiry = readStructuredAuthExpiry(structuredCode);
  if (codexAuthExpiry || structuredAuthExpiry || containsOauthTokenInvalidatedMessage(text) || isCodexWorkspaceRoutingUnauthorizedFailure(input.error)) {
    const classification = buildClassification(input, {
      kind: 'auth_expired',
      limitCategory: 'auth_invalid',
      source: record ? 'structured_provider_error' : 'stable_provider_message',
    });
    return codexAuthExpiry === 'withdrawn' || structuredAuthExpiry === 'withdrawn'
      ? { ...classification, providerAccessWithdrawn: true }
      : classification;
  }

  if (!input.providerErrorPath) return null;

  const genericRuntimeIssueSource = input.genericRuntimeIssueSource ?? null;
  if (genericRuntimeIssueSource === 'usage_limit') {
    return buildClassification(input, {
      kind: 'usage_limit',
      limitCategory: 'usage_limit',
      resetsAtMs: readProviderResetAtMs(record),
      retryAfterMs: readRetryAfterMs(record),
      source: 'stable_provider_message',
      recoveryAction: codexUsageLimitRecoveryAction,
    });
  }
  if (genericRuntimeIssueSource === 'auth_error') {
    return buildClassification(input, {
      kind: 'auth_expired',
      limitCategory: 'auth_invalid',
      source: 'stable_provider_message',
    });
  }
  if (genericRuntimeIssueSource === 'permission_blocked') {
    return buildClassification(input, {
      kind: 'permission_denied',
      limitCategory: 'plan_invalid',
      source: 'stable_provider_message',
    });
  }
  return null;
}
