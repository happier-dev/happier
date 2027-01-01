import { ReviewPrepareRoundInputV1Schema, ReviewNewRoundInputV1Schema, type ReviewPrepareRoundInputV1 } from '../../../reviews/reviewRoundActionsV1.js';
import { prepareReviewRoundV1, prepareReviewHumanRoundV1, projectPreparedReviewComparisonV1 } from '../../../reviews/prepareReviewRoundV1.js';
import { ScmComparisonCaptureActionOutputSchema, type ScmComparisonCaptureActionInput, type ScmComparisonCaptureInput } from '../../../scm/diffSummary.js';
import type { ScmComparison } from '../../../scm/comparison.js';
import { matchScmHostingPullRequestWebUrl } from '../../../scm/hostingRepositoryIdentity.js';
import { ScmLogListResponseSchema, type ScmLogListRequest, type ScmLogListResponse } from '../../../scm/index.js';
import { REVIEW_PREPARE_ROUND_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_GET_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1, type ActionId } from '../../actionIds.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import { resolveDetachedRunTargetMachineId, resolveSessionIdFromInput } from '../sessionScope.js';
import { readReviewRunActionPayload } from '../executionRuns.js';
import { readActionFailureEnvelope } from '../actionFailureEnvelope.js';
import { ARTIFACT_GET_ACTION_ID_V1 } from '../../../artifacts/artifactActionIdsV1.js';
import { ArtifactActionOutputSchemasV1 } from '../../../artifacts/artifactActionsV1.js';
import { materializeReviewDocumentEditionV1, type ReviewDocumentEditionRequestV1, type ReviewDocumentSubjectV1 } from '../../../reviews/reviewKindsV1.js';
import { readLatestReviewRoundForWorkflowV1, type ReviewArtifactV1, type ReviewRoundBindingV1, type ReviewRoundComparisonCaptureV1, type ReviewRoundStartV1, type ReviewTaskReturnBindingV1 } from '../../../reviews/reviewArtifactV1.js';
import type { ReviewCommentListActionRequestV1 } from '../../../reviews/comments/actions.js';
import { PROJECT_SOURCE_READ_ACTION_ID_V1 } from '../../specs/projectSourcesActionIdsV1.js';
import { ProjectSourcesReadOutputV1Schema } from '../../../projects/sources/projectSourceV1.js';
import { SessionStatusResultSchema, type SessionStatusResult } from '../../../sessions/control/contract.js';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '../../../automations/automationStoredContentEnvelopeV1.js';
import { utf8ByteLength } from '../../../bugs/reports/utf8.js';
import { readsOnlyNamedContentV1 } from '../../../auth/restrictedMachineCredentialScope.js';
import { RpcError } from '../../../rpc/errors.js';
import { invokeHostReviewedChildV1 } from '../deploymentRoleChild.js';
import type { HostReviewedParentV1 } from '../../approvedOperationV1.js';
import { isSealedLimitedTokenReviewBindingV1, reviewReviewerIdentitiesForStartV1 } from '../../../reviews/reviewStart.js';
import { readCapturedReviewSelectedPathsV1 } from '../../../reviews/scope.js';
import { readReviewReviewerIdentitiesV1 } from './readReviewerIdentities.js';
import { StrictJsonValueSchema, type JsonObject } from '../../../json/strictJsonValue.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { createActionExecuteFailureError, parseActionExecuteFailure, projectActionFailureCauseV1 } from '../../actionExecutionResult.js';
import { WorkspaceRefV1Schema } from '../../../workspaces/workspaceRefV1.js';
import { deriveReviewContinuationRunIdV1 } from '../../../workflows/workflowInvocationIdentityV1.js';
import { resolveSessionProjectKeyV1 } from '../../../workspaces/workspaceRefResolutionV1.js';
import { resolveSessionProjectContextSourceV1, type ProjectContextSourceResolutionV1 } from '../../../projects/projectListProjectionV1.js';

import { computeActionInputApprovalDigestV1 } from '../../actionInputApprovalDigestV1.js';
import { InternalTaskReadOutputSchema, InternalTaskTransitionOutputAnswerSchema } from '../../internalTaskActions.js';
import { buildTaskAddressKeyV1, type TaskResourceAddressV1 } from '../../../todos/taskResourceAddressV1.js';
import { ReviewListItemV1Schema, type ReviewTaskLinkV1 } from '../../../reviews/reviewListV1.js';
import { projectReviewHeadCurrentnessV1 } from '../../../reviews/reviewPublicationEvidence.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../../tasks/entryRefV1.js';
import { invalidActionOutputFailure, isDeferredApprovalResult } from '../resultProjection.js';
import { hasResourceAccessLevelV1 } from '../../../teams/resourceGrantAccessV1.js';

type ReadTask = Extract<ReturnType<typeof InternalTaskReadOutputSchema.parse>, { status: 'applied' }>['todo'];

type ReviewTaskReturn = Readonly<{
  owningTask: TaskResourceAddressV1;
  reviewId: string;
  ordinal: number;
  document: boolean;
  expectedVersion: number;
  returned: NonNullable<ReadTask['lastReturned']>;
}>;

type ExecuteChild = (id: ActionId, input: unknown, ctx: ActionExecutorContext) => Promise<ActionExecuteResult>;

function refusal(reason: string) {
  return { ok: false as const, errorCode: reason, error: reason, effectAttempted: false as const };
}

