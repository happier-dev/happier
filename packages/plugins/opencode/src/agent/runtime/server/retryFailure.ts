import { isLongProviderRateLimitWait, parseProviderResetAt } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildOpenCodeRuntimeIssue, projectOpenCodeLimitEvidence, publishOpenCodeTurnFailed, withOpenCodeReason } from './openCodeRuntimeEvents.js';
import { buildOpenCodeRetryStatusError } from './openCodeRetryStatus.js';
import {
  claimOpenCodeActiveTurnForTerminalEvent,
  type OpenCodeServerRuntimeState,
} from './state.js';
import type { OpenCodeRuntimeEvent, OpenCodeRuntimeScope } from './runtimeEvents.js';

export async function maybeFailOnOpenCodeRetryStatus(params: Readonly<{
  readTurnProviderId: () => Promise<string | null>;
  publishRuntimeEvent: (event: OpenCodeRuntimeEvent) => void;
  status: unknown;
  state: OpenCodeServerRuntimeState;
  scope: OpenCodeRuntimeScope;
  stopNativeRetry: () => Promise<void>;
}>): Promise<boolean> {
  const retryError = buildOpenCodeRetryStatusError(params.status);
  if (!retryError || !params.state.activeTurnId) return false;

  const endpointUnreachable = retryError.code === 'provider_endpoint_unreachable';
  const retryAfterMs = retryError.retryAfterMs ?? null;
  const isLongRetry = isLongProviderRateLimitWait(retryAfterMs);
  // OpenCode 1.19.6 flattens provider refusals into retry.message. Its five
  // fallback delays are all shorter than the cutoff, even with retry jitter.
  const message = retryError.message;
  const actionlessLongRetry = isLongRetry && !retryError.allowanceCode;
  const status = actionlessLongRetry
    ? /(?:^|\b(?:http(?: status)?|status(?: code)?)\s*[:=]?\s*)([45]\d{2})\b/iu.exec(message)?.[1]
    : undefined;
  const timing = actionlessLongRetry
    ? { resetAtMs: retryError.nextRetryAtMs ?? null, retryAfterMs }
    : parseProviderResetAt({ body: { message }, nowMs: Date.now() });
  const limit = projectOpenCodeLimitEvidence(
    { code: retryError.allowanceCode, message, ...(status ? { status: Number(status) } : {}) },
    timing.resetAtMs === null ? { resetAtMs: null, retryAfterMs } : timing,
  );
  const usageLimit = limit.usageLimit;
  // The terminal assistant identifies the Provider for permanent quota refusals
  // when OpenCode's retry status only carries the vendor's message.
  if (!retryError.providerId && usageLimit?.recoveryDecision === 'manual_intervention') return false;
  const rateLimitWithStatedWait = actionlessLongRetry && usageLimit?.limitCategory === 'rate_limit';
  const isUsageLimitRetry = usageLimit?.limitCategory === 'usage_limit' || rateLimitWithStatedWait;
  // The native retry schedule, together with the refusal, scopes this wait to the dispatched credential.
  const timedCredentialRefusal = rateLimitWithStatedWait && usageLimit.quotaScope === 'unknown';
  if (!endpointUnreachable && !isUsageLimitRetry) {
    return false;
  }

  const occurredAt = Date.now();
  const providerUserMessageId = params.state.currentTurnProviderUserMessageId;
  const turnId = claimOpenCodeActiveTurnForTerminalEvent(params.state);
  if (!turnId) return false;
  const providerId = isUsageLimitRetry ? retryError.providerId || await params.readTurnProviderId() : null;
  const issue = buildOpenCodeRuntimeIssue({
    code: retryError.code,
    source: isUsageLimitRetry ? 'usage_limit' : 'agent_status_error',
    message: retryError.message,
    occurredAt,
    failureCause: endpointUnreachable ? {
      phase: 'turn',
      code: retryError.code,
      failureReason: 'unclassified_provider_error',
    } : withOpenCodeReason({
      phase: 'turn', failureReason: 'usage_limit',
      ...(retryError.allowanceCode ? { providerErrorCode: retryError.allowanceCode } : {}),
    }, retryError.message),
    ...(isUsageLimitRetry && usageLimit ? {
      ...(timedCredentialRefusal ? {} : { usageLimitEvidence: limit.usageLimitEvidence }),
      usageLimit: {
        ...usageLimit,
        limitCategory: 'usage_limit',
        quotaScope: timedCredentialRefusal ? 'account' : usageLimit.quotaScope,
      },
    } : {}),
    ...(providerId ? { nativeProviderFailure: { providerId } } : {}),
  });
  params.state.currentTurnObservedMessageIds.clear();
  params.state.currentTurnObservedToolCallKeys.clear();
  // The managed process can exit while the abort request is still in flight.
  const retryStopped = params.stopNativeRetry();
  await publishOpenCodeTurnFailed({
    publishRuntimeEvent: params.publishRuntimeEvent,
    scope: params.scope,
    turnId,
    providerUserMessageId,
    issue,
    emittedAtMs: issue.occurredAt,
  });
  await retryStopped;
  throw retryError;
}
