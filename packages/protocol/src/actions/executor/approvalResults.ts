import { buildApprovalOriginFailure } from '../../approvals/approvalStaleReason.js';
import { buildApprovalAutomaticCheckRefusal } from '../../approvals/approvalAutomaticChecks.js';
import { ACTION_INVOKE_ACTION_ID_V1, ActionIdSchema, type ActionId } from '../actionIds.js';
import { ActionInvokeInputSchema } from '../actionInvokeInput.js';
import { isAnalyticsViewHostedConsentActionV1 } from '../../artifacts/artifactActionIdsV1.js';
import type { ActionExecuteResult, ActionExecutorContext } from './types.js';
import { requiresLiveApprovalInput } from '../specs/definition.js';
import { getActionSpec } from '../actionSpecs.js';
import type { AccountAuthorityRetirementReceipt } from '../accountAuthorityRetirement.js';
import { isDiscussionTaskReturnApproval, type ApprovalExecutionOriginV1, type ApprovalRequest, type ApprovalRequestV2 } from '../../approvals/approvalRequestV1.js';
import type { ApprovalRequestPublicRead } from '../../approvals/approvalRequestPublicRead.js';
import type { TargetActionApprovalRequestV1 } from '../../approvals/targetActionApprovalRequestV1.js';
import { isTargetApproval, resolveApprovalExecutor } from '../../approvals/resolveApprovalExecutor.js';
import type { ActionExecuteFailure } from './types.js';
import { normalizeId } from './inputReading.js';
import { readApprovalExecutionFailure, ApprovalStaleFailureDetailsSchema, projectApprovalExecutionFailureV2 } from '../../approvals/approvalExecutionFailure.js';
import type { ParsedApprovalArtifactBodyV1 } from '../../approvals/approvalArtifactHeaderV1.js';
import { canReplayApprovalResultDeliveryV1, settleApprovalRequestReplayInputs } from '../../approvals/approvalRequestTransition.js';
import { projectApprovalExecutionForObservation } from '../actionApprovalPresentation.js';
import { projectNativeJsonValueForTransport } from '../../json/strictJsonValue.js';
import { PluginIdSchema } from '../../plugins/pluginId.js';
import { PluginContributionLocalIdSchema } from '../../plugins/contributionIdentity.js';
import type { ApprovalStaleReason, ReportApprovalOriginStale } from '../../approvals/approvalExecutionFailure.js';
import { normalizeActionExecutorThrownError } from './resultProjection.js';
import { isHomeAuthorizationRefusalCauseV1 } from '../externalActionAuthorizationRefusalPhase.js';
import { ActionExecuteResultSchema, isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1, withActionAutomationNoticesV1 } from '../actionExecutionResult.js';
import type { ActionFailureCauseV1 } from '../actionFailureCauseV1.js';
import { RpcError } from '../../rpc/errors.js';
import { originalPersonAwaitsLiveResult } from '../actionApprovalPolicy.js';
import { rejectUnavailableSessionInputV1, SessionInputAdmissionResultV1Schema, SessionMessageSendResultV1Schema, type SessionInputAdmissionResultV1 } from '../../sessions/messages/sessionInputAdmission.js';
import { SessionInputAdmissionRejectionCodeV1Schema } from '../../sessions/messages/sessionInputAdmissionRejectionV1.js';
import { normalizeSpawnSessionErrorDetail, readSpawnSessionRefusalCode, SPAWN_SESSION_ERROR_CODES } from '../../sessions/spawnSession.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { isApprovalResultPublicationStatusV1 } from '../../approvals/approvalRequestStatus.js';