/** Read the Task owner's projection in the Review requester's context. */
export async function readReviewTaskV1(task: TaskResourceAddressV1, ctx: ActionExecutorContext, execute: ExecuteChild):
  Promise<{ todo: ReadTask; refused?: never } | { todo?: never; refused: ActionExecuteResult }> {
  const read = await execute('tasks.internal.read', task, ctx);
  if (!read.ok || isDeferredApprovalResult(read)) return { refused: read };
  const parsed = InternalTaskReadOutputSchema.safeParse(read.result);
  if (!parsed.success) return { refused: invalidActionOutputFailure(parsed.error) };
  const result = parsed.data;
  if (result.status !== 'applied') return { refused: refusal('reason' in result ? result.reason : 'task_claim_lost') };
  return { todo: result.todo };
}

function reviewMatchesTaskContent(subject: ReviewDocumentSubjectV1 | undefined, reviewedHead: string | undefined, todo: ReadTask): boolean {
  return subject
    ? todo.results?.some(result => result.artifactId === subject.artifactId && result.bodyVersion === subject.bodyVersion) === true
    : projectReviewHeadCurrentnessV1(reviewedHead, todo.handoff?.prRef.headSha) === 'current';
}

function reviewMatchesTaskPullRequest(source: ScmComparison['source'] | undefined, todo: ReadTask, comparison?: ScmComparison): boolean {
  if (source?.kind !== 'pullRequest') return true;
  const url = todo.handoff?.prRef.url;
  if (comparison) return comparison.pullRequest?.url === url;
  // A round captured before the return has a persisted locator, even when its Machine is offline.
  return url === undefined || matchScmHostingPullRequestWebUrl(source.locator, url) !== false;
}

/** Seal a return only when the captured subject belongs to that Task's read result. */
export function bindReviewTaskReturnV1(task: TaskResourceAddressV1, todo: ReadTask, subject: ReviewDocumentSubjectV1 | undefined,
  comparison: ScmComparison | undefined): ReviewTaskReturnBindingV1 | undefined {
  const returned = todo.lastReturned;
  if (!returned || todo.attemptBinding || !reviewMatchesTaskContent(subject, comparison?.endpoints.after ?? undefined, todo)) return undefined;
  // The capture itself attests the PR URL. Ranges and working trees supply only the reviewed head.
  if (!reviewMatchesTaskPullRequest(comparison?.source, todo, comparison)) return undefined;
  return { task, version: returned.version };
}

/** A continuation reads the persisted Task link through the executor of the person or Workflow starting it. */
export async function bindReviewRoundTaskReturnV1(reviewId: string, subject: ReviewDocumentSubjectV1 | undefined,
  comparison: ScmComparison | undefined, ctx: ActionExecutorContext, execute: ExecuteChild): Promise<ReviewTaskReturnBindingV1 | undefined> {
  const read = await execute(REVIEW_GET_ACTION_ID_V1, { reviewId }, ctx);
  if (!read.ok || isDeferredApprovalResult(read)) return undefined;
  const review = ReviewListItemV1Schema.safeParse(readRecord(read.result).review);
  const owningTask = review.data?.owningTask;
  if (!owningTask || review.data?.owningTaskRefusal) return undefined;
  const task = await readReviewTaskV1(owningTask, ctx, execute);
  return task.todo ? bindReviewTaskReturnV1(owningTask, task.todo, subject, comparison) : undefined;
}

export async function readReviewTaskReturnV1(
  binding: { reviewId: string; roundOrdinal?: number; task?: TaskResourceAddressV1 }, ctx: ActionExecutorContext,
  deps: ActionExecutorDeps, execute: ExecuteChild,
  summary?: ReviewTaskLinkV1 | null,
): Promise<{ kind: 'linked'; task: ReviewTaskReturn } | { kind: 'blocked'; outcome: ActionExecuteResult } | null> {
  const blocked = (outcome: ActionExecuteResult) => ({ kind: 'blocked' as const, outcome });
  const { reviewId } = binding;
  const fromGive = summary === undefined;
  // Give has only the displayed address. Fix already has the admitted Review projection.
  if (summary === undefined && deps.homeDomainAction) {
    const result = await deps.homeDomainAction({ actionId: 'review.get', input: { reviewId }, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) });
    const failure = readActionFailureEnvelope(result);
    if (failure) return blocked(failure);
    const review = ReviewListItemV1Schema.safeParse(readRecord(result).review);
    if (!review.success) return blocked(invalidActionOutputFailure(review.error));
    summary = review.data;
  }
  if (summary?.owningTaskRefusal) return blocked(refusal(summary.owningTaskRefusal));
  const persisted = summary?.owningTask;
  if (persisted && binding.task && (buildTaskAddressKeyV1(persisted) !== buildTaskAddressKeyV1(binding.task))) {
    return blocked(refusal('task_claim_lost'));
  }
  const owningTask = persisted ?? (fromGive ? binding.task : undefined);
  if (!owningTask) return null;
  const ordinal = binding.roundOrdinal ?? summary?.currentRoundOrdinal;
  const reviewRecord = await deps.reviewRecords?.(ctx).read(reviewId, ctx.signal);
  const round = reviewRecord?.rounds.find(candidate => candidate.ordinal === ordinal);
  if (!round) return blocked(refusal('review_record_unavailable'));
  const task = await readReviewTaskV1(owningTask, ctx, execute);
  if (!task.todo) return blocked(task.refused);
  const { todo } = task;
  if (todo.access !== undefined && !hasResourceAccessLevelV1(todo.access, 'edit')) {
    return blocked(refusal('resource_permission_denied'));
  }
  if (todo.readiness?.ready === false && todo.readiness.reason === 'on_hold') {
    return blocked(refusal(todo.readiness.reason));
  }
  const returned = todo.lastReturned;
  const sealed = round.taskReturn;
  if (!returned || todo.version === undefined) return blocked(refusal('task_claim_lost'));
  // A round without a sealed return (reviewed before it came back) is matched by its content.
  const matches = sealed
    ? sealed.version === returned.version && buildTaskAddressKeyV1(sealed.task) === buildTaskAddressKeyV1(owningTask)
    : reviewMatchesTaskContent(round.subject, round.reviewedHead, todo)
      && reviewMatchesTaskPullRequest(round.comparisonCapture?.input.source, todo);
  if (!matches) return blocked(refusal('task_claim_lost'));
  return {
    kind: 'linked', task: { owningTask, reviewId, ordinal: round.ordinal, document: round.subject !== undefined, expectedVersion: todo.version, returned },
  };
}

