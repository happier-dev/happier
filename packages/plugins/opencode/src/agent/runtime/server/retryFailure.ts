import { buildOpenCodeRuntimeIssue, projectOpenCodeLimitEvidence, publishOpenCodeTurnFailed } from './openCodeRuntimeEvents.js';
import { buildOpenCodeRetryStatusError } from './openCodeRetryStatus.js';
import {
  claimOpenCodeActiveTurnForTerminalEvent,
  type OpenCodeServerRuntimeState,
} from './state.js';
import type { OpenCodeRuntimeContext } from './runtimeContext.js';
import type { OpenCodeRuntimeEvent, OpenCodeRuntimeScope } from './runtimeEvents.js';

export async function maybeFailOnOpenCodeRetryStatus(params: Readonly<{
  ctx: OpenCodeRuntimeContext;
  publishRuntimeEvent: (event: OpenCodeRuntimeEvent) => void;
  status: unknown;
  state: OpenCodeServerRuntimeState;
  scope: OpenCodeRuntimeScope;
  stopNativeRetry: () => Promise<void>;
}>): Promise<boolean> {
  const retryError = buildOpenCodeRetryStatusError(params.status);
  if (!retryError || !params.state.activeTurnId) return false;

  const endpointUnreachable = retryError.code === 'provider_endpoint_unreachable';
  const limit = projectOpenCodeLimitEvidence({ code: retryError.allowanceCode, message: retryError.message }, {
    resetAtMs: null,
    retryAfterMs: retryError.retryAfterMs ?? null,
  });
  const isUsageLimitRetry = limit.usageLimit?.limitCategory === 'usage_limit';
  const genericRetryWaitMs = retryError.retryAfterMs ?? 0;
  if (!endpointUnreachable && !isUsageLimitRetry && genericRetryWaitMs < 120_000) {
    return false;
  }

  const issue = buildOpenCodeRuntimeIssue({
    code: retryError.code,
    source: isUsageLimitRetry ? 'usage_limit' : 'agent_status_error',
    message: retryError.message,
    occurredAt: Date.now(),
    ...(endpointUnreachable ? { failureCause: {
      phase: 'turn',
      code: retryError.code,
      failureReason: 'unclassified_provider_error',
    } } : {}),
    ...(isUsageLimitRetry ? limit : {}),
    ...(isUsageLimitRetry && retryError.providerId ? { nativeProviderFailure: { providerId: retryError.providerId } } : {}),
  });
  const turnId = claimOpenCodeActiveTurnForTerminalEvent(params.state);
  if (!turnId) return false;
  params.state.currentTurnObservedMessageIds.clear();
  params.state.currentTurnObservedToolCallKeys.clear();
  await params.stopNativeRetry();
  await publishOpenCodeTurnFailed({
    publishRuntimeEvent: params.publishRuntimeEvent,
    scope: params.scope,
    turnId,
    issue,
    emittedAtMs: issue.occurredAt,
  });
  throw retryError;
}
