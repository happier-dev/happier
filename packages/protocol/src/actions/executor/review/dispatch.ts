import { resolveWorkspaceWritesV1 } from '../../../prompts/roles/roleWorkspaceWritesV1.js';
import { answerReader } from '../../../json/storedReadSchema.js';
import { isWindowsAbsoluteWorkspacePathV1 } from '../../../workspaces/readWorkspacePathSpellingV1.js';
import { groupReviewImplementationFindingsV1 } from '../../../workflows/builtins/implementReviewFindings.js';
import { isActionFamilyId } from '../actionFamilies.js';
import { evaluateApiTokenGrantV1, isApiTokenGrantRestrictedV1 } from '../../../auth/apiTokenGrant.js';
import { readApiTokenGrantDenialMessageV1 } from '../../../auth/apiTokenGrantDenialReasonV1.js';
import { deriveActionRequestActorV1, readAccountChangeRefusalV1 } from '../../actionRequestAttributionV1.js';
import type { ReviewTaskLinkV1 } from '../../../reviews/reviewListV1.js';
import { ReviewCommentActionIdV1Schema, ReviewCommentListActionRequestV1Schema, ReviewCommentListResponseV1Schema, type ReviewCommentListActionRequestV1 } from '../../../reviews/comments/actions.js';
import { createReviewCommentListPredicate, matchesReviewCommentCheckerShareV1 } from '../../../reviews/comments/queries.js';
import type { WorkflowSessionScopeV1 } from '../../../workflows/workflowSessionScopeV1.js';
import { normalizeId } from '../inputReading.js';
import { readReviewFixWorkspaceWriteRefusalV1 } from '../../../reviews/reviewApplyV1.js';
import type { AdmittedActionInputById } from '../../actionSpecs.js';
import type { SessionTargetV1 } from '../../sessionTargetV1.js';
import { matchesAdmittedReviewVerificationSuggestion } from '../../../reviews/reviewRoundBindingV1.js';
import { publishesReviewDecisionV1, type ReviewCommentV1 } from '../../../reviews/comments/v1.js';
import { projectReviewFindingRoundStatusV1, reviewCommentFindingScopeV1 } from '../../../reviews/comments/findingIdentity.js';
import { isReviewFindingFixedV1, readReviewFindingDecisionV1, reviewTriageNeedsDecisionV1 } from '../../../reviews/reviewTriageStatus.js';
import { REVIEW_IMPROVE_STOP_REASON_V1, type ReviewImproveStopReasonV1 } from '../../../reviews/reviewApplyV1.js';
import { ReviewGetResponseV1Schema } from '../../../reviews/reviewListV1.js';
import { describeEditedReviewApplyChild, REVIEW_APPLY_FINDINGS_CHANGED_V1 } from '../../../reviews/reviewApplyV1.js';
import { readActionFailureEnvelope } from '../actionFailureEnvelope.js';
import { isDeferredApprovalResult } from '../resultProjection.js';
import { normalizeActionExecutorThrownError } from '../normalizeActionExecutorThrownError.js';
import { ReviewCommentGetResponseV1Schema } from '../../../reviews/comments/actions.js';
import { buildAcceptedReviewFindingsForVerifyV1, buildReviewFindingsForgeEvidenceV1, buildReviewFindingsFixInstructionsV1, renderReviewFindingsForVerifyV1 } from '../../../reviews/reviewFindingsApplyInputV1.js';
import { ReviewWalkthroughRequestSchema, ReviewExplainFindingsRequestSchema, ReviewExplainFindingsRefinementSchema } from '../../../reviews/reviewNarration.js';
import { resolveDetachedRunTargetMachineId, resolveSessionIdFromInput, resolveServerIdForExecutionRunScope, resolveServerIdForSession } from '../sessionScope.js';
import { readOtherPersonRecordRefusal } from '../sessionListAccess.js';
import { resolveExecutionRunLaunchOrigin, buildExecutionRunCallOptions, checkDetachedExecutionRunProtocolV2, normalizeExecutionBackendOptionValue, readReviewRunActionPayload, readFanoutStartError, fanoutStarts, readFanoutPlace, classifyExecutionRunStartFailure } from '../executionRuns.js';
import { readRecord, hasOwn } from '../../../inputs/inputRecords.js';
import type { ReviewDocumentEditionV1 } from '../../../reviews/reviewKindsV1.js';
import { deriveAdmittedDetachedReviewIdV1, deriveAdmittedReviewWorkflowRunIdV1, isSealedLimitedTokenReviewBindingV1, mergeReviewSessionConfigOptionsV1, readLimitedTokenReviewWorkflowV1, requiresReviewWorkflowCompositionV1, reviewReviewerIdForSelectionV1, reviewReviewerIdsForStartV1, reviewStepsForStartV1, reviewTranscriptReviewerIdsForStartV1, ReviewEngineReviewerSelectionV1Schema, ReviewStartInputSchema, type ReviewStartInput } from '../../../reviews/reviewStart.js';
import { SESSION_TRANSCRIPT_GET_MAX_LIMIT, SessionTranscriptGetResultSchema } from '../../specs/session/transcript.js';
import { createPermissionPolicyResult, resolveAgentExecutionRunPermission } from '../callerContext.js';
import { EXECUTION_RUN_ACTION_PERMISSION_MODES } from '../../executionRunActionPermissionMode.js';
import { tryNormalizeExecutionBackendOptionValue, readReviewNarratorOptions } from '../../../inputs/inputOptions.js';
import { resolveReviewNarratorPolicy, reviewScopeForInput } from '../../../reviews/reviewEngines.js';
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';
import { readExecutionRunStartRunCreation, withExecutionRunStartFailureDetails } from '../../../execution/runs/responseSchemas.js';
import { REVIEW_IMPORT_ACTION_ID_V1, REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1, REVIEW_SETTLE_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, isReviewNarrationActionIdV1, isReviewTryItComparisonActionIdV1, type ActionId } from '../../actionIds.js';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from '../../actionIdsReviewHumanV1.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import { isOwnWorkflowStepV1, isPresentUserHostInvocation, readInitiatingActionCallerV1 } from '../../invocationAuthority.js';
import type { CoreInvocation, DispatchFacts, PreparedCoreAdmission } from '../coreInvocation.js';
import { createLeveledSettingStartErrorV1, projectSessionDefaultsSharedTeamIdsV1 } from '../../../teams/managedDefaults.js';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '../../actionExecutionResult.js';
import { dispatchReviewBeforeAfterV1 } from './beforeAfter.js';
import type { ReviewTryItComparisonAddressV1 } from '../../../reviews/reviewTryItV1.js';
import { bindReviewTaskReturnV1, captureReviewComparisonV1, dispatchReviewRoundAction, readReviewTaskReturnV1, readReviewTaskV1, saveReviewTaskCorrectionV1, takeReviewTaskReturnV1, readAdmittedImprovePlacementV1, readImproveCorrectionRoundV1, readReviewDocumentEditionV1, readReviewSessionStatusV1, resolveReviewComparisonTargetV1, resolveReviewProjectSourceV1 } from './rounds.js';
import type { ScmComparison } from '../../../scm/comparison.js';
import { isWorkspacePathWithinRootV1, normalizeWorkspaceRootPathV1 } from '../../../workspaces/workspaceRefResolutionV1.js';
import { SCM_OPERATION_ERROR_CODES, ScmStatusSnapshotResponseSchema, hasAnyPendingScmChanges } from '../../../scm/index.js';
import type { ReviewRecordPortV1, ReviewRoundStartV1 } from '../../../reviews/reviewArtifactV1.js';
import { isEmptyReviewComparisonV1, prepareReviewRoundV1, preparedReviewTitleV1, resolveReviewComparisonSourceV1 } from '../../../reviews/prepareReviewRoundV1.js';
import { dispatchReviewPublicationPreviewV1 } from './publicationPreview.js';
import { collectReviewRoundOutcomes, dispatchReviewSettlementAction } from './settlement.js';
import { invokeHostReviewedChildV1, readHostReviewedChildOperationV1 } from '../deploymentRoleChild.js';
import type { JsonObject } from '../../../json/strictJsonValue.js';
import { reviewStartExecutionRunCompletion } from '../../specs/executionRunCompletion.js';
import { readReviewReviewerIdentitiesV1 } from './readReviewerIdentities.js';
import { readReviewEngineRunSelectionV1 } from './engineRunSelection.js';
import { readAdmittedAgentStartV1 } from '../agentStartAdmission.js';
import { takeReviewSessionSetupV1 } from './sessionSetup.js';
import { readReviewStartEngineInventoryV1, selectReviewEngineItemV1, type ReviewEngineAdmissionV1 } from './engineAdmission.js';

import { deriveWorkflowReplacementId } from '../../../workflows/workflowInvocationIdentityV1.js';
import { continueAfterSocketRpcCallerAbort } from '../../../rpc/errorIdentity.js';

export { reviewScopeForInput } from '../../../reviews/reviewEngines.js';

async function settleUnlaunchedReview(
  deps: ActionExecutorDeps,
  records: ReviewRecordPortV1,
  settlement: Parameters<ReviewRecordPortV1['settle']>[0],
): Promise<void> {
  const settle = () => records.settle(settlement);
  try {
    await (deps.exchangeReviewSettlementAfterHomeReconnect?.(settle) ?? settle());
  } catch (error) {
    const phase = 'action.review.settle_unlaunched';
    try {
      deps.recordActionOutputDiagnostic?.({ source: phase, phase, issues: [],
        failureCause: projectActionFailureCauseV1(error, phase, { allowUnknownErrorCode: false }) });
    } catch { /* Diagnostics cannot replace the launch refusal. */ }
  }
}

function improveWorkspaceRefusal(
  reason?: 'checkout_has_changes' | 'checkout_not_at_pull_request_head',
): Extract<ActionExecuteResult, { ok: false }> {
  return { ok: false, errorCode: 'workspace_unavailable', error: 'workspace_unavailable', effectAttempted: false,
    ...(reason === undefined ? {} : { details: { reason } }) };
}

export async function readOtherPersonReviewRefusal(result: unknown, ctx: ActionExecutorContext, deps: ActionExecutorDeps) {
  const review = answerReader(ReviewGetResponseV1Schema.shape.review).safeParse(readRecord(result).review);
  return readOtherPersonRecordRefusal(review.data?.sourceSessionId, ctx, deps);
}

type ReviewCommentReadPort = NonNullable<ActionExecutorDeps['reviewCommentAction']>;
type ReviewCommentListScope = Pick<ReviewCommentListActionRequestV1, 'reviewId' | 'runId' | 'commentIds' | 'includeHistory' | 'includeTaskLink'>
  & { sessionId?: SessionTargetV1 };

async function readAllReviewComments(
  read: ReviewCommentReadPort,
  scope: ReviewCommentListScope,
): Promise<Readonly<{ ok: true; comments: ReviewCommentV1[]; taskLink?: ReviewTaskLinkV1 }> | Extract<ActionExecuteResult, { ok: false }>> {
  const result = await read({ actionId: 'reviews.comments.list',
    input: ReviewCommentListActionRequestV1Schema.parse({ ...scope, allPages: true }) });
  const failure = readActionFailureEnvelope(result);
  if (failure) return failure;
  const { items, taskLink } = ReviewCommentListResponseV1Schema.parse(result);
  return { ok: true, comments: items, taskLink };
}