export async function takeReviewTaskReturnV1(
  task: ReviewTaskReturn, sessionId: string, ctx: ActionExecutorContext, execute: ExecuteChild,
): Promise<ActionExecuteResult | null> {
  const { owningTask, returned, expectedVersion, reviewId, ordinal } = task;
  const takeKey = 'review-correction:' + computeActionInputApprovalDigestV1('tasks.internal.transition', {
    ...owningTask, reviewId, ordinal, returnVersion: returned.version, sessionId,
  });
  const response = await execute('tasks.internal.transition', {
    ...owningTask, expectedVersion, state: 'started',
    claim: { kind: 'take', replaceAttempt: returned.by, attemptBinding: { sessionId }, takeKey, returnVersion: returned.version },
  }, ctx);
  if (!response.ok || isDeferredApprovalResult(response)) return response;
  const taken = InternalTaskTransitionOutputAnswerSchema.safeParse(response.result);
  if (!taken.success) return invalidActionOutputFailure(taken.error);
  return taken.data.status === 'applied' ? null : refusal('reason' in taken.data ? taken.data.reason : 'task_claim_lost');
}

/** Use the same Task Discussion marker as Ask for a change, once per authored correction. */
export async function saveReviewTaskCorrectionV1(
  task: ReviewTaskReturn, text: string, ctx: ActionExecutorContext, execute: ExecuteChild,
): Promise<ActionExecuteResult | null> {
  if (!ctx.actionRequestId) return refusal('admission_unavailable');
  const localId = 'review-correction-' + computeActionInputApprovalDigestV1('discussion.post', {
    task: task.owningTask, press: ctx.actionRequestId,
  });
  const outcome = await execute('discussion.post', {
    anchorTask: { source: INTERNAL_TASK_SOURCE_V1,
      ...internalTaskLocalRefV1(task.owningTask.taskId, task.owningTask.ownerAccountId) },
    localId, content: { v: 1, parts: [{ t: 'text', text: text.normalize('NFC') }], taskChangeRequest: true },
  }, ctx);
  return !outcome.ok || isDeferredApprovalResult(outcome) ? outcome : null;
}

/** Initial Review consumers share the Session's Machine and accepted Project snapshot. */
export async function readReviewSessionStatusV1(ctx: ActionExecutorContext, sessionId: string,
  executeHostChild: RoundActionInvocation['executeHostChild'], includeAcceptedWorkspace = false,
  admittedParent?: HostReviewedParentV1): Promise<SessionStatusResult> {
  const input = { sessionId, live: false, ...(includeAcceptedWorkspace ? { includeAcceptedWorkspace: true } : {}) };
  const response = admittedParent
    ? await invokeHostReviewedChildV1({
      parent: admittedParent, context: ctx,
      child: { action: SESSION_STATUS_GET_ACTION_ID_V1, role: SESSION_STATUS_GET_ACTION_ID_V1, input },
      execute: (childInput, context, childId) => executeHostChild(childId, childInput, context),
    })
    : await executeHostChild(SESSION_STATUS_GET_ACTION_ID_V1, input, ctx);
  if (!response.ok) throw createActionExecuteFailureError(response);
  const status = SessionStatusResultSchema.safeParse(response.result);
  if (!status.success || status.data.session.id !== sessionId) throw new RpcError('invalid_action_output', 'invalid_action_output');
  return status.data;
}

