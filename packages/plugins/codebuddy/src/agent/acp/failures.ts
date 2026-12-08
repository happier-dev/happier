import { redactBugReportSensitiveText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { buildAgentProviderLimitDiagnostic, type AgentAcpTerminalEvidence } from '@happier-dev/plugin-sdk/agents/runtime';

type QuotaScope = 'account' | 'organization' | 'model' | 'unknown';

/**
 * CodeBuddy's typed quota failures. Observed in @tencent-ai/codebuddy-code 2.187.0 `dist/codebuddy.js`:
 * `classifyErrorAsRequestError` answers an exhausted quota and an overloaded model alike with ACP `-32003`
 * `Quota exceeded: <details>` and data `{details, statusCode, code, quotaExceed?, category: 'quota'}`; only the
 * business `code` tells them apart (`isQuotaExhaustedError` set vs `isModelOverloadedError` range).
 * Scope per code follows the bundle's own subject mapping (`subjectFromMessage`: 14012 member, 14022 department,
 * 14023 package, 14024 model_pool, 14014 enterprise) [14001/14018 personal: inferred from their enum names
 * UsageLimitExceeded/UsageLimitUserExhausted; 14013/14019 unknown].
 */
const USAGE_LIMIT_CODES: ReadonlyMap<number, QuotaScope> = new Map([
  [14001, 'account'], [14012, 'account'], [14018, 'account'],
  [14013, 'unknown'], [14019, 'unknown'],
  [14014, 'organization'], [14022, 'organization'], [14023, 'organization'],
  [14024, 'model'],
]);
/** Same bundle: RateLimitError 14003 and the CraftRate token/request limits 6000-6008 (per second up to per day). */
const isRateLimitCode = (code: number) => code === 14003 || (code >= 6000 && code <= 6008);

/** `quotaExceed.subject` values the bundle renders (`englishQuotaMessage`). */
const SUBJECT_SCOPES: Readonly<Record<string, QuotaScope>> = {
  member: 'account', department: 'organization', department_wecom: 'organization', package: 'organization',
  enterprise: 'organization', model_pool: 'model',
};

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

/** The cycle end only when it names its own zone; the bundle keeps it as an opaque string (format unverified). */
function readCycleEndMs(quotaExceed: Readonly<Record<string, unknown>> | null): number | null {
  const value = quotaExceed?.cycleEnd;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/u.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function projectQuotaError(message: string, data: unknown, connectedAccount: boolean): PluginDiagnosticData | null {
  const record = readRecord(data);
  const code = typeof record?.code === 'number' ? record.code : null;
  if (code === null) return null;
  const text = redactBugReportSensitiveText(message).slice(0, 1_000).trim() || 'CodeBuddy quota exceeded';
  if (isRateLimitCode(code)) return buildAgentProviderLimitDiagnostic({ message: text, limitCategory: 'rate_limit' });
  const codeScope = USAGE_LIMIT_CODES.get(code);
  if (!codeScope) return null;
  const quotaExceed = readRecord(record?.quotaExceed);
  const subject = typeof quotaExceed?.subject === 'string' ? SUBJECT_SCOPES[quotaExceed.subject] : undefined;
  return buildAgentProviderLimitDiagnostic({
    message: text,
    limitCategory: 'usage_limit',
    // These are CodeBuddy's own quotas. A launch with a selected provider key never spent them against that key.
    quotaScope: connectedAccount ? 'unknown' : subject ?? codeScope,
    resetAtMs: readCycleEndMs(quotaExceed),
  });
}

function projectRequestError(
  code: number | string | null, message: string, data: unknown, connectedAccount: boolean,
): PluginDiagnosticData | null {
  if (code === -32003) return projectQuotaError(message, data, connectedAccount);
  const category = readRecord(data)?.category;
  if (code === -32000 && category === 'auth') {
    return {
      code: 'provider_endpoint_auth_required', severity: 'error', message: 'CodeBuddy requires authentication.',
      details: { v: 1, source: 'auth_error', failureCause: {
        code: 'provider_endpoint_auth_required', phase: 'authentication',
        failureReason: 'authentication_required', providerErrorCode: code,
      } },
    };
  }
  if (code !== -32001) return null;
  // CodeBuddy uses the same code for network failure and an empty stream.
  // Its category distinguishes them without disclosing URLs or assuming which
  // endpoint was dialed (the native default can also produce this error).
  if (category !== 'network' && category !== 'empty_model_response') return null;
  const network = category === 'network';
  const causeCode = network ? 'codebuddy_network_error' : 'codebuddy_empty_model_response';
  return {
    code: causeCode, severity: 'error',
    message: network ? 'CodeBuddy could not reach its model service.' : 'CodeBuddy received an empty model response.',
    details: { v: 1, source: network ? 'stream_error' : 'agent_status_error', failureCause: {
      code: causeCode, phase: 'turn', failureReason: 'unknown', providerErrorCode: code,
    } },
  };
}

export function projectCodeBuddyTerminalEvidence(
  evidence: AgentAcpTerminalEvidence,
  launch: Readonly<{ connectedAccount: boolean }>,
): PluginDiagnosticData | null {
  if (evidence.kind === 'request_error') {
    return projectRequestError(evidence.code, evidence.message, evidence.data, launch.connectedAccount);
  }
  // A failed run can also settle as a refusal whose `_meta['codebuddy.ai/errorMessage']` is the same error,
  // serialized with `toErrorResponse()` (same bundle, `executePrompt`).
  if (evidence.stopReason !== 'refusal') return null;
  const serialized = readRecord(evidence.meta)?.['codebuddy.ai/errorMessage'];
  if (typeof serialized !== 'string' || !serialized.startsWith('{')) return null;
  let error: Readonly<Record<string, unknown>> | null;
  try {
    error = readRecord(JSON.parse(serialized));
  } catch {
    return null;
  }
  return typeof error?.code === 'number' && typeof error.message === 'string'
    ? projectRequestError(error.code, error.message, error.data, launch.connectedAccount) : null;
}
