import { hasDeferredApprovalSessionResult, hasDeferredTargetApprovalSessionResult } from '@happier-dev/protocol/actions/executor/approvalResults';
import { SECRET_REQUEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { requiresConfidentialActionChoice } from '@happier-dev/protocol/actions/executor/confidentialInputs';
import { isApprovedTargetActionUnclaimed } from '@happier-dev/protocol/approvals/approvalAutomaticChecks';
import { isApprovalRequestV2TerminalStatus, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { canSendApprovalResultAgainV1 } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { isTargetApproval, resolveApprovalExecutor } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';

import { readApprovalResultDelivery } from './approvalResultDelivery';

/** What the App that answered may leave undone when it is closed right after the press. */

/** Finished, a Session waits for the answer, and nothing records that it was sent. */
export function isApprovalAnswerUnrecorded(request: ApprovalRequest | TargetActionApprovalRequestV1): boolean {
  return isApprovalRequestV2TerminalStatus(request.status) && readApprovalResultDelivery(request) === undefined
    && (isTargetApproval(request) ? hasDeferredTargetApprovalSessionResult(request) : hasDeferredApprovalSessionResult(request));
}

/** Approved and never started: the same approval can still start it, once. */
export function canStartApprovedRequest(request: ApprovalRequest | TargetActionApprovalRequestV1): boolean {
  if (!isApprovedTargetActionUnclaimed(request)) return false;
  // A private value is entered for one run and never stored, so there is nothing to start this one with.
  if (!isTargetApproval(request) && (request.actionId === SECRET_REQUEST_ACTION_ID_V1
    || requiresConfidentialActionChoice(request.actionId, request.preview))) return false;
  const executor = resolveApprovalExecutor(request);
  // A computer that still holds a plugin Action's call takes the saved answer again, as one that runs the stored request does.
  return executor.kind === 'daemon' || (isTargetApproval(request)
    ? executor.kind === 'live_invocation' && executor.daemonMachineId !== undefined : executor.kind === 'app');
}

/** Started by the App that approved it, which alone can report how it went. */
export function runsInApprovingApp(request: ApprovalRequest | TargetActionApprovalRequestV1): boolean {
  return request.status === 'executing' && !isTargetApproval(request) && resolveApprovalExecutor(request).kind === 'app';
}

/** Something a person can still do for a request nobody finishes on its own. */
function needsPress(request: ApprovalRequest): boolean {
  return canStartApprovedRequest(request) || isApprovalAnswerUnrecorded(request)
    || isApprovalRequestV2TerminalStatus(request.status) && canSendApprovalResultAgainV1(readApprovalResultDelivery(request));
}

/** Said at the tool call that asked. */
export function isLeftBehindAtItsCall(request: ApprovalRequest, decidingHere = false): boolean {
  return !decidingHere && request.origin?.kind === 'transcript_tool_call' && (needsPress(request) || runsInApprovingApp(request));
}

/** Without a call to say it at, it waits above the composer. A withdrawn request asks for nothing. */
export function isLeftBehindWithoutCall(request: ApprovalRequest, decidingHere = false): boolean {
  return !decidingHere && request.origin?.kind !== 'transcript_tool_call' && request.status !== 'canceled' && needsPress(request);
}