/** Initial Review creation consumes the same admitted Project association in native and Workflow paths. */
export async function resolveReviewProjectSourceV1(deps: ActionExecutorDeps, ctx: ActionExecutorContext,
  sessionId: string | undefined, serverId: string | undefined, cwd: string | undefined,
  executeHostChild: RoundActionInvocation['executeHostChild'], sessionStatus?: SessionStatusResult): Promise<Pick<ReviewRoundStartV1, 'projectSourceId' | 'projectOwner'>> {
  // A scoped Review carries its own data key, not custody of the requester's Project rows.
  const binding = ctx.externalActionExecutionAuthorization?.binding;
  // A limited token on an encrypted Account has no key for the Project list either.
  if (binding?.restrictedReviewStartCodec || !sessionId && isSealedLimitedTokenReviewBindingV1(binding)) return {};
  // Home named the Project of this folder with the start. Without one the Review goes on without a Project.
  const readsOnlyNamed = binding !== undefined && readsOnlyNamedContentV1(binding);
  if (readsOnlyNamed && !sessionId) return binding.reviewProjectSourceId ? { projectSourceId: binding.reviewProjectSourceId } : {};
  let source: ProjectContextSourceResolutionV1 | undefined;
  if (sessionId && deps.sessionStatusGet) {
    const status = sessionStatus ?? await readReviewSessionStatusV1(ctx, sessionId, executeHostChild, true);
    source = status.projectContextSource;
  } else if (!sessionId && deps.projectWorkspaceRefs) {
    const project = ctx.workflowStartProject ?? (ctx.externalActionTarget?.kind === 'machine' ? ctx.externalActionTarget.project : undefined);
    const machineId = project?.machineId ?? resolveDetachedRunTargetMachineId(ctx) ?? ctx.agentStartContext?.baseline.machineId;
    const rows = await deps.projectWorkspaceRefs({ serverId, includeUsageProjects: true, actionId: 'review.start' }, ctx);
    if ('ok' in rows && rows.ok === false) throw createActionExecuteFailureError(rows);
    if (!('workspaceRefs' in rows)) throw new RpcError('invalid_action_output', 'invalid_action_output');
    const refs = rows.workspaceRefs.map(ref => WorkspaceRefV1Schema.parse(ref));
    const normalizeServerId = deps.resolveServerProfileScopeId;
    source = resolveSessionProjectContextSourceV1({ workspaceRefs: refs,
      resolution: resolveSessionProjectKeyV1({ machineId, path: project?.directory ?? cwd,
        ...(project && 'workspaceRefId' in project ? { workspaceId: project.workspaceRefId } : {}) }, ctx.serverIdentityId ?? serverId ?? '', refs,
        normalizeServerId ? { normalizeServerId: id => normalizeServerId(id) ?? '' } : {}) });
  }
  if (source?.kind === 'unavailable' && !readsOnlyNamed) throw createActionExecuteFailureError({ ok: false,
    errorCode: 'project_association_unavailable', error: 'project_association_unavailable',
    ...(source.failureCause ? { failureCause: source.failureCause } : {}) });
  if (source?.kind !== 'source') return {};
  const { sourceId } = source;
  // Whose Project it is decides who gets an encrypted Review's key. A failed read never stops the Review, but a Team
  // then can't open it until its author shares it, so the host's log says why.
  const input = { serverId: serverId ?? ctx.serverIdentityId ?? '', sourceId };
  try {
    const read = await (deps.projectSourcesRead?.(input, ctx)
      ?? deps.homeDomainAction?.({ actionId: PROJECT_SOURCE_READ_ACTION_ID_V1, input, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) }));
    const project = ProjectSourcesReadOutputV1Schema.safeParse(read).data;
    if (project?.ok) return { projectSourceId: sourceId, projectOwner: project.source.owner };
    throw createActionExecuteFailureError(parseActionExecuteFailure(read)
      ?? { ok: false, errorCode: project?.error ?? 'invalid_action_output', error: project?.error ?? 'invalid_action_output' });
  } catch (error) {
    try {
      deps.recordActionOutputDiagnostic?.({ source: 'action.review.project_owner', phase: 'action.review.project_owner', issues: [],
        failureCause: projectActionFailureCauseV1(error, 'action.review.project_owner', { allowUnknownErrorCode: false }) });
    } catch { /* Diagnostics cannot replace the Review start. */ }
    return { projectSourceId: sourceId };
  }
}

/** Retain the same Machine authority the Review's SCM operation uses. */
export async function resolveReviewComparisonTargetV1(deps: ActionExecutorDeps, ctx: ActionExecutorContext,
  sessionId: string | null, actionId: ActionId,
  executeHostChild: RoundActionInvocation['executeHostChild'], sessionStatus?: SessionStatusResult): Promise<ReviewRoundComparisonCaptureV1['target'] | undefined> {
  if (sessionId) {
    const knownMachineId = (sessionId === ctx.defaultSessionId ? ctx.defaultSessionMachineId : undefined)
      ?? await deps.resolveApiTokenGrantSessionMachineId?.({ actionId, sessionId, context: ctx });
    if (knownMachineId) return { kind: 'machine', machineId: knownMachineId };
    const status = sessionStatus ?? await readReviewSessionStatusV1(ctx, sessionId, executeHostChild);
    if (!status.session.machineId) throw new RpcError('workspace_unavailable', 'workspace_unavailable');
    return { kind: 'machine', machineId: status.session.machineId };
  }
  if (ctx.externalActionTarget?.kind === 'machine') return ctx.externalActionTarget;
  const machineId = ctx.executionRunTargetMachineId ?? ctx.agentStartContext?.baseline.machineId ?? ctx.defaultSessionMachineId;
  return machineId ? { kind: 'machine', machineId } : undefined;
}

const acceptedReviewReplayPlacement = Symbol('acceptedReviewReplayPlacement');
type ReviewComparisonPlacement = Readonly<{
  target: ReviewRoundComparisonCaptureV1['target'];
  input: Pick<ScmComparisonCaptureInput, 'cwd' | 'sessionId'>;
}>;
type ReviewReplayPlacementContext = ActionExecutorContext & {
  [acceptedReviewReplayPlacement]?: ReviewComparisonPlacement;
};

