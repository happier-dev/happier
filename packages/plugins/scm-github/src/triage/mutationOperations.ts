import type { GithubTriageInvocationContext } from './invocation.js';
import {
  createReviewCommentPublicationSettlementRequestV1,
  parseReviewCommentPublicationPlanV1,
  reviewCommentPublicationTargetMatchesV1,
  validateReviewCommentPublicationClaimAgainstPlanV1,
  type ReviewCommentPublicationPlanV1,
  type ReviewCommentClaimPublicationDispatchResponseV1,
  type ReviewCommentPublicationResultV1,
} from '@happier-dev/plugin-sdk/reviews';
import {
  TriageSourceCredentialInputsV1,
  type TriageSourceFailureV1, type TriageTaskFieldsV1, type TriageTaskWriteResultV1,
} from '@happier-dev/triage-protocol/v1';
import { GITHUB_PLUGIN_ID } from '../observations/githubProviderContracts.js';


import { admitGithubEntryInvocation } from './admission.js';
import { withGithubOperationOutcomeV1 } from './mutations/outcome.js';
import { editGithubPullRequest } from './mutations/pullRequestEdit.js';
export {
  addGithubClosingReferenceAction, removeGithubClosingReferenceAction,
  addGithubSubIssueAction, removeGithubSubIssueAction, reprioritizeGithubSubIssueAction,
  addGithubBlockedByAction, removeGithubBlockedByAction, addGithubBlockingAction, removeGithubBlockingAction,
  addGithubProjectItemAction, removeGithubProjectItemAction, setGithubProjectFieldAction, clearGithubProjectFieldAction,
} from './mutations/relationships.js';
export { setGithubEntryMilestoneAction, setGithubIssueTypeAction, lockGithubEntryAction, unlockGithubEntryAction } from './mutations/entryMetadata.js';
export { createGithubPendingReviewAction, submitGithubPendingReviewAction, deleteGithubPendingReviewAction, dismissGithubReviewAction } from './mutations/pendingReview.js';
export { restoreGithubPullRequestHeadBranchAction, deleteGithubPullRequestHeadBranchAction } from './mutations/pullRequestBranch.js';
export { transferGithubIssueAction, deleteGithubIssueAction, pinGithubIssueAction, unpinGithubIssueAction,
  subscribeGithubEntryAction, unsubscribeGithubEntryAction, revertGithubPullRequestAction } from './mutations/entryAdministration.js';
