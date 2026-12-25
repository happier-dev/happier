import type { PluginDiagnosticData } from '../diagnostics.js';

export type AgentProviderLimitDiagnosticInput = Readonly<{
  /** The provider's own wording, shown to the user and matched by nothing downstream. */
  message: string;
  /**
   * `capacity` (provider load) and `plan_invalid` (the plan or membership excludes the request) are not usage
   * limits: they report as an Agent status failure the host never attributes to the selected account's allowance.
   */
  limitCategory: 'usage_limit' | 'rate_limit' | 'capacity' | 'plan_invalid';
  /** Only evidenced metering scope; `unknown` never rotates a pool. */
  quotaScope?: 'account' | 'workspace' | 'organization' | 'model' | 'provider' | 'unknown';
  resetAtMs?: number | null;
  retryAfterMs?: number | null;
  providerLimitId?: string;
  /** A native terminal text witness still needs a fresh selected-account quota reading. */
  usageLimitEvidence?: 'terminal_text';
  /** Model service identity from the admitted native request. */
  connectedServiceId?: string;
}>;

function nonNegativeInteger(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * The one diagnostic shape the host classifies as a provider limit for a terminal failure:
 * the connected-account classifier reads `details.usageLimit`, scope and timing included.
 * Capacity and plan refusals keep the same facts under an Agent status source.
 */
export function buildAgentProviderLimitDiagnostic(input: AgentProviderLimitDiagnosticInput): PluginDiagnosticData {
  const status = input.limitCategory === 'capacity' ? 'capacity' : input.limitCategory === 'plan_invalid' ? 'plan' : null;
  return {
    code: status ? `provider_${status}` : 'provider_usage_limit',
    severity: 'error',
    message: input.message,
    details: {
      v: 1,
      source: status ? 'agent_status_error' : 'usage_limit',
      ...(input.usageLimitEvidence ? { usageLimitEvidence: input.usageLimitEvidence } : {}),
      failureCause: { phase: 'turn', failureReason: status ?? 'usage_limit', providerErrorMessage: input.message },
      usageLimit: {
        v: 1,
        resetAtMs: nonNegativeInteger(input.resetAtMs),
        retryAfterMs: nonNegativeInteger(input.retryAfterMs),
        quotaScope: input.quotaScope ?? 'unknown',
        recoverability: 'wait',
        limitCategory: input.limitCategory,
        ...(input.providerLimitId ? { providerLimitId: input.providerLimitId } : {}),
        ...(input.connectedServiceId ? { connectedService: {
          serviceId: input.connectedServiceId, profileId: null, groupId: null,
        } } : {}),
      },
    },
  };
}

/**
 * The Agent proved that the native conversation a resume asked for no longer exists (its own
 * not-found refusal). The host reads the closed missing-state code: the Session cannot resume it,
 * retrying asks for the same conversation, and the person can continue with the Session's history.
 */
export function buildAgentResumeStateMissingDiagnostic(input: Readonly<{
  providerErrorCode: number | string | null;
  /** Why it is out of reach, when the Agent knows more than that it is gone. */
  message?: string;
}>): PluginDiagnosticData {
  const code = 'AGENT_RESUME_PROVIDER_STATE_MISSING';
  return {
    code,
    severity: 'error',
    ...(input.message ? { message: input.message } : {}),
    details: {
      v: 1,
      source: 'agent_session_error',
      failureCause: { code, phase: 'thread_open', failureReason: 'unknown', retryable: false,
        ...(input.message ? { providerErrorMessage: input.message } : {}),
        ...(input.providerErrorCode === null ? {} : { providerErrorCode: input.providerErrorCode }) },
    },
  };
}

/** A provider authentication failure; the host attributes it only when the Agent declares single-account requests. */
export function buildAgentProviderAuthDiagnostic(message: string): PluginDiagnosticData {
  return {
    code: 'provider_endpoint_auth_required',
    severity: 'error',
    message,
    details: {
      v: 1,
      source: 'auth_error',
      failureCause: { phase: 'turn', failureReason: 'authentication_required', providerErrorMessage: message },
    },
  };
}