/** Deferred requests formed by a Session send their settlement back to that Session. */
export function hasDeferredApprovalSessionResult(request: ApprovalRequest): request is ApprovalRequestV2 & {
  executionOriginV1: ApprovalExecutionOriginV1 & {
    caller: Extract<ApprovalExecutionOriginV1['caller'], { kind: 'session' }>;
  };
} {
  return request.v === 2 && request.approval?.flow === 'deferred'
    && (request.executionOriginV1.surface === 'agent' || request.executionOriginV1.surface === 'mcp')
    && request.executionOriginV1.caller.kind === 'session' && !request.executionOriginV1.discussionReplyReturn
    && !isDiscussionTaskReturnApproval(request);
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

/** What the asking Session reads: the public observation of the finished request. */
export function buildApprovalSessionResultMessage(artifactId: string, request: ApprovalRequest | TargetActionApprovalRequestV1,
  result: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({ artifactId, actionId: isTargetApproval(request) ? request.qualifiedActionId : request.actionId, ...result });
}

function withApprovalDeliveryFailureCode(cause: ActionFailureCauseV1, errorCode: string): ActionFailureCauseV1 {
  // The unknown sentinel is a closed variant. A verified delivery code makes this a known cause.
  return 'kind' in cause
    ? { phase: 'approval.result.delivery', errorClass: cause.errorClass, errorCode, httpStatus: cause.httpStatus }
    : { ...cause, errorCode };
}

function readSignedOutDeliveryRefusal(failure: ActionExecuteFailure) {
  const { AGENT_SIGNED_OUT } = SPAWN_SESSION_ERROR_CODES;
  const detail = normalizeSpawnSessionErrorDetail(readRecord(failure.details).errorDetail);
  if (failure.errorCode !== AGENT_SIGNED_OUT && failure.failureCause?.errorCode !== AGENT_SIGNED_OUT
    && readSpawnSessionRefusalCode(detail) !== AGENT_SIGNED_OUT) return null;
  const refusal = rejectUnavailableSessionInputV1('approval.result.delivery', failure);
  return { ...refusal, failureCause: withApprovalDeliveryFailureCode(refusal.failureCause, AGENT_SIGNED_OUT),
    ...(failure.effectAttempted === false ? { effectAttempted: false as const } : {}) };
}

/**
 * Delivery of an approval result to its asking Session is a fact separate from
 * the run. Every outcome of that delivery is the Session sender's own receipt:
 * a refusal keeps its typed code and sanitized cause, and an unproven one stays
 * outcome-unknown under the result's retry identity.
 */
export function projectApprovalResultDeliveryV1(response: unknown, localId: string): SessionInputAdmissionResultV1 {
  const receipt = SessionInputAdmissionResultV1Schema.safeParse(response);
  if (receipt.success) return receipt.data;
  const send = SessionMessageSendResultV1Schema.safeParse(response);
  if (send.success) {
    if ('startFailure' in send.data) {
      // The input is still in Pending. A definite sign-in refusal prevented this send.
      if (readSpawnSessionRefusalCode(send.data.startFailure) === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT) {
        const refusal = rejectUnavailableSessionInputV1('approval.result.delivery', send.data.startFailure);
        return { status: 'held', localId: send.data.localId, code: refusal.code,
          failureCause: withApprovalDeliveryFailureCode(refusal.failureCause, SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT) };
      }
      return { status: send.data.status, localId: send.data.localId };
    }
    if ('admissionResult' in send.data) {
      // The sender settled the admitted input after the Session failed to start.
      const refusal = rejectUnavailableSessionInputV1('approval.result.delivery', send.data.errorDetail);
      const spawnCode = readSpawnSessionRefusalCode(send.data.errorDetail);
      const cause = refusal.failureCause;
      const causeCode = 'kind' in cause ? null : cause.errorCode;
      const errorCode = spawnCode === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT
        ? spawnCode
        : causeCode ?? readActionErrorCodeV1({ code: spawnCode }) ?? send.data.code;
      return { ...refusal, failureCause: withApprovalDeliveryFailureCode(cause, errorCode) };
    }
  }
  const failure = ActionExecuteResultSchema.safeParse(response);
  if (!failure.success || failure.data.ok) return { status: 'outcomeUnknown', localId, code: 'invalid_action_output' };
  const code = SessionInputAdmissionRejectionCodeV1Schema.safeParse(failure.data.errorCode);
  if (code.success) {
    const cause = (readSignedOutDeliveryRefusal(failure.data)
      ?? rejectUnavailableSessionInputV1('approval.result.delivery', failure.data)).failureCause;
    return { status: 'rejected', code: code.data, failureCause: cause,
      ...(failure.data.effectAttempted === false ? { effectAttempted: false } : {}) };
  }
  const signedOut = readSignedOutDeliveryRefusal(failure.data);
  if (signedOut) return signedOut;
  if (isActionOutcomeUnknownErrorCodeV1(failure.data.errorCode)) {
    return { status: 'outcomeUnknown', localId, code: failure.data.errorCode.slice(0, 128) };
  }
  return rejectUnavailableSessionInputV1('approval.result.delivery', failure.data);
}

/**
 * A Session sender that throws its typed refusal keeps that refusal; any other
 * throw (a lost acknowledgement) leaves only the delivery outcome unknown.
 */
export function projectThrownApprovalResultDeliveryV1(error: unknown, localId: string): SessionInputAdmissionResultV1 {
  const failure = { ok: false as const, ...normalizeActionExecutorThrownError(error, 'approval.result.delivery') };
  return SessionInputAdmissionRejectionCodeV1Schema.safeParse(failure.errorCode).success
    ? projectApprovalResultDeliveryV1(failure, localId)
    : readSignedOutDeliveryRefusal(failure)
      ?? { status: 'outcomeUnknown', localId, code: 'session_input_settlement_outcome_unknown' };
}

/** The decision answers with its run record; the delivery receipt rides beside it. */
export function withApprovalResultDeliveryV1(result: ActionExecuteResult,
  delivery: SessionInputAdmissionResultV1 | undefined): ActionExecuteResult {
  if (!delivery || !result.ok || typeof result.result !== 'object' || result.result === null
    || Array.isArray(result.result)) return result;
  return { ...result, result: { ...result.result, delivery } };
}

/** Project settled producer evidence and dispatch uncertainty into one receipt. */
export function projectSettledApprovalExecution(args: Readonly<{
  request: ApprovalRequest;
  actionId: ActionId | null;
  exec: ActionExecuteResult;
  dispatchEffectAttempted: boolean;
  executedAtMs: number;
}>): Readonly<{ request: ApprovalRequest; exec: ActionExecuteResult }> {
  const { request, actionId, executedAtMs } = args;
  // An adapter may successfully return a declared domain refusal. Use the
  // same catalog-validated owner as retained reads before choosing a terminal
  // status; an opaque failure-looking payload is still ordinary Action data.
  const returnedFailure = args.exec.ok && actionId !== null
    ? readApprovalExecutionFailure({ ...request, execution: {
        executedAtMs, ok: true, result: args.exec.result,
      } }) : null;
  const exec: ActionExecuteResult = returnedFailure
    ? { ...returnedFailure, ...(args.exec.operationCredentialUses?.length
        ? { operationCredentialUses: args.exec.operationCredentialUses } : {}) }
    : args.exec;
  // Dispatch proves delivery only. Preserve the producer's effect evidence;
  // only a refusal before dispatch can be stamped false by settlement.
  const effectAttempted = !exec.ok && typeof exec.effectAttempted === 'boolean'
    ? exec.effectAttempted : args.dispatchEffectAttempted ? undefined : false;
  // Results with designated custody retain only their safe observation in the Artifact.
  const persistedExec = actionId !== null && (getActionSpec(actionId).approvalResultCustody
    || readHostedConsentObservationIdentity(actionId, request.actionArgs))
    ? projectActionExecutionObservation(actionId, exec, request.actionArgs)
    : exec;
  // Deferred replay has already read the raw arguments. Terminal history keeps
  // the Action's own observation projection instead of write-only secrets.
  const executionReceipt = {
    updatedAtMs: Math.max(executedAtMs, request.updatedAtMs),
    execution: persistedExec.ok
      ? { executedAtMs, ...(effectAttempted !== undefined ? { effectAttempted } : {}), ok: true, result: persistedExec.result }
      : request.v === 2
        ? projectApprovalExecutionFailureV2({ request, failure: persistedExec, executedAtMs, effectAttempted })
        : { executedAtMs, ok: false, errorCode: persistedExec.errorCode, error: persistedExec.error },
  };
  const settledRequest = settleApprovalRequestReplayInputs(request, executionReceipt.execution);
  const nextExecuted: ApprovalRequest = settledRequest.v === 2
    ? { ...settledRequest, ...executionReceipt,
        status: exec.ok ? 'executed' : effectAttempted !== false && isActionOutcomeUnknownErrorCodeV1(exec.errorCode) ? 'outcome_unknown' : 'failed' }
    : { ...settledRequest, ...executionReceipt, status: exec.ok ? 'executed' : 'failed' };
  if (nextExecuted.v === 2 && effectAttempted !== false && persistedExec.operationCredentialUses?.length) {
    nextExecuted.execution = { ...nextExecuted.execution!, operationCredentialUses: [...persistedExec.operationCredentialUses] };
  }
  return { request: nextExecuted, exec };
}

/** Replay crosses a process boundary; malformed acknowledgements prove no outcome. */
export function readApprovalReplayResult(result: unknown): ActionExecuteResult {
  const parsed = ActionExecuteResultSchema.safeParse(result);
  return parsed.success ? parsed.data : {
    ok: false, errorCode: 'invalid_action_transport_output', error: 'invalid_action_transport_output',
  };
}

function readHostedConsentObservationIdentity(actionId: ActionId, input: unknown) {
  if (actionId !== ACTION_INVOKE_ACTION_ID_V1) return null;
  const invocation = ActionInvokeInputSchema.safeParse(input);
  return invocation.success && isAnalyticsViewHostedConsentActionV1(invocation.data.action) ? invocation.data.action : null;
}

export function projectActionExecutionObservation(actionId: ActionId, result: ActionExecuteResult, input: unknown): ActionExecuteResult {
  // The reviewed publication is for the invoking App. An observation or retained receipt gets no operands.
  if (result.ok && readHostedConsentObservationIdentity(actionId, input)) return { ...result, result: { redacted: true } };
  const project = getActionSpec(actionId).projectObservationOutput;
  return result.ok && project ? { ...result, result: project(result.result) } : result;
}

/** Consent permits the effect; the original caller still owns result custody. */
export function projectApprovalInvocationResult(actionId: ActionId, result: ActionExecuteResult,
  context: ActionExecutorContext, input: unknown): ActionExecuteResult {
  return result.ok && getActionSpec(actionId).approvalResultCustody === 'live_only'
    && !originalPersonAwaitsLiveResult(getActionSpec(actionId), context, input)
    ? { ok: false, errorCode: 'approval_result_held', error: 'approval_result_held',
      ...(result.operationCredentialUses?.length ? { operationCredentialUses: result.operationCredentialUses } : {}) }
    : result;
}

/** The input-side sibling: this Action's own observation-safe view of its input. */
export function projectActionObservationInput(actionId: ActionId, input: unknown): unknown {
  const hostedConsent = readHostedConsentObservationIdentity(actionId, input);
  if (hostedConsent) return { action: hostedConsent };
  const project = getActionSpec(actionId).projectObservationInput;
  return project ? project(input) : input;
}

export function readUnavailableApprovalReplayOrigin(request: ApprovalRequest): ActionExecuteFailure | null {
  const executor = resolveApprovalExecutor(request);
  if (executor.kind !== 'unavailable' || executor.reason !== 'missing_machine') return null;
  return {
    ok: false,
    errorCode: 'approval_origin_unavailable',
    error: 'Cannot run: origin unavailable. This action needs its originating daemon or agent session. Request it from that session again.',
  };
}

export function buildApprovalDecisionResult(request: ApprovalRequest | TargetActionApprovalRequestV1, freshExecution?: Readonly<{
  exec: ActionExecuteResult;
  authority: ActionExecutorContext['authority'];
  authorityRetirementReceipt?: AccountAuthorityRetirementReceipt;
}>): ActionExecuteResult {
  const withNotices = (result: ActionExecuteResult) => withActionAutomationNoticesV1(result,
    isTargetApproval(request) || request.v === 2 ? request.automaticChecks?.notices : undefined);
  const currentActionId = ActionIdSchema.safeParse(isTargetApproval(request) ? undefined : request.actionId);
  // Deferred execution has no original waiter. Its deciding human receives
  // the fresh result once, including when execution ran through daemon replay.
  // Blocking invocations and recorded reads retain their existing custody.
  const liveResult = freshExecution?.authority === 'present_user' && !isTargetApproval(request) && request.approval?.flow === 'deferred'
    ? freshExecution.authorityRetirementReceipt ?? (currentActionId.success
      && getActionSpec(currentActionId.data).approvalResultCustody === 'live_only' ? freshExecution.exec : undefined)
    : undefined;
  // Lost live input is a terminal refusal, not a successful Approve control.
  // Keep ordinary execution receipts and live-only result custody unchanged.
  if (request.v === 2 && request.execution?.effectAttempted === false
    && request.execution.errorCode === 'approval_origin_unavailable'
    && currentActionId.success && requiresLiveApprovalInput(getActionSpec(currentActionId.data), isTargetApproval(request) ? undefined : request.actionArgs)) {
    const details = ApprovalStaleFailureDetailsSchema.safeParse(request.execution.details);
    if (details.success && details.data.reason === 'live_invocation_unavailable') {
      return withNotices(buildApprovalOriginFailure(details.data.reason));
    }
  }
  // A denied Override keeps its decision status and the already recorded check
  // failure. Reuse the Wait refusal envelope without adding a stored execution.
  const observedExecution = request.v === 2 && request.status === 'rejected'
    && request.automaticChecks?.phase === 'override' && request.decision?.kind === 'reject'
    ? projectApprovalExecutionFailureV2({ request, executedAtMs: request.decision.decidedAtMs,
        failure: buildApprovalAutomaticCheckRefusal(request.automaticChecks.results) })
    : projectApprovalExecutionForObservation(request);
  try {
    return withNotices({
      ok: true,
      // Typed Action results can retain native optional members. The decision
      // is a strict JSON observation, after the target's custody projection.
      result: projectNativeJsonValueForTransport({
        ok: true,
        status: request.status,
        ...(observedExecution ? { execution: observedExecution } : {}),
        ...(liveResult?.ok ? { liveExecution: liveResult } : {}),
      }),
    });
  } catch {
    return withNotices({ ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' });
  }
}

export function buildActionExecuteResultFromRecordedApprovalExecution(request: ApprovalRequest | TargetActionApprovalRequestV1 | ApprovalRequestPublicRead): ActionExecuteResult | null {
  if (!request.execution) return null;
  const withNotices = (result: ActionExecuteResult) => withActionAutomationNoticesV1(result,
    request.v === 2 || !('actionId' in request) ? request.automaticChecks?.notices : undefined);
  const operationCredentialUses = request.v === 2 || !('actionId' in request)
    ? request.execution.operationCredentialUses : undefined;
  if (request.execution.ok) {
    const actionId = ActionIdSchema.safeParse('actionId' in request ? request.actionId : undefined);
    const custody = actionId.success ? getActionSpec(actionId.data).approvalResultCustody : undefined;
    if (custody === 'live_only') {
      return withNotices({ ok: false, errorCode: 'approval_result_held', error: 'approval_result_held',
        ...(operationCredentialUses?.length ? { operationCredentialUses } : {}) });
    }
    const result: ActionExecuteResult = { ok: true, result: request.execution.result,
      ...(operationCredentialUses?.length ? { operationCredentialUses } : {}) };
    return withNotices(custody === 'projected' && actionId.success && 'actionArgs' in request
      ? projectActionExecutionObservation(actionId.data, result, request.actionArgs) : result);
  }
  const failure = readApprovalExecutionFailure(request);
  return failure ? withNotices(operationCredentialUses?.length ? { ...failure, operationCredentialUses } : failure) : null;
}

export function projectApprovalRequestPluginCaller(
  actionCaller: ActionExecutorContext['actionCaller'],
): Readonly<{ pluginId: string; contributionLocalId: string }> | null {
  if (actionCaller?.kind !== 'plugin') return null;
  const pluginId = PluginIdSchema.safeParse(actionCaller.pluginId);
  const contributionLocalId = PluginContributionLocalIdSchema.safeParse(actionCaller.contributionLocalId);
  if (!pluginId.success || !contributionLocalId.success) return null;
  return { pluginId: pluginId.data, contributionLocalId: contributionLocalId.data };
}

type UnreadApprovalOrigin = Readonly<{ status: 'read_failed'; error: unknown; failure: ActionExecuteFailure }>;
type StaleApprovalOrigin = Readonly<{ status: 'stale'; reason: ApprovalStaleReason;
  failureCause?: Parameters<ReportApprovalOriginStale>[1] }>;

export async function classifyApprovalExecutionOriginCurrentness(args: Readonly<{
  check: (reportStale: ReportApprovalOriginStale) => Promise<boolean>;
}>): Promise<Readonly<
  { status: 'current' }
  | StaleApprovalOrigin
  | { status: 'requester_home_unavailable'; error: unknown; failure: ActionExecuteFailure }
  | UnreadApprovalOrigin
>> {
  let stale: StaleApprovalOrigin | undefined;
  try {
    const current = await args.check((reason, failureCause) => {
      stale = { status: 'stale', reason, ...(failureCause ? { failureCause } : {}) };
    });
    if (current) return { status: 'current' };
    // An adapter that supplied no failed fact did not establish staleness.
    if (!stale) throw new RpcError('approval_context_unavailable', 'approval_context_unavailable');
    return stale;
  } catch (error) {
    const failure: ActionExecuteFailure = { ok: false, ...normalizeActionExecutorThrownError(error) };
    if (failure.errorCode === 'project_requester_home_unavailable') {
      return { status: 'requester_home_unavailable', error, failure };
    }
    return { status: 'read_failed', error, failure };
  }
}

/**
 * The failure of a replay whose origin is not current, for built-in and plugin Asks.
 * `effectAttempted: false` ends the Ask; without it the consent stays available.
 * Home naming the check that refused the signed request ends it too: approving again
 * repeats that answer. Shared requester consent keeps its separate admission lifecycle.
 */
export function buildApprovalOriginSettlement(args: Readonly<{
  currentness: StaleApprovalOrigin | UnreadApprovalOrigin;
  hasRequesterConfirmation: boolean;
  endsWhenStale: (reason: ApprovalStaleReason) => boolean;
}>): ActionExecuteFailure {
  const { currentness } = args;
  const failure = currentness.status === 'stale'
    ? buildApprovalOriginFailure(currentness.reason, currentness.failureCause) : currentness.failure;
  const ends = !args.hasRequesterConfirmation && isHomeAuthorizationRefusalCauseV1(failure.failureCause)
    || currentness.status === 'stale' && args.endsWhenStale(currentness.reason);
  return ends ? { ...failure, effectAttempted: false } : failure;
}
