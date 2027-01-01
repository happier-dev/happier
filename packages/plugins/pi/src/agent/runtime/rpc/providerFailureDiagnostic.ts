import { projectProviderSessionFailureCause, projectSessionRuntimeFailureCause, readProviderErrorDiagnosticFacts } from '@happier-dev/plugin-sdk/sessions';
import {
  redactBugReportSensitiveText,
  trimBugReportTextToMaxBytes,
} from '@happier-dev/plugin-sdk';
import { addSafeEpochMilliseconds, classifyProviderLimitEvidence, isLongProviderRateLimitWait, parseProviderResetAt, type ConnectedAccountServiceKey } from '@happier-dev/plugin-sdk/connected-accounts';
import type { SessionRuntimeIssueV1 } from '@happier-dev/plugin-sdk/sessions';
import { PI_PROVIDER_ID } from '../../providerBinding.js';
import {
  PI_CODEX_SUBSCRIPTION_TERMINAL_EVIDENCE,
  PI_CODEX_SUBSCRIPTION_TERMINAL_PATTERN,
} from '../../auth/services/requestAuth/terminalEvidence.js';

const PI_PROVIDER_TOKEN_PATTERN = /\bsk-[A-Za-z0-9][A-Za-z0-9_-]{12,}\b/gu;
const HAPPIER_BROKER_BRIDGE_RETRYABLE_STATUS_PATTERN =
  /\bhappier_broker_bridge_status_5\d\d\b/iu;
