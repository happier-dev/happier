import { readSessionRuntimeIssueCode, type SessionRuntimeIssueV1 } from './runtimeIssueV1.js';

// Match the 128-character provider diagnostic code budget at the publication boundary.
const PUBLIC_PROVIDER_ERROR_CODE = /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/u;

/** Shared readers can identify the service and the interruption without identifying its account. */
export function projectSessionRuntimeIssueForRecipientV1<T extends SessionRuntimeIssueV1 | null | undefined>(
  issue: T, isOwner: boolean,
): T extends SessionRuntimeIssueV1 ? SessionRuntimeIssueV1 : T;
export function projectSessionRuntimeIssueForRecipientV1(
  issue: SessionRuntimeIssueV1 | null | undefined, isOwner: boolean,
): SessionRuntimeIssueV1 | null | undefined {
  if (isOwner || !issue?.usageLimit) return issue;
  const {
    v, resetAtMs, retryAfterMs, quotaScope, recoverability, limitCategory,
    recoveryDecision, connectedService, action,
  } = issue.usageLimit;
  return { ...issue, usageLimit: {
    v, resetAtMs, retryAfterMs, quotaScope, recoverability,
    ...(limitCategory === undefined ? {} : { limitCategory }),
    ...(recoveryDecision === undefined ? {} : { recoveryDecision }),
    ...(connectedService
      ? { connectedService: { serviceId: connectedService.serviceId, profileId: null, groupId: null } }
      : connectedService === null ? { connectedService: null } : {}),
    ...(action === undefined || action?.kind === 'open_url' ? {} : { action }),
  } };
}

/** Clear transport gets recovery facts only; full diagnostics stay in the content channel. */
export function projectSessionRuntimeIssueMetadataV1(issue: SessionRuntimeIssueV1): SessionRuntimeIssueV1 {
  const { usageLimit, temporaryThrottle, failureCause } = issue;
  const providerErrorCode = failureCause?.providerErrorCode;
  return {
    v: issue.v, scope: issue.scope, status: issue.status,
    code: readSessionRuntimeIssueCode(issue.code) ?? issue.source,
    source: issue.source, occurredAt: issue.occurredAt,
    ...(issue.sessionSeq === undefined ? {} : { sessionSeq: issue.sessionSeq }),
    ...(issue.agentId === undefined ? {} : { agentId: issue.agentId }),
    ...(usageLimit ? { usageLimit: {
      v: usageLimit.v, resetAtMs: usageLimit.resetAtMs, retryAfterMs: usageLimit.retryAfterMs,
      quotaScope: usageLimit.quotaScope, recoverability: usageLimit.recoverability,
    } } : {}),
    ...(temporaryThrottle ? { temporaryThrottle } : {}),
    ...(failureCause ? { failureCause: {
      phase: failureCause.phase, failureReason: failureCause.failureReason,
      ...(failureCause.code === undefined ? {} : { code: failureCause.code }),
      ...(failureCause.retryable === undefined ? {} : { retryable: failureCause.retryable }),
      ...(failureCause.httpStatus === undefined ? {} : { httpStatus: failureCause.httpStatus }),
      ...(typeof providerErrorCode === 'number'
        || (typeof providerErrorCode === 'string' && PUBLIC_PROVIDER_ERROR_CODE.test(providerErrorCode))
        ? { providerErrorCode } : {}),
      ...(failureCause.reason === undefined ? {} : { reason: failureCause.reason }),
    } } : {}),
  };
}
