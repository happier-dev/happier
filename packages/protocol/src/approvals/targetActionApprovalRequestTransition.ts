import { settleApprovalExecutionOriginReplayInputsV1 } from './approvalRequestV1.js';
import { isSavedDataApprovalRefusal, type TargetActionApprovalRequestV1 } from './targetActionApprovalRequestV1.js';
import { canSendApprovalResultAgainV1, preservesApprovalAutomaticChecksV1 } from './approvalRequestTransition.js';
import { isApprovalRequestV2TerminalStatus } from './approvalRequestStatus.js';
import { isApprovalRequestExecutionApproved } from './approvalAutomaticChecks.js';
import { readSettledApprovalInputCustodyV1 } from './approvalInputCustody.js';

/** Terminal receipts retain admission evidence, never the live invocation's raw operands.
 * A reader comparing an original proposal with a stored receipt supplies that receipt's status.
 */
export function settleTargetActionApprovalReplayInputs(
  request: TargetActionApprovalRequestV1,
  settlementStatus: TargetActionApprovalRequestV1['status'] = request.status,
): TargetActionApprovalRequestV1 {
  if (readSettledApprovalInputCustodyV1({ ...request, status: settlementStatus }) !== 'live_only') return request;
  const withoutInput = (decision: NonNullable<TargetActionApprovalRequestV1['decision']>) => {
    const { narrowedInput: _input, ...receipt } = decision;
    return receipt;
  };
  const originReceipt = request.executionOriginV1 ? settleApprovalExecutionOriginReplayInputsV1(request.executionOriginV1) : undefined;
  return { ...request, input: null,
    ...(request.decision ? { decision: withoutInput(request.decision) } : {}),
    ...(request.automaticChecks?.humanDecision ? { automaticChecks: { ...request.automaticChecks,
      humanDecision: withoutInput(request.automaticChecks.humanDecision) } } : {}),
    ...(originReceipt ? { executionOriginV1: originReceipt } : {}),
  };
}

function sameTargetLeaf(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left === 'number' && !Number.isFinite(left)) left = null;
  if (typeof right === 'number' && !Number.isFinite(right)) right = null;
  if (typeof left === 'function' || typeof left === 'symbol') left = undefined;
  if (typeof right === 'function' || typeof right === 'symbol') right = undefined;
  return left === right;
}

function sameTargetValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return sameTargetLeaf(left, right);
  }
  const leftArr = Array.isArray(left);
  if (leftArr !== Array.isArray(right)) return false;
  if (leftArr) {
    const a = left as readonly unknown[];
    const b = right as readonly unknown[];
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i] && !sameTargetValue(a[i], b[i])) return false;
    }
    return true;
  }
  const a = left as Readonly<Record<string, unknown>>;
  const b = right as Readonly<Record<string, unknown>>;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i += 1) {
    const key = aKeys[i]!;
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (a[key] !== b[key] && !sameTargetValue(a[key], b[key])) return false;
  }
  return true;
}

function subject(request: TargetActionApprovalRequestV1): unknown {
  return {
    v: request.v,
    kind: request.kind,
    createdAtMs: request.createdAtMs,
    createdBy: request.createdBy,
    requestedSurface: request.requestedSurface,
    qualifiedActionId: request.qualifiedActionId,
    input: request.input,
    secretInputPaths: request.secretInputPaths,
    secretInputLabels: request.secretInputLabels,
    inputFields: request.inputFields,
    approvalInputCustody: request.approvalInputCustody,
    accountId: request.accountId,
    resourceId: request.resourceId,
    answeringApp: request.answeringApp,
    approvalPreparation: request.approvalPreparation,
    messageActionReference: request.messageActionReference,
    sourceCustody: request.sourceCustody,
    policyFingerprint: request.policyFingerprint,
    subjectFingerprint: request.subjectFingerprint,
    designBuildReview: request.designBuildReview,
    environmentApprovalScope: request.environmentApprovalScope,
    artifactApprovalScope: request.artifactApprovalScope,
    replayPlacement: request.replayPlacement,
    executionOriginV1: request.executionOriginV1,
    deciderRequirement: request.deciderRequirement,
    askedForSavedData: request.askedForSavedData,
    requesterConfirmation: request.requesterConfirmation,
    summary: request.summary,
    detail: request.detail,
    ...(request.automaticChecks ? { automaticChecks: {
      selected: request.automaticChecks.selected, subjects: request.automaticChecks.subjects,
      selectionStatus: request.automaticChecks.selectionStatus, humanApprovalRequired: request.automaticChecks.humanApprovalRequired,
    } } : {}),
  };
}

export function targetActionApprovalSubjectsEqual(
  left: TargetActionApprovalRequestV1,
  right: TargetActionApprovalRequestV1,
): boolean {
  return sameTargetValue(subject(left), subject(right));
}

export function targetActionApprovalRequestsEqual(
  left: TargetActionApprovalRequestV1,
  right: TargetActionApprovalRequestV1,
): boolean {
  return sameTargetValue(left, right);
}

