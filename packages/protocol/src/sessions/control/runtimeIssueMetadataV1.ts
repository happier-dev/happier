import { TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1 } from '../../teams/credentials/sessionBindingRejectionV1.js';
import { DIRECT_SIGN_IN_RESTART_FAILURE_PHASE } from '../messages/pendingDeliveryBlockedReason.js';
import {
  COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE,
  isComposerAttachmentResolutionIssue,
  readComposerAttachmentPluginRepairCode,
  readSessionRuntimeIssueCode,
  type SessionRuntimeIssueV1,
} from './runtimeIssueV1.js';

// Match the 128-character provider diagnostic code budget at the publication boundary.
const PUBLIC_PROVIDER_ERROR_CODE = /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/u;

/** Shared readers can identify the service and the interruption without identifying its account. */
export function projectSessionRuntimeIssueForRecipientV1<T extends SessionRuntimeIssueV1 | null | undefined>(
  issue: T, isOwner: boolean, isAffectedSender?: boolean,
): T extends SessionRuntimeIssueV1 ? SessionRuntimeIssueV1 | null : T;
export function projectSessionRuntimeIssueForRecipientV1(
  issue: SessionRuntimeIssueV1 | null | undefined, isOwner: boolean, isAffectedSender = false,
): SessionRuntimeIssueV1 | null | undefined {
  if (isOwner || !issue) return issue;
  if (issue.code === TEAM_CREDENTIAL_SHARED_RECONNECT_CODE_V1) {
    if (!isAffectedSender) return null;
    const { v, scope, status, code, source, occurredAt } = issue;
    return { v, scope, status, code, source, occurredAt };
  }
  if (!issue.usageLimit) return issue;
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

/** The computer asked for a directly shared model just before the turn; its answer means nothing was sent. */
export function readUnsentDirectShareWithdrawalV1(issue: SessionRuntimeIssueV1 | undefined): 'team' | 'personal' | null {
  const cause = issue?.source === 'team_credential' && issue.failureCause?.providerErrorCode === 'access_removed'
    ? issue.failureCause.actionCause : undefined;
  if (!cause || !('phase' in cause) || cause.phase !== 'providers.team_credential.direct') return null;
  return cause.nativeErrorReason === 'team' || cause.nativeErrorReason === 'personal' ? cause.nativeErrorReason : null;
}

/** Clear transport gets recovery facts only; full diagnostics stay in the content channel. */
export function projectSessionRuntimeIssueMetadataV1(issue: SessionRuntimeIssueV1): SessionRuntimeIssueV1 {
  const { usageLimit, temporaryThrottle, failureCause } = issue;
  const providerErrorCode = failureCause?.providerErrorCode;
  const isAttachmentFailure = isComposerAttachmentResolutionIssue(issue);
  const preparationCause = failureCause?.preparationCause;
  const pluginRepairCode = isAttachmentFailure
    ? issue.attachmentPluginRepairCode ?? readComposerAttachmentPluginRepairCode(preparationCause?.code)
    : undefined;
  const attachmentAccountUnavailable = isAttachmentFailure && preparationCause?.stage === 'dispatch'
    && preparationCause.code === COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE;
  const unsentWithdrawal = readUnsentDirectShareWithdrawalV1(issue);
  const directRestart = failureCause?.actionCause?.phase === DIRECT_SIGN_IN_RESTART_FAILURE_PHASE;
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
    ...(pluginRepairCode ? { attachmentPluginRepairCode: pluginRepairCode } : {}),
    ...(failureCause ? { failureCause: {
      phase: failureCause.phase, failureReason: failureCause.failureReason,
      ...(failureCause.code === undefined ? {} : { code: failureCause.code }),
      ...(attachmentAccountUnavailable ? { preparationCause: {
        code: COMPOSER_ATTACHMENT_REQUESTER_ACCOUNT_UNAVAILABLE_CODE, stage: 'dispatch' as const,
      } } : {}),
      ...(failureCause.retryable === undefined ? {} : { retryable: failureCause.retryable }),
      ...(failureCause.httpStatus === undefined ? {} : { httpStatus: failureCause.httpStatus }),
      ...(typeof providerErrorCode === 'number'
        || (typeof providerErrorCode === 'string' && PUBLIC_PROVIDER_ERROR_CODE.test(providerErrorCode))
        ? { providerErrorCode } : {}),
      ...(failureCause.reason === undefined ? {} : { reason: failureCause.reason }),
      ...(unsentWithdrawal ? { actionCause: { phase: 'providers.team_credential.direct' as const, errorClass: 'Error' as const,
        errorCode: 'access_removed', httpStatus: null, nativeErrorReason: unsentWithdrawal } }
        : directRestart ? { actionCause: { phase: DIRECT_SIGN_IN_RESTART_FAILURE_PHASE, errorClass: 'Error' as const,
          errorCode: null, httpStatus: null } } : {}),
    } } : {}),
  };
}