import {
  GithubPullRequestEditInputV1Schema,
  GithubPullRequestChangeBaseInputV1Schema,
  GithubPullRequestConvertToDraftInputV1Schema,
  GithubIssueAssigneeAddInputV1Schema,
  githubReviewPublicationCredential,
  GithubIssueAssigneeRemoveInputV1Schema,
  GithubIssueCloseInputV1Schema,
  GithubIssueCommentInputV1Schema,
  GithubCommentDeleteInputV1Schema,
  type GithubCommentDeleteResultV1,
  GithubCommentEditInputV1Schema,
  GithubCommentCreateInputV1Schema,
  GithubIssueLabelAddInputV1Schema,
  GithubIssueLabelRemoveInputV1Schema,
  GithubIssueReopenInputV1Schema,
  GithubPullRequestAddReviewersInputV1Schema,
  GithubPullRequestCloseInputV1Schema,
  GithubPullRequestMarkReadyInputV1Schema,
  GithubPullRequestMergeInputV1Schema,
  INVALID_GITHUB_MUTATION_INPUT as INVALID_INPUT_FAILURE,
  GithubPullRequestEnqueueInputV1Schema,
  GithubPullRequestDequeueInputV1Schema,
  GithubPullRequestAutoMergeSetInputV1Schema,
  GithubPullRequestReviewPublicationInputV1Schema,
  GithubPullRequestReviewCommentCreateInputV1Schema,
  GithubPullRequestRemoveReviewersInputV1Schema,
  GithubPullRequestReopenInputV1Schema,
  GithubPullRequestThreadResolutionInputV1Schema,
  GithubPullRequestThreadReplyInputV1Schema,
  GithubPullRequestUpdateBranchInputV1Schema,
  type GithubIssueDeltaResultV1,
  type GithubCommentEditResultV1,
  type GithubCommentCreateResultV1,
  type GithubPullRequestMarkReadyResultV1,
  type GithubPullRequestMergeResultV1,
  type GithubPullRequestNativeMergeResultV1,
  type GithubPullRequestReviewersResultV1,
  type GithubPullRequestStateResultV1,
  type GithubPullRequestThreadResolutionResultV1,
  type GithubPullRequestUpdateBranchResultV1,
  type GithubPullRequestReviewPublicationInputV1,
} from './mutations/contracts.js';
import { readIncludedGithubRepositoryKey } from './configuration.js';
import {
  addGithubIssueAssignees,
  addGithubIssueLabels,
  closeGithubIssue,
  createGithubIssue,
  editGithubIssue,
  publishGithubIssueComment,
  removeGithubIssueAssignees,
  removeGithubIssueLabel,
  reopenGithubIssue,
} from './mutations/issue.js';
import {
  closeGithubPullRequest,
  convertGithubPullRequestToDraft,
  markGithubPullRequestReady,
  mergeGithubPullRequest,
  enqueueGithubPullRequest,
  dequeueGithubPullRequest,
  setGithubPullRequestAutoMerge,
  publishGithubPullRequestReview,
  publishGithubPullRequestComment,
  reopenGithubPullRequest,
  updateGithubPullRequestBranch,
} from './mutations/pullRequest.js';
import {
  removeGithubPullRequestReviewers,
  requestGithubPullRequestReviewers,
} from './mutations/reviewers.js';
import { answerGithubReviewThread, setGithubReviewThreadResolution } from './mutations/reviewThread.js';
import { createGithubComment, deleteGithubComment, editGithubComment } from './mutations/comments.js';
import { openGithubTriageClient, resolveGithubTriageInstance } from './operations.js';
import { parseGithubRoutingToken } from './locator.js';
import { GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from './contribution.js';

function taskFieldsSupported(fields: TriageTaskFieldsV1, create: boolean): boolean {
  const capabilities = GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1.kinds.find((kind) => kind.id === 'issue')?.taskCapabilities;
  const allowed = (create ? capabilities?.createFields : capabilities?.editFields) ?? [];
  return Object.keys(fields).every((field) => allowed.some((supported) => supported === field));
}

function taskStateResult(result: Awaited<ReturnType<typeof closeGithubIssue>>): TriageTaskWriteResultV1 {
  if (result.kind === 'applied') return { kind: 'applied', observation: result.observation };
  if (result.kind === 'refused') return { kind: 'refused', reason: result.reason };
  return result;
}

/** Native Actions and optional Tasks roles bind these same configured-source handlers. */
export async function createGithubIssueAction(input: unknown, context: GithubTriageInvocationContext): Promise<TriageTaskWriteResultV1> {
  const parsed = TriageSourceCredentialInputsV1.create.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  if (request.kindId !== 'issue') return { kind: 'refused', reason: 'unsupported_kind' };
  if (request.placeId !== undefined || request.initialStatusId !== undefined) return { kind: 'refused', reason: 'unsupported_address' };
  if (!taskFieldsSupported(request.fields, true)) return { kind: 'refused', reason: 'unsupported_field' };
  const resolved = resolveGithubTriageInstance(request.instance);
  if (!resolved.ok) return failed(resolved.failure);
  const selection = resolved.configuration.selection;
  const scopeId = request.fields.scopeId ?? (selection.kind === 'selected' && selection.unitIds.length === 1 ? selection.unitIds[0] : undefined);
  const route = parseGithubRoutingToken(scopeId);
  if (scopeId === undefined || route === null) return { kind: 'refused', reason: 'scope_required' };
  if (readIncludedGithubRepositoryKey(resolved.configuration, scopeId) === null) return { kind: 'refused', reason: 'github_repository_not_included' };
  const opened = await openGithubTriageClient(request.instance, context);
  if (!opened.ok) return failed(opened.failure);
  return createGithubIssue({ route, fields: request.fields }, { client: opened.client, now: Date.now, signal: context.signal });
}

export async function editGithubIssueAction(input: unknown, context: GithubTriageInvocationContext): Promise<TriageTaskWriteResultV1> {
  const parsed = TriageSourceCredentialInputsV1.edit.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  if (!taskFieldsSupported(request.fields, false)) return { kind: 'refused', reason: 'unsupported_field' };
  const admitted = await admitGithubEntryInvocation({ instance: request.instance, localRef: request.localRef,
    routingToken: request.lastKnownLocator?.routingToken ?? '', admissibleKinds: ['issue'] }, context);
  if (!admitted.ok) return failed(admitted.failure);
  return editGithubIssue({ localRef: admitted.localRef, route: admitted.route, fields: request.fields },
    { client: admitted.client, now: Date.now, signal: admitted.signal });
}

export async function transitionGithubIssueAction(input: unknown, context: GithubTriageInvocationContext): Promise<TriageTaskWriteResultV1> {
  const parsed = TriageSourceCredentialInputsV1.transition.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  if ((request.fieldValues?.length ?? 0) > 0) return { kind: 'refused', reason: 'unsupported_field' };
  if (!['open', 'completed', 'not_planned'].includes(request.transitionId)) return { kind: 'refused', reason: 'unsupported_transition' };
  const admitted = await admitGithubEntryInvocation({ instance: request.instance, localRef: request.localRef,
    routingToken: request.lastKnownLocator?.routingToken ?? '', admissibleKinds: ['issue'] }, context);
  if (!admitted.ok) return failed(admitted.failure);
  const target = { localRef: admitted.localRef, route: admitted.route };
  const dependencies = { client: admitted.client, now: Date.now, signal: admitted.signal };
  return taskStateResult(request.transitionId === 'open'
    ? await reopenGithubIssue(target, dependencies)
    : await closeGithubIssue({ ...target, stateReason: request.transitionId === 'completed' ? 'completed' : 'not_planned' }, dependencies));
}

function publicationPlanTargetsRequest(
  request: Pick<GithubPullRequestReviewPublicationInputV1, 'instance' | 'localRef'>,
  plan: ReviewCommentPublicationPlanV1,
  expectedSubtarget: ReviewCommentPublicationPlanV1['target']['subtarget'] = null,
): boolean {
  return reviewCommentPublicationTargetMatchesV1(plan.target, {
    providerId: 'github',
    ...githubReviewPublicationCredential(request.instance.binding),
    sourceId: `${GITHUB_PLUGIN_ID}/github-forge`,
    localRef: request.localRef,
    subtarget: expectedSubtarget,
  });
}

async function claimPublicationPlan(
  plan: ReviewCommentPublicationPlanV1,
  signal: AbortSignal,
  context: GithubTriageInvocationContext,
) {
  const claim = await context.services.actions.execute(
    'reviews.comments.claimPublicationDispatch',
    plan,
    { signal },
  );
  return validateReviewCommentPublicationClaimAgainstPlanV1(plan, claim);
}

async function settlePublicationPlan(
  plan: ReviewCommentPublicationPlanV1,
  claim: ReviewCommentClaimPublicationDispatchResponseV1,
  result: ReviewCommentPublicationResultV1,
  signal: AbortSignal,
  context: GithubTriageInvocationContext,
): Promise<void> {
  await context.services.actions.execute(
    'reviews.comments.claimPublicationDispatch',
    createReviewCommentPublicationSettlementRequestV1(plan, claim, result),
    { signal },
  );
}

/**
 * The bound GitHub pull-request mutation Actions.
 *
 * Each is the whole vertical for ONE exact externally visible write. It validates
 * its own strict published input, admits the configured instance through the SAME
 * rule every read uses, resolves the route from current source evidence,
 * rematerializes that exact account inside one request closure, rereads the
 * provider entity before any effect, and returns the re-observed entity.
 *
 * UI, agent, MCP and CLI invoke the same native write through the shared host
 * approval policy. Non-safe danger levels and confirmation require approval
 * by default; the handler still validates the exact configured entry and current
 * provider state. There is no queue, no receipt, no
 * lease, no in-flight registry, and no retry timer: an ambiguous outcome is
 * reported as uncertain and the user decides, because a retry would re-decide
 * on their behalf against state they never saw.
 */

function failed(failure: TriageSourceFailureV1): Readonly<{
  kind: 'failed';
  failure: TriageSourceFailureV1;
}> {
  return Object.freeze({ kind: 'failed' as const, failure });
}

/**
 * The cross-field rule both reviewer deltas carry: `users` and `teams` are
 * independently optional and at least one must name somebody.
 *
 * "At least one of two optional fields" is a rule no single field schema can
 * express, so it lives here — before any admission, and therefore before any
 * outbound call. `null` means the request named nobody, which is rejected rather
 * than turned into a request for nobody.
 */
function namedReviewers(
  request: Readonly<{ users?: readonly string[]; teams?: readonly string[] }>,
): Readonly<{ users: readonly string[]; teams: readonly string[] }> | null {
  const users = request.users ?? [];
  const teams = request.teams ?? [];
  return users.length === 0 && teams.length === 0
    ? null
    : Object.freeze({ users, teams });
}

/**
 * Merges one pull request at the exact head the user acted on.
 *
 * The pinned head is passed straight to GitHub's own `sha` precondition and is
 * also compared against the fresh read: a head that moved refuses with the
 * currently observed entity and ZERO writes.
 */
export async function mergeGithubPullRequestAction(input: unknown, context: GithubTriageInvocationContext) {
  return withGithubOperationOutcomeV1(await runMergeGithubPullRequestAction(input, context));
}
async function runMergeGithubPullRequestAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubPullRequestMergeResultV1> {
  const parsed = GithubPullRequestMergeInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  if (request.preparedMessage !== undefined && (request.stripAgentCoAuthorTrailers !== true
    || request.commitTitle !== undefined || request.commitMessage !== undefined)) return failed(INVALID_INPUT_FAILURE);
  if (request.commitMessagePreview !== undefined && request.stripAgentCoAuthorTrailers !== true) return failed(INVALID_INPUT_FAILURE);

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    // An issue has no head, no merge and no mergeability. Answering for one would
    // be a different claim from "this write does not apply to this kind".
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await mergeGithubPullRequest({
    localRef: admitted.localRef,
    route: admitted.route,
    headRevision: request.headRevision,
    mergeMethod: request.mergeMethod,
    ...(request.baseBranch === undefined ? {} : { baseBranch: request.baseBranch }),
    ...(request.intent === 'withoutWaiting'
      ? { intent: request.intent, skippedRequirements: request.skippedRequirements }
      : request.intent === undefined ? {} : { intent: request.intent }),
    ...(request.commitTitle === undefined ? {} : { commitTitle: request.commitTitle }),
    ...(request.commitMessage === undefined ? {} : { commitMessage: request.commitMessage }),
    ...(request.stripAgentCoAuthorTrailers === undefined ? {} : { stripAgentCoAuthorTrailers: request.stripAgentCoAuthorTrailers }),
    ...(request.preparedMessage === undefined ? {} : { preparedMessage: request.preparedMessage }),
    ...(request.commitMessagePreview === undefined ? {} : { commitMessagePreview: request.commitMessagePreview }),
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

export async function enqueueGithubPullRequestAction(input: unknown, context: GithubTriageInvocationContext) {
  return withGithubOperationOutcomeV1(await runEnqueueGithubPullRequestAction(input, context));
}
async function runEnqueueGithubPullRequestAction(
  input: unknown, context: GithubTriageInvocationContext,
): Promise<GithubPullRequestNativeMergeResultV1> {
  const parsed = GithubPullRequestEnqueueInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({ ...request, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return failed(admitted.failure);
  return enqueueGithubPullRequest({ localRef: admitted.localRef, route: admitted.route,
    expectedHeadSha: request.expectedHeadSha },
  { client: admitted.client, now: Date.now, signal: admitted.signal });
}

export async function dequeueGithubPullRequestAction(input: unknown, context: GithubTriageInvocationContext) {
  return withGithubOperationOutcomeV1(await runDequeueGithubPullRequestAction(input, context));
}
async function runDequeueGithubPullRequestAction(
  input: unknown, context: GithubTriageInvocationContext,
): Promise<GithubPullRequestNativeMergeResultV1> {
  const parsed = GithubPullRequestDequeueInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({ ...request, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return failed(admitted.failure);
  return dequeueGithubPullRequest({ localRef: admitted.localRef, route: admitted.route },
    { client: admitted.client, now: Date.now, signal: admitted.signal });
}

export async function setGithubPullRequestAutoMergeAction(input: unknown, context: GithubTriageInvocationContext) {
  return withGithubOperationOutcomeV1(await runSetGithubPullRequestAutoMergeAction(input, context));
}
async function runSetGithubPullRequestAutoMergeAction(
  input: unknown, context: GithubTriageInvocationContext,
): Promise<GithubPullRequestNativeMergeResultV1> {
  const parsed = GithubPullRequestAutoMergeSetInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({ ...request, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return failed(admitted.failure);
  return setGithubPullRequestAutoMerge({ localRef: admitted.localRef, route: admitted.route,
    expectedHeadSha: request.expectedHeadSha, enabled: request.enabled,
    ...(request.mergeMethod === undefined ? {} : { mergeMethod: request.mergeMethod }) },
  { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/** Publishes one canonical multi-comment plan through GitHub's single review endpoint. */
export async function publishGithubPullRequestReviewAction(
  input: unknown,
  context: GithubTriageInvocationContext,
) {
  const parsed = GithubPullRequestReviewPublicationInputV1Schema.safeParse(input);
  if (!parsed.success) {
    return Object.freeze({
      kind: 'rejected' as const,
      reason: 'invalid_input' as const,
      failure: INVALID_INPUT_FAILURE,
    });
  }
  const request = parsed.data;
  let publicationPlan;
  try {
    publicationPlan = parseReviewCommentPublicationPlanV1(request.publicationPlan);
  } catch {
    return Object.freeze({
      kind: 'rejected' as const,
      reason: 'invalid_input' as const,
      failure: INVALID_INPUT_FAILURE,
    });
  }
  if (publicationPlan.verdict === null
    || !publicationPlanTargetsRequest(request, publicationPlan)) {
    return Object.freeze({
      kind: 'rejected' as const,
      reason: 'invalid_input' as const,
      failure: INVALID_INPUT_FAILURE,
    });
  }
  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) {
    return Object.freeze({
      kind: 'rejected' as const,
      reason: 'admission_failed' as const,
      failure: admitted.failure,
    });
  }
  return await publishGithubPullRequestReview({
    localRef: admitted.localRef,
    route: admitted.route,
    publicationPlan,
    claimPublicationDispatch: async () => await claimPublicationPlan(
      publicationPlan, admitted.signal, context,
    ),
    settlePublicationDispatch: async (claim, result) => await settlePublicationPlan(
      publicationPlan, claim, result, admitted.signal, context,
    ),
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

async function parsePublicationPlanOrReject(value: unknown): Promise<ReviewCommentPublicationPlanV1 | null> {
  try {
    return parseReviewCommentPublicationPlanV1(value);
  } catch {
    return null;
  }
}

/** Publishes one pinned canonical proposal as a standalone review comment. */
export async function createGithubPullRequestReviewCommentAction(
  input: unknown,
  context: GithubTriageInvocationContext,
) {
  const parsed = GithubPullRequestReviewCommentCreateInputV1Schema.safeParse(input);
  if (!parsed.success) return Object.freeze({ kind: 'rejected' as const, reason: 'invalid_input' as const, failure: INVALID_INPUT_FAILURE });
  const request = parsed.data;
  const publicationPlan = await parsePublicationPlanOrReject(request.publicationPlan);
  if (publicationPlan === null || !publicationPlanTargetsRequest(request, publicationPlan)) {
    return Object.freeze({ kind: 'rejected' as const, reason: 'invalid_input' as const, failure: INVALID_INPUT_FAILURE });
  }
  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return Object.freeze({ kind: 'rejected' as const, reason: 'admission_failed' as const, failure: admitted.failure });
  return await publishGithubPullRequestComment({
    localRef: admitted.localRef,
    route: admitted.route,
    publicationPlan,
    mode: 'create',
    claimPublicationDispatch: async () => await claimPublicationPlan(publicationPlan, admitted.signal, context),
    settlePublicationDispatch: async (claim, result) => await settlePublicationPlan(
      publicationPlan, claim, result, admitted.signal, context,
    ),
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/** Publishes one canonical proposal as a reply to one exact GraphQL review thread. */
export async function replyToGithubPullRequestThreadAction(
  input: unknown,
  context: GithubTriageInvocationContext,
) {
  const parsed = GithubPullRequestThreadReplyInputV1Schema.safeParse(input);
  if (!parsed.success) return Object.freeze({ kind: 'rejected' as const, reason: 'invalid_input' as const, failure: INVALID_INPUT_FAILURE });
  const request = parsed.data;
  const publicationPlan = await parsePublicationPlanOrReject(request.publicationPlan);
  if (publicationPlan === null || !publicationPlanTargetsRequest(request, publicationPlan, {
    kindId: 'review-thread',
    targetId: request.threadId,
  })) {
    return Object.freeze({ kind: 'rejected' as const, reason: 'invalid_input' as const, failure: INVALID_INPUT_FAILURE });
  }
  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return Object.freeze({ kind: 'rejected' as const, reason: 'admission_failed' as const, failure: admitted.failure });
  return await publishGithubPullRequestComment({
    localRef: admitted.localRef,
    route: admitted.route,
    publicationPlan,
    mode: 'reply',
    threadId: request.threadId,
    claimPublicationDispatch: async () => await claimPublicationPlan(publicationPlan, admitted.signal, context),
    settlePublicationDispatch: async (claim, result) => await settlePublicationPlan(
      publicationPlan, claim, result, admitted.signal, context,
    ),
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/** Publishes one canonical proposal into one exact issue conversation. */
export async function createGithubIssueCommentAction(
  input: unknown,
  context: GithubTriageInvocationContext,
) {
  const parsed = GithubIssueCommentInputV1Schema.safeParse(input);
  if (!parsed.success) return Object.freeze({ kind: 'rejected' as const, reason: 'invalid_input' as const, failure: INVALID_INPUT_FAILURE });
  const request = parsed.data;
  const publicationPlan = await parsePublicationPlanOrReject(request.publicationPlan);
  if (publicationPlan === null || !publicationPlanTargetsRequest(request, publicationPlan)) {
    return Object.freeze({ kind: 'rejected' as const, reason: 'invalid_input' as const, failure: INVALID_INPUT_FAILURE });
  }
  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['issue'],
  }, context);
  if (!admitted.ok) return Object.freeze({ kind: 'rejected' as const, reason: 'admission_failed' as const, failure: admitted.failure });
  return await publishGithubIssueComment({
    localRef: admitted.localRef,
    route: admitted.route,
    publicationPlan,
    claimPublicationDispatch: async () => await claimPublicationPlan(publicationPlan, admitted.signal, context),
    settlePublicationDispatch: async (claim, result) => await settlePublicationPlan(
      publicationPlan, claim, result, admitted.signal, context,
    ),
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/** Replaces only the requested PR title and/or description. */
export async function editGithubPullRequestAction(input: unknown, context: GithubTriageInvocationContext): Promise<GithubPullRequestStateResultV1> {
  const parsed = GithubPullRequestEditInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({ ...request, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return failed(admitted.failure);
  return editGithubPullRequest({ localRef: admitted.localRef, route: admitted.route, fields: {
    ...(request.title === undefined ? {} : { title: request.title }),
    ...(request.body === undefined ? {} : { body: request.body }),
  } }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

export async function changeGithubPullRequestBaseAction(input: unknown, context: GithubTriageInvocationContext): Promise<GithubPullRequestStateResultV1> {
  const parsed = GithubPullRequestChangeBaseInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({ ...request, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return failed(admitted.failure);
  return editGithubPullRequest({ localRef: admitted.localRef, route: admitted.route, fields: { base: request.baseBranch } },
    { client: admitted.client, now: Date.now, signal: admitted.signal });
}

export async function convertGithubPullRequestToDraftAction(input: unknown, context: GithubTriageInvocationContext): Promise<GithubPullRequestStateResultV1> {
  const parsed = GithubPullRequestConvertToDraftInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({ ...request, admissibleKinds: ['pull-request'] }, context);
  if (!admitted.ok) return failed(admitted.failure);
  return convertGithubPullRequestToDraft({ localRef: admitted.localRef, route: admitted.route },
    { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/** Closes one open pull request, leaving its branch and commits untouched. */
export async function closeGithubPullRequestAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubPullRequestStateResultV1> {
  const parsed = GithubPullRequestCloseInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await closeGithubPullRequest(
    { localRef: admitted.localRef, route: admitted.route },
    { client: admitted.client, now: Date.now, signal: admitted.signal },
  );
}

/** Reopens one closed, unmerged pull request. */
export async function reopenGithubPullRequestAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubPullRequestStateResultV1> {
  const parsed = GithubPullRequestReopenInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await reopenGithubPullRequest(
    { localRef: admitted.localRef, route: admitted.route },
    { client: admitted.client, now: Date.now, signal: admitted.signal },
  );
}

/**
 * Marks one draft pull request ready for review at the exact head the user saw.
 *
 * GitHub publishes no precondition for this transition, so the pin is enforced
 * here by read-compare-refuse: a head that moved refuses with the currently
 * observed entity and ZERO writes. The write's effect IS a notification fan-out,
 * and against a stale head it summons reviewers to code the user never saw.
 */
export async function markGithubPullRequestReadyAction(input: unknown, context: GithubTriageInvocationContext) {
  return withGithubOperationOutcomeV1(await runMarkGithubPullRequestReadyAction(input, context));
}
async function runMarkGithubPullRequestReadyAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubPullRequestMarkReadyResultV1> {
  const parsed = GithubPullRequestMarkReadyInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await markGithubPullRequestReady({
    localRef: admitted.localRef,
    route: admitted.route,
    headRevision: request.headRevision,
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/**
 * Updates one pull request's branch from its base, at the exact head the user saw.
 *
 * The pin is both compared against the fresh read and handed to GitHub's own
 * `expected_head_sha`. GitHub's `202` means it accepted the request, so an
 * accepted update the confirming read cannot yet observe settles as `pending`
 * rather than as success.
 */
export async function updateGithubPullRequestBranchAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubPullRequestUpdateBranchResultV1> {
  const parsed = GithubPullRequestUpdateBranchInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await updateGithubPullRequestBranch({
    localRef: admitted.localRef,
    route: admitted.route,
    headRevision: request.headRevision,
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/**
 * Requests review from exactly the named users and/or teams.
 *
 * `users` and `teams` are independently optional and at least one must carry a
 * name: "at least one of two optional fields" is a cross-field rule no single
 * field schema can express, so it is enforced here — before any admission, and
 * therefore before any outbound call. An empty request is rejected rather than
 * turned into a request for nobody.
 */
export async function addGithubPullRequestReviewersAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubPullRequestReviewersResultV1> {
  const parsed = GithubPullRequestAddReviewersInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const named = namedReviewers(request);
  if (named === null) return failed(INVALID_INPUT_FAILURE);

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await requestGithubPullRequestReviewers(
    { localRef: admitted.localRef, route: admitted.route, ...named },
    { client: admitted.client, now: Date.now, signal: admitted.signal },
  );
}

/**
 * Withdraws the review request from exactly the named users and/or teams.
 *
 * It is a separate Action from the addition rather than a direction field on it,
 * because the manifest is what classifies, confirms and describes a write. The
 * cross-field non-empty rule is the same one the addition enforces, and it is
 * enforced through the same helper so the two cannot drift into "one of them
 * accepts a request for nobody".
 */
export async function removeGithubPullRequestReviewersAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubPullRequestReviewersResultV1> {
  const parsed = GithubPullRequestRemoveReviewersInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const named = namedReviewers(request);
  if (named === null) return failed(INVALID_INPUT_FAILURE);

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await removeGithubPullRequestReviewers(
    { localRef: admitted.localRef, route: admitted.route, ...named },
    { client: admitted.client, now: Date.now, signal: admitted.signal },
  );
}

/**
 * Resolves or reopens one line-anchored review thread on this pull request.
 *
 * `resolved` is the state the caller wants, not a verb, which is what makes this
 * ONE idempotent Action rather than two: a second call converges on the same
 * state instead of creating a second object. Both directions exist because both
 * are real — a thread resolved by mistake has to be reopenable.
 *
 * The admitted route and entry are not decoration here. A thread node id is
 * opaque and GLOBAL, so the Action's own read proves the thread hangs on THIS
 * pull request before anything is written, and a thread on another entry or
 * another repository is refused with zero mutations.
 */
export async function setGithubPullRequestThreadResolutionAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubPullRequestThreadResolutionResultV1> {
  const parsed = GithubPullRequestThreadResolutionInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    // A review thread hangs on a pull request's diff. An issue has none, so this
    // write does not apply to one at all.
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await setGithubReviewThreadResolution({
    localRef: admitted.localRef,
    route: admitted.route,
    threadId: request.threadId,
    resolved: request.resolved,
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/** Posts one new conversation comment on this issue or pull request, or one answer in a review thread. */
export async function createGithubCommentAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubCommentCreateResultV1> {
  const parsed = GithubCommentCreateInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    // A review thread hangs on a pull request's diff; an issue has none.
    admissibleKinds: request.threadId === undefined ? ['issue', 'pull-request'] : ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);
  const dependencies = { client: admitted.client, now: Date.now, signal: admitted.signal };
  return request.threadId === undefined
    ? await createGithubComment({ localRef: admitted.localRef, route: admitted.route, body: request.body }, dependencies)
    : await answerGithubReviewThread({ localRef: admitted.localRef, threadId: request.threadId, body: request.body }, dependencies);
}

/** Edits one existing comment body on this entry; GitHub decides who may. */
export async function editGithubCommentAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubCommentEditResultV1> {
  const parsed = GithubCommentEditInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    // A conversation comment hangs on an issue or a pull request; line comments
    // and review summaries exist only on a pull request.
    admissibleKinds: request.target.kind === 'issue-comment' ? ['issue', 'pull-request'] : ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);
  return await editGithubComment({
    localRef: admitted.localRef,
    route: admitted.route,
    target: request.target,
    body: request.body,
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/** Deletes one own comment on the exact admitted entry. */
export async function deleteGithubCommentAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubCommentDeleteResultV1> {
  const parsed = GithubCommentDeleteInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: request.target.kind === 'issue-comment' ? ['issue', 'pull-request'] : ['pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);
  return await deleteGithubComment({ localRef: admitted.localRef, route: admitted.route, target: request.target },
    { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/* --------------------------------------------------------------- issue writes */

/**
 * The bound GitHub ISSUE mutation Actions.
 *
 * They admit `issue` and only `issue`. A pull request is an issue to some of
 * GitHub's own endpoints, but these writes are offered on an issue and answer for
 * an issue — closing a pull request through the issue transition would skip the
 * merged/state reasoning the pull-request Action owns, so the kind is refused
 * before any outbound call rather than quietly served.
 *
 * None carries a head pin. An issue has no head, so pinning one would add a
 * failure mode protecting no invariant.
 */

/**
 * Closes one open issue with the reason the caller chose.
 *
 * `stateReason` is required by the published input and is never defaulted here.
 * GitHub shows "closed as completed" and "closed as not planned" differently to
 * everyone watching the issue, so choosing one publishes a claim the person did
 * not make.
 */
export async function closeGithubIssueAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubPullRequestStateResultV1> {
  const parsed = GithubIssueCloseInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['issue'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await closeGithubIssue({
    localRef: admitted.localRef,
    route: admitted.route,
    stateReason: request.stateReason,
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/** Reopens one closed issue. GitHub owns the `reopened` reason itself. */
export async function reopenGithubIssueAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubPullRequestStateResultV1> {
  const parsed = GithubIssueReopenInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['issue'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await reopenGithubIssue(
    { localRef: admitted.localRef, route: admitted.route },
    { client: admitted.client, now: Date.now, signal: admitted.signal },
  );
}

/**
 * The four exact issue deltas.
 *
 * Each validates its own strict published input — non-empty, unique, and for
 * assignees at most the ten GitHub itself accepts — and then dispatches GitHub's
 * own native add/remove endpoint. None of them can express a desired full set,
 * so a concurrent unrelated addition is never silently dropped.
 */
export async function addGithubIssueAssigneesAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubIssueDeltaResultV1> {
  const parsed = GithubIssueAssigneeAddInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['issue', 'pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await addGithubIssueAssignees({
    localRef: admitted.localRef,
    route: admitted.route,
    usernames: request.usernames,
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

export async function removeGithubIssueAssigneesAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubIssueDeltaResultV1> {
  const parsed = GithubIssueAssigneeRemoveInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['issue', 'pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await removeGithubIssueAssignees({
    localRef: admitted.localRef,
    route: admitted.route,
    usernames: request.usernames,
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

export async function addGithubIssueLabelsAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubIssueDeltaResultV1> {
  const parsed = GithubIssueLabelAddInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['issue', 'pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await addGithubIssueLabels({
    localRef: admitted.localRef,
    route: admitted.route,
    labels: request.labels,
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}

/**
 * Removes exactly ONE label, because GitHub's native single-label delete is
 * single-label. The alternatives replace or clear the whole set, which is
 * authority this Action does not have.
 */
export async function removeGithubIssueLabelAction(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubIssueDeltaResultV1> {
  const parsed = GithubIssueLabelRemoveInputV1Schema.safeParse(input);
  if (!parsed.success) return failed(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['issue', 'pull-request'],
  }, context);
  if (!admitted.ok) return failed(admitted.failure);

  return await removeGithubIssueLabel({
    localRef: admitted.localRef,
    route: admitted.route,
    label: request.label,
  }, { client: admitted.client, now: Date.now, signal: admitted.signal });
}
