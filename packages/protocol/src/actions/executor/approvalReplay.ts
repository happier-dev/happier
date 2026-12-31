import { isApprovalRequestExecutionApproved } from '../../approvals/approvalAutomaticChecks.js';
import { buildApprovalOriginFailure } from '../../approvals/approvalStaleReason.js';
import { ActionIdSchema } from '../actionIds.js';
import { isInternalActionId } from '../pluginActionSurface.js';
import { getActionSpec } from '../actionSpecs.js';
import type { createActionExecutor } from '../actionExecutor.js';
import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { StoredApprovalRequestSchema, isHistoricalPublishApprovalRequestV2, admitApprovalRequesterReplayV1, type ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import { TargetActionApprovalRequestV1Schema } from '../../approvals/targetActionApprovalRequestV1.js';
import { requiresPresentUserExecutionAuthorityForActionInputV1 } from '../decisionAuthority.js';
import { readPluginInstallApprovalPendingReview } from '../actionApprovalPresentation.js';
import { isApprovalActionId, isBlockingApprovalRequest } from './approvalOrigins.js';
import { buildApprovalDecisionResult, hasDeferredApprovalSessionResult, hasDeferredTargetApprovalSessionResult,
  withApprovalResultDeliveryV1, type ApprovalSessionResultRequest } from './approvalResults.js';
import { canReplayApprovalResultDeliveryV1 } from '../../approvals/approvalRequestTransition.js';
import { isApprovalRequestV2TerminalStatus } from '../../approvals/approvalRequestStatus.js';
import type { SessionInputAdmissionResultV1 } from '../../sessions/messages/sessionInputAdmission.js';
import { normalizeId } from './inputReading.js';
import { normalizeActionExecutorThrownError } from './resultProjection.js';
import { continueAfterSocketRpcCallerAbort, isSocketRpcCallerAbort } from '../../rpc/errorIdentity.js';
import { approvalReadFailure } from './approvalRead.js';

/**
 * The decision admitted this work, so a deciding person who leaves (a closed page, a lost connection) neither
 * stops it nor withdraws its Machine admission. Every other end of the request, such as the daemon shutting
 * down, still stops it.
 */
export function detachApprovedWorkFromDecider(context: ActionExecutorContext): ActionExecutorContext {
  const { signal, verifyMachineAdmissionCurrent } = context;
  if (!signal) return context;
  return { ...context, signal: continueAfterSocketRpcCallerAbort(signal),
    ...(verifyMachineAdmissionCurrent ? { verifyMachineAdmissionCurrent: async () =>
      isSocketRpcCallerAbort(signal) || await verifyMachineAdmissionCurrent() } : {}) };
}

/** A host feed can retain work when a transport failure prevents confirming consumption. */
export type ApprovalResultPublicationContext = ActionExecutorContext & Readonly<{
  onUnconsumedFailure?: (error: unknown) => boolean;
}>;

type Replay = ReturnType<typeof createActionExecutor>['replayApprovedApprovalRequest'];

function needsMachineResultPublication(request: ApprovalSessionResultRequest, machineId: string): boolean {
  return (request.status === 'executed' || request.status === 'failed' || request.status === 'rejected')
    && (request.delivery === undefined || canReplayApprovalResultDeliveryV1(request.delivery))
    && request.executionOriginV1.requesterSessionMachineId === machineId;
}

/** Admission and effect-entry facts for the existing canonical approval execution owner. */
export function createApprovalReplay(deps: Pick<ActionExecutorDeps, 'approvalsGet' | 'approvalsUpdate' | 'targetActionApprovalReplay'> & Readonly<{
  publishTargetApprovalResult(context: ApprovalResultPublicationContext): NonNullable<Parameters<NonNullable<ActionExecutorDeps['targetActionApprovalReplay']>>[0]['publishResult']>;
  resumeAutomaticApproval(artifactId: string, request: ApprovalRequest, context: ActionExecutorContext): Promise<ApprovalRequest | ActionExecuteFailure>;
  requireDiscussionDraftReviewAuthority(request: ApprovalRequest, context: ActionExecutorContext): Promise<ActionExecuteFailure | null>;
  publishApprovalDecisionResult(artifactId: string, request: ApprovalRequest, context: ApprovalResultPublicationContext):
    Promise<ActionExecuteResult>;
  resolveBlockingDecisionIfClaimed(args: Readonly<{
    artifactId: string; request: ApprovalRequest; decision: 'approve';
    decisionAuthority: NonNullable<ActionExecutorContext['authority']>; serverId: string | null;
  }>): Promise<boolean>;
  executeApprovedActionForRequest(args: Readonly<{
    artifactId: string; request: ApprovalRequest; artifactServerId: string | null; ctx: ActionExecutorContext;
    preExecutionFailure?: ActionExecuteFailure; observeExecution?: boolean; skipInitialRead?: boolean;
  }>): Promise<Readonly<{ ok: true; request: ApprovalRequest; exec: ActionExecuteResult; delivery?: SessionInputAdmissionResultV1 }> | ActionExecuteFailure>;
}>): Replay {
  return async (args, machineIngress) => {
    let effectMayHaveStarted = false;
    try {
      const artifactId = normalizeId(args.artifactId);
      if (!artifactId) return { ok: false, effectAttempted: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      if (!deps.approvalsGet || !deps.approvalsUpdate) {
        return { ok: false, effectAttempted: false, errorCode: 'unsupported_action', error: 'unsupported_action:approvals' };
      }
      // Account-scoped Artifact identity comes from its strict stored origin,
      // never a device-local profile filter or caller-authored routing hint.
      const publishOnMachine = args.publishRecordedResultForMachineId;
      let existingRaw: unknown;
      try {
        existingRaw = await deps.approvalsGet({ artifactId, serverId: null,
          ...(publishOnMachine !== undefined ? { requireAccountApprovalKey: true } : {}) });
      } catch (error) {
        args.onUnconsumedFailure?.(error);
        return { ...approvalReadFailure(error), effectAttempted: false };
      }
      if (!existingRaw) return { ok: false, effectAttempted: false, errorCode: 'approval_not_found', error: 'approval_not_found' };
      const parsed = StoredApprovalRequestSchema.safeParse(existingRaw);
      const target = parsed.success ? null : TargetActionApprovalRequestV1Schema.safeParse(existingRaw);
      const publicationContext: ApprovalResultPublicationContext = {
        ...(args.onUnconsumedFailure ? { onUnconsumedFailure: args.onUnconsumedFailure } : {}),
        ...(args.callerAuthority ? { authority: args.callerAuthority } : {}),
        ...(args.currentAccount ? { runtimeAccountId: args.currentAccount.accountId, serverId: args.currentAccount.serverId,
          serverIdentityId: args.currentAccount.serverIdentityId } : {}),
        ...(args.signal ? { signal: args.signal } : {}),
      };
      if (target?.success && deps.targetActionApprovalReplay && isApprovalRequestV2TerminalStatus(target.data.status)) {
        // A finished plugin Action only sends its recorded answer; its decision owner never runs it again.
        if (publishOnMachine !== undefined && (!hasDeferredTargetApprovalSessionResult(target.data)
          || !needsMachineResultPublication(target.data, publishOnMachine))) return { ok: true, result: null };
        return await deps.targetActionApprovalReplay({ artifactId, context: publicationContext, initialRead: { request: target.data },
          decision: target.data.status === 'canceled' ? 'cancel' : target.data.decision?.kind ?? 'approve',
          publishResult: deps.publishTargetApprovalResult(publicationContext) })
          ?? { ok: false, effectAttempted: false, errorCode: 'approval_invalid', error: 'approval_invalid' };
      }
      if (!parsed.success) return { ok: false, effectAttempted: false, errorCode: 'approval_invalid', error: 'approval_invalid' };
      let request = parsed.data;
      if (isHistoricalPublishApprovalRequestV2(request)) {
        return { ok: false, effectAttempted: false, errorCode: 'approval_stale', error: 'approval_stale' };
      }
      if (publishOnMachine !== undefined) {
        // The Account feed observes an existing outcome. It carries no authority to decide or execute a request.
        return hasDeferredApprovalSessionResult(request) && needsMachineResultPublication(request, publishOnMachine)
          ? await deps.publishApprovalDecisionResult(artifactId, request, publicationContext)
          : { ok: true, result: null };
      }
      // Durable replay cannot reconstruct a requester's live decision proof.
      if (request.v === 2) {
        const admission = await admitApprovalRequesterReplayV1({ request, context: publicationContext });
        if (!admission.ok) return { ...admission, effectAttempted: false };
      }
      const parsedRequestActionId = ActionIdSchema.safeParse(request.actionId);
      if ((parsedRequestActionId.success && isApprovalActionId(parsedRequestActionId.data)) || isInternalActionId(request.actionId)) {
        return { ok: false, effectAttempted: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      }
      if (isApprovalRequestV2TerminalStatus(request.status)
        && (hasDeferredApprovalSessionResult(request) ||
          (request.status !== 'rejected' && request.status !== 'canceled'
            && (isApprovalRequestExecutionApproved(request) || request.v === 2 && request.automaticChecks?.phase === 'refused')))) {
        const requesterMachineId = hasDeferredApprovalSessionResult(request)
          ? request.executionOriginV1.requesterSessionMachineId : undefined;
        if (requesterMachineId && machineIngress?.machineAdmission
          && machineIngress.machineAdmission.machineId !== requesterMachineId) {
          return { ok: false, effectAttempted: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable' };
        }
        return await deps.publishApprovalDecisionResult(artifactId, request, publicationContext);
      }
      if (request.v === 2 && request.status === 'executing') {
        return { ok: false, errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown' };
      }
      if (request.v === 2 && request.status === 'open' && request.automaticChecks) {
        const continuationContext: ActionExecutorContext = {
          ...(args.signal ? { signal: args.signal } : {}),
          ...(args.currentAccount ? { runtimeAccountId: args.currentAccount.accountId,
            serverId: args.currentAccount.serverId, serverIdentityId: args.currentAccount.serverIdentityId } : {}),
        };
        const continued = await deps.resumeAutomaticApproval(artifactId, request, continuationContext);
        if (!('v' in continued)) return continued;
        request = continued;
        if (request.status !== 'approved') return await deps.publishApprovalDecisionResult(artifactId, request, continuationContext);
      }
      if (request.status !== 'approved' || !isApprovalRequestExecutionApproved(request) || request.execution !== undefined) {
        return { ok: false, effectAttempted: false, errorCode: 'approval_not_approved', error: 'approval_not_approved' };
      }
      const draftReviewFailure = await deps.requireDiscussionDraftReviewAuthority(request,
        { ...(args.callerAuthority ? { authority: args.callerAuthority } : {}), ...(args.signal ? { signal: args.signal } : {}) });
      if (draftReviewFailure) return { ...draftReviewFailure, effectAttempted: false };
      const requiresHumanDecision = parsedRequestActionId.success
        && (requiresPresentUserExecutionAuthorityForActionInputV1(getActionSpec(parsedRequestActionId.data), request.actionArgs)
          || (parsedRequestActionId.data === 'plugins.install' && readPluginInstallApprovalPendingReview(request.preview) !== null));
      // A caller-writable approved Artifact is not authenticated human authority.
      if (requiresHumanDecision && args.callerAuthority !== 'present_user') {
        return { ok: false, effectAttempted: false, errorCode: 'present_user_required', error: 'present_user_required' };
      }
      const artifactServerId = request.v === 2
        ? normalizeId(request.executionOriginV1.serverId) || null : normalizeId(request.serverId) || null;
      // The signed logs envelope exists only for its original private Resource
      // invocation. A stored approved label cannot release that live waiter or
      // reconstruct its observer; authenticated decide owns its continuation.
      if (request.v === 2 && request.actionId === 'machines.services.logs.read'
        && request.executionOriginV1.originalActionEnvelope) {
        return { ...buildApprovalOriginFailure('live_invocation_unavailable'), effectAttempted: false };
      }
      effectMayHaveStarted = true;
      if (request.v === 1) {
        const failed = await deps.executeApprovedActionForRequest({ artifactId, request, artifactServerId,
          ctx: args.signal ? { signal: args.signal } : {},
          preExecutionFailure: { ok: false, errorCode: 'approval_stale', error: 'approval_stale' } });
        return failed.ok ? buildApprovalDecisionResult(failed.request) : failed;
      }
      if (isBlockingApprovalRequest(request) && await deps.resolveBlockingDecisionIfClaimed({ artifactId, request,
        decision: 'approve', decisionAuthority: args.callerAuthority ?? 'account_automation', serverId: artifactServerId,
      })) return buildApprovalDecisionResult(request);
      const executed = await deps.executeApprovedActionForRequest({ artifactId, request, artifactServerId,
        ctx: detachApprovedWorkFromDecider({ ...(args.signal ? { signal: args.signal } : {}),
          ...(machineIngress?.machineAdmission ? { machineAdmission: machineIngress.machineAdmission } : {}),
          ...(machineIngress?.verifyMachineAdmissionCurrent
            ? { verifyMachineAdmissionCurrent: machineIngress.verifyMachineAdmissionCurrent } : {}),
          ...(args.currentAccount ? { surface: 'cli' as const, runtimeAccountId: args.currentAccount.accountId,
            serverId: args.currentAccount.serverId, serverIdentityId: args.currentAccount.serverIdentityId,
            ...(args.currentAccount.actionsSettings ? { actionsSettings: args.currentAccount.actionsSettings } : {}) } : {}),
          ...(args.callerAuthority === 'present_user' ? { authority: 'present_user' as const } : {}),
        }), observeExecution: true, skipInitialRead: true });
      return executed.ok ? withApprovalResultDeliveryV1(buildApprovalDecisionResult(executed.request, {
        exec: executed.exec, authority: args.callerAuthority,
      }), executed.delivery) : executed;
    } catch (error) {
      args.onUnconsumedFailure?.(error);
      const normalized = normalizeActionExecutorThrownError(error);
      return { ok: false, ...normalized, ...(!effectMayHaveStarted ? { effectAttempted: false } : {}) };
    }
  };
}
