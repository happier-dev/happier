import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import {
  ARTIFACT_DESIGN_BUILD_AUDIENCE_TOO_LARGE_CODE,
  StoredTargetActionApprovalRequestV1Schema,
  TargetActionApprovalRequestV1Schema,
} from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { resolvePluginLocalizedStringV2Text as resolveLocalizedConfirmationText } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { TargetActionCurrentIntentRequest, TargetActionCurrentIntentResult } from '@/plugins/runtime/invocation/actionExecutor';
import type { BlockingApprovalWaitDecision } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { createLiveApprovalDecision } from './liveDecision';
import { readApprovedAskCollectionData, readApprovedAskResult } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { settleApprovalExecutionOriginReplayInputsV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { settleTargetActionApprovalReplayInputs } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { projectTargetActionApprovalInput, resolveApprovalRequestApproveAdmission, resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import type { createCliApprovalsArtifactStore } from './artifactStore';
import { persistTargetActionReceipt } from './targetActionSettlement';
import { buildTargetActionApprovalDecisionResult, createTargetActionAutomaticContinuationV1 } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { isApprovalPersonReviewedV1, readApprovingPersonV1 } from '@happier-dev/protocol/approvals/approvalAutomaticChecks';
import { traceExternalActionInnerStage } from '@/daemon/externalActions/externalActionPhase';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

function createTargetActionApprovalRequestCandidate(
  currentIntent: TargetActionCurrentIntentRequest,
  timestamps: Readonly<{ createdAtMs: number; updatedAtMs: number }>,
): TargetActionApprovalRequestV1 | null {
  const {
    action,
    fingerprint,
    surface,
    invocationSurface,
    replayPlacement,
    executionOriginV1,
    requesterConfirmation,
  } = currentIntent;
  const requestedSurface = invocationSurface ?? surface;
  const approvalRequiredByActionSettings = action.approvalRequiredByActionSettings === true;
  if (!action.confirmation && !approvalRequiredByActionSettings && !currentIntent.automaticChecks) {
    currentIntent.reportUnavailable?.('approval_not_required');
    return null;
  }
  const projected = projectTargetActionApprovalInput(action.input, action.secretInputPaths ?? []);
  if (!projected) {
    currentIntent.reportUnavailable?.('approval_input_unrepresentable');
    return null;
  }
  const liveOnly = currentIntent.approvalInputCustody === 'live_only' || projected.confidentialPaths.length > 0
    || (requesterConfirmation !== undefined && requestedSurface === 'plugin');
  // The held invocation owns both the envelope and the key that opens it.
  const retainedOrigin = liveOnly && executionOriginV1
    ? settleApprovalExecutionOriginReplayInputsV1(executionOriginV1)
    : executionOriginV1;
  const confirmation = resolveTargetActionConfirmationPresentation(action.confirmation, projected);
  const candidate = {
    v: 1,
    kind: 'plugin_target_action',
    status: 'open',
    createdAtMs: timestamps.createdAtMs,
    updatedAtMs: timestamps.updatedAtMs,
    createdBy: {
      surface: requestedSurface === 'agent'
        || requestedSurface === 'mcp'
        || requestedSurface === 'cli'
        ? requestedSurface
        : 'system',
    },
    requestedSurface,
    qualifiedActionId: action.qualifiedId,
    input: projected.input,
    secretInputPaths: action.secretInputPaths ?? [],
    ...(action.secretInputLabels === undefined ? {} : { secretInputLabels: action.secretInputLabels }),
    ...(confirmation?.inputFields === undefined ? {} : { inputFields: confirmation.inputFields }),
    ...(liveOnly ? { approvalInputCustody: 'live_only' } : {}),
    ...(action.accountId ? { accountId: action.accountId } : {}),
    ...(action.resourceId ? { resourceId: action.resourceId } : {}),
    ...(currentIntent.answeringApp ? { answeringApp: currentIntent.answeringApp } : {}),
    ...(currentIntent.messageActionReference ? { messageActionReference: currentIntent.messageActionReference } : {}),
    sourceCustody: action.sourceCustody,
    policyFingerprint: action.policyFingerprint,
    subjectFingerprint: fingerprint,
    ...(liveOnly || action.environmentApprovalScope === undefined ? {} : { environmentApprovalScope: action.environmentApprovalScope }),
    ...(action.artifactApprovalScope ? { artifactApprovalScope: action.artifactApprovalScope } : {}),
    ...(replayPlacement === undefined ? {} : { replayPlacement }),
    ...(retainedOrigin === undefined ? {} : { executionOriginV1: retainedOrigin }),
    ...(currentIntent.approvalPreparation === undefined ? {} : { approvalPreparation: currentIntent.approvalPreparation }),
    ...(action.deciderRequirement === undefined ? {} : { deciderRequirement: action.deciderRequirement }),
    ...(action.targetAsksEveryTime ? { targetAsksEveryTime: true } : {}),
    ...(action.askedForSavedData ? { askedForSavedData: true } : {}),
    ...(action.designBuildReview ? { designBuildReview: action.designBuildReview } : {}),
    ...(requesterConfirmation === undefined ? {} : { requesterConfirmation }),
    ...(currentIntent.automaticChecks ? { automaticChecks: currentIntent.automaticChecks } : {}),
    // An Action that asks no question of its own is named by its declared title. One line: readers take a second one
    // for the App's own description.
    summary: resolveLocalizedConfirmationText(confirmation?.title ?? action.title ?? 'Action approval required').replace(/\s+/g, ' ').trim(),
    ...((confirmation?.body || currentIntent.preparedInputDetail)
      ? { detail: [confirmation?.body ? resolveLocalizedConfirmationText(confirmation.body) : undefined,
        currentIntent.preparedInputDetail].filter(Boolean).join('\n') }
      : {}),
  } as const;
  const parsed = TargetActionApprovalRequestV1Schema.safeParse(candidate);
  if (!parsed.success) {
    if (parsed.error.issues.some(issue => issue.code === 'custom' && issue.params?.reason === ARTIFACT_DESIGN_BUILD_AUDIENCE_TOO_LARGE_CODE)) {
      throw createActionExecuteFailureError({
        ok: false,
        errorCode: ARTIFACT_DESIGN_BUILD_AUDIENCE_TOO_LARGE_CODE,
        error: 'Too many separate shares to ask about at once. Share the Design with a Team instead.',
        effectAttempted: false,
      });
    }
    currentIntent.reportUnavailable?.('approval_subject_invalid');
    return null;
  }
  if (resolveApprovalRequestApproveAdmission(parsed.data).status !== 'available') {
    currentIntent.reportUnavailable?.('approval_presentation_unavailable');
    return null;
  }
  return parsed.data;
}

export function createTargetActionCurrentIntentAdapter(deps: Readonly<{
  create: (request: TargetActionApprovalRequestV1,
    onReady?: (created: Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1 }>) => void,
  ) => Promise<Readonly<{ artifactId: string; request?: TargetActionApprovalRequestV1 }>>;
  read: (artifactId: string) => Promise<TargetActionApprovalRequestV1 | null>;
  update?: ReturnType<typeof createCliApprovalsArtifactStore>['targetActionApprovalsUpdate'];
  createExecutionUpdater?: ReturnType<typeof createCliApprovalsArtifactStore>['createTargetActionExecutionUpdater'];
  subscribeChanges?: (
    artifactId: string,
    onChange: () => void,
    onError: (error: unknown) => void,
  ) => Readonly<{ dispose(): void | Promise<void> }>;
  now?: () => number;
}>): (request: TargetActionCurrentIntentRequest) => Promise<TargetActionCurrentIntentResult> {
  const subscribeChanges = deps.subscribeChanges;
  return async (currentIntent) => {
    const { fingerprint, signal } = currentIntent;
    const now = (deps.now ?? Date.now)();
    const proposedRequest = createTargetActionApprovalRequestCandidate(currentIntent, {
      createdAtMs: now,
      updatedAtMs: now,
    });
    if (proposedRequest === null) {
      return { status: 'unavailable', code: 'plugin_action_current_intent_unavailable' };
    }
    const update = deps.update;
    // A durable request has its existing replay writer. Live-only operands
    // instead require the incumbent's receipt port before creating consent.
    if (proposedRequest.approvalInputCustody === 'live_only' && !update) {
      currentIntent.reportUnavailable?.('approval_factory_unavailable');
      return { status: 'unavailable', code: 'plugin_action_current_intent_unavailable' };
    }
    const liveDecision = createLiveApprovalDecision({ read: async artifactId => {
      const request = await deps.read(artifactId);
      traceExternalActionInnerStage('contributed.target_invoke.approval', { artifactId, approvalStatus: request?.status ?? null });
      return request;
    }, signal, subscribeChanges, effectLifetime: currentIntent.effectLifetime });
    let created: Awaited<ReturnType<typeof deps.create>>;
    try { created = await deps.create(proposedRequest, ready => {
      traceExternalActionInnerStage('contributed.target_invoke.approval', { artifactId: ready.artifactId, approvalStatus: ready.request.status });
      // The mounted host already took the Action decision. An automatic
      // continuation only needs a waiter if it actually reaches another decision.
      if (ready.request.approvalInputCustody === 'live_only'
        && ready.request.automaticChecks?.humanApprovalRequired !== false) {
        void liveDecision.register(ready);
      }
    }); }
    catch (error) {
      await liveDecision.cancelCreation();
      currentIntent.reportUnavailable?.('approval_artifact_create_failed');
      if (error instanceof AccountRecipientKeyUnavailableError) {
        return { status: 'unavailable', code: error.code, data: { details: { reason: error.reason } } };
      }
      throw error;
    }
    const artifactId = created.artifactId.trim();
    const retainedRequest = created.request ?? proposedRequest;
    if (!artifactId) {
      await liveDecision.cancelCreation();
      currentIntent.reportUnavailable?.('approval_artifact_id_unavailable');
      return { status: 'unavailable', code: 'plugin_action_current_intent_unavailable' };
    }
    let request = retainedRequest;
    let automaticApproval = false;
    if (retainedRequest.automaticChecks?.humanApprovalRequired === false) {
      const context = currentIntent.automationContext;
      if (!update || !context) return { status: 'unavailable', code: 'plugin_action_current_intent_unavailable' };
      const automatic = createTargetActionAutomaticContinuationV1({ read: deps.read, update,
        actionAutomations: context.actionAutomationPort });
      const admitted = await automatic.admit(artifactId, retainedRequest, context);
      if ('ok' in admitted) return { status: 'unavailable', code: admitted.errorCode };
      if (admitted !== retainedRequest) {
        const failure = await automatic.write(artifactId, admitted, context);
        if (failure) return { status: 'unavailable', code: failure.errorCode };
      }
      const resumed = await automatic.resume(artifactId, admitted, context);
      if ('ok' in resumed) return { status: 'unavailable', code: resumed.errorCode };
      if (resumed.kind === 'refused') return { status: 'unavailable', code: resumed.failure.errorCode,
        ...(resumed.request.automaticChecks?.notices ? { automationNotices: resumed.request.automaticChecks.notices } : {}) };
      request = resumed.request;
      automaticApproval = resumed.kind === 'approved';
    }
    if (request.approvalInputCustody !== 'live_only' && !automaticApproval) {
      await liveDecision.cancelCreation();
      return { status: 'deferred', artifactId };
    }
    if (!automaticApproval) await currentIntent.onLiveApprovalRequested?.(artifactId);
    const result: BlockingApprovalWaitDecision = automaticApproval ? { decision: 'approve' as const, request }
      : await liveDecision.waitForDecision({ artifactId, request }).catch(async (error: unknown) => {
        // The ended call held the only operands, so no answer can run it any more. The transition
        // owner keeps a decision that won the race; a failed write leaves the call's own ending.
        await update?.({ artifactId, request: { ...request, status: 'canceled',
          updatedAtMs: Math.max((deps.now ?? Date.now)(), request.updatedAtMs) } }).catch(() => undefined);
        throw error;
      });
    const decidedRequest = StoredTargetActionApprovalRequestV1Schema.safeParse(result.request);
    if (!decidedRequest.success
      || decidedRequest.data.subjectFingerprint !== fingerprint
      || decidedRequest.data.qualifiedActionId !== request.qualifiedActionId
      || !sameStrictJsonValue(decidedRequest.data.environmentApprovalScope, request.environmentApprovalScope)
      || !sameStrictJsonValue(decidedRequest.data.artifactApprovalScope, request.artifactApprovalScope)
      || !sameStrictJsonValue(decidedRequest.data.messageActionReference, request.messageActionReference)
      || !sameStrictJsonValue(decidedRequest.data.approvalPreparation, request.approvalPreparation)
      || decidedRequest.data.accountId !== request.accountId
      || decidedRequest.data.executionOriginV1?.accountId !== request.executionOriginV1?.accountId
      || !sameStrictJsonValue(settleTargetActionApprovalReplayInputs(decidedRequest.data).input,
        settleTargetActionApprovalReplayInputs(request, decidedRequest.data.status).input)) {
      return { status: 'unavailable', code: 'plugin_action_current_intent_mismatch', mismatch: { field: 'fingerprint_source' } };
    }
    if (result.decision === 'failed') {
      throw createActionExecuteFailureError(result.failure);
    }
    if (result.decision === 'canceled') {
      return { status: 'rejected', code: 'approval_canceled' };
    }
    if (result.decision === 'reject') {
      return { status: 'rejected', code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE };
    }
    // A recorded approval decision is history once its effect has settled.
    // Rejoining that receipt must not claim or execute the same intent again.
    if (decidedRequest.data.status !== 'approved') {
      // The person said yes and a required check then said no: the call ended here, nothing is waiting any more.
      const refusal = decidedRequest.data.automaticChecks?.phase === 'refused' ? readApprovalExecutionFailure(decidedRequest.data) : null;
      if (refusal) return { status: 'unavailable', code: refusal.errorCode,
        ...(decidedRequest.data.automaticChecks?.notices ? { automationNotices: decidedRequest.data.automaticChecks.notices } : {}) };
      const terminal = buildTargetActionApprovalDecisionResult(decidedRequest.data);
      return terminal.ok ? { status: 'deferred', artifactId } : { status: 'unavailable', code: terminal.errorCode };
    }
    if (!update) return { status: 'unavailable', code: 'plugin_action_current_intent_unavailable' };
    const executionClaim = TargetActionApprovalRequestV1Schema.parse({ ...decidedRequest.data,
      status: 'executing', updatedAtMs: Math.max((deps.now ?? Date.now)(), decidedRequest.data.updatedAtMs),
    });
    const writeExecution = deps.createExecutionUpdater?.(artifactId) ?? (request => update({ artifactId, request }));
    const claimed = await writeExecution(executionClaim);
    if (!claimed.ok) return { status: 'unavailable', code: 'plugin_action_current_intent_unavailable' };
    const approvedBy = readApprovingPersonV1(decidedRequest.data);
    const approvedCollections = result.decisionAuthorization && readApprovedAskCollectionData(request.executionOriginV1, result.decisionAuthorization);
    const approvedResult = result.decisionAuthorization && readApprovedAskResult(request.executionOriginV1, result.decisionAuthorization, currentIntent.action.pluginId);
    return { status: 'approved', fingerprint, artifactId, ...(approvedBy ? { approvedBy } : {}),
      ...(result.decisionAuthorization ? { decisionAuthorization: result.decisionAuthorization } : {}),
      ...(approvedCollections ? { approvedCollections } : {}),
      ...(approvedResult === undefined ? {} : { approvedResult }),
      ...(isApprovalPersonReviewedV1(decidedRequest.data) ? {} : { personReviewed: false }),
      ...(decidedRequest.data.automaticChecks?.notices ? { automationNotices: decidedRequest.data.automaticChecks.notices } : {}),
      settleExecution: async ({ artifactId: admittedArtifactId, execution }) => {
        if (admittedArtifactId !== artifactId) throw new Error('approval_stale');
        const executedAtMs = Math.max((deps.now ?? Date.now)(), executionClaim.updatedAtMs);
        const settled = await persistTargetActionReceipt({ request: executionClaim, execution, executedAtMs,
          write: async request => (await writeExecution(TargetActionApprovalRequestV1Schema.parse(request))).ok });
        if (!settled) throw new Error('approval_execution_outcome_unknown');
      },
    };
  };
}