// Answer a turn another person asked for only from this Session's Reviews.
async function readOtherPersonReviewCommentRefusal(
  input: Record<string, unknown>,
  ctx: ActionExecutorContext,
  deps: ActionExecutorDeps,
  read: ReviewCommentReadPort,
  listsOwnScope: boolean,
  onNamedReview?: (review: ReviewTaskLinkV1) => void,
) {
  const otherPerson = readAccountChangeRefusalV1(ctx);
  if (!otherPerson) return null;
  const readReview = async (reviewId: string, named = false) => {
    if (!deps.homeDomainAction) return otherPerson;
    const result = await deps.homeDomainAction({
      actionId: 'review.get', input: { reviewId }, context: ctx, reviewCommentScope: true,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    const refusal = readActionFailureEnvelope(result) ?? await readOtherPersonReviewRefusal(result, ctx, deps);
    if (!refusal && named && onNamedReview) {
      const review = ReviewGetResponseV1Schema.shape.review.safeParse(readRecord(result).review);
      if (review.success) onNamedReview(review.data);
    }
    return refusal;
  };
  // Home restricts supplied comment targets to the named Review.
  if (typeof input.reviewId === 'string') return readReview(input.reviewId, true);

  const commentIds = [
    ...(Array.isArray(input.commentIds) ? input.commentIds : []),
    ...(Array.isArray(input.entries) ? input.entries.map(entry => readRecord(entry).happierCommentId) : []),
    ...(Array.isArray(input.reviews) ? input.reviews.flatMap(review => readRecord(review).findings)
      .map(finding => readRecord(readRecord(finding).comment).id) : []),
    input.commentId, input.parentCommentId,
  ].filter((id): id is string => typeof id === 'string');
  // Home answers a list that names nothing from the asking Session or Workflow only.
  if (listsOwnScope && commentIds.length === 0 && input.sessionId === undefined) return null;
  if (commentIds.length === 0) {
    return readOtherPersonRecordRefusal(typeof input.sessionId === 'string' ? input.sessionId : undefined, ctx, deps);
  }
  const ids = [...new Set(commentIds)];
  const listed = await readAllReviewComments(read, { commentIds: ids, includeHistory: false });
  if (!listed.ok) return listed;
  const byId = new Map(listed.comments.map(comment => [comment.id, comment]));
  const checkedReviews = new Set<string>();
  for (const commentId of ids) {
    let comment = byId.get(commentId);
    if (!comment) {
      // A list can omit an ID. The get owner supplies the exact refusal for that ID.
      const result = await read({ actionId: 'reviews.comments.get', input: { commentId, includeHistory: false } });
      const failure = readActionFailureEnvelope(result);
      if (failure) return failure;
      comment = ReviewCommentGetResponseV1Schema.parse(result).comment;
    }
    if (comment.reviewId) {
      if (checkedReviews.has(comment.reviewId)) continue;
      const refusal = await readReview(comment.reviewId);
      if (refusal) return refusal;
      checkedReviews.add(comment.reviewId);
    } else {
      const refusal = await readOtherPersonRecordRefusal(comment.sessionId, ctx, deps);
      if (refusal) return refusal;
    }
  }
  return null;
}

async function readReviewTranscriptInput(sourceSession: NonNullable<ReviewStartInput['sourceSession']>,
  execute: (actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>,
  context: ActionExecutorContext): Promise<Readonly<{ ok: true; instructions: string; partial: boolean }> | Extract<ActionExecuteResult, { ok: false }>> {
  const items: import('../../specs/session/transcript.js').SessionTranscriptGetItem[] = [];
  let cursor: string | null = null;
  let partial = false;
  for (;;) {
    const response = await execute('session.transcript.get', { sessionId: sourceSession.sessionId,
      cursor, direction: 'after', limit: SESSION_TRANSCRIPT_GET_MAX_LIMIT,
      includeTools: true, includeReasoning: false, includeEvents: false, includeRaw: false,
      maxCharsPerMessage: null }, { ...context, serverId: sourceSession.serverId });
    if (!response.ok) return response;
    const parsed = SessionTranscriptGetResultSchema.safeParse(response.result);
    if (!parsed.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    const page = parsed.data;
    if (!page.ok) return { ok: false, errorCode: page.errorCode, error: page.errorMessage };
    if ('projection' in page || page.sessionId !== sourceSession.sessionId) {
      return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    }
    items.push(...page.items);
    partial ||= page.diagnostics.payloadTruncations > 0 || page.items.some(item => item.truncated === true);
    if (!page.hasMore || page.nextCursor === null) {
      partial ||= page.hasMore || page.diagnostics.scanLimitReached;
      break;
    }
    cursor = page.nextCursor;
  }
  return { ok: true, partial, instructions: `Session transcript (${partial ? 'partial' : 'complete'} coverage):\n${JSON.stringify({ sourceSession, items })}` };
}

export async function dispatchReviewDispatch1(inv: Pick<CoreInvocation, 'actionId' | 'deps' | 'ctx' | 'parsed' | 'data'> & Readonly<{
  executeHostChild: (childId: ActionId, childInput: unknown, childContext: ActionExecutorContext) => Promise<ActionExecuteResult>;
  workflowSessionScope: WorkflowSessionScopeV1 | null;
  /** Read before a person is asked to apply a Review: `null` while a finding still waits for their choice. */
  beforeApplyQuestion?: true;
}>): Promise<ActionExecuteResult | null> {
  const { actionId, deps, ctx, parsed, data, executeHostChild, workflowSessionScope } = inv;
  if (isReviewTryItComparisonActionIdV1(actionId)) {
    return await dispatchReviewBeforeAfterV1(actionId, parsed.data as ReviewTryItComparisonAddressV1, deps, ctx, executeHostChild);
  }
  if (actionId === REVIEW_SETTLE_ROUND_ACTION_ID_V1) return await dispatchReviewSettlementAction({ deps, ctx, data: parsed.data });
  if (actionId === REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1) {
    return await dispatchReviewPublicationPreviewV1({ deps, ctx, data: parsed.data, executeHostChild });
  }
  const roundAction = await dispatchReviewRoundAction({ actionId, deps, ctx, data: parsed.data, executeHostChild });
  if (roundAction) return roundAction;

      const reviewCommentActionId = isActionFamilyId(actionId, ReviewCommentActionIdV1Schema) ? actionId : null;
      if (reviewCommentActionId !== null || actionId === 'review.apply') {
        const reviewCommentAction = deps.reviewCommentAction;
        if (!reviewCommentAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        let reviewCommentPrincipal = ctx.reviewCommentPrincipal ?? null;
        let reviewCommentInput = parsed.data;
        const workflowCaller = ctx.actionCaller?.kind === 'workflowRun' ? ctx.actionCaller : null;
        // A detached native Agent has a Run identity instead of a Session.
        // Its host supplies the parent Workflow's admitted Review scope.
        const detachedWorkflowRunId = reviewCommentActionId && ctx.surface === 'agent' && ctx.runtimeRunId && !ctx.defaultSessionId
          ? ctx.executionRunWorkflowRunId : undefined;
        const detachedVerification = detachedWorkflowRunId ? ctx.reviewVerification : undefined;
        const detachedReviewVerification = detachedVerification && 'reviewId' in detachedVerification
          ? detachedVerification : undefined;
        const workflowRunId = workflowCaller?.runId ?? detachedWorkflowRunId;
        // The Home can't read who saved a Workflow version, so its own step is told apart here. A detached Agent isn't the step.
        if (workflowRunId && (reviewCommentActionId === 'reviews.comments.reply' || reviewCommentActionId === 'reviews.comments.attachEvidence')
          && !isOwnWorkflowStepV1(ctx.actionCaller)) {
          return { ok: false, errorCode: 'review_comment_permission_denied',
            error: 'Only a Workflow saved by the person it runs for may reply or add evidence' };
        }
        // A Workflow publishes in the person's name, but approving or asking for changes needs their own yes to this step:
        // their answer to its question, or the Allow they saved for its Action.
        // The forge publisher claims before it sends anything, and the Home sees no verdict kind, so the claim is refused here.
        if (actionId === 'reviews.comments.claimPublicationDispatch') {
          const initiating = readInitiatingActionCallerV1(ctx.actionCaller)?.kind;
          if (publishesReviewDecisionV1(parsed.data) && (initiating === 'workflowRun' || initiating === 'automationRun')
            && !readHostReviewedChildOperationV1(ctx, actionId, parsed.data)) {
            return { ok: false, errorCode: 'present_user_required',
              error: 'Approving a pull request or requesting changes needs your own yes to this step. Set its Action to Ask first, then run the Workflow again.' };
          }
        }
        // A person's own MCP client without a Session is no Agent: it may address one named Review as the signed-in
        // Account, and Home decides what that person may read or change there. A Session that couldn't be admitted
        // stays named in the context, so it never becomes its person.
        const promptOnly = actionId === 'review.apply' && data.destination === 'prompt' && typeof data.reviewId === 'string';
        const signedInMcpClient = ctx.surface === 'mcp' && !reviewCommentPrincipal && !ctx.defaultSessionId
          && (reviewCommentActionId !== null || promptOnly);
        if (workflowRunId) {
          if (reviewCommentPrincipal && (
            reviewCommentPrincipal.actor.kind !== 'workflow'
            || reviewCommentPrincipal.actor.runId !== workflowRunId
          )) {
            return { ok: false, errorCode: 'review_comment_permission_denied', error: 'Review Workflow principal must match the admitted Workflow Run' };
          }
          // Only the executor's admitted scope can replace a supplied principal projection.
          const workflowScope = workflowCaller ? workflowSessionScope : ctx.executionRunWorkflowScope;
          ctx.signal?.throwIfAborted();
          const { workflowScope: _suppliedScope, ...principal } = reviewCommentPrincipal ?? {};
          const executionRunId = detachedReviewVerification ? ctx.runtimeRunId : undefined;
          reviewCommentPrincipal = { ...principal, actor: { kind: 'workflow', runId: workflowRunId,
            ...(executionRunId ? { executionRunId } : {}) },
            ...(workflowScope ? { workflowScope } : {}) };
        } else if (signedInMcpClient) {
          if (!data.reviewId) return { ok: false, errorCode: 'review_comment_permission_denied',
            error: 'Name the Review with reviewId, or start this server with --session to use the comments of that Session' };
        } else if (ctx.surface === 'agent' || ctx.surface === 'mcp') {
          const actor = reviewCommentPrincipal?.actor;
          if (actor?.kind !== 'agent' || (ctx.defaultSessionId && ctx.defaultSessionId !== actor.sessionId)) {
            return { ok: false, errorCode: 'review_comment_permission_denied', error: 'Review Agent principal must identify the calling Session' };
          }
          // Review roots can be authored without a Session attachment. Only legacy
          // comment scopes default to the actor's Session; explicit filters stay intact.
          if (reviewCommentActionId === 'reviews.comments.list' && !data.reviewId) {
            reviewCommentInput = {
              ...data,
              sessionId: data.sessionId ?? actor.sessionId,
            };
          }
        }
        if (ctx.surface === 'plugin') {
          if (ctx.actionCaller?.kind !== 'plugin') {
            return {
              ok: false,
              errorCode: 'plugin_action_caller_required',
              error: 'plugin_action_caller_required',
            };
          }
          if (reviewCommentPrincipal) {
            return {
              ok: false,
              errorCode: 'review_comment_permission_denied',
              error: 'Review plugin principal must be derived from the host-stamped plugin caller',
            };
          }
          reviewCommentPrincipal = {
            actor: { kind: 'plugin', pluginId: ctx.actionCaller.pluginId },
          };
        }
        const serverId = normalizeId(ctx.serverId) || null;
        const verification = reviewCommentActionId === 'reviews.comments.setDisposition'
          && matchesAdmittedReviewVerificationSuggestion(detachedReviewVerification, reviewCommentActionId, reviewCommentInput)
          ? detachedReviewVerification : undefined;
        const checkedFinding = typeof data.commentId === 'string' ? verification?.checkedFindings?.[data.commentId] : undefined;
        if (verification?.comparisonUnavailableReason) {
          const reason = typeof data.reason === 'string' ? `${data.reason}\n` : '';
          reviewCommentInput = { ...data, reason: `${reason}${verification.comparisonUnavailableReason}` };
        }
        const requestContext = {
          ...(checkedFinding ? { checkedFinding } : {}),
          ...(verification?.roundOrdinal === undefined ? {} : { checkedRoundOrdinal: verification.roundOrdinal }),
          ...(serverId ? { serverId } : {}),
          ...(reviewCommentPrincipal ? { reviewCommentPrincipal } : {}),
          ...(ctx.externalActionCredential ? { context: ctx } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        };
        const readComments: ReviewCommentReadPort = request => {
          ctx.signal?.throwIfAborted();
          return reviewCommentAction({ ...request, ...requestContext });
        };
        let taskLink: ReviewTaskLinkV1 | undefined;
        const refusal = await readOtherPersonReviewCommentRefusal(data, ctx, deps, readComments,
          actionId === 'reviews.comments.list' && ['agent', 'workflow'].includes(reviewCommentPrincipal?.actor.kind ?? ''),
          actionId === 'review.apply' ? review => { taskLink = review; } : undefined);
        if (refusal) return refusal;
        if (actionId === 'review.apply') {
          const apply = parsed.data as AdmittedActionInputById[typeof actionId];
          // SessionTarget preparation owns selector resolution; leaves accept only its exact address.
          if ('sessionId' in apply && typeof apply.sessionId !== 'string') return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          const forImprove = 'destination' in apply && apply.destination === 'improve';
          if (forImprove && ctx.actionCaller?.kind === 'workflowRun' && (apply.workUnchanged || apply.retryReviewers?.length)) {
            return { ok: true, result: { status: 'unchanged',
              decision: apply.workUnchanged ? REVIEW_IMPROVE_STOP_REASON_V1.unchangedWork
                : REVIEW_IMPROVE_STOP_REASON_V1.reviewerRetry, commentIds: [] } };
          }
          const comments: ReviewCommentV1[] = [];
          const scopes = 'reviewId' in apply ? [{ reviewId: apply.reviewId }]
            : [...new Set(apply.reviews.map(review => review.runId))].map(runId => ({ sessionId: apply.sessionId, runId }));
          const includeTaskLink = 'reviewId' in apply && (!('destination' in apply) || 'text' in apply) && !taskLink;
          const listComments = (scope: Omit<ReviewCommentListScope, 'includeHistory'>) => readAllReviewComments(readComments, {
            ...scope, includeHistory: true,
            ...(includeTaskLink ? { includeTaskLink: true as const } : {}),
            ...('reviewId' in apply && apply.commentIds !== undefined ? { commentIds: apply.commentIds } : {}),
          });
          const listedScopes = await Promise.all(scopes.map(listComments));
          for (const listed of listedScopes) {
            if (!listed.ok) return listed;
            comments.push(...listed.comments);
            taskLink ??= listed.taskLink;
          }
          // A materialized finding can reuse an earlier round's canonical comment.
          const listedIds = new Set(comments.map(comment => comment.id));
          const missingIds = [...new Set('reviewId' in apply ? [] : apply.reviews.flatMap(review => review.findings.flatMap(finding => finding.comment ? [finding.comment.id] : [])))]
            .filter(id => !listedIds.has(id));
          if (missingIds.length > 0) {
            const listed = await listComments({ commentIds: missingIds });
            if (!listed.ok) return listed;
            comments.push(...listed.comments);
            for (const comment of listed.comments) listedIds.add(comment.id);
          }
          // Lists omit missing or inaccessible IDs. Preserve the get owner's typed refusal.
          const readComment = deps.reviewCommentAction;
          const missingResults = await Promise.allSettled(missingIds.filter(id => !listedIds.has(id)).map(async id => {
            ctx.signal?.throwIfAborted();
            return readComment({ actionId: 'reviews.comments.get', input: { commentId: id, includeHistory: true }, ...requestContext });
          }));
          for (const settled of missingResults) {
            if (settled.status === 'rejected') throw settled.reason;
            const result = settled.value;
            const failure = readActionFailureEnvelope(result);
            if (failure) return failure;
            comments.push(ReviewCommentGetResponseV1Schema.parse(result).comment);
          }
          if (!('reviewId' in apply) && comments.some(comment => comment.sessionId !== apply.sessionId)) {
            return { ok: false, errorCode: 'review_comment_permission_denied', error: 'Review apply findings must belong to the requested Session' };
          }
          const reviews = 'reviewId' in apply ? comments.filter(comment => reviewCommentFindingScopeV1(comment) !== null).map(comment => ({ runId: comment.runId ?? comment.id,
            findings: [{ ...comment.finding, id: comment.findingId ?? comment.id, title: comment.finding?.title ?? 'Review finding',
              summary: typeof comment.body === 'string' ? comment.body : '',
              engineId: comment.engineId, anchor: comment.anchor,
              comment: { id: comment.id, serverRevision: comment.serverRevision, state: comment.state,
                reviewId: apply.reviewId, ...(comment.projectId ? { projectId: comment.projectId } : {}),
                ...(comment.workspace ? { workspace: comment.workspace } : {}),
                ...(comment.sessionId ? { sessionId: comment.sessionId } : {}),
                ...(comment.runId ? { runId: comment.runId } : {}) },
            }] })) : apply.reviews;
          // The Document's Fix press is itself its selection. Standalone Reviews still use saved triage.
          const explicitSelection = 'text' in apply && apply.roundOrdinal !== undefined && apply.commentIds.length > 0
            ? await readReviewTaskReturnV1(apply, ctx, deps, executeHostChild, taskLink ?? null) : undefined;
          if (explicitSelection?.kind === 'blocked') return explicitSelection.outcome;
          let findings = buildAcceptedReviewFindingsForVerifyV1(reviews, comments, 'reviewId' in apply ? apply.commentIds : undefined,
            explicitSelection?.task.document ? true : undefined);
          if ('text' in apply && apply.commentIds.length === 0) return { ok: true, result: { status: 'unchanged', commentIds: [] } };
          if ('text' in apply) {
            // Edited text can name every finding in the original draft. A partial selection cannot safely deliver it.
            const eligibleIds = new Set(findings.flatMap(finding => finding.comment ? [finding.comment.id] : []));
            const commentIds = [...new Set(apply.commentIds)].filter(id => !eligibleIds.has(id));
            if (commentIds.length > 0) return { ok: false, errorCode: REVIEW_APPLY_FINDINGS_CHANGED_V1,
              error: REVIEW_APPLY_FINDINGS_CHANGED_V1, details: { commentIds }, effectAttempted: false };
          }
          // A continuation follows a Run that still had confirmed findings; without its own correction it can't say nothing was confirmed.
          let improveStopReason: ReviewImproveStopReasonV1 = ctx.actionCaller?.kind === 'workflowRun' && ctx.actionCaller.reviewImproveSource
            ? REVIEW_IMPROVE_STOP_REASON_V1.noConfirmedFindings : REVIEW_IMPROVE_STOP_REASON_V1.nothingConfirmed;
          if (forImprove) {
            const caller = ctx.actionCaller;
            if (caller?.kind !== 'workflowRun' || !apply.roundOrdinal) {
              return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
            }
            const review = await deps.reviewRecords?.(ctx)?.read(apply.reviewId, ctx.signal);
            const round = readImproveCorrectionRoundV1(review, { reviewId: apply.reviewId, roundOrdinal: apply.roundOrdinal }, caller);
            if (!review || !round) return { ok: false, errorCode: 'review_not_found', error: 'review_not_found' };
            const roundContext = { ...round, reviewId: apply.reviewId, roundOrdinal: round.ordinal };
            const addressed = new Set(comments.filter(comment =>
              projectReviewFindingRoundStatusV1(comment, roundContext, review.rounds) === 'looks_addressed').map(comment => comment.id));
            findings = findings.filter(finding => !finding.comment || !addressed.has(finding.comment.id));
            if (findings.length === 0 && apply.correctionCommentIds?.length) {
              const admitted = new Set(apply.correctionCommentIds);
              const fixed = comments.some(comment => admitted.has(comment.id) && !comment.flags.redacted && !comment.tombstone
                && readReviewFindingDecisionV1(comment.reviewTriageStatus, comment.state) === 'accept'
                && (isReviewFindingFixedV1(comment.state) || addressed.has(comment.id)));
              improveStopReason = fixed ? REVIEW_IMPROVE_STOP_REASON_V1.confirmedFindingsFixed
                : REVIEW_IMPROVE_STOP_REASON_V1.noConfirmedFindings;
            }
          }
          let linkFailure: ReturnType<typeof projectActionFailureCauseV1> | undefined;
          if ('linkImplementation' in apply && apply.linkImplementation === true) {
            if (ctx.actionCaller?.kind !== 'workflowRun') {
              return { ok: false, errorCode: 'review_record_unavailable', error: 'review_record_unavailable' };
            }
            try {
              const records = deps.reviewRecords?.(ctx);
              if (!records) throw createActionExecuteFailureError({
                ok: false, errorCode: 'review_record_unavailable', error: 'review_record_unavailable',
              });
              await records.linkImplementationRun(apply.reviewId, ctx.actionCaller.runId, ctx.signal);
            } catch (error) {
              ctx.signal?.throwIfAborted();
              const { errorCode, failureCause } = normalizeActionExecutorThrownError(error, 'action.review.link_implementation_run');
              linkFailure = { ...failureCause, errorCode };
            }
          }
          if (findings.length === 0 && !forImprove && inv.beforeApplyQuestion && comments.some(comment => reviewCommentFindingScopeV1(comment) !== null
            && reviewTriageNeedsDecisionV1(comment.reviewTriageStatus, comment.state, Boolean(comment.tombstone)))) return null;
          if (findings.length === 0) return { ok: true, result: { status: 'unchanged', commentIds: [],
            ...(forImprove ? { decision: improveStopReason } : {}),
            ...(linkFailure ? { linkFailure } : {}) } };
          if ('reviewId' in apply && findings.some(finding => typeof comments.find(comment => comment.id === finding.comment?.id)?.body !== 'string')) {
            return { ok: false, errorCode: 'review_comment_encryption_material_unavailable', error: 'review_comment_encryption_material_unavailable' };
          }
          ctx.signal?.throwIfAborted();
          // A Workflow start admits the fixer before dispatching its first step.
          if ('sessionId' in apply && ctx.actionCaller?.kind !== 'workflowRun' && deps.readReviewFixSessionWorkspaceWrites) {
            const sessionId = normalizeId(apply.sessionId);
            if (!sessionId) return { ok: false, errorCode: 'session_context_unavailable', error: 'session_context_unavailable', effectAttempted: false };
            const serverId = ctx.sessionTargetsV1?.targets[0]?.serverId ?? ctx.expectedSessionAddress?.serverId
              ?? resolveServerIdForSession(deps, ctx, sessionId);
            const policy = await deps.readReviewFixSessionWorkspaceWrites({ sessionId, serverId }, ctx);
            ctx.signal?.throwIfAborted();
            if (!policy.ok) return policy;
            const refusal = readReviewFixWorkspaceWriteRefusalV1(policy.result);
            if (refusal) return { ok: false, errorCode: refusal.code, error: refusal.message, effectAttempted: false };
          }
          const prepareCorrection = async (sessionId: SessionTargetV1, text: string) => {
            if (!('reviewId' in apply)) return null;
            const linked = explicitSelection === undefined
              ? await readReviewTaskReturnV1(apply, ctx, deps, executeHostChild, taskLink ?? null) : explicitSelection;
            if (linked?.kind !== 'linked') return linked;
            if (typeof sessionId !== 'string') return { kind: 'blocked' as const,
              outcome: { ok: false as const, errorCode: 'invalid_parameters', error: 'invalid_parameters' } };
            const outcome = await takeReviewTaskReturnV1(linked.task, sessionId, ctx, executeHostChild)
              ?? await saveReviewTaskCorrectionV1(linked.task, text, ctx, executeHostChild);
            return outcome ? { kind: 'blocked' as const, outcome } : linked;
          };
          if ('text' in apply) {
            if (taskLink?.owningTaskRefusal) return { ok: false, errorCode: taskLink.owningTaskRefusal,
              error: taskLink.owningTaskRefusal, effectAttempted: false };
            if ('destination' in apply && apply.destination === 'newSession' && taskLink?.owningTask && apply.roundOrdinal === undefined) {
              return { ok: false, errorCode: 'task_claim_lost', error: 'task_claim_lost', effectAttempted: false };
            }
            const child = describeEditedReviewApplyChild(apply);
            if (!child || !ctx.hostReviewedChild) {
              return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable', effectAttempted: false };
            }
            if ('sessionId' in apply) {
              const correction = await prepareCorrection(apply.sessionId, apply.text);
              if (correction?.kind === 'blocked') return correction.outcome;
            }
            const result = await ctx.hostReviewedChild.invoke(child);
            return child.action !== SESSION_SPAWN_NEW_ACTION_ID_V1 || !result.ok || isDeferredApprovalResult(result)
              ? result : { ok: true, result: { status: 'spawned', spawn: result.result } };
          }
          const checkFix = 'checkFix' in apply && apply.checkFix === true;
          if (forImprove) {
            const placement = readAdmittedImprovePlacementV1(ctx);
            const machineId = placement?.target.machineId;
            const path = normalizeWorkspaceRootPathV1(placement?.input.cwd);
            if (!path || !machineId || findings.some(({ comment }) => comment?.workspace?.machineId !== machineId
              || normalizeWorkspaceRootPathV1(comment.workspace.path) !== path)) {
              return { ok: false, errorCode: 'workspace_unavailable', error: 'workspace_unavailable' };
            }
            const pathStyle = isWindowsAbsoluteWorkspacePathV1(path) ? 'win32' : 'posix';
            const groups = groupReviewImplementationFindingsV1(findings.flatMap(finding => {
              if (!finding.comment) return [];
              const path = finding.filePath ?? (finding.anchor && 'filePath' in finding.anchor ? finding.anchor.filePath : undefined);
              return [{ commentIds: [finding.comment.id], ...(path ? { path } : {}) }];
            }), pathStyle);
            const correctionCommentIds = [...new Set([...(apply.correctionCommentIds ?? []), ...groups.flat()])];
            return { ok: true, result: { status: 'grouped', decision: 'continue', correctionCommentIds, groups: groups.map(ids => {
              const comments = new Set(ids);
              const selected = findings.filter(finding => finding.comment && comments.has(finding.comment.id));
              return { prompt: `${buildReviewFindingsFixInstructionsV1(checkFix)}\n\n${renderReviewFindingsForVerifyV1(selected)}` };
            }) } };
          }
          const prompt = `${buildReviewFindingsFixInstructionsV1(checkFix)}\n\n${renderReviewFindingsForVerifyV1(findings)}`;
          if ('destination' in apply) {
            const [workspace, ...others] = findings.map(finding => finding.comment?.workspace);
            const commentIds = findings.flatMap(finding => finding.comment ? [finding.comment.id] : []);
            return { ok: true, result: { status: 'prepared', prompt, commentIds,
              ...(linkFailure ? { linkFailure } : {}),
              ...(checkFix ? { verification: { reviewId: apply.reviewId, verify: true, commentIds } } : {}),
              ...(apply.destination === 'draft' ? { evidence: buildReviewFindingsForgeEvidenceV1(findings),
                ...(workspace && others.every(other => other?.machineId === workspace.machineId && other.path === workspace.path)
                  ? { workspace } : {}) } : {}),
            } };
          }
          // Plugin delivery retains the existing host invocation identity; the message owner
          // still owns admission, local-id derivation and idempotency. Never mint a second id.
          const correction = await prepareCorrection(apply.sessionId, prompt);
          if (correction?.kind === 'blocked') return correction.outcome;
          const idempotencyKey = correction || ctx.actionCaller?.kind === 'plugin' ? normalizeId(ctx.actionRequestId) : null;
          return await executeHostChild('session.message.send', { sessionId: apply.sessionId,
            ...(idempotencyKey ? { idempotencyKey } : {}),
            message: prompt }, { ...ctx,
            retainReviewSessionMessageForRetry: true,
            // The person reads what was handed over; the instructions and raw finding data are the Agent's.
            sessionMessageDisplayText: [ctx.sessionMessageDisplayText ?? `Fix review findings (${findings.length})`, '',
              ...findings.map(finding => `- ${finding.title}${finding.filePath
                ? ` (${finding.filePath}${finding.startLine === undefined ? '' : `:${finding.startLine}`})` : ''}`)].join('\n') });
        }
        if (reviewCommentActionId === null) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        if (reviewCommentActionId === 'reviews.comments.list') {
          const asked = ReviewCommentListActionRequestV1Schema.parse(reviewCommentInput);
          // Which engine held a reviewer's place stands in the sealed rounds: the Home finds the comments, this reader the engine.
          const rounds = asked.reviewId && asked.engineId ? (await deps.reviewRecords?.(ctx).read(asked.reviewId))?.rounds : undefined;
          const { checkerShare, ...requested } = asked;
          if (rounds || checkerShare) {
            const { engineId: _engineId, projectId: _projectId, workspace: _workspace, ...scoped } = requested;
            const result = await readComments({ actionId: 'reviews.comments.list', input: rounds ? scoped : requested });
            const failure = readActionFailureEnvelope(result);
            if (failure) return failure;
            const page = ReviewCommentListResponseV1Schema.parse(result);
            const matchesRound = rounds && createReviewCommentListPredicate(asked, rounds);
            return { ok: true, result: { ...page, items: page.items.filter(comment =>
              (!matchesRound || matchesRound(comment))
              && (!checkerShare || matchesReviewCommentCheckerShareV1(comment, checkerShare))) } };
          }
          reviewCommentInput = requested;
        }
        const result = await readComments({ actionId: reviewCommentActionId, input: reviewCommentInput });
        const failure = readActionFailureEnvelope(result);
        return failure ?? { ok: true, result };
      }
  return null;
}

export async function dispatchReviewDispatch2(inv: Pick<CoreInvocation, 'actionId' | 'parsed' | 'ctx' | 'data' | 'deps'> & Readonly<{
  reviewEngineAdmission?: ReviewEngineAdmissionV1;
  workflowSessionScope: WorkflowSessionScopeV1 | null;
  executeHostChild: (childId: ActionId, childInput: unknown, childContext: ActionExecutorContext) => Promise<ActionExecuteResult>;
  startExecutionRunWithSelection: (sessionId: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[0], input: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[1], opts: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2], context: ActionExecutorContext) => ReturnType<NonNullable<ActionExecutorDeps['executionRunStart']>>;
}>): Promise<ActionExecuteResult | null> {
  const { actionId, parsed, ctx, executeHostChild, data, deps, startExecutionRunWithSelection, workflowSessionScope } = inv;

      if (isReviewNarrationActionIdV1(actionId)) {
        const input = parsed.data as AdmittedActionInputById[typeof actionId];
        const detached = input.target?.kind === 'detached';
        const sessionId = detached ? null : resolveSessionIdFromInput(input, ctx);
        if (!detached && !sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
        const narrationContext = detached ? { ...ctx, executionRunTargetMachineId: resolveDetachedRunTargetMachineId(ctx) } : ctx;
        const { sessionId: _sessionId, target: _target, runId, reviewRunIds, ...request } = input;
        const nestedInput = actionId === 'review.walkthrough'
          ? ReviewWalkthroughRequestSchema.parse({ ...request, reviewRunIds: reviewRunIds ?? [runId] })
          : ReviewExplainFindingsRequestSchema.parse({ ...request, reviewRunIds: reviewRunIds ?? [runId] });
        // Reuse the existing Run Action admission/authority transport in every surface.
        const response = await executeHostChild('execution.run.action', { sessionId, runId, actionId, input: nestedInput }, narrationContext);
        if (!response.ok) return response;
        const payload = readReviewRunActionPayload(response.result);
        const host = readRecord(payload);
        if (host.ok === false) return { ok: false,
          ...(host.effectAttempted === false ? { effectAttempted: false } : {}),
          errorCode: typeof host.errorCode === 'string' ? host.errorCode : 'review_action_failed',
          error: typeof host.error === 'string' ? host.error : 'review_action_failed' };
        if (actionId === 'review.walkthrough') return { ok: true, result: payload };
        const refinement = ReviewExplainFindingsRefinementSchema.safeParse(payload);
        if (!refinement.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
        // Targeting was verified by the host; revision admission remains with U3.
        return executeHostChild(refinement.data.refinement.actionId, refinement.data.refinement.input,
          { ...narrationContext, defaultSessionId: sessionId ?? undefined });
      }

      if (actionId === REVIEW_START_ACTION_ID_V1 || actionId === REVIEW_IMPORT_ACTION_ID_V1) {
        const importInput = actionId === REVIEW_IMPORT_ACTION_ID_V1
          ? parsed.data as AdmittedActionInputById[typeof REVIEW_IMPORT_ACTION_ID_V1] : null;
        const detached = importInput !== null || readRecord(data.target).kind === 'detached'
          || ctx.actionCaller?.kind === 'workflowRun';
        const signedStart = ctx.externalActionExecutionAuthorization?.binding;
        const signedReviewId = signedStart?.actionId === REVIEW_START_ACTION_ID_V1
          ? deriveAdmittedDetachedReviewIdV1(signedStart) : undefined;
        const sessionId = detached ? null : resolveSessionIdFromInput(parsed.data, ctx);
        if (!detached && !sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
        const machineTarget = detached && ctx.externalActionTarget?.kind === 'machine' ? ctx.externalActionTarget : undefined;
        const importTarget = inv.reviewEngineAdmission?.importTarget;
        const serverId = importTarget?.serverId ?? resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
        const baseOptions = buildExecutionRunCallOptions(
          ctx.authority,
          serverId, ctx.signal, detached ? ctx.defaultSessionId : undefined,
          detached ? importTarget?.machineId ?? resolveDetachedRunTargetMachineId(ctx) : undefined,
          detached ? ctx.executionRunPermissionRequestStore : undefined,
          detached ? ctx.executionRunWorkflowObservationSink : undefined,
          ctx,
        );
        const workflowScope = ctx.actionCaller?.kind === 'workflowRun' ? workflowSessionScope : null;
        ctx.signal?.throwIfAborted();
        const opts = workflowScope ? { ...baseOptions, workflowScope } : baseOptions;

        let reviewInput = importInput ? ReviewStartInputSchema.parse({
          target: { kind: 'detached' }, instructions: 'Import saved review',
          reviewers: [{ kind: 'engine', engineId: importInput.engineId }], cwd: importInput.cwd, permissionMode: 'read_only',
        }) : data as ReviewStartInput;
        const isEnrolledReviewStep = ctx.actionCaller?.kind === 'workflowRun'
          && signedStart?.enrolledWorkflowRunStep?.runId === ctx.actionCaller.runId;
        const limitedTokenStart = signedStart && 'credentialId' in signedStart && signedStart.grant.oauth === undefined
          && isApiTokenGrantRestrictedV1(signedStart.grant);
        if (limitedTokenStart && signedReviewId && reviewInput.reviewRound && !isEnrolledReviewStep
          && (reviewInput.reviewRound.reviewId !== signedReviewId || reviewInput.reviewRound.roundOrdinal !== 1)) {
          return { ok: false, errorCode: 'review_not_found', error: 'review_not_found' };
        }
        let reviewEngineInventory: unknown = inv.reviewEngineAdmission?.inventory;
        if (importInput && !inv.reviewEngineAdmission) {
          return { ok: false, errorCode: 'review_import_unsupported', error: 'review_import_unsupported' };
        }
        const requestedBy = deriveActionRequestActorV1(ctx, actionId);
        // Workflow reviewers execute detached, but the admitted Session still owns the reviewed changes.
        const sourceSessionId = normalizeId(reviewInput.sessionId) || sessionId || undefined;
        // Plugin-mediated starts retain the creating Workflow in host context;
        // their immediate Action caller remains the plugin for authorization.
        const creatingWorkflowRunId = ctx.actionCaller?.kind === 'workflowRun'
          ? ctx.actionCaller.runId : ctx.executionRunWorkflowRunId;
        const workflowComposition = requiresReviewWorkflowCompositionV1(reviewInput);
        const improve = workflowComposition && reviewInput.then === 'improve';
        if (improve && (!sourceSessionId || reviewInput.scope === 'repository')) {
          return improveWorkspaceRefusal();
        }
        const reviewers = reviewStepsForStartV1(reviewInput).flatMap(step => step.reviewers);
        const people = reviewers.flatMap(reviewer => reviewer.kind === 'person'
          ? [{ principal: reviewer.principal, required: reviewer.required }] : []);
        if (limitedTokenStart && !reviewInput.reviewRound) {
          const requiredAction = (reviewInput.then === 'fix' || reviewInput.then === 'improve') && reviewReviewerIdsForStartV1(reviewInput).length > 0
            ? 'review.apply' : undefined;
          for (const effect of [people.length > 0 ? REVIEW_HUMAN_ACTION_IDS_V1.setReviewers : undefined, requiredAction]) {
            if (!effect) continue;
            const admission = evaluateApiTokenGrantV1({ grant: signedStart.grant, actionId: effect,
              surface: ctx.surface ?? undefined, target: signedStart.target, targetMachineId: signedStart.machineId });
            if (!admission.ok) return { ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
              error: readApiTokenGrantDenialMessageV1(admission.reason, effect) ?? 'credential_scope_denied',
              details: { reason: admission.reason, actionId: effect } };
          }
        }
        // The fixing step writes to the named Session or the one this start came from. Refuse before a Review exists.
        if (workflowComposition && reviewInput.then === 'fix' && !sourceSessionId && !normalizeId(ctx.defaultSessionId)
          && reviewReviewerIdsForStartV1(reviewInput).length > 0) {
          return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected', effectAttempted: false };
        }
        const documentSubject = reviewInput.subject;
        const owningTask = !reviewInput.reviewRound ? reviewInput.owningTask : undefined;
        // Pin the return before opening its edition or capturing its comparison.
        const returnedTask = owningTask ? (await readReviewTaskV1(owningTask, ctx, executeHostChild)).todo : undefined;
        const isDocumentWorkflowReviewer = ctx.actionCaller?.kind === 'workflowRun'
          && reviewInput.reviewRoundSettlement === 'workflow' && Boolean(reviewInput.reviewReviewerId);
        if (documentSubject && reviewInput.reviewRound && !isDocumentWorkflowReviewer) {
          return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:review.start' };
        }
        const workflowDocument = isDocumentWorkflowReviewer ? ctx.workflowReviewDocument : undefined;
        let reviewedDocument: ReviewDocumentEditionV1 | undefined = workflowDocument && documentSubject
          && workflowDocument.subject.artifactId === documentSubject.artifactId
          && workflowDocument.subject.bodyVersion === documentSubject.bodyVersion ? workflowDocument.edition : undefined;
        if (documentSubject && !reviewInput.reviewRound) {
          const authorization = ctx.externalActionExecutionAuthorization;
          if (authorization?.binding.restrictedReviewStartCodec) {
            reviewedDocument = deps.readRestrictedReviewDocumentEdition?.(authorization);
            if (!reviewedDocument) {
              return { ok: false, errorCode: 'artifact_revision_unavailable', error: 'artifact_revision_unavailable' };
            }
          } else {
            const document = await readReviewDocumentEditionV1(documentSubject, ctx, executeHostChild);
            if (!document.ok) return document;
            reviewedDocument = document.edition;
          }
        }
        const needsWorkflowProject = workflowComposition && reviewReviewerIdsForStartV1(reviewInput).length > 0;
        let initialComparison: ScmComparison | undefined;
        let comparisonCwd = reviewInput.cwd ?? (sessionId && sessionId !== ctx.defaultSessionId ? undefined : ctx.agentStartContext?.baseline.directory);
        comparisonCwd ??= ctx.externalActionTarget?.kind === 'machine' ? ctx.externalActionTarget.project?.directory : undefined;
        const statusReadParent = limitedTokenStart && signedStart.actionId === REVIEW_START_ACTION_ID_V1
          && signedStart.target.kind === 'session' && signedStart.target.sessionId === sourceSessionId
          ? { actionId: REVIEW_START_ACTION_ID_V1, input: parsed.data as JsonObject } : undefined;
        let sourceRounds: import('../../../sessions/creation/sessionStartProvenanceV1.js').SessionStartSettingsV1[string] | undefined;
        const sourceStatusContext: ActionExecutorContext = improve ? { ...ctx,
          captureReviewSessionStartSettings: setting => { sourceRounds = setting; },
        } : ctx;
        const sourceStatusRead = !documentSubject && !reviewInput.reviewRound && sourceSessionId && deps.sessionStatusGet
          ? readReviewSessionStatusV1(sourceStatusContext, sourceSessionId, executeHostChild, true, statusReadParent) : undefined;
        // A Workflow's Review of a named Session happens where that Session works. The Run keeps its own folder when it
        // lies in the Session's, for example a worktree.
        let placeSessionId = sessionId;
        if (detached && workflowComposition && sourceSessionId && sourceStatusRead && reviewInput.cwd === undefined) {
          const { path, machineId } = (await sourceStatusRead).session;
          if (path && !(comparisonCwd && isWorkspacePathWithinRootV1(comparisonCwd, path)
            && (!machineId || machineId === resolveDetachedRunTargetMachineId(ctx)))) {
            placeSessionId = sourceSessionId;
            comparisonCwd = path;
          }
        }
        if (improve && !comparisonCwd && sourceStatusRead) {
          comparisonCwd = (await sourceStatusRead).session.path ?? undefined;
        }
        let comparisonSnapshotRead: {
          detail: 'facts' | 'summary';
          response: ReturnType<typeof executeHostChild>;
        } | undefined;
        const readComparisonSnapshot = async (requireRepository = true, detail: 'facts' | 'summary' = 'facts') => {
          if (!comparisonSnapshotRead || (detail === 'summary' && comparisonSnapshotRead.detail === 'facts')) {
            comparisonSnapshotRead = {
              detail,
              response: executeHostChild('scm.status.snapshot', {
                ...(placeSessionId ? { sessionId: placeSessionId } : {}),
                ...(comparisonCwd ? { cwd: comparisonCwd } : {}),
                detail,
              }, ctx),
            };
          }
          const response = await comparisonSnapshotRead.response;
          if (!response.ok) throw createActionExecuteFailureError(response);
          const status = ScmStatusSnapshotResponseSchema.safeParse(response.result);
          if (!status.success) throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' });
          if (!status.data.success) throw createActionExecuteFailureError({ ok: false,
            errorCode: status.data.errorCode ?? 'workspace_unavailable', error: status.data.error ?? 'workspace_unavailable' });
          if (requireRepository && status.data.snapshot?.repo.isRepo === false) {
            const errorCode = SCM_OPERATION_ERROR_CODES.NOT_REPOSITORY;
            throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode });
          }
          comparisonCwd ??= status.data.snapshot?.repo.rootPath ?? undefined;
          return status.data.snapshot;
        };
        const [resolvedSource, sourceSessionStatus] = await Promise.all([
          importInput || documentSubject || reviewInput.reviewRound ? undefined : resolveReviewComparisonSourceV1(reviewInput, readComparisonSnapshot),
          sourceStatusRead,
        ]);
        let selectedSource = resolvedSource;
        const cause = ctx.workflowAutomationCause;
        const automaticTurn = ctx.actionCaller?.kind === 'workflowRun' && !reviewInput.comparisonId
          && resolvedSource?.kind === 'turnCheckpoint' && resolvedSource.evidenceMode === 'reconciled'
          && cause?.kind === 'trigger' && cause.triggerKind === 'sessionLifecycle'
          && (cause.evidence.event === 'parentTurnCompleted' || cause.evidence.event === 'turnCommitted')
          && cause.evidence.sourceSessionId === resolvedSource.sessionId
          && cause.evidence.sourceTurnId === resolvedSource.turnId
          ? cause.evidence.event : undefined;
        if (automaticTurn === 'turnCommitted' && resolvedSource?.kind === 'turnCheckpoint') {
          selectedSource = { ...resolvedSource, evidenceMode: 'committed' };
        }
        const needsComparison = !reviewInput.reviewRound && Boolean(selectedSource || reviewInput.comparisonId);
        const comparisonTarget = needsComparison || needsWorkflowProject
          ? await resolveReviewComparisonTargetV1(deps, ctx, placeSessionId, actionId, executeHostChild,
            placeSessionId === sourceSessionId ? sourceSessionStatus : undefined) : undefined;
        if (!documentSubject && (needsComparison || needsWorkflowProject) && !comparisonCwd) await readComparisonSnapshot(needsComparison);
        if (needsComparison && (!comparisonCwd || !comparisonTarget)) {
          return { ok: false, errorCode: 'workspace_unavailable', error: 'workspace_unavailable' };
        }
        const transcriptReviewers = reviewers.filter(reviewer => reviewer.kind !== 'person' && reviewer.includeSessionTranscript === true);
        const readReviewEngineInventory = async (dispatchOptions = opts) => {
          return readReviewStartEngineInventoryV1(deps, reviewInput, ctx, dispatchOptions?.targetMachineId);
        };
        const readAdmittedTranscript = async (): Promise<
          { refused: ActionExecuteResult } | { transcript: Awaited<ReturnType<typeof readReviewTranscriptInput>> | null }
        > => {
          if (transcriptReviewers.some(reviewer => reviewer.kind === 'engine')) {
            if (!deps.reviewEnginesList) return { refused: { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` } };
            if (reviewEngineInventory === undefined || reviewEngineInventory === null) {
              const inventory = await readReviewEngineInventory();
              if (!inventory.ok) return { refused: inventory.result };
              reviewEngineInventory = inventory.inventory;
            }
            const defaultOptions = readReviewNarratorOptions(reviewEngineInventory);
            const profileOptions = readReviewNarratorOptions({ items: readRecord(reviewEngineInventory).selectionItems });
            if (reviewers.some((selection, index) => {
              if (selection.kind !== 'engine' || selection.includeSessionTranscript !== true) return false;
              const engineInput = { ...reviewInput, ...selection,
                ...(!workflowComposition ? ctx.reviewReviewerLaunchInputs?.[index] : undefined) };
              return selectReviewEngineItemV1(selection.engineId, engineInput.profileId,
                defaultOptions, profileOptions, engineInput.profileSourceCustody)?.capabilities.sessionTranscript !== true;
            })) return { refused: { ok: false, errorCode: 'invalid_input', error: 'The selected review profile does not accept ordinary instructions.' } };
          }
          return { transcript: transcriptReviewers.length > 0 && reviewInput.sourceSession
            ? await readReviewTranscriptInput(reviewInput.sourceSession, executeHostChild, ctx) : null };
        };
        // SCM capture and display/transcript/Project reads consume the same admitted
        // workspace but none depends on the captured comparison.
        const [capturedComparison, transcriptAdmission, project, reviewerIdentities] = await Promise.all([
          needsComparison && comparisonCwd && (improve || !reviewInput.comparisonId || !selectedSource
            || selectedSource.kind === 'pullRequest' || selectedSource.kind === 'revisionRange'
            || reviewInput.selectedPaths !== undefined || reviewInput.selectedFiles !== undefined)
            ? captureReviewComparisonV1({ ctx, executeHostChild }, { cwd: comparisonCwd,
              ...(selectedSource ? { source: selectedSource } : {}),
              ...(reviewInput.comparisonId ? { comparisonId: reviewInput.comparisonId } : {}),
              ...(sourceSessionId ? { sessionId: sourceSessionId } : {}) }, ctx, reviewInput) : undefined,
          readAdmittedTranscript(),
          documentSubject || reviewInput.reviewRound ? undefined
            : resolveReviewProjectSourceV1(deps, ctx, sourceSessionId, serverId ?? undefined, comparisonCwd, executeHostChild, sourceSessionStatus),
          workflowComposition ? readReviewReviewerIdentitiesV1(reviewInput, ctx, executeHostChild) : undefined,
        ]);
        initialComparison = capturedComparison;
        if (automaticTurn === 'parentTurnCompleted' && comparisonCwd && capturedComparison
          && !capturedComparison.inventory.files.length && capturedComparison.inventory.state !== 'complete') {
          const fallbackSource = await resolveReviewComparisonSourceV1({ changeType: 'uncommitted', base: reviewInput.base });
          initialComparison = await captureReviewComparisonV1({ ctx, executeHostChild }, {
            cwd: comparisonCwd,
            source: fallbackSource,
            ...(sourceSessionId ? { sessionId: sourceSessionId } : {}),
          }, ctx, reviewInput);
        }
        if (improve) {
          const captured = initialComparison;
          const session = sourceSessionStatus?.session;
          const sessionDirectory = normalizeWorkspaceRootPathV1(session?.path);
          if (!captured?.endpoints.before || !captured.endpoints.after || captured.inventory.state === 'unavailable'
            || !(captured.source.kind === 'session' || captured.source.kind === 'pullRequest'
              || (captured.source.kind === 'workingTree' && captured.source.area !== 'included'))
            || !comparisonTarget || session?.machineId !== comparisonTarget.machineId
            || !comparisonCwd || !sessionDirectory || sessionDirectory !== normalizeWorkspaceRootPathV1(comparisonCwd)) {
            return improveWorkspaceRefusal();
          }
          const pullRequest = captured.source.kind === 'pullRequest';
          if (reviewInput.comparisonId || pullRequest) {
            // Linked worktrees share stored comparisons, so check the Session's actual checkout.
            const snapshot = await readComparisonSnapshot(false, pullRequest ? 'summary' : 'facts');
            const checkout = normalizeWorkspaceRootPathV1(snapshot?.repo.rootPath);
            if (!checkout || checkout !== normalizeWorkspaceRootPathV1(captured.repository.rootPath)) {
              return improveWorkspaceRefusal();
            }
            if (pullRequest) {
              if (!snapshot || snapshot.detail === 'facts' || !snapshot.branch.headOid) return improveWorkspaceRefusal();
              if (snapshot.branch.headOid !== captured.endpoints.after) {
                return improveWorkspaceRefusal('checkout_not_at_pull_request_head');
              }
              if (hasAnyPendingScmChanges(snapshot)) return improveWorkspaceRefusal('checkout_has_changes');
            }
          }
        }
        if (initialComparison && (isEmptyReviewComparisonV1(initialComparison)
          || (automaticTurn && !initialComparison.inventory.files.length))) {
          return { ok: false, errorCode: 'no_changes_in_scope', error: 'There are no changes to review.', effectAttempted: false,
            details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') };
        }
        if (initialComparison) {
          selectedSource = initialComparison.source;
          reviewInput = { ...reviewInput, source: initialComparison.source, comparisonId: initialComparison.id };
        }
        if (improve) {
          const source = sourceSessionStatus?.projectContextSource;
          const sourceServerId = sourceSessionStatus?.acceptedProject?.serverId ?? ctx.serverIdentityId ?? serverId;
          const defaults = await deps.readReviewManagedDefaults?.({
            projectRef: sourceSessionStatus?.acceptedProject,
            sourceRef: source?.kind === 'source' && sourceServerId ? { serverId: sourceServerId, sourceId: source.sourceId } : undefined,
            primaryTeamId: sourceSessionStatus?.session.effectiveAccess?.primaryTeamId,
            sharedTeamIds: projectSessionDefaultsSharedTeamIdsV1(sourceSessionStatus?.session.effectiveAccess),
          }, ctx);
          const { REVIEW_IMPROVE_DEFAULTS_DIAGNOSTIC, resolveReviewImproveFixRoundsV1 } = await import('../../../workflows/builtins/reviewAndConverge.js');
          const rounds = resolveReviewImproveFixRoundsV1(defaults ?? {}, reviewInput.automaticFixRounds, sourceRounds);
          if (!rounds.ok) throw createLeveledSettingStartErrorV1(rounds.issue);
          if (rounds.issue) {
            const phase = REVIEW_IMPROVE_DEFAULTS_DIAGNOSTIC;
            try {
              deps.recordActionOutputDiagnostic?.({ source: phase, phase, issues: [],
                failureCause: projectActionFailureCauseV1(createLeveledSettingStartErrorV1(rounds.issue), phase) });
            } catch { /* Diagnostics cannot replace admission. */ }
          }
          reviewInput = { ...reviewInput, automaticFixRounds: rounds.rounds };
        }
        const subjectKind = documentSubject ? 'document' : reviewInput.scmPullRequestReviewScope ? 'pull_request'
          : reviewInput.comparisonId ? 'comparison' : 'repository';
        const comparisonCapture = reviewInput.comparisonId && selectedSource && comparisonCwd && comparisonTarget
          ? { target: comparisonTarget, input: { cwd: comparisonCwd, source: selectedSource,
            comparisonId: reviewInput.comparisonId, ...(sourceSessionId ? { sessionId: sourceSessionId } : {}) } } : undefined;
        // Private Action output only; public Automation evidence never includes outputs.
        const pr = initialComparison?.source.kind === 'pullRequest' ? initialComparison : undefined;
        const privateTarget = pr?.source.kind === 'pullRequest' && pr.endpoints.after
          ? { reviewTarget: { locator: { providerId: pr.source.locator.providerId,
            repository: pr.source.locator.repository, number: pr.source.locator.number }, headOid: pr.endpoints.after,
            ...(pr.pullRequest?.url === undefined ? {} : { url: pr.pullRequest.url }) } }
          : {};
        const taskReturn = owningTask && returnedTask
          ? bindReviewTaskReturnV1(owningTask, returnedTask, documentSubject, initialComparison) : undefined;
        const workflowReviewRound = reviewInput.reviewRoundSettlement === 'workflow' ? reviewInput.reviewRound : undefined;
        const workflowReviewerId = reviewInput.reviewReviewerId;
        const completedLaunchRefusals = (results: readonly Readonly<{ key: string; ok: boolean; errorCode?: string }>[]) => ({
          ok: true as const,
          result: { ...readRecord(reviewStartExecutionRunCompletion.terminal({ intent: 'review', sessionId, results, reviewRound: workflowReviewRound }, [])), ...privateTarget },
        });
        if ('refused' in transcriptAdmission) return transcriptAdmission.refused;
        const { transcript } = transcriptAdmission;
        if (transcript && !transcript.ok) return transcript;
        const transcriptCoverage = transcript?.partial
          ? { partialTranscriptReviewerIds: reviewTranscriptReviewerIdsForStartV1(reviewInput) } : {};
        // Reviewers that start apart from the Session name its setup here; an attached one takes it from its host.
        if (sourceSessionId && !importInput && !reviewInput.reviewRound && (workflowComposition || detached)) {
          const taken = await takeReviewSessionSetupV1({ reviewInput, deps, context: ctx, sessionId: sourceSessionId, serverId });
          if (!taken.ok) return taken;
          reviewInput = taken.reviewInput;
        }
        if (workflowComposition) {
          const selectedConsents = new Map<string, { consent: NonNullable<ReviewStartInput['teamCredentialSessionBindingConsent']>;
            model: NonNullable<ReviewStartInput['teamCredentialModel']> }>();
          for (const reviewer of reviewers) {
            if (reviewer.kind !== 'engine') continue;
            const selection = { ...reviewInput, ...reviewer };
            const consent = selection.teamCredentialSessionBindingConsent;
            if (!consent) continue;
            // Root defaults can be overridden per reviewer. Validate their merged
            // selection with the same public owner before consuming its consent.
            const selected = ReviewEngineReviewerSelectionV1Schema.safeParse({ ...reviewer,
              teamCredentialModel: selection.teamCredentialModel, teamCredentialSessionBindingConsent: consent });
            if (!selected.success || !selected.data.teamCredentialModel || consent.sessionId !== sourceSessionId) {
              return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
            }
            const model = selected.data.teamCredentialModel;
            const key = JSON.stringify([consent.sessionId, consent.teamId, model.resourceId,
              model.expectedResourceRevision, model.deliveryMode]);
            selectedConsents.set(key, { consent, model });
          }
          // Match attached Run admission: the source Session's access owner consumes
          // explicit visibility consent before the reviewers become detached Runs.
          const grants = await Promise.all([...selectedConsents.values()].map(({ consent, model }) =>
            invokeHostReviewedChildV1({
              parent: { actionId, input: parsed.data as JsonObject }, context: ctx,
              child: { action: 'session.access.grant.set', role: 'session.access.grant.set', input: {
                sessionId: consent.sessionId, subject: { kind: 'team', teamId: consent.teamId },
                accessLevel: 'edit', canApprovePermissions: false, requiredTeamCredential: {
                  resourceId: model.resourceId, expectedResourceRevision: model.expectedResourceRevision,
                  deliveryMode: model.deliveryMode,
                },
              } },
              execute: (input, context, childId) => executeHostChild(childId, input, context),
            })));
          const refusedGrant = grants.find(granted => !granted.ok);
          if (refusedGrant) return refusedGrant;
          const consumeConsent = (reviewer: ReviewStartInput['reviewers'][number]) => {
            if (reviewer.kind !== 'engine') return reviewer;
            const { teamCredentialSessionBindingConsent: _consent, ...selection } = reviewer;
            return selection;
          };
          const { teamCredentialSessionBindingConsent: _consent, ...admittedReviewInput } = reviewInput;
          reviewInput = { ...admittedReviewInput, reviewers: reviewInput.reviewers.map(consumeConsent),
            ...(reviewInput.steps ? { steps: reviewInput.steps.map(step => ({ ...step, reviewers: step.reviewers.map(consumeConsent) })) } : {}),
          };
          // Retain admitted ordinary reviewer prompts so Workflow leaves do not reread the source.
          const records = deps.reviewRecords?.(ctx);
          if (!records) return { ok: false, errorCode: 'review_record_unavailable', error: 'review_record_unavailable' };
          // The admitted round outlives its caller: settling or linking it below takes no caller signal.
          // Resolve display content once from each selected Session's own Home.
          // Later rounds retain these identities with the admitted roster in the Artifact.
          const sealedStart = isSealedLimitedTokenReviewBindingV1(signedStart) ? signedReviewId : undefined;
          // Starting on an owned Session has a signed request. The App can also compose
          // a guest Review before submitting its child Workflow to Home.
          const composedReviewId = signedReviewId ?? (ctx.surface === 'ui' && isPresentUserHostInvocation(ctx)
            && ctx.serverIdentityId && ctx.runtimeAccountId && ctx.actionRequestId
            ? deriveWorkflowReplacementId([REVIEW_START_ACTION_ID_V1, 'ui', ctx.serverIdentityId, ctx.runtimeAccountId, ctx.actionRequestId])
            : globalThis.crypto.randomUUID());
          const composedRunId = readLimitedTokenReviewWorkflowV1(signedStart)?.runId
            ?? deriveAdmittedReviewWorkflowRunIdV1(composedReviewId);
          const startedAt = Date.now();
          const executableReviewerIds = reviewReviewerIdsForStartV1(reviewInput);
          const reviewStart: Omit<ReviewRoundStartV1, 'startedAt' | 'signal' | 'title'> & { title?: string } = { reviewId: composedReviewId,
              ...(requestedBy ? { requestedBy } : {}),
              ...project,
              subjectKind,
              ...(taskReturn ? { taskReturn } : {}),
              ...(documentSubject && reviewedDocument ? { subject: documentSubject, title: reviewedDocument.title } : {}),
              sourceKind: creatingWorkflowRunId ? 'workflow' : 'direct',
              ...(ctx.actionCaller?.kind === 'workflowRun' ? { workflowId: ctx.actionCaller.workflowId } : {}),
              // A calling Workflow already exists; the composed run is linked after start commits.
              ...(creatingWorkflowRunId ? { workflowRunId: creatingWorkflowRunId } : {}),
              ...(executableReviewerIds.length > 0 ? { roundWorkflowRunId: composedRunId } : {}),
              ...(reviewInput.comparisonId ? { comparisonId: reviewInput.comparisonId } : {}),
              ...(comparisonCapture ? { comparisonCapture } : {}),
              ...(sourceSessionId ? { sourceSessionId } : {}),
              reviewerIds: executableReviewerIds,
              ...transcriptCoverage,
              ...(executableReviewerIds.length === 0 ? { initialState: 'completed' } : {}),
              ...reviewerIdentities,
          };
          const { reviewRound, updateHandle, skippedReviewers } = await prepareReviewRoundV1({ reviewInput,
            ...(initialComparison ? { comparison: initialComparison } : {}),
            ...(comparisonCapture ? { comparisonCapture: comparisonCapture.input } : {}),
            reviewStart,
          }, { reviewRecords: records, ...(comparisonCwd ? { cwd: comparisonCwd } : {}), startedAt, signal: ctx.signal,
            captureComparison: request => captureReviewComparisonV1({ ctx, executeHostChild }, request, ctx, reviewInput) });
          // A direct Review owns its work once its round is recorded. An enclosing Workflow keeps its Stop signal.
          const reviewContext = creatingWorkflowRunId ? ctx : { ...ctx, signal: continueAfterSocketRpcCallerAbort(ctx.signal) };
          if (people.length > 0) {
            const requested = await executeHostChild(REVIEW_HUMAN_ACTION_IDS_V1.setReviewers,
              { ...reviewRound, reviewers: people }, reviewContext);
            if (!requested.ok) {
              await settleUnlaunchedReview(deps, records, { ...reviewRound,
                outcome: reviewContext.signal?.aborted ? 'cancelled' : 'failed',
                finishedAt: Date.now(), runs: [], unlaunchedWorkflowRunId: composedRunId, updateHandle });
              return sealedStart ? { ...requested, details: { ...readRecord(requested.details), reviewRound } } : requested;
            }
          }
          if (executableReviewerIds.length === 0) {
            return { ok: true, result: { ...privateTarget, intent: 'review', sessionId, reviewRound,
              reviewedFingerprint: null, results: [] } };
          }
          const { buildReviewStepsWorkflowV1 } = await import('../../../workflows/builtins/reviewAndConverge.js');
          const title = reviewedDocument?.title ?? preparedReviewTitleV1(reviewInput, initialComparison, comparisonCapture?.input.source, comparisonCwd);
          const built = buildReviewStepsWorkflowV1(reviewInput, reviewRound, initialComparison, comparisonCapture?.input,
            transcript?.ok ? transcript.instructions : undefined, title,
            reviewedDocument, skippedReviewers);
          // The child Workflow consumes the same resolved Machine/workspace as
          // this Review; retain the original signed target for every effect.
          // A saved diff lies with the Session it was taken from; reviewers find it through their Run's origin.
          const originSessionId = improve ? sourceSessionId : sessionId ?? (reviewInput.comparisonId ? sourceSessionId : undefined);
          const workflowProject = comparisonTarget && comparisonCwd
            ? improve || !comparisonTarget.project
              ? { ...comparisonTarget.project, machineId: comparisonTarget.machineId, directory: comparisonCwd }
              : comparisonTarget.project
            : undefined;
          const workflowContext = { ...reviewContext,
            ...(originSessionId ? { defaultSessionId: originSessionId } : {}),
            ...(workflowScope ? { workflowStartSessionScope: workflowScope } : {}),
            ...(built.correctionStepIds ? { workflowReviewCorrectionStepIds: built.correctionStepIds } : {}),
            ...(workflowProject ? { workflowStartProject: workflowProject } : {}),
          };
          let workflowLaunchAttempted = false;
          const started = await invokeHostReviewedChildV1({
            // Core admission already parsed these JSON operands.
            parent: { actionId, input: parsed.data as JsonObject }, context: workflowContext,
            child: { action: 'workflow.run.start', role: 'workflow.run.start', input: {
              runId: composedRunId, source: { kind: 'inline', definition: built.definition }, inputs: built.inputs,
              metadata: { title },
            } as JsonObject },
            execute: (input, context, childId) => {
              workflowLaunchAttempted = true;
              return executeHostChild(childId, input, context);
            },
          });
          if (!started.ok) {
            const { ok: _ok, ...reason } = started;
            // Cancelled only when nothing began. A Workflow whose start answer was lost may still replace a failed round.
            const nothingBegan = !workflowLaunchAttempted || started.effectAttempted === false;
            const cancelled = reviewContext.signal?.aborted && nothingBegan;
            await settleUnlaunchedReview(deps, records, { ...reviewRound, outcome: cancelled ? 'cancelled' : 'failed',
              finishedAt: Date.now(), runs: [],
              reviewerOutcomes: executableReviewerIds.map(key => ({ key, ...reason,
                outcome: cancelled ? 'cancelled' as const : 'launch_failed' as const })),
              ...(nothingBegan ? { unlaunchedWorkflowRunId: composedRunId } : {}) });
            return sealedStart ? { ...started, details: { ...readRecord(started.details), reviewRound } } : started;
          }
          try {
            await records.linkWorkflowRun({ ...reviewStart, ...reviewRound,
              workflowRunId: composedRunId, callingWorkflowRunId: creatingWorkflowRunId,
              startedAt, updateHandle: updateHandle! });
          } catch (error) {
            const failure = normalizeActionExecutorThrownError(error, 'action.review.link_workflow_run', reviewContext.signal?.aborted ? 'cancelled' : 'action_failed');
            // The Workflow has already committed. A failed link does not certify the start had no effect.
            return { ok: false, ...failure, effectAttempted: true,
              ...(sealedStart ? { details: { ...readRecord(failure.details), reviewRound } } : {}) };
          }
          return { ok: true, result: { ...readRecord(started.result), ...privateTarget, reviewRound } };
        }
        if (!deps.reviewEnginesList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const engineSelections = reviewInput.reviewers.flatMap((selection, index) => selection.kind === 'engine'
          ? [{ selection, index, reviewerId: reviewInput.reviewReviewerId ?? reviewReviewerIdForSelectionV1(index) }] : []);
        const workflowRoles = ctx.actionCaller?.kind === 'workflowRun'
          && readAdmittedAgentStartV1(actionId, ctx, readRecord(reviewInput))
          ? ctx.agentStartContext?.roles : undefined;
        const admittedEngineSelections = [];
        for (const entry of engineSelections) {
          const hostLaunch = ctx.reviewReviewerLaunchInputs?.[entry.index];
          const sessionConfigOptionOverrides = mergeReviewSessionConfigOptionsV1(
            reviewInput.sessionConfigOptionOverrides, entry.selection.sessionConfigOptionOverrides,
          );
          const roleId = hostLaunch?.roleId ?? entry.selection.roleId ?? reviewInput.roleId;
          const workflowRoleWrites = typeof roleId === 'string' ? workflowRoles?.[roleId]?.workspaceWrites : undefined;
          const workspaceWrites = resolveWorkspaceWritesV1(entry.selection.workspaceWrites, hostLaunch?.workspaceWrites, workflowRoleWrites);
          const engineInput = { ...reviewInput, ...entry.selection, sessionConfigOptionOverrides, ...hostLaunch,
            intent: hostLaunch?.intent, workspaceWrites };
          const runSelection = readReviewEngineRunSelectionV1(entry.selection.engineId, engineInput);
          if (!runSelection || (engineInput.teamCredentialSessionBindingConsent
            && engineInput.teamCredentialSessionBindingConsent.sessionId !== sessionId)) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          admittedEngineSelections.push({ ...entry, engineInput, runSelection });
        }
        const selectedById = new Map(admittedEngineSelections.map(entry => [entry.reviewerId, entry]));
        const engineIds = engineSelections.map(entry => entry.selection.engineId);
        const instructions = reviewInput.instructions.trim();
        const executionRunPermission = resolveAgentExecutionRunPermission(
          ctx,
          reviewInput.permissionMode,
          EXECUTION_RUN_ACTION_PERMISSION_MODES,
        );
        if (!executionRunPermission.ok) {
          return executionRunPermission.error;
        }
        const permissionDecision = executionRunPermission.permissionDecision;
        if (permissionDecision?.ok === false) {
          return createPermissionPolicyResult(ctx, permissionDecision);
        }
        const permissionMode = permissionDecision?.ok === true
          ? permissionDecision.requestedMode
          : reviewInput.permissionMode;
        const executionRunOpts = executionRunPermission.causalPermissionAuthority
          ? {
              ...(opts ?? {}),
              causalPermissionAuthority: executionRunPermission.causalPermissionAuthority,
            }
          : opts;
        let executionRunDispatchOpts = executionRunOpts;
        const runScopedAgentBindings = reviewInput.roleId !== undefined || reviewInput.launchProfileId !== undefined
          || reviewInput.teamCredentialModel !== undefined
          || engineSelections.some(({ selection }) => selection.roleId !== undefined || selection.launchProfileId !== undefined
            || selection.teamCredentialModel !== undefined);
        const hasSecretOverlay = reviewInput.secretReferenceOverlay !== undefined
          || engineSelections.some(({ selection }) => selection.secretReferenceOverlay !== undefined);
        if (detached || hasSecretOverlay || runScopedAgentBindings) {
          const requirement = { startAndWait: false, runScopedAgentBindings, secretReferenceOverlay: hasSecretOverlay };
          const reads = sessionId === null ? ctx.reviewEngineAdmissionReads : undefined;
          const describe = deps.executionRunCheckProtocolV2;
          const capability = await checkDetachedExecutionRunProtocolV2(reads && describe ? {
            executionRunCheckProtocolV2: (sessionId, requirement, opts) => reads.checkProtocol(requirement, ctx,
              { machineId: opts?.targetMachineId, serverId: opts?.serverId }, () => describe(sessionId, requirement, opts)),
          } : deps, sessionId, executionRunOpts, requirement);
          if (!capability.ok) return classifyExecutionRunStartFailure(capability, 'noRunCreated');
          executionRunDispatchOpts = capability.opts;
        }
        const {
          teamCredentialSessionBindingConsent: _teamCredentialSessionBindingConsent,
          secretReferenceOverlay: _secretReferenceOverlay,
          presetSecretReferences: _presetSecretReferences,
          approvalProfileId: _approvalProfileId,
          outputs: _outputs,
          narrator: _narrator,
          reviewers: _reviewers,
          steps: _steps,
          savedReviewDocument: _savedReviewDocument,
          reviewDocumentEdition: _reviewDocumentEdition,
          notifyParentOnCompletion,
          reviewRetryFromRunId,
          ...reviewIntentInput
        } = reviewInput;
        const intentInputBase = { ...reviewIntentInput, permissionMode,
          ...(workflowScope && workflowReviewRound && typeof reviewRetryFromRunId === 'string'
            ? { reviewRetryFromRunId } : {}) };
        if (reviewEngineInventory === undefined || reviewEngineInventory === null) {
          const inventory = await readReviewEngineInventory(executionRunDispatchOpts);
          if (!inventory.ok) return inventory.result;
          reviewEngineInventory = inventory.inventory;
        }
        const narratorOptions = readReviewNarratorOptions(reviewEngineInventory);
        const explicitProfileOptions = readReviewNarratorOptions({ items: readRecord(reviewEngineInventory).selectionItems });
        const selectedReviewEngineItems = inv.reviewEngineAdmission?.selectedItems
          ?? new Map(admittedEngineSelections.map(({ reviewerId, selection, engineInput }) => [reviewerId,
            selectReviewEngineItemV1(selection.engineId, engineInput.profileId, narratorOptions, explicitProfileOptions, engineInput.profileSourceCustody)] as const));
        const walkthroughRequested = reviewInput.outputs?.includes('walkthrough') === true;
        const narrationPolicy = resolveReviewNarratorPolicy({
          selectedEngineIds: engineSelections.map(entry => entry.reviewerId),
          engines: engineSelections.flatMap(({ reviewerId }) => {
            const selected = selectedReviewEngineItems.get(reviewerId);
            return selected ? [{ ...selected, value: reviewerId }] : [];
          }),
        });
        const narrator = reviewInput.narrator ?? (narrationPolicy.defaultNarratorEngineId
          ? { engineId: engineSelections.find(entry => entry.reviewerId === narrationPolicy.defaultNarratorEngineId)!.selection.engineId }
          : undefined);
        const originalSelection = engineSelections[0]?.selection;
        const originalModelId = originalSelection?.teamCredentialModel?.modelId ?? originalSelection?.modelId
          ?? (typeof data.modelId === 'string' ? data.modelId : undefined);
        const reviewerNarrates = walkthroughRequested && engineIds.length === 1 && !narrationPolicy.requiresSeparateNarrator
          && narrator !== undefined && normalizeExecutionBackendOptionValue(narrator.engineId) === normalizeExecutionBackendOptionValue(engineIds[0]!)
          && (narrator.modelId === undefined || narrator.modelId === originalModelId);
        const availableNarratorOptions = reviewerNarrates
          ? [selectedReviewEngineItems.get(engineSelections[0]!.reviewerId)!]
          : narratorOptions;
        // The reviewers still review when nobody can write the walkthrough; the result says why it is missing.
        const walkthroughLeftOut = !walkthroughRequested ? null
          : !reviewInput.comparisonId ? 'review_narration_comparison_required'
          : !narrator || !availableNarratorOptions.some((option) =>
            option.value === tryNormalizeExecutionBackendOptionValue(narrator.engineId)
            && option.disabled !== true && option.capabilities.structuredNarration) ? 'review_narrator_unavailable'
          : null;
        const narrationRequested = walkthroughRequested && walkthroughLeftOut === null;
        const continueSingleReview = reviewerNarrates && narrationRequested;

        const reviewIdBytes = randomBytes(16);
        reviewIdBytes[6] = (reviewIdBytes[6]! & 0x0f) | 0x40;
        reviewIdBytes[8] = (reviewIdBytes[8]! & 0x3f) | 0x80;
        const reviewIdHex = bytesToHex(reviewIdBytes);
        const reviewId = signedReviewId
          ?? `${reviewIdHex.slice(0, 8)}-${reviewIdHex.slice(8, 12)}-${reviewIdHex.slice(12, 16)}-${reviewIdHex.slice(16, 20)}-${reviewIdHex.slice(20)}`;
        const reviewRecords = deps.reviewRecords?.(ctx);
        if (!reviewInput.reviewRound && !reviewRecords) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        const preparedRound = reviewInput.reviewRound ? null : await prepareReviewRoundV1({ reviewInput,
          ...(initialComparison ? { comparison: initialComparison } : {}),
          ...(comparisonCapture ? { comparisonCapture: comparisonCapture.input } : {}),
          reviewStart: { reviewId,
            ...(requestedBy ? { requestedBy } : {}),
            ...project,
            subjectKind,
            ...(taskReturn ? { taskReturn } : {}),
            ...(documentSubject && reviewedDocument ? { subject: documentSubject, title: reviewedDocument.title } : {}),
            sourceKind: creatingWorkflowRunId ? 'workflow' : 'direct',
            ...(ctx.actionCaller?.kind === 'workflowRun' ? { workflowId: ctx.actionCaller.workflowId } : {}),
            ...(creatingWorkflowRunId ? { workflowRunId: creatingWorkflowRunId } : {}),
            ...(reviewInput.comparisonId ? { comparisonId: reviewInput.comparisonId } : {}),
            ...(comparisonCapture ? { comparisonCapture } : {}),
            ...(sourceSessionId ? { sourceSessionId } : {}),
            reviewerIds: reviewReviewerIdsForStartV1(reviewInput),
            ...transcriptCoverage,
            ...await readReviewReviewerIdentitiesV1(reviewInput, ctx, executeHostChild, id => selectedReviewEngineItems.get(id)?.label),
          },
        }, { reviewRecords: reviewRecords!, ...(comparisonCwd ? { cwd: comparisonCwd } : {}), startedAt: Date.now(), signal: ctx.signal,
          captureComparison: request => captureReviewComparisonV1({ ctx, executeHostChild }, request, ctx, reviewInput) });
        const reviewRound = reviewInput.reviewRound ?? preparedRound!.reviewRound;
        const reviewContext = preparedRound && !creatingWorkflowRunId && !importInput
          ? { ...ctx, signal: continueAfterSocketRpcCallerAbort(ctx.signal) } : ctx;
        const reviewExecutionOptions = reviewContext === ctx ? executionRunDispatchOpts : {
          ...executionRunDispatchOpts, signal: reviewContext.signal, runtimeAccountContext: reviewContext,
          ...(signedReviewId === reviewRound.reviewId && reviewRound.roundOrdinal === 1
            ? { actionRequestId: signedReviewId } : {}),
        };
        const reviewGroupId = reviewRound.reviewId;
        const reviewProject = (isEnrolledReviewStep ? ctx.workflowStartProject : undefined) ?? machineTarget?.project;
        const linkHandle = !creatingWorkflowRunId && admittedEngineSelections.length === 1
          && (reviewInput.reviewRoundSettlement ?? 'execution') === 'execution'
          && (admittedEngineSelections[0]?.engineInput.intent ?? 'review') === 'review'
          ? preparedRound?.updateHandle : undefined;
        let runMachineId = detached ? executionRunDispatchOpts?.exactMachineId : undefined;
        const reviewLaunchOptions = linkHandle ? { ...reviewExecutionOptions,
          onStartMachine: (machineId: string) => { runMachineId = machineId; },
        } : reviewExecutionOptions;
        const results = await fanoutStarts({
          keys: engineSelections.map(entry => entry.reviewerId),
          recordActionOutputDiagnostic: deps.recordActionOutputDiagnostic,
          startOne: async (reviewerId, index) => {
            const { selection, engineInput, runSelection } = selectedById.get(reviewerId)!;
            const engineId = selection.engineId;
            const selectedItem = selectedReviewEngineItems.get(reviewerId);
            if (!selectedItem || selectedItem.disabled === true) {
              const errorCode = selectedItem?.unavailableCode ?? 'review_engine_unavailable';
              return {
                ok: false,
                errorCode,
                error: selectedItem?.unavailableCode
                  ?? `The reviewer “${selectedItem?.label ?? engineId}” isn’t available here. Choose another reviewer.`,
                details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
              };
            }
            const selectedOptions = selection.options ?? reviewInput.engines[engineId];
            const intent = engineInput.intent ?? 'review';
            const profile = engineInput.profileId || intent !== 'review' ? engineInput : selectedItem;
            return startExecutionRunWithSelection(
              sessionId,
              {
                ...readFanoutPlace(ctx, index),
                ...(ctx.executionRunInitialLocalInputId === undefined ? {} : { localInputId: ctx.executionRunInitialLocalInputId }),
                intent,
                ...runSelection,
                ...(engineInput.roleId ? { roleId: engineInput.roleId } : {}),
                display: { groupId: reviewGroupId },
                ...(reviewProject ? { cwd: reviewProject.directory }
                  : detached && typeof engineInput.cwd === 'string' ? { cwd: engineInput.cwd } : {}),
                ...(notifyParentOnCompletion !== undefined ? { notifyParentOnCompletion } : {}),
                instructions: selection.includeSessionTranscript === true && transcript?.ok
                  ? `${instructions}\n\n${transcript.instructions}` : instructions,
                reviewOutputSelection: reviewInput.outputs && walkthroughLeftOut === null ? { outputs: reviewInput.outputs, narrator } : null,
                permissionMode,
                ...(engineInput.approvalProfileId !== undefined ? { approvalProfileId: engineInput.approvalProfileId } : {}),
                retentionPolicy: importInput ? 'ephemeral' : selectedReviewEngineItems.get(reviewerId)?.retentionPolicy ?? 'resumable',
                runClass: continueSingleReview ? 'long_lived' : 'bounded',
                // Reviews should stream sidechain progress (and tool traffic) into the parent session.
                ioMode: 'streaming',
                ...(runSelection.teamCredentialModel && engineInput.teamCredentialSessionBindingConsent
                  ? { teamCredentialSessionBindingConsent: engineInput.teamCredentialSessionBindingConsent } : {}),
                launchOrigin: resolveExecutionRunLaunchOrigin(ctx),
                ...(profile.profileId && profile.profileSourceCustody
                  ? {
                      profileId: profile.profileId,
                      profileSourceCustody: profile.profileSourceCustody,
                    }
                  : {}),
                ...(!engineInput.intent || engineInput.intent === 'review' ? { intentInput: {
                  ...intentInputBase, engineId, reviewers: [selection],
                  engines: { [engineId]: selectedOptions ?? {} },
                  reviewRound, reviewReviewerId: reviewerId,
                  ...(reviewedDocument ? { reviewDocumentEdition: reviewedDocument } : {}),
                  reviewRoundSettlement: reviewInput.reviewRoundSettlement ?? (engineIds.length === 1 ? 'execution' : 'workflow'),
                  ...(importInput ? { savedReviewDocument: importInput.document } : {}),
                  ...(continueSingleReview ? { outputs: ['walkthrough'], narrator } : {}),
                } } : {}),
              },
              {
                ...reviewLaunchOptions,
                workspaceWrites: resolveWorkspaceWritesV1(reviewLaunchOptions?.workspaceWrites, ctx.agentStartWorkspaceWrites,
                  engineInput.workspaceWrites, ctx.agentStartContext?.callerLimits?.workspaceWrites),
                ...(ctx.agentStartWorkDepth !== undefined ? { workDepth: ctx.agentStartWorkDepth, agentStartContext: ctx.agentStartContext, sessionAgentSpawnPolicyV1: ctx.sessionAgentSpawnPolicyV1 } : {}),
              }, reviewContext,
            );
          },
        });

        const started = results[0];
        const runId = started?.ok ? normalizeId(readRecord(started.result).runId) : undefined;
        if (linkHandle && runId && runMachineId) {
          try {
            await reviewRecords!.linkExecutionRun({ ...reviewRound, updateHandle: linkHandle,
              run: { kind: 'execution', runId, machineId: runMachineId, ...(sessionId ? { sessionId } : {}) } });
          } catch (error) {
            try {
              deps.recordActionOutputDiagnostic?.({ source: 'action.review.link_execution_run', phase: 'action.review.link_execution_run',
                issues: [], failureCause: projectActionFailureCauseV1(error, 'action.review.link_execution_run', { allowUnknownErrorCode: false }) });
            } catch { /* Diagnostics cannot replace the accepted Review Start. */ }
          }
        }
        if (results.length > 0 && results.every(result => !result.ok)) {
          const nothingBegan = results.every(result => !result.ok
            && readExecutionRunStartRunCreation(result.details) === 'noRunCreated');
          if (workflowReviewRound && !ctx.signal?.aborted && nothingBegan) return completedLaunchRefusals(results);
          // The admitted round outlives its caller: settling or linking it takes no caller signal.
          // Whatever refused the start, nobody else ends this round. A Run that began although its answer was lost brings its own result.
          if (!reviewInput.reviewRound) {
            const cancelled = reviewContext.signal?.aborted && nothingBegan;
            await settleUnlaunchedReview(deps, reviewRecords!, { ...reviewRound,
              outcome: cancelled ? 'cancelled' : 'failed', finishedAt: Date.now(), runs: [],
              reviewerOutcomes: collectReviewRoundOutcomes({ reviewRound, reviewerResults: [
                reviewStartExecutionRunCompletion.terminal({ intent: 'review', sessionId, results, reviewRound }, []),
              ] }).map(outcome => cancelled ? { ...outcome, outcome: 'cancelled' as const } : outcome) });
          }
        }
        if (!narrationRequested) return { ok: true, result: { ...privateTarget, intent: 'review', sessionId, results, ...(reviewRound ? { reviewRound } : {}),
          ...(walkthroughLeftOut ? { narration: { state: 'failed', errorCode: walkthroughLeftOut, error: walkthroughLeftOut } } : {}) } };
        const reviewRunIds = results.flatMap((item) => item.ok && typeof readRecord(item.result).runId === 'string'
          ? [String(readRecord(item.result).runId)] : []);
        if (reviewRunIds.length === 0) {
          return { ok: true, result: { ...privateTarget, intent: 'review', sessionId, results, ...(reviewRound ? { reviewRound } : {}),
            narration: { state: 'failed', errorCode: 'review_launch_failed', error: 'review_launch_failed' } } };
        }
        if (continueSingleReview) {
          return { ok: true, result: { ...privateTarget, intent: 'review', sessionId, results, ...(reviewRound ? { reviewRound } : {}), narration: {
            runId: reviewRunIds[0], comparisonId: reviewInput.comparisonId, reviewRunIds,
            mode: 'continued_review', state: 'collecting',
          } } };
        }
        const launchFailures = results.flatMap((item) => item.ok ? [] : [{
          engineId: selectedById.get(item.key)!.selection.engineId,
          errorCode: item.errorCode ?? 'execution_run_failed', error: item.error ?? 'execution_run_failed',
        }]);
        if (!deps.executionRunAction) return { ok: true, result: { ...privateTarget, intent: 'review', sessionId, results, ...(reviewRound ? { reviewRound } : {}),
          narration: { state: 'failed', errorCode: 'unsupported_action', error: 'unsupported_action:execution.run.action' } } };
        let narration: unknown;
        try {
          const response = await deps.executionRunAction(sessionId, {
            runId: reviewRunIds[0], actionId: 'review.walkthrough', input: ReviewWalkthroughRequestSchema.parse({
              reviewRunIds, comparisonId: reviewInput.comparisonId, narrator,
              ...(launchFailures.length > 0 ? { launchFailures } : {}),
            }),
          }, reviewExecutionOptions);
          const payload = readReviewRunActionPayload(response);
          const actionRecord = readRecord(payload);
          narration = actionRecord.ok === false ? { state: 'failed', ...actionRecord } : payload;
        } catch (error) {
          try {
            deps.recordActionOutputDiagnostic?.({ source: 'action.review.narration', phase: 'action.review.narration', issues: [],
              failureCause: projectActionFailureCauseV1(error, 'action.review.narration', { allowUnknownErrorCode: false }) });
          } catch { /* Diagnostics cannot replace the accepted review result. */ }
          narration = { state: 'failed', ...readFanoutStartError(error) };
        }
        return { ok: true, result: { ...privateTarget, intent: 'review', sessionId, results, ...(reviewRound ? { reviewRound } : {}), narration } };
      }
  return null;
}
