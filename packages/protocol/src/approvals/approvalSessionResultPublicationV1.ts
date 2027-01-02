import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '../actions/actionIdsBrowser.js';
import { matchesAdmittedReviewVerificationAction } from '../reviews/reviewRoundBindingV1.js';
import type { ParsedApprovalArtifactBodyV1 } from './approvalArtifactHeaderV1.js';
import { isApprovalResultPublicationStatusV1 } from './approvalRequestStatus.js';
import { canReplayApprovalResultDeliveryV1 } from './approvalRequestTransition.js';
import { isDiscussionTaskReturnApproval, type ApprovalExecutionOriginV1, type ApprovalRequest, type ApprovalRequestV2 } from './approvalRequestV1.js';
import { resolveApprovalExecutor } from './resolveApprovalExecutor.js';
import type { TargetActionApprovalRequestV1 } from './targetActionApprovalRequestV1.js';

/** Deferred requests formed by a Session send their settlement back to that Session. */
export function hasDeferredApprovalSessionResult(request: ApprovalRequest): request is ApprovalRequestV2 & {
  executionOriginV1: ApprovalExecutionOriginV1 & {
    caller: Extract<ApprovalExecutionOriginV1['caller'], { kind: 'session' }>;
  };
} {
  return request.v === 2 && request.approval?.flow === 'deferred'
    && (request.executionOriginV1.surface === 'agent' || request.executionOriginV1.surface === 'mcp')
    && request.executionOriginV1.caller.kind === 'session' && !request.executionOriginV1.discussionReplyReturn
    && !isDiscussionTaskReturnApproval(request)
    // The Try it tool remains on its original call and observes the recorded receipt.
    && !(request.actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1
      && matchesAdmittedReviewVerificationAction(request.executionOriginV1.causalPermissionAuthority?.reviewVerification,
        request.actionId, request.actionArgs));
}

type ApprovalSessionOrigin = ApprovalExecutionOriginV1 & {
  caller: Extract<ApprovalExecutionOriginV1['caller'], { kind: 'session' }>;
};
/** A finished request whose Session asked and went on without waiting. */
export type ApprovalSessionResultRequest = (ApprovalRequestV2 | TargetActionApprovalRequestV1) & { executionOriginV1: ApprovalSessionOrigin };

/** The same fact for a plugin Action's request, which says by its executor whether its caller still waits. */
export function hasDeferredTargetApprovalSessionResult(request: TargetActionApprovalRequestV1): request is
  TargetActionApprovalRequestV1 & { executionOriginV1: ApprovalSessionOrigin } {
  return resolveApprovalExecutor(request).kind === 'daemon'
    && (request.executionOriginV1?.surface === 'agent' || request.executionOriginV1?.surface === 'mcp')
    && request.executionOriginV1.caller.kind === 'session';
}

/** Both the feed and the executor ask the same question about an admitted body. */
export function needsMachineApprovalResultPublicationV1(approval: ParsedApprovalArtifactBodyV1, machineId: string): boolean {
  let request: ApprovalSessionResultRequest;
  if (approval.family === 'built_in') {
    if (!hasDeferredApprovalSessionResult(approval.request)) return false;
    request = approval.request;
  } else {
    if (!hasDeferredTargetApprovalSessionResult(approval.request)) return false;
    request = approval.request;
  }
  return isApprovalResultPublicationStatusV1(request.status)
    && (request.delivery === undefined || canReplayApprovalResultDeliveryV1(request.delivery))
    && request.executionOriginV1.requesterSessionMachineId === machineId;
}
