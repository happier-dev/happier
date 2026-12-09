import type {
  AgentConnectedAccountRuntimeFailureClassificationV1,
  AgentConnectedAccountRuntimeFailureInputV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { parseProviderResetAt } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildAgentResumeStateMissingDiagnostic, SESSION_OPEN_URL_ACTION_LABEL_KEYS, type SessionOpenUrlActionV1 } from '@happier-dev/plugin-sdk/agents/runtime';

type FailureReason = 'authentication_required' | 'usage_limit' | 'plan' | 'capacity';
type Classification = Pick<AgentConnectedAccountRuntimeFailureClassificationV1, 'kind' | 'limitCategory' | 'quotaScope'>;

/** An https page on google.com or a google.com subdomain, without userinfo or port; anything else is `null`. */
function readGoogleAccountLink(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  return host === 'google.com' || host.endsWith('.google.com') ? url.toString() : null;
}

/** ErrorInfo `validation_url`, from the recorded JSON body (a JSON string literal) or Go-map details. */
function readValidationUrl(text: string): string | null {
  const literal = /"validation_url"\s*:\s*("(?:[^"\\]|\\.)*")/u.exec(text)?.[1];
  if (literal) {
    try { return readGoogleAccountLink(JSON.parse(literal)); }
    catch { return null; }
  }
  return readGoogleAccountLink(/\bvalidation_url:([^\s\]]+)/u.exec(text)?.[1]);
}

/**
 * The page that resolves the failure: the recorded `validation_url`, else the first https URL agy
 * prints with the failure (inferred). Model output can imitate the failure line, so only a Google
 * account link is kept.
 */
