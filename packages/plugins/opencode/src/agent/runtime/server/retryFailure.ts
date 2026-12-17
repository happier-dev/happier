import { buildOpenCodeRuntimeIssue, publishOpenCodeTurnFailed } from './openCodeRuntimeEvents.js';
import {
  buildOpenCodeRetryStatusError,
  type OpenCodeRetryStatusError,
  isOpenCodeUsageLimitRetryStatusError,
} from './openCodeRetryStatus.js';
import {
  claimOpenCodeActiveTurnForTerminalEvent,
  type OpenCodeServerRuntimeState,
} from './state.js';
import type { OpenCodeRuntimeContext } from './runtimeContext.js';
import type { OpenCodeRuntimeEvent, OpenCodeRuntimeIssue, OpenCodeRuntimeScope } from './runtimeEvents.js';

function normalizeRetryAfterMs(value: number | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.trunc(value));
}

function buildOpenCodeRetryUsageLimitDetails(
  retryError: OpenCodeRetryStatusError,
): NonNullable<OpenCodeRuntimeIssue['usageLimit']> {
  return {
    v: 1,
    resetAtMs: null,
    retryAfterMs: normalizeRetryAfterMs(retryError.retryAfterMs),
    // A native retry status names no account metering; the label stays honest.
    quotaScope: 'unknown',
    recoverability: 'wait',
    limitCategory: 'usage_limit',
  };
}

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
  const isUsageLimitRetry = isOpenCodeUsageLimitRetryStatusError(retryError);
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
    ...(isUsageLimitRetry ? { usageLimit: buildOpenCodeRetryUsageLimitDetails(retryError) } : {}),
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