/** The replay can settle a refusal only while the consent is still unclaimed. */
export type TargetActionApprovalTransitionOptions = Readonly<{ beforeExecution?: true }>;

/** Canonical admission before an Artifact owner's revision CAS. */
export function admitTargetActionApprovalTransition(
  existing: TargetActionApprovalRequestV1,
  request: TargetActionApprovalRequestV1,
  options?: TargetActionApprovalTransitionOptions,
): Readonly<{ ok: true; unchanged: boolean } | { ok: false; errorCode: string; error: string }> {
  // An idempotent retry may still carry the caller's original live operands.
  let receiptAlreadySettled = true;
  if (readSettledApprovalInputCustodyV1(existing) === 'live_only') {
    const receipt = settleTargetActionApprovalReplayInputs(existing);
    receiptAlreadySettled = targetActionApprovalRequestsEqual(existing, receipt);
    existing = receipt;
    request = settleTargetActionApprovalReplayInputs(request, existing.status);
  }
  if (!targetActionApprovalSubjectsEqual(existing, request)
    || !preservesApprovalAutomaticChecksV1(existing.automaticChecks, request.automaticChecks)) {
    return { ok: false, errorCode: 'subject_mismatch', error: 'target_action_approval_subject_mismatch' };
  }
  const invalid = { ok: false, errorCode: 'invalid_transition', error: 'target_action_approval_invalid_transition' } as const;
  if (existing.status === request.status && existing.updatedAtMs === request.updatedAtMs && targetActionApprovalRequestsEqual(existing, request)) {
    return existing.status === 'executing' ? invalid : { ok: true, unchanged: receiptAlreadySettled };
  }
  if (existing.status !== 'open' && (existing.decision?.narrowedInput !== undefined || request.decision?.narrowedInput !== undefined)
    && !sameTargetValue(existing.decision, request.decision)) return invalid;
  if (!sameTargetValue(existing.delivery, request.delivery)) {
    // Only the receipt of where a finished result went may join its unchanged record.
    const { delivery: _delivered, ...before } = existing;
    const { delivery, ...after } = request;
    return delivery !== undefined && isApprovalRequestV2TerminalStatus(existing.status)
      && (existing.delivery === undefined || canSendApprovalResultAgainV1(existing.delivery))
      && sameTargetValue(before, after) ? { ok: true, unchanged: false } : invalid;
  }
  if (options?.beforeExecution) {
    const refused = existing.status === 'approved' && request.status === 'failed'
      && existing.replayPlacement !== undefined
      && isApprovalRequestExecutionApproved(request) && sameTargetValue(existing.decision, request.decision)
      && request.execution?.ok === false && request.execution.effectAttempted === false
      && request.execution.operationCredentialUses === undefined;
    return refused && request.updatedAtMs >= existing.updatedAtMs ? { ok: true, unchanged: false } : invalid;
  }
  const isOpenDecision = existing.status === 'open'
    && (request.status === 'approved' || request.status === 'rejected' || request.status === 'canceled');
  const isAutomaticProgress = existing.status === 'open' && request.status === 'open'
    && existing.automaticChecks !== undefined && request.automaticChecks !== undefined;
  const isAutomaticRefusal = existing.status === 'open' && request.status === 'failed'
    && request.automaticChecks?.phase === 'refused' && request.execution?.effectAttempted === false;
  const isSavedDataRefusal = existing.status === 'open' && isSavedDataApprovalRefusal(request);
  const isApprovedExecution = existing.status === 'approved' && request.status === 'executing'
    && isApprovalRequestExecutionApproved(request) && request.execution === undefined;
  const isApprovedStale = existing.status === 'approved' && request.status === 'failed'
    && isApprovalRequestExecutionApproved(request) && request.execution?.ok === false && (request.execution.errorCode === 'approval_stale'
      || request.execution.errorCode === 'approval_origin_unavailable' && request.execution.effectAttempted === false);
  const isApprovedCancellation = existing.status === 'approved' && request.status === 'failed'
    && isApprovalRequestExecutionApproved(request) && request.execution?.ok === false
    && request.execution.errorCode === 'approval_canceled' && request.execution.effectAttempted === false
    && sameTargetValue(existing.decision, request.decision);
  const isExecutingTerminal = existing.status === 'executing'
    && (request.status === 'executed' || request.status === 'failed' || request.status === 'outcome_unknown')
    && isApprovalRequestExecutionApproved(request) && request.execution !== undefined
    // A cancellation receipt cannot settle custody another invocation claimed.
    && !(request.execution.errorCode === 'approval_canceled' && request.execution.effectAttempted === false);
  return (!isOpenDecision && !isAutomaticProgress && !isAutomaticRefusal && !isSavedDataRefusal && !isApprovedExecution && !isApprovedStale && !isApprovedCancellation && !isExecutingTerminal)
    || request.updatedAtMs < existing.updatedAtMs ? invalid : { ok: true, unchanged: false };
}