function readFailureLink(line: string, record: string | null): string | null {
  return (record ? readValidationUrl(record) : null) ?? readValidationUrl(line)
    ?? readGoogleAccountLink(line.match(/https:\/\/[^\s<>"']+/u)?.[0]?.replace(/[.,;:)\]]+$/u, ''));
}

/**
 * agy acp reports a failed turn as one terminal assistant chunk `\n<U+26A0 warning sign> <error>\n` followed by
 * end_turn (observed on 1.5.18: invalid Gemini API key, executor construction failure), except an exhausted
 * quota, which ends with the stop reason `refusal`. The Google API error behind it is recorded as the
 * conversation's last step (`readAntigravityTurnErrorRecord`).
 */
const NATIVE_FAILURE_RECORD = /(?:^|\n)\u26a0 ([^\n]+)\s*$/u;
/** CLI notice lines that share the warning-sign rendering but end a finished turn (changelog literal). */
const NOTICE_RECORD = /^The .+ plugin needs you to sign in\. Open \/plugin to sign in\.$/u;

/**
 * The single table of agy's terminal failures: each rule yields the message shown for the
 * failure (capture group 1), the Session failure reason, and the connected-account failure.
 */
const NATIVE_FAILURES: ReadonlyArray<Readonly<{
  id: string; pattern: RegExp; failureReason: FailureReason; classification: Classification;
}>> = [
  // Observed: executor error carrying google.rpc.ErrorInfo reason API_KEY_INVALID.
  { id: 'api_key_invalid', pattern: /^agent executor error: .*\bMessage: (.+?), Status: [A-Z_]+, .*\breason:API_KEY_INVALID\b/u,
    failureReason: 'authentication_required', classification: { kind: 'auth_expired', limitCategory: 'auth_invalid', quotaScope: 'account' } },
  // Observed (agy acp, 2026-11-27): the account plan quota with its reset countdown.
  { id: 'account_quota', pattern: /^(Individual quota reached\. .*)$/u,
    failureReason: 'usage_limit', classification: { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account' } },
  // Inferred rendering: the CLI's literal for an exhausted model quota (binary + changelog).
  { id: 'model_quota', pattern: /(You have exhausted your quota on this model\.)/u,
    failureReason: 'usage_limit', classification: { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'model' } },
  // Inferred rendering: the observed executor-error format with the google.rpc status of a 429.
  { id: 'resource_exhausted', pattern: /^agent executor error: .*\bMessage: (.+?), Status: RESOURCE_EXHAUSTED\b/u,
    failureReason: 'usage_limit', classification: { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account' } },
  // Identity verification (VALIDATION_REQUIRED). Observed (agy acp, 2026-11-27, new account): the bare
  // line "Verification required" without a link; the longer forms are the CLI's own literals.
  { id: 'verification_required', pattern: /^(Verification required)\.?$/iu,
    failureReason: 'authentication_required', classification: { kind: 'validation', limitCategory: 'validation_failed', quotaScope: 'account' } },
  { id: 'verification_required', pattern: /(Verification required\. Please complete verification in your browser to continue\.|Verify your account to continue\.)/u,
    failureReason: 'authentication_required', classification: { kind: 'validation', limitCategory: 'validation_failed', quotaScope: 'account' } },
  // Inferred rendering: the CLI's literal for the permanent Terms of Service block.
  { id: 'terms_of_service_block', pattern: /(Your account is blocked due to a Terms of Service violation\.)/u,
    failureReason: 'authentication_required', classification: { kind: 'account_disabled', limitCategory: 'disabled', quotaScope: 'account' } },
  // Inferred rendering: the CLI's literal for an empty Gemini Enterprise prepaid wallet.
  { id: 'prepaid_balance', pattern: /(Your organization's prepaid balance is insufficient\. Contact your administrator to add funds\.)/u,
    failureReason: 'plan', classification: { kind: 'plan', limitCategory: 'plan_invalid', quotaScope: 'organization' } },
  // Inferred rendering of the 1.5.18 binary literal. AI credits pay for model requests "once you're out of quota"
  // (changelog), so an exhausted balance means this account's allowance is spent.
  { id: 'ai_credits_exhausted', pattern: /(Your AI credits balance is too low to continue\.)/u,
    failureReason: 'usage_limit', classification: { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account' } },
  // Inferred rendering of the 1.5.18 binary literals: provider-wide load, not this account's allowance.
  { id: 'provider_capacity', pattern: /(Our servers are experiencing high traffic right now, please try again in a minute\.|The model API is currently overloaded and may experience intermittent errors\.)/u,
    failureReason: 'capacity', classification: { kind: 'capacity', limitCategory: 'capacity', quotaScope: 'provider' } },
  // Inferred renderings of the 1.5.18 binary literals for a sign-in agy can no longer use: a missing newly required
  // permission, a failed eligibility check, an expired token without refresh, and no stored sign-in at all.
  { id: 'sign_in_required', pattern: /^(Sign-in update needed\b.*|Eligibility check failed: .* Please log out \(\/logout\) and log back in \(\/login\)\.|.*\btoken expired and refresh token is not set\b.*|Sign in once with the Antigravity CLI on this machine \(agy\), or configure GEMINI_API_KEY or Application Default Credentials, then try again\.)$/u,
    failureReason: 'authentication_required', classification: { kind: 'auth_expired', limitCategory: 'auth_invalid', quotaScope: 'account' } },
];

/**
 * Failures read from the error agy recorded for the turn (observed in local 1.5.x stores), for a
 * chunk no rule above recognises: the ErrorInfo reason in the HTTP JSON body or Go-map details.
 */
const RECORDED_FAILURES: ReadonlyArray<Readonly<{
  id: string; pattern: RegExp; message: string; failureReason: FailureReason; classification: Classification;
}>> = [
  { id: 'quota_exhausted', pattern: /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b|\bRESOURCE_EXHAUSTED\b/u, message: 'Antigravity quota reached.',
    failureReason: 'usage_limit', classification: { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account' } },
  { id: 'verification_required', pattern: /\breason"?\s*:\s*"?VALIDATION_REQUIRED\b/u, message: 'Verification required',
    failureReason: 'authentication_required', classification: { kind: 'validation', limitCategory: 'validation_failed', quotaScope: 'account' } },
];
/** agy maps only an exhausted quota (QUOTA_EXHAUSTED) to the ACP stop reason `refusal`. */
const REFUSAL_FAILURE = RECORDED_FAILURES[0]!;

type MatchedFailure = Readonly<{ id: string; message: string; failureReason: FailureReason; classification: Classification }>;

function matchFailure(line: string | null, record: string | null, refusal: boolean): MatchedFailure | null {
  if (line) {
    for (const rule of NATIVE_FAILURES) {
      const message = rule.pattern.exec(line)?.[1];
      if (message) return { ...rule, message };
    }
    // The Go-map details of an executor error carry the ErrorInfo reason too.
    const reported = RECORDED_FAILURES.find(rule => rule.pattern.test(line));
    if (reported) return { ...reported, message: line };
  }
  const recorded = record ? RECORDED_FAILURES.find(rule => rule.pattern.test(record)) : null;
  if (recorded) return { ...recorded, message: line ?? recorded.message };
  return refusal ? { ...REFUSAL_FAILURE } : null;
}

/**
 * An upstream 404 in the Google API error agy recorded or printed: `NOT_FOUND (code 404)` (observed,
 * agy 1.5.x with a Google account) or the executor rendering `Error 404, Message: …`.
 */
const NOT_FOUND_FAILURE = /\bNOT_FOUND \(code 404\)|\bError 404, Message: /u;

/** Whether the model wrote anything in the turn before the failure line (which ends the turn's output). */
function modelAnsweredBeforeFailure(turnText: string | undefined, line: string): boolean {
  const output = turnText ?? '';
  const failureAt = output.lastIndexOf(`\u26a0 ${line}`);
  return (failureAt >= 0 ? output.slice(0, failureAt) : '').trim().length > 0;
}

/**
 * Session diagnostic for agy's terminal failure chunk or a `refusal`; quoted or discussed text never
 * fails a turn. `readRecord` supplies the error agy recorded for the turn, read only for a failure.
 * A failure no known message describes fails as an unclassified provider error. Before the model
 * answers, a 404 means an unknown or unentitled model; after it answered in the same turn (`turnText`,
 * typically right after a mid-turn steer) it is a transient edge error that the host continues once
 * (`turnFailureContinuation`).
 */
export function projectAntigravityNativeFailure(input: Readonly<{
  text?: string; turnText?: string; refusal?: boolean; readRecord?: () => string | null;
}>) {
  const chunk = input.text ? NATIVE_FAILURE_RECORD.exec(input.text)?.[1] ?? null : null;
  const line = chunk && !NOTICE_RECORD.test(chunk.trim()) ? chunk : null;
  if (!line && !input.refusal) return null;
  const record = input.readRecord?.() ?? null;
  const failure = matchFailure(line, record, input.refusal === true);
  if (!failure) {
    const continuable = NOT_FOUND_FAILURE.test(record ? `${line!}\n${record}` : line!) && modelAnsweredBeforeFailure(input.turnText, line!);
    return { code: 'acp_turn_failed', severity: 'error' as const, message: line!, details: {
      ...(continuable ? { turnFailureContinuation: true } : {}),
      failureCause: { phase: 'turn' as const, failureReason: 'unclassified_provider_error', providerErrorMessage: line! },
    } };
  }
  const link = failure.classification.kind === 'validation' || failure.classification.kind === 'account_disabled'
    ? readFailureLink(line ?? '', record) : null;
  // The SDK reset owner reads the countdown ("Resets in 142h7m6s", observed) and the ErrorInfo/RetryInfo reset fields.
  const timing = failure.classification.kind === 'usage_limit'
    ? parseProviderResetAt({ nowMs: Date.now(), body: { message: [line, record].filter(Boolean).join('\n') } })
    : null;
  return { code: 'acp_turn_failed', severity: 'error' as const, message: failure.message, details: {
    antigravityFailure: failure.id,
    ...(link ? { antigravityFailureLink: link } : {}),
    ...(timing?.resetAtMs != null ? { antigravityFailureResetAtMs: timing.resetAtMs } : {}),
    ...(timing?.retryAfterMs != null ? { antigravityFailureRetryAfterMs: timing.retryAfterMs } : {}),
    failureCause: { phase: 'turn' as const, failureReason: failure.failureReason, providerErrorMessage: failure.message },
  } };
}

/**
 * agy's refusal of a request for a conversation it no longer has. Observed on agy 1.5.25 `session/load`
 * of an unknown id: `-32002 "Session not found: <id>"` (ACP's resource-not-found). `session/resume` of
 * the same id answers `-32603 "Failed to read session …; retry"`, which proves nothing and stays unclassified.
 */
const MISSING_SESSION_REQUEST_ERROR = Object.freeze({ code: -32002, message: /^Session not found\b/u });

/** The missing-native-state diagnostic for that refusal, or `null` for any other request error. */
export function projectAntigravityMissingSession(evidence: Readonly<{ code: number | string | null; message: string }>) {
  return evidence.code === MISSING_SESSION_REQUEST_ERROR.code && MISSING_SESSION_REQUEST_ERROR.message.test(evidence.message)
    ? buildAgentResumeStateMissingDiagnostic({ providerErrorCode: evidence.code })
    : null;
}

/** A projected verification failure that carried no link: the user is told where to verify instead. */
export function isUnlinkedAntigravityVerificationFailure(diagnostic: Readonly<{ details?: unknown }> | null): boolean {
  const details = readRecord(diagnostic?.details);
  return details?.antigravityFailure === 'verification_required' && typeof details.antigravityFailureLink !== 'string';
}

function readMs(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

/**
 * Connected-account classification of a projected agy failure. One agy launch authenticates with
 * one selected account (Google sign-in or Gemini API key), so the failure belongs to that selection;
 * the host attaches the exact pool member.
 */
export function classifyAntigravityRuntimeFailure(
  input: AgentConnectedAccountRuntimeFailureInputV1,
  nowMs = Date.now(),
): AgentConnectedAccountRuntimeFailureClassificationV1 | null {
  const error = readRecord(input.error);
  const details = readRecord(error?.details);
  const rule = [...NATIVE_FAILURES, ...RECORDED_FAILURES].find((candidate) => candidate.id === details?.antigravityFailure);
  const serviceId = input.selection?.serviceId;
  if (!rule || typeof serviceId !== 'string') return null;
  const message = typeof error?.message === 'string' ? error.message : '';
  // The projection resolved the reset from all of the turn's evidence; a diagnostic without it is read here.
  const projected = typeof details?.antigravityFailureRetryAfterMs === 'number' || typeof details?.antigravityFailureResetAtMs === 'number'
    ? { resetAtMs: readMs(details.antigravityFailureResetAtMs), retryAfterMs: readMs(details.antigravityFailureRetryAfterMs) }
    : null;
  const timing = rule.classification.kind === 'usage_limit' ? projected ?? parseProviderResetAt({ nowMs, body: { message } }) : null;
  // The host keeps only an https Google account link (with its query) as the issue's action.
  const link = typeof details?.antigravityFailureLink === 'string' ? details.antigravityFailureLink : null;
  // A verification link is offered as "Verify account"; an appeal link keeps the generic label.
  const labelKey = rule.classification.kind === 'validation' ? SESSION_OPEN_URL_ACTION_LABEL_KEYS.verifyAccount : undefined;
  return {
    ...(link ? { action: { kind: 'open_url', url: link, ...(labelKey ? { labelKey } : {}) } satisfies SessionOpenUrlActionV1 } : {}),
    ...rule.classification,
    serviceId: serviceId as AgentConnectedAccountRuntimeFailureClassificationV1['serviceId'],
    profileId: null,
    groupId: null,
    resetsAtMs: timing?.resetAtMs ?? null,
    retryAfterMs: timing?.retryAfterMs ?? null,
    planType: null,
    rateLimits: null,
    source: 'stable_provider_message',
  };
}