const SAFE_PROVIDER_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;
const SAFE_PROVIDER_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,255}$/u;
/** Pi's own refusals of a prompt when nobody is signed in (observed: Pi 1.11.0 `core/auth-guidance.js`). */
const PI_SIGNED_OUT_PATTERN = /^No (?:API key found for [^\r\n]+|model selected)\.(?:\r?\n|$)/u;
/** Pi's own words when renewing a native sign-in was refused; a 429 or 5xx answer there is an outage. */
const PI_SIGN_IN_RENEWAL_REFUSED_PATTERN = /^\s*OAuth refresh failed for [^:\r\n]+:\s*40[013]\s*:?(?:\s|\{)/u;
const PI_RESPONSES_STATUS_PATTERN = new RegExp(
  String.raw`^\s*(?:OpenAI|${PI_PROVIDER_ID}) API error \(([1-5]\d{2})\):`, 'u',
);

export type PiProviderFailureDiagnostic = Readonly<{
  classification: 'pi_provider_failure';
  code: string;
  sanitizedPreview: string;
  piRetryable: boolean;
  failureCause?: ReturnType<typeof projectSessionRuntimeFailureCause>;
  usageLimit?: SessionRuntimeIssueV1['usageLimit'];
  usageLimitEvidence?: 'terminal_text';
}>;

export type PiProviderFailureLogEvidence = Readonly<{
  record: Readonly<Record<string, string | number | boolean | null>>;
  messageShape?: Readonly<Record<string, string | number | boolean | null>>;
}>;

const SAFE_FAILURE_RECORD_KEYS = [
  'type',
  'code',
  'errorCode',
  'error_code',
  'status',
  'statusCode',
  'success',
  'retryable',
  'willRetry',
  'attempt',
  'maxAttempts',
  'provider',
  'model',
  'modelId',
  'turnId',
] as const;

const SAFE_FAILURE_MESSAGE_KEYS = [
  'role',
  'provider',
  'model',
  'modelId',
  'stopReason',
  'stop_reason',
] as const;

function normalizeProviderIdentifier(value: unknown): string | null {
  return typeof value === 'string' && SAFE_PROVIDER_IDENTIFIER_PATTERN.test(value)
    ? value
    : null;
}

function readSafeScalar(
  key: string,
  value: unknown,
): string | number | boolean | null | undefined {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (key === 'provider' || key === 'model' || key === 'modelId') {
    return normalizeProviderIdentifier(value) ?? undefined;
  }
  return normalizeCode(value) ?? undefined;
}

function projectSafeScalars(
  source: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): Readonly<Record<string, string | number | boolean | null>> {
  const result: Record<string, string | number | boolean | null> = {};
  for (const key of keys) {
    const value = readSafeScalar(key, source[key]);
    if (value !== undefined) result[key] = value;
  }
  return Object.freeze(result);
}

/** Safe structured context for default-on logs; prompt/content/error bodies never enter it. */
export function buildPiProviderFailureLogEvidence(
  record: Readonly<Record<string, unknown>>,
): PiProviderFailureLogEvidence {
  const message = isRecord(record.message) ? record.message : null;
  const messageShape = message ? projectSafeScalars(message, SAFE_FAILURE_MESSAGE_KEYS) : null;
  return Object.freeze({
    record: projectSafeScalars(record, SAFE_FAILURE_RECORD_KEYS),
    ...(messageShape && Object.keys(messageShape).length > 0 ? { messageShape } : {}),
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeText(value: unknown, firstLineOnly = false): string | null {
  if (typeof value !== 'string') return null;
  const redacted = redactBugReportSensitiveText(value).replace(PI_PROVIDER_TOKEN_PATTERN, '[redacted-provider-token]').trim();
  const sanitized = trimBugReportTextToMaxBytes(firstLineOnly ? redacted.split(/[\r\n]/u, 1)[0]! : redacted, 500)
    .replace(/\s+/gu, ' ').trim();
  return sanitized || null;
}

function normalizeCode(value: unknown): string | null {
  const code = typeof value === 'string' ? value.trim() : '';
  return SAFE_PROVIDER_CODE_PATTERN.test(code) ? code : null;
}

function hasProviderTimeoutEvidence(...values: Array<string | null>): boolean {
  return values.some((value) => value !== null && /\b(?:timeout|timed out|etimedout)\b/iu.test(value));
}

function hasRetryableHappierBrokerBridgeEvidence(...values: Array<string | null>): boolean {
  return values.some((value) => (
    value !== null && HAPPIER_BROKER_BRIDGE_RETRYABLE_STATUS_PATTERN.test(value)
  ));
}

function parseProviderError(value: string): Readonly<Record<string, unknown>> | null {
  if (value.length > 10_000) return null;
  const jsonStart = value.indexOf('{');
  if (jsonStart < 0) return null;
  try {
    const parsed = JSON.parse(value.slice(jsonStart));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readLeadingHttpStatus(value: string): number | null {
  // Pi 1.x uses the configured provider ID for the HTTP status envelope.
  const responses = PI_RESPONSES_STATUS_PATTERN.exec(value);
  const leading = responses ?? /^\s*(?:OAuth refresh failed for [^:\r\n]+:\s*)?([1-5]\d{2})\s*:?(?:\s|\{)/u.exec(value);
  return leading?.[1] ? Number(leading[1]) : null;
}

function isRetryablePiProviderFailure(params: Readonly<{
  code: string | null;
  message: string | null;
  limitEvidence: ReturnType<typeof classifyProviderLimitEvidence>;
}>): boolean {
  const { limitEvidence } = params;
  return hasProviderTimeoutEvidence(params.code, params.message)
    || hasRetryableHappierBrokerBridgeEvidence(params.code, params.message)
    || (
      limitEvidence.confidence === 'high'
      && (limitEvidence.category === 'capacity' || limitEvidence.category === 'rate_limit')
    );
}

function readProviderFailureFields(
  record: Readonly<Record<string, unknown>>,
  message: Readonly<Record<string, unknown>> | null,
): Readonly<{
  code: string | null;
  message: string | null;
  /** The first line of `message`, for the person. */
  reason: string | null;
  parsed: Readonly<Record<string, unknown>> | null;
  httpStatus: number | null;
  signInRenewalRefused: boolean;
}> {
  const raw = [
    message?.happierRequestAuthProviderDiagnostic,
    message?.errorMessage,
    message?.error_message,
    record.errorMessage,
    record.error_message,
  ].find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const parsed = raw ? parseProviderError(raw) : null;
  const signInRenewalRefused = raw !== undefined && PI_SIGN_IN_RENEWAL_REFUSED_PATTERN.test(raw);
  const parsedError = isRecord(parsed?.error) ? parsed.error : null;
  const vendorFacts = readProviderErrorDiagnosticFacts(parsed);
  const nestedError = isRecord(record.error) ? record.error : null;
  const nestedData = isRecord(record.data) ? record.data : null;
  const text = [
    parsedError?.message,
    parsedError?.errorMessage,
    parsed?.message,
    nestedError?.message,
    nestedError?.errorMessage,
    nestedData?.message,
    record.detail,
    typeof record.error === 'string' ? record.error : null,
    raw,
  ].find(value => sanitizeText(value) !== null);
  return Object.freeze({
    signInRenewalRefused,
    code: signInRenewalRefused ? 'provider_endpoint_auth_required' : [
      vendorFacts.code,
      parsedError?.code,
      parsed?.code,
      record.code,
      record.errorCode,
      record.error_code,
      nestedError?.code,
      nestedData?.code,
    ].map(normalizeCode).find((value): value is string => value !== null) ?? null,
    message: sanitizeText(text),
    reason: sanitizeText(text, true),
    parsed,
    httpStatus: (raw ? readLeadingHttpStatus(raw) : null)
      ?? vendorFacts.httpStatus ?? null,
  });
}

function projectDecodedProviderFailureCause(
  record: Readonly<Record<string, unknown>>,
  fields: ReturnType<typeof readProviderFailureFields>,
  phase: 'turn' | 'turn_start',
  retryable: boolean,
) {
  if (fields.signInRenewalRefused) {
    return { phase: 'authentication' as const, failureReason: 'authentication_required' as const,
      ...(fields.httpStatus === null ? {} : { httpStatus: fields.httpStatus }) };
  }
  // The decoded code/status and the redacted sentence, never the provider body.
  const evidence = {
    ...record,
    code: fields.code,
    ...(fields.httpStatus === null ? {} : { status: fields.httpStatus }),
  };
  const cause = projectProviderSessionFailureCause(evidence, phase, { ...fields, retryable })
    ?? projectSessionRuntimeFailureCause(evidence, phase, 'agent.turn');
  // A sign-in failure has its own line.
  return cause && fields.reason && cause.phase !== 'authentication' ? { ...cause, providerErrorMessage: fields.reason } : cause;
}

type PiUsageLimitProjection = Pick<PiProviderFailureDiagnostic, 'usageLimit' | 'usageLimitEvidence'>;

function promoteDatedPiRateLimit(
  limit: PiUsageLimitProjection['usageLimit'],
): PiUsageLimitProjection['usageLimit'] {
  if (limit?.limitCategory !== 'rate_limit' || limit.resetAtMs === null) return undefined;
  return {
    ...limit,
    limitCategory: 'usage_limit',
    quotaScope: limit.quotaScope === 'unknown' ? 'account' : limit.quotaScope,
  };
}

export function projectSettledPiProviderFailure(diagnostic: PiProviderFailureDiagnostic): PiProviderFailureDiagnostic {
  const usageLimit = promoteDatedPiRateLimit(diagnostic.usageLimit);
  if (!usageLimit) return diagnostic;
  const { usageLimitEvidence: _evidence, ...failure } = diagnostic;
  return { ...failure, usageLimit };
}

function projectPiUsageLimit(
  fields: ReturnType<typeof readProviderFailureFields>,
  { category, quotaScope, provenance }: ReturnType<typeof classifyProviderLimitEvidence>,
  serviceId?: ConnectedAccountServiceKey,
  resetText?: string,
  datedRateLimitOnly = false,
): PiUsageLimitProjection {
  if (category !== 'usage_limit' && category !== 'rate_limit') return {};
  if (datedRateLimitOnly && category !== 'rate_limit') return {};
  const nowMs = Date.now();
  const timing = parseProviderResetAt({
    body: fields.parsed ?? resetText ?? fields.message,
    headers: fields.parsed?.headers,
    nowMs,
  });
  const resetAtMs = timing.resetAtMs ?? (category === 'rate_limit' && timing.retryAfterMs !== null
    ? addSafeEpochMilliseconds(nowMs, timing.retryAfterMs) : null);
  if (datedRateLimitOnly && resetAtMs === null) return {};
  const usageLimit: NonNullable<PiUsageLimitProjection['usageLimit']> = {
    v: 1,
    ...timing,
    resetAtMs,
    limitCategory: category,
    quotaScope: quotaScope === 'project' ? 'workspace' : quotaScope,
    recoverability: 'wait',
    ...(serviceId ? { connectedService: { serviceId, profileId: null, groupId: null } } : {}),
  };
  if (serviceId && isLongProviderRateLimitWait(timing.retryAfterMs)) {
    const promoted = promoteDatedPiRateLimit(usageLimit);
    if (promoted) return { usageLimit: promoted };
  }
  return {
    usageLimit,
    ...(provenance.kind === 'stableProviderMessage' ? { usageLimitEvidence: 'terminal_text' as const } : {}),
  };
}

export function readPiProviderFailureDiagnostic(
  record: Readonly<Record<string, unknown>>,
  nativeModelServices?: ReadonlyMap<string, ConnectedAccountServiceKey>,
): PiProviderFailureDiagnostic | null {
  const message = isRecord(record.message) ? record.message : null;
  const isTurnFailed = record.type === 'turn_failed';
  if (!isTurnFailed && message?.role !== 'assistant') return null;
  const rawStopReason = message?.stopReason ?? message?.stop_reason;
  const stopReason = typeof rawStopReason === 'string'
    ? rawStopReason.trim()
    : '';
  const fields = readProviderFailureFields(record, message);
  if (!isTurnFailed && stopReason !== 'error' && !fields.parsed && !fields.message) return null;

  const isTimeout = hasProviderTimeoutEvidence(fields.code, fields.message);
  const code = fields.code ?? (isTimeout ? 'provider_timeout' : 'pi_provider_session_error');
  const sanitizedPreview = fields.message ?? 'Pi provider session failed';
  const retryEvidence = fields.parsed || fields.httpStatus !== null
    ? { ...record, ...fields.parsed, ...(fields.httpStatus === null ? {} : { status: fields.httpStatus }) }
    : record;
  const provider = normalizeProviderIdentifier(message?.provider ?? record.provider);
  const serviceId = provider ? nativeModelServices?.get(provider) : undefined;
  const subscription = PI_CODEX_SUBSCRIPTION_TERMINAL_EVIDENCE;
  const terminalText = message?.errorMessage;
  const subscriptionRefusal = serviceId && provider === subscription.provider
    && stopReason === 'error' && Array.isArray(message?.content) && message.content.length === 0
    && (fields.httpStatus === null || fields.httpStatus === subscription.httpStatus)
    && typeof terminalText === 'string' && PI_CODEX_SUBSCRIPTION_TERMINAL_PATTERN.test(terminalText)
    ? terminalText : undefined;
  const limitEvidence: ReturnType<typeof classifyProviderLimitEvidence> = subscriptionRefusal
    ? {
      category: subscription.category,
      quotaScope: subscription.quotaScope,
      confidence: 'high',
      provenance: { kind: 'structured' },
    }
    : classifyProviderLimitEvidence(retryEvidence);
  const piRetryable = isRetryablePiProviderFailure({ code, message: fields.message, limitEvidence });
  return Object.freeze({
    classification: 'pi_provider_failure',
    code,
    sanitizedPreview,
    failureCause: projectDecodedProviderFailureCause(record, fields, 'turn', piRetryable),
    ...projectPiUsageLimit(fields, limitEvidence, serviceId, subscriptionRefusal, serviceId === undefined),
    piRetryable,
  });
}

export function readPiPromptRejectionDiagnostic(
  value: unknown,
): PiProviderFailureDiagnostic {
  const raw = value instanceof Error ? value.message : typeof value === 'string' ? value : '';
  if (PI_SIGNED_OUT_PATTERN.test(raw)) {
    return Object.freeze<PiProviderFailureDiagnostic>({
      classification: 'pi_provider_failure',
      code: 'provider_endpoint_auth_required',
      failureCause: { phase: 'authentication', failureReason: 'authentication_required' },
      sanitizedPreview: 'Pi is not signed in.',
      piRetryable: false,
    });
  }
  const fields = readProviderFailureFields({ errorMessage: raw }, null);
  const parsed = fields.parsed;
  const parsedError = isRecord(parsed?.error) ? parsed.error : null;
  const code = fields.code ?? 'pi_provider_session_error';
  const parsedMessage = sanitizeText(parsedError?.message ?? parsed?.message);
  const rawMessage = /^provider session failed$/iu.test(raw.trim()) ? null : sanitizeText(raw);
  const message = parsedMessage ?? rawMessage;
  const httpStatus = fields.httpStatus;
  const retryEvidence = parsed
    ? { ...parsed, ...(httpStatus === null ? {} : { status: httpStatus }) }
    : { ...(httpStatus === null ? {} : { status: httpStatus }), message: raw };
  const limitEvidence = classifyProviderLimitEvidence(retryEvidence);
  const piRetryable = isRetryablePiProviderFailure({ code, message, limitEvidence });
  return Object.freeze({
    classification: 'pi_provider_failure',
    code,
    failureCause: projectDecodedProviderFailureCause(isRecord(value) ? value : {}, fields, 'turn_start', piRetryable),
    ...projectPiUsageLimit(fields, limitEvidence),
    sanitizedPreview: message
      ? `Pi provider rejected the prompt before acceptance: ${message}`
      : 'Pi provider rejected the prompt before acceptance without details',
    piRetryable,
  });
}