/** Improve's Workflow execution context comes from its admitted Project and origin Session. */
export function readAdmittedImprovePlacementV1(context: ActionExecutorContext): ReviewComparisonPlacement | undefined {
  const workspace = context.agentStartContext?.baseline;
  const sessionId = context.defaultSessionId;
  if (context.actionCaller?.kind !== 'workflowRun' || !workspace || !sessionId) return undefined;
  return { target: { kind: 'machine', machineId: workspace.machineId }, input: { cwd: workspace.directory, sessionId } };
}

export function withReviewComparisonPlacementV1(
  context: ActionExecutorContext, input: ReviewComparisonPlacement['input'], target: ReviewComparisonPlacement['target'],
): ReviewReplayPlacementContext {
  return { ...context, [acceptedReviewReplayPlacement]: { input, target } };
}

export function readAcceptedReviewReplayScmTargetV1(
  context: ReviewReplayPlacementContext, sessionId: string, cwd: unknown,
): ReviewRoundComparisonCaptureV1['target'] | undefined {
  const capture = context[acceptedReviewReplayPlacement];
  return capture && capture.input.sessionId === sessionId && capture.input.cwd === cwd
    ? capture.target : undefined;
}

type RoundActionInvocation = Readonly<{
  actionId: ActionId;
  deps: ActionExecutorDeps;
  ctx: ActionExecutorContext;
  data: unknown;
  executeHostChild: (actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
}>;

/** Open the saved operand as the admitted requester, through the Artifact revision owner. */
export async function readReviewDocumentEditionV1(subject: ReviewDocumentEditionRequestV1, ctx: ActionExecutorContext,
  executeHostChild: (actionId: typeof ARTIFACT_GET_ACTION_ID_V1, input: Readonly<{ artifactId: string; revision?: { bodyVersion: number } }>,
    context: ActionExecutorContext) => Promise<ActionExecuteResult>) {
  const loaded = await executeHostChild(ARTIFACT_GET_ACTION_ID_V1, {
    artifactId: subject.artifactId,
    ...(subject.bodyVersion === undefined ? {} : { revision: { bodyVersion: subject.bodyVersion } }),
  }, ctx);
  if (!loaded.ok) return loaded;
  const { artifact } = ArtifactActionOutputSchemasV1[ARTIFACT_GET_ACTION_ID_V1].parse(loaded.result);
  return materializeReviewDocumentEditionV1(subject, artifact ? { ...artifact, id: artifact.artifactId } : null, {
    serverId: ctx.serverIdentityId ?? ctx.externalActionExecutionAuthorization?.binding.serverIdentityId,
    signal: ctx.signal,
  });
}

async function readReviewCapture(inv: Pick<RoundActionInvocation, 'executeHostChild'>, request: ScmComparisonCaptureActionInput,
  context: ActionExecutorContext) {
  // A saved comparison is found through the caller's Session or computer. A command typed outside both means the Review's Session.
  const target = request.sessionId && !context.defaultSessionId && !context.externalActionTarget
    ? { ...context, defaultSessionId: request.sessionId } : context;
  const response = await inv.executeHostChild('scm.diffSummary.capture', request, target);
  if (!response.ok) throw createActionExecuteFailureError(response);
  const parsed = ScmComparisonCaptureActionOutputSchema.safeParse(response.result);
  if (!parsed.success) throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' });
  const captured = parsed.data;
  if (!captured.success) throw createActionExecuteFailureError(readActionFailureEnvelope({ ...captured, ok: false })!);
  return captured;
}

async function readReviewComparisonPage(inv: Pick<RoundActionInvocation, 'executeHostChild'>, request: ScmComparisonCaptureInput,
  context: ActionExecutorContext) {
  const captured = await readReviewCapture(inv, request, context);
  if (!('comparison' in captured)) throw new RpcError('invalid_action_output', 'invalid_action_output');
  return captured;
}

async function readReviewPullRequestHead(inv: Pick<RoundActionInvocation, 'executeHostChild'>, request: ScmComparisonCaptureInput,
  context: ActionExecutorContext): Promise<string | null> {
  const captured = await readReviewCapture(inv, { ...request, projection: { kind: 'pullRequestHead' } }, context);
  return 'observation' in captured ? captured.observation?.headOid ?? null : null;
}

export async function captureReviewComparisonV1(inv: Pick<RoundActionInvocation, 'ctx' | 'executeHostChild'>,
  request: ScmComparisonCaptureInput, context = inv.ctx,
  reviewInput?: Readonly<Record<string, unknown>>): Promise<ScmComparison> {
  const captured = await readReviewComparisonPage(inv, { ...request, projection: { kind: 'index' } }, context);
  const comparison = projectPreparedReviewComparisonV1(captured);
  if (!reviewInput || !captured.page?.nextCursor) return comparison;
  const paths = readCapturedReviewSelectedPathsV1(comparison, reviewInput);
  if (!paths?.length) return comparison;
  const files = new Map(comparison.inventory.files.map(file => [file.path, file]));
  for (const path of paths) {
    if (files.has(path)) continue;
    const retained = await readReviewComparisonPage(inv, { cwd: request.cwd, sessionId: request.sessionId,
      comparisonId: comparison.id, projection: { kind: 'index', path } }, context);
    if (retained.comparison.id !== comparison.id) throw new RpcError('invalid_action_output', 'invalid_action_output');
    const file = retained.comparison.inventory.files.find(entry => entry.path === path);
    if (file) files.set(path, file);
  }
  return { ...comparison, inventory: { ...comparison.inventory, files: [...files.values()] } };
}

async function captureReviewRange(inv: Pick<RoundActionInvocation, 'executeHostChild'>, request: ScmComparisonCaptureInput,
  context: ActionExecutorContext) {
  const captured = await readReviewComparisonPage(inv, { ...request, projection: { kind: 'index' } }, context);
  const { comparison, page: firstPage } = captured;
  if (!firstPage) return { comparison, scopeInventory: comparison.inventory };
  const { totalFiles } = firstPage;
  const files = [...comparison.inventory.files];
  let cursor = firstPage.nextCursor;
  while (cursor !== null) {
    if (cursor === 0 || cursor !== files.length || cursor >= totalFiles) throw new RpcError('baseline_unavailable', 'baseline_unavailable');
    const page = await readReviewComparisonPage(inv, { cwd: request.cwd, sessionId: request.sessionId,
      comparisonId: comparison.id, projection: { kind: 'index', cursor } }, context);
    if (page.comparison.id !== comparison.id || page.page?.totalFiles !== totalFiles || !page.comparison.inventory.files.length) {
      throw new RpcError('baseline_unavailable', 'baseline_unavailable');
    }
    files.push(...page.comparison.inventory.files);
    cursor = page.page.nextCursor;
  }
  if (files.length !== totalFiles) throw new RpcError('baseline_unavailable', 'baseline_unavailable');
  return { comparison: projectPreparedReviewComparisonV1(captured), scopeInventory: { ...comparison.inventory, files } };
}

/**
 * Reviewers receive the changed lines with the round: an Agent without a shell has no other way to
 * see them. The capture is already stored, so this is one read for all files. Whatever doesn't fit a
 * reviewer's input stays deferred, and a failed read leaves the index as it was.
 */
async function includeReviewChanges(inv: RoundActionInvocation, comparison: ScmComparison, selectedPaths: readonly string[],
  input: ReviewPrepareRoundInputV1, placement?: ReviewComparisonPlacement): Promise<ScmComparison> {
  const sessionId = placement?.input.sessionId ?? input.comparisonCapture?.sessionId ?? input.reviewInput.sessionId;
  const response = await inv.executeHostChild('scm.diffSummary.capture', { cwd: placement?.input.cwd ?? comparison.repository.rootPath,
    source: comparison.source, comparisonId: comparison.id, ...(sessionId ? { sessionId } : {}) }, inv.ctx);
  const captured = response.ok ? ScmComparisonCaptureActionOutputSchema.safeParse(response.result) : null;
  if (!captured?.success || !captured.data.success || !('comparison' in captured.data)
    || captured.data.comparison.id !== comparison.id) return comparison;
  const selected = new Set(selectedPaths);
  const evidence = new Map(captured.data.comparison.inventory.files.map(file => [file.path, file.evidence]));
  let remaining = MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES;
  return { ...comparison, inventory: { ...comparison.inventory, files: comparison.inventory.files.map(file => {
    const change = evidence.get(file.path);
    if (!change?.unifiedDiff || (selected.size > 0 && !selected.has(file.path))) return file;
    const bytes = utf8ByteLength(change.unifiedDiff);
    if (bytes > remaining) return file;
    remaining -= bytes;
    return { ...file, evidence: change };
  }) } };
}

async function listReviewComments(inv: RoundActionInvocation, input: ReviewCommentListActionRequestV1): Promise<unknown> {
  const response = await inv.executeHostChild('reviews.comments.list', input, inv.ctx);
  if (!response.ok) throw createActionExecuteFailureError(response);
  return response.result;
}

async function readRoundHistory(inv: RoundActionInvocation, input: ScmLogListRequest,
  context = inv.ctx): Promise<ScmLogListResponse> {
  const response = await inv.executeHostChild('scm.log.list', input, context);
  if (!response.ok) throw createActionExecuteFailureError(response);
  return ScmLogListResponseSchema.parse(response.result);
}

function readSettledImproveSourceRoundV1(review: ReviewArtifactV1 | null | undefined, caller: ActionExecutorContext['actionCaller']) {
  const source = caller?.kind === 'workflowRun' ? caller.reviewImproveSource : undefined;
  if (!source || review?.reviewId !== source.reviewId) return undefined;
  const round = readLatestReviewRoundForWorkflowV1(review, source.runId);
  return round && round.finishedAt !== null ? round : undefined;
}

/** An Improve correction uses its own Review round or the exact settled source accepted for its continuation. */
export function readImproveCorrectionRoundV1(review: ReviewArtifactV1 | null | undefined,
  binding: ReviewRoundBindingV1, caller: ActionExecutorContext['actionCaller']) {
  if (caller?.kind !== 'workflowRun' || review?.reviewId !== binding.reviewId) return undefined;
  const currentRound = review.rounds.find(round => round.ordinal === binding.roundOrdinal
    && round.runs.some(run => run.kind === 'workflow' && run.runId === caller.runId));
  if (currentRound) return currentRound;
  const settledSource = readSettledImproveSourceRoundV1(review, caller);
  return settledSource?.ordinal === binding.roundOrdinal ? settledSource : undefined;
}

export async function dispatchReviewRoundAction(inv: RoundActionInvocation): Promise<ActionExecuteResult | null> {
  if (inv.actionId === REVIEW_PREPARE_ROUND_ACTION_ID_V1) {
    const input = ReviewPrepareRoundInputV1Schema.parse(inv.data);
    const records = inv.deps.reviewRecords?.(inv.ctx);
    if (!records) return { ok: false, errorCode: 'review_record_unavailable', error: 'review_record_unavailable' };
    const caller = inv.ctx.actionCaller;
    const improve = input.reviewInput.then === 'improve';
    const improvePlacement = improve ? readAdmittedImprovePlacementV1(inv.ctx) : undefined;
    if (!input.afterCorrection && !input.previousCorrection && caller?.kind === 'workflowRun' && caller.reviewImproveSource
      && improve) {
      const reviewId = input.reviewRound.reviewId;
      const review = await records.read(reviewId, inv.ctx.signal);
      const round = readSettledImproveSourceRoundV1(review, caller);
      if (!round?.comparisonId || !improvePlacement) return { ok: false, errorCode: 'workspace_unavailable', error: 'workspace_unavailable' };
      return { ok: true, result: { reviewRound: { reviewId, roundOrdinal: round.ordinal } } };
    }
    if (input.afterCorrection || input.previousCorrection) {
      if (caller?.kind !== 'workflowRun' || !improve) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      }
      const previous = input.previousCorrection ?? input.reviewRound;
      const review = await records.read(previous.reviewId, inv.ctx.signal);
      const round = readImproveCorrectionRoundV1(review, previous, caller);
      if (!round?.comparisonId || !improvePlacement) return { ok: false, errorCode: 'workspace_unavailable', error: 'workspace_unavailable' };
      const context: ReviewReplayPlacementContext = { ...inv.ctx, externalActionTarget: improvePlacement.target,
        [acceptedReviewReplayPlacement]: improvePlacement };
      const before = await captureReviewComparisonV1(inv, { ...improvePlacement.input, comparisonId: round.comparisonId }, context, input.reviewInput);
      if (!before.endpoints.before || !before.endpoints.after) {
        return { ok: false, errorCode: 'scm_status_unavailable', error: 'scm_status_unavailable' };
      }
      const nextInput = {
        ...improvePlacement.input,
        source: { kind: 'workingTree', area: 'both', baseOid: before.endpoints.before },
      } satisfies ScmComparisonCaptureInput;
      const after = await captureReviewComparisonV1(inv, nextInput, context, input.reviewInput);
      if (!after.endpoints.after || after.inventory.state === 'unavailable') {
        return { ok: false, errorCode: 'scm_status_unavailable', error: 'scm_status_unavailable' };
      }
      if (after.endpoints.after === before.endpoints.after) {
        return { ok: true, result: { reviewRound: previous, unchanged: true } };
      }
      const prepared = await prepareReviewRoundV1({
        ...input, afterCorrection: true, reviewRound: previous, comparison: after, comparisonCapture: nextInput, previousRoundContext: {},
      }, {
        reviewRecords: records, comparisonTarget: improvePlacement.target, workflowRunId: caller.runId, startedAt: Date.now(),
        signal: inv.ctx.signal, captureComparison: request => captureReviewComparisonV1(inv, request, context, input.reviewInput),
        listComments: request => listReviewComments(inv, request),
      });
      return { ok: true, result: { ...prepared, comparison: await includeReviewChanges({ ...inv, ctx: context },
        after, prepared.scmReviewScope?.selectedPaths ?? [], input, improvePlacement) } };
    }
    const sourceSessionId = resolveSessionIdFromInput(input.reviewInput, inv.ctx);
    const previousRunId = readRecord(input.previousRoundContext).runId;
    const replaysComparison = !improve && typeof previousRunId === 'string' && input.reviewInput.scope !== 'repository';
    const previousReview = replaysComparison ? await records.read?.(input.reviewRound.reviewId, inv.ctx.signal) : undefined;
    // The accepted Review already knows which computer captured its Session's comparison.
    const previousCapture = typeof previousRunId === 'string'
      ? readLatestReviewRoundForWorkflowV1(previousReview, previousRunId)?.comparisonCapture : undefined;
    const replay = (previousCapture?.input.sessionId ?? null) === sourceSessionId ? previousCapture : undefined;
    const placement = improvePlacement ?? replay;
    const comparisonTarget = placement?.target ?? (input.previousRoundContext && input.reviewInput.scope !== 'repository'
      ? await resolveReviewComparisonTargetV1(inv.deps, inv.ctx, sourceSessionId, inv.actionId, inv.executeHostChild)
      : undefined);
    const historyContext = comparisonTarget ? { ...inv.ctx, externalActionTarget: comparisonTarget } : inv.ctx;
    const captureContext: ReviewReplayPlacementContext = placement
      ? { ...historyContext, [acceptedReviewReplayPlacement]: placement } : inv.ctx;
    const comparisonCapture = replay ? { ...replay.input, ...input.comparisonCapture, ...placement?.input }
      : input.comparisonCapture && placement ? { ...input.comparisonCapture, ...placement.input } : input.comparisonCapture;
    const replayInput = comparisonCapture ? { ...input, comparisonCapture } : input;
    const prepared = await prepareReviewRoundV1(replayInput, {
      reviewRecords: records, cwd: inv.ctx.agentStartContext?.baseline.directory,
      workflowRunId: inv.ctx.actionCaller?.kind === 'workflowRun' ? inv.ctx.actionCaller.runId : undefined,
      comparisonTarget,
      ...(previousReview ? { previousReview } : {}),
      bindTaskReturn: (subject, comparison) => bindReviewRoundTaskReturnV1(input.reviewRound.reviewId,
        subject, comparison, inv.ctx, inv.executeHostChild),
      startedAt: Date.now(), signal: inv.ctx.signal,
      // Names are copy: a Session that can't be read any more never stops a round.
      readReviewerIdentities: reviewInput => readReviewReviewerIdentitiesV1(reviewInput, inv.ctx, inv.executeHostChild)
        .catch(() => reviewReviewerIdentitiesForStartV1(reviewInput)),
      captureComparison: request => captureReviewComparisonV1(inv, request, captureContext, replayInput.reviewInput),
      captureRange: request => captureReviewRange(inv, request, captureContext),
      readPullRequestHead: request => readReviewPullRequestHead(inv, request, captureContext),
      readHistory: request => readRoundHistory(inv, replay ? { ...request, cwd: replay.input.cwd } : request, historyContext),
      listComments: request => listReviewComments(inv, request),
    });
    return { ok: true, result: prepared.comparison ? { ...prepared, comparison: await includeReviewChanges({ ...inv, ctx: captureContext }, prepared.comparison,
      prepared.scmReviewScope?.selectedPaths ?? [], input, placement) } : prepared };
  }
  if (inv.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1) {
    const input = ReviewNewRoundInputV1Schema.parse(inv.data);
    if ('reviewId' in input) {
      const records = inv.deps.reviewRecords?.(inv.ctx);
      if (!records) return { ok: false, errorCode: 'review_record_unavailable', error: 'review_record_unavailable' };
      const review = await records.read(input.reviewId, inv.ctx.signal);
      if (!review) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
      return { ok: true, result: await prepareReviewHumanRoundV1(review, {
        reviewRecords: records, startedAt: Date.now(), signal: inv.ctx.signal, scope: input.scope,
        subject: input.subject, readDocumentEdition: subject => readReviewDocumentEditionV1(subject, inv.ctx, inv.executeHostChild),
        bindTaskReturn: (subject, comparison) => bindReviewRoundTaskReturnV1(review.reviewId,
          subject, comparison, inv.ctx, inv.executeHostChild),
        workflowRunId: inv.ctx.actionCaller?.kind === 'workflowRun' ? inv.ctx.actionCaller.runId : undefined,
        captureComparison: (request, target) => captureReviewComparisonV1(inv, request, { ...inv.ctx, externalActionTarget: target }),
        captureRange: (request, target) => captureReviewRange(inv, request, { ...inv.ctx, externalActionTarget: target }),
        readPullRequestHead: (request, target) => readReviewPullRequestHead(inv, request, { ...inv.ctx, externalActionTarget: target }),
        readHistory: (request, target) => readRoundHistory(inv, request, { ...inv.ctx, externalActionTarget: target }),
      }) };
    }
    if ('sessionId' in input || 'target' in input) {
      const detached = 'target' in input;
      const sessionId = detached ? null : resolveSessionIdFromInput(input, inv.ctx);
      if (!detached && !sessionId) return { ok: false, errorCode: 'session_not_selected', error: 'session_not_selected' };
      const context = {
        ...inv.ctx,
        ...(detached ? {
          executionRunTargetMachineId: resolveDetachedRunTargetMachineId(inv.ctx),
          reviewNewRoundChoicesReceipt: input.reviewChoicesReceipt,
        } : {}),
      };
      const response = await inv.executeHostChild('execution.run.action', { sessionId, runId: input.runId,
        actionId: REVIEW_NEW_ROUND_ACTION_ID_V1, input: { ...(input.fresh === undefined ? {} : { fresh: input.fresh }),
          ...(input.reviewer === undefined ? {} : { reviewer: input.reviewer }),
          ...(input.scope === undefined ? {} : { scope: input.scope }),
          ...(input.subject === undefined ? {} : { subject: input.subject }),
          ...(input.continuedReviewId === undefined ? {} : { continuedReviewId: input.continuedReviewId }) } }, context);
      if (!response.ok) return response;
      const result = readReviewRunActionPayload(response.result);
      return readActionFailureEnvelope(result) ?? { ok: true, result };
    }
    const workflowInput = {
      runId: input.reviewerIds || input.tryItScope === 'failed_only' ? globalThis.crypto.randomUUID() : deriveReviewContinuationRunIdV1(input.runId, input.subject?.bodyVersion),
      // Replay admission opens the accepted program and inputs once at their owner.
      source: { kind: 'inline', definition: { blocks: ['replay'] }, replay: { runId: input.runId, intent: 'another_round',
        ...(input.subject ? { subject: input.subject } : {}),
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.tryItScope === 'failed_only' ? { tryItScope: input.tryItScope } : {}),
        ...(input.reviewerIds ? { reviewerIds: input.reviewerIds } : {}),
        ...(input.reviewers ? { reviewers: input.reviewers } : {}) } },
    };
    return await invokeHostReviewedChildV1({
      parent: { actionId: inv.actionId, input: StrictJsonValueSchema.parse(input) as JsonObject }, context: inv.ctx,
      // Prepared Workflow values are JSON; the existing issuer owns normalization.
      child: { action: 'workflow.run.start', role: 'workflow.run.start', input: workflowInput as JsonObject },
      execute: (childInput, context, childId) => inv.executeHostChild(childId, childInput, context),
    });
  }
  return null;
}
