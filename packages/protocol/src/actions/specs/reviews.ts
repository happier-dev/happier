import { containsStartThatChangesAccount } from './accountChangingInput.js';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from '../actionIdsReviewHumanV1.js';
import { ReviewHumanGetInputV1Schema, ReviewHumanActionStateV1Schema, ReviewReviewersSetInputV1Schema, ReviewVerdictActionInputV1Schema, ReviewVerdictSubmitInputV1Schema } from '../../reviews/reviewHumanV1.js';
import { ReviewTryItComparisonAddressV1Schema, ReviewTryItComparisonLinkV1Schema, ReviewTryItComparisonStartV1Schema } from '../../reviews/reviewTryItV1.js';
import { ReviewBeforeAfterReadV1Schema } from '../../reviews/reviewBeforeAfterV1.js';
import { REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1,
  WORKFLOW_RUN_GET_ACTION_ID_V1 } from '../actionIds.js';
import { ReviewListRequestV1Schema, ReviewListResponseV1Schema, ReviewGetRequestV1Schema, ReviewGetResponseV1Schema, ReviewHistoryRequestV1Schema, ReviewHistoryResponseV1Schema } from '../../reviews/reviewListV1.js';
import { REVIEW_CREATION_AUDIENCE_PATH_V1, ReviewCreationAudienceRequestV1Schema, ReviewCreationAudienceV1Schema } from '../../reviews/reviewCreationAudienceV1.js';
import { ReviewPublicationPreviewInputV1Schema, ReviewPublicationPreviewOutputV1Schema } from '../../reviews/reviewPublicationPreviewV1.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { selectTeamCredentialSourcesForApproval } from './teamCredentialApproval.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { describeEditedReviewApplyChild, ReviewFindingsApplyInputV1Schema, ReviewFindingsApplyResultV1Schema } from '../../reviews/reviewApplyV1.js';
import { projectSessionSpawnedEffectV1 } from '../../sessions/creation/sessionSpawnNewResultV1.js';
import { projectSessionMessageSentEffectV1 } from '../../sessions/messages/sessionInputAdmission.js';
import { projectSessionAllowedRunFanout, projectSessionAllowedRunStart, reviewStartCompletion, reviewWalkthroughCompletion } from './executionRunCompletion.js';
import { REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1, ReviewEngineIdSchema, ReviewStartInputFieldsSchema, ReviewStartInputSchema } from '../../reviews/reviewStart.js';
import { ReviewEngineProfileSelectionSchema, ReviewEngineScopeSchema } from '../../reviews/reviewEngines.js';
import { ReviewWalkthroughInputSchema, ReviewExplainFindingsInputSchema } from '../../reviews/reviewNarration.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import type { PreNormalizedActionSpec } from './definition.js';
import { sessionAllowedReceipt } from '../executor/sessionAllowedOutcome.js';
import { projectSessionAllowedWorkflowStart } from './workflows.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { redactObservationInputPaths } from './observationRedaction.js';
import { resolveExecutionRunMachineRuntimeDemand } from '../executor/sessionScope.js';
import { readOnlyExecutionRunPermissionFieldV1 } from '../executionRunActionPermissionMode.js';
import { ReviewPrepareRoundInputV1Schema, ReviewPreparedRoundV1Schema, ReviewSettleRoundInputV1Schema,
  ReviewNewRoundInputV1Schema, ReviewNewRoundResultV1Schema, ReviewSettledRoundV1Schema } from '../../reviews/reviewRoundActionsV1.js';
import { MachineTargetV1Schema } from '../../machines/machineAccessV1.js';
import { resolveReviewExecutionPlacementForInput } from '../executor/reviewEngineInventoryTarget.js';
import { REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1, REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1, REVIEW_ENGINES_LIST_ACTION_ID_V1, REVIEW_IMPORT_ACTION_ID_V1, REVIEW_PREPARE_ROUND_ACTION_ID_V1, REVIEW_SETTLE_ROUND_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1 } from '../actionIds.js';

export const REVIEW_QA_SLASH_TOKEN_V1 = '/qa';

function reviewStartUsesSavedSignIn(input: unknown): boolean {
  const { steps, habitTryIt } = readRecord(input);
  const usesSavedSignIn = (tryIt: unknown) => typeof readRecord(readRecord(tryIt).signIn).profileId === 'string';
  const habitTarget = readRecord(readRecord(habitTryIt).tryIt);
  return typeof readRecord(habitTarget.app).url === 'string' && usesSavedSignIn(habitTarget)
    || Array.isArray(steps) && steps.some(value => {
      const step = readRecord(value);
      return step.kind === 'try' && usesSavedSignIn(step.tryIt);
    });
}

const ReviewImportInputSchema = lazyZodSchema(() => z.strictObject({
  engineId: ReviewEngineIdSchema,
  document: z.string().check(z.minLength(1)),
  cwd: ReviewStartInputFieldsSchema.shape.cwd,
  machine: z.optional(MachineTargetV1Schema),
}));

/** Change and base selection only apply when a Review reads changes, not the whole repository. */
const REVIEW_SCOPE_IS_CHANGES = { op: 'not', predicate: { op: 'eq', path: 'scope', value: 'repository' } } as const;

function resolveReviewNewRoundExecutionPlacementForInput(input: unknown): 'account' | 'session' | 'machine' {
  return typeof readRecord(input).reviewId === 'string'
    ? 'account' : typeof readRecord(input).sessionId === 'string' ? 'session' : 'machine';
}

function createReviewActionSpecs(): readonly [
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_HUMAN_ACTION_IDS_V1.get; readonly approval: { readonly result: 'required' }; readonly requiredAuthority: 'account_automation'; readonly inputSchema: typeof ReviewHumanGetInputV1Schema; readonly outputSchema: typeof ReviewHumanActionStateV1Schema },
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_HUMAN_ACTION_IDS_V1.setReviewers; readonly approval: { readonly result: 'required' }; readonly requiredAuthority: 'account_automation'; readonly inputSchema: typeof ReviewReviewersSetInputV1Schema; readonly outputSchema: typeof ReviewHumanActionStateV1Schema },
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict; readonly approval: { readonly result: 'required' }; readonly requiredAuthority: 'present_user'; readonly inputSchema: typeof ReviewVerdictActionInputV1Schema; readonly outputSchema: typeof ReviewHumanActionStateV1Schema },
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_PREPARE_ROUND_ACTION_ID_V1; readonly approval: { readonly result: 'optional'; readonly flow: 'deferred' }; readonly inputSchema: typeof ReviewPrepareRoundInputV1Schema; readonly outputSchema: typeof ReviewPreparedRoundV1Schema },
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_SETTLE_ROUND_ACTION_ID_V1; readonly approval: { readonly result: 'optional'; readonly flow: 'deferred' }; readonly inputSchema: typeof ReviewSettleRoundInputV1Schema; readonly outputSchema: typeof ReviewSettledRoundV1Schema },
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_NEW_ROUND_ACTION_ID_V1; readonly approval: { readonly result: 'optional'; readonly flow: 'deferred' }; readonly inputSchema: typeof ReviewNewRoundInputV1Schema; readonly outputSchema: typeof ReviewNewRoundResultV1Schema },
  PreNormalizedActionSpec & { readonly id: 'reviews.list'; readonly approval: { readonly result: 'required' }; readonly requiredAuthority: 'account_automation'; readonly inputSchema: typeof ReviewListRequestV1Schema; readonly outputSchema: typeof ReviewListResponseV1Schema },
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1; readonly approval: { readonly result: 'optional'; readonly flow: 'deferred' }; readonly inputSchema: typeof ReviewTryItComparisonStartV1Schema; readonly outputSchema: typeof ReviewTryItComparisonLinkV1Schema },
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1; readonly approval: { readonly result: 'required' }; readonly inputSchema: typeof ReviewTryItComparisonAddressV1Schema; readonly outputSchema: typeof ReviewBeforeAfterReadV1Schema },
  PreNormalizedActionSpec & { readonly id: 'review.get'; readonly approval: { readonly result: 'required' }; readonly requiredAuthority: 'account_automation'; readonly inputSchema: typeof ReviewGetRequestV1Schema; readonly outputSchema: typeof ReviewGetResponseV1Schema },
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1; readonly approval: { readonly result: 'required' }; readonly requiredAuthority: 'account_automation'; readonly inputSchema: typeof ReviewPublicationPreviewInputV1Schema; readonly outputSchema: typeof ReviewPublicationPreviewOutputV1Schema },
  PreNormalizedActionSpec & { readonly id: 'review.history.list'; readonly approval: { readonly result: 'required' }; readonly requiredAuthority: 'account_automation'; readonly inputSchema: typeof ReviewHistoryRequestV1Schema; readonly outputSchema: typeof ReviewHistoryResponseV1Schema },
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1; readonly approval: { readonly result: 'required' }; readonly requiredAuthority: 'account_automation'; readonly inputSchema: typeof ReviewCreationAudienceRequestV1Schema; readonly outputSchema: typeof ReviewCreationAudienceV1Schema },
  PreNormalizedActionSpec & { readonly id: 'review.start'; readonly approval: { readonly result: 'optional'; readonly flow: 'deferred' }; readonly inputSchema: typeof ReviewStartInputSchema; readonly outputSchema: typeof StrictJsonValueSchema },
  PreNormalizedActionSpec & { readonly id: typeof REVIEW_IMPORT_ACTION_ID_V1; readonly approval: { readonly result: 'optional'; readonly flow: 'deferred' }; readonly inputSchema: typeof ReviewImportInputSchema; readonly outputSchema: typeof StrictJsonValueSchema },
  PreNormalizedActionSpec & { readonly id: 'review.apply'; readonly approval: { readonly result: 'optional'; readonly flow: 'deferred' }; readonly inputSchema: typeof ReviewFindingsApplyInputV1Schema; readonly outputSchema: typeof ReviewFindingsApplyResultV1Schema },
  PreNormalizedActionSpec & { readonly id: 'review.walkthrough'; readonly approval: { readonly result: 'optional'; readonly flow: 'deferred' }; readonly inputSchema: typeof ReviewWalkthroughInputSchema; readonly outputSchema: typeof StrictJsonValueSchema },
  PreNormalizedActionSpec & { readonly id: 'review.explain_findings'; readonly approval: { readonly result: 'optional'; readonly flow: 'deferred' }; readonly inputSchema: typeof ReviewExplainFindingsInputSchema; readonly outputSchema: typeof StrictJsonValueSchema },
] {
  return Object.freeze([
// Imports added to existing specs/reviews.ts; canonical Action-id constants live in actionIds.ts.
{
  id: REVIEW_HUMAN_ACTION_IDS_V1.get, executionPlacement: 'account', requiredAuthority: 'account_automation',
  approval: { result: 'required' }, title: 'Read requested reviewers and verdicts', safety: 'safe', sideEffectClass: 'read',
  description: 'Read the authorized Review’s requested people, round verdict history and needs-you facts.',
  placements: [], surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false },
  bindings: { mcpToolName: 'review_human_get', voiceClientToolName: 'review_human_get' },
  serverTransport: { method: 'GET', path: '/v1/reviews/:reviewId/human' },
  cli: { acceptsServerId: true, commands: [{ path: ['review', 'human', 'get'], visibility: 'canonical' }] },
  inputHints: { description: 'See who was asked to review, their verdicts and what still needs your attention.', fields: [{ path: 'reviewId', title: 'Review', widget: 'text', required: true }] },
  inputSchema: ReviewHumanGetInputV1Schema, outputSchema: ReviewHumanActionStateV1Schema,
} satisfies PreNormalizedActionSpec,
{
  id: REVIEW_HUMAN_ACTION_IDS_V1.setReviewers, executionPlacement: 'account', requiredAuthority: 'account_automation',
  approval: { result: 'required' }, title: 'Set requested reviewers', safety: 'safe', sideEffectClass: 'external', changesAccount: false,
  description: 'Request people, Teams or Groups for this round. Requires Edit; requesting creates no access grant.',
  placements: [], surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false },
  bindings: { mcpToolName: 'review_reviewers_set', voiceClientToolName: 'review_reviewers_set' },
  serverTransport: { method: 'POST', path: '/v1/reviews/:reviewId/reviewers' },
  cli: { acceptsServerId: true, commands: [{ path: ['review', 'reviewers', 'set'], visibility: 'canonical' }] },
  inputHints: { description: 'Request review from people, Teams or Groups with the required access. Requests do not share the Review.', fields: [{ path: 'reviewId', title: 'Review', widget: 'text', required: true },
    { path: 'roundOrdinal', title: 'Round', widget: 'integer', required: true },
    { path: 'reviewers', title: 'Requested reviewers', widget: 'json', required: true }] },
  inputSchema: ReviewReviewersSetInputV1Schema, outputSchema: ReviewHumanActionStateV1Schema,
} satisfies PreNormalizedActionSpec,
{
  id: REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict, executionPlacement: 'account', requiredAuthority: 'present_user',
  approval: { result: 'required' }, title: 'Submit your verdict', safety: 'safe', sideEffectClass: 'external', changesAccount: false,
  description: 'Answer a review request as yourself. View access and a request for you are required.',
  placements: [], surfaces: { ui: true, cli: true, agent: false, mcp: false, voice: false, rpc: false },
  serverTransport: { method: 'POST', path: '/v1/reviews/:reviewId/verdicts', inputSchema: ReviewVerdictSubmitInputV1Schema },
  cli: { acceptsServerId: true, commands: [{ path: ['review', 'verdict', 'submit'], visibility: 'canonical' }] },
  inputHints: { fields: [{ path: 'reviewId', title: 'Review', widget: 'text', required: true },
    { path: 'roundOrdinal', title: 'Round', widget: 'integer', required: true },
    { path: 'verdict', title: 'Verdict', widget: 'select', required: true, options: [
      { value: 'approve', label: 'Approve' }, { value: 'request_changes', label: 'Request changes' }, { value: 'comment', label: 'Comment' }] },
    { path: 'body', title: 'Comment', widget: 'textarea' }] },
  inputSchema: ReviewVerdictActionInputV1Schema, outputSchema: ReviewHumanActionStateV1Schema,
} satisfies PreNormalizedActionSpec,

  {
    id: REVIEW_PREPARE_ROUND_ACTION_ID_V1, executionPlacement: 'session', approval: { result: 'optional', flow: 'deferred' },
    title: 'Prepare Review round', safety: 'safe', sideEffectClass: 'external', changesAccount: containsStartThatChangesAccount, placements: [],
    description: 'Consume the admitted first round or prepare the next round and capture its comparison before reviewers run.',
    inputHints: { description: 'Capture the current comparison for the upcoming round before reviewers begin.', fields: [], },
    surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false },
    bindings: { mcpToolName: 'review_prepare_round', voiceClientToolName: 'review_prepare_round' },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'prepare-round'], visibility: 'canonical' }] },
    inputSchema: ReviewPrepareRoundInputV1Schema, outputSchema: ReviewPreparedRoundV1Schema,
    sessionAllowedOutcome(result) {
      if (!result.ok) return undefined;
      const output = ReviewPreparedRoundV1Schema.safeParse(result.result);
      // Preparing the reviewers supplies their Run lineage. A bare binding only reuses a prior round.
      return output.success && !output.data.unchanged && output.data.retryFromRuns !== undefined ? 'done' : undefined;
    },
  } satisfies PreNormalizedActionSpec,
  {
    id: REVIEW_SETTLE_ROUND_ACTION_ID_V1, executionPlacement: 'session', approval: { result: 'optional', flow: 'deferred' },
    title: 'Finish Review round', safety: 'safe', sideEffectClass: 'external', changesAccount: false, placements: [],
    description: 'Settle one admitted Review round from its host-published reviewer outcomes.',
    inputHints: { description: 'Finish the round using the results submitted by its reviewers.', fields: [], },
    surfaces: { ui: false, cli: false, agent: false, mcp: false, voice: false, rpc: false },
    inputSchema: ReviewSettleRoundInputV1Schema, outputSchema: ReviewSettledRoundV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: REVIEW_NEW_ROUND_ACTION_ID_V1, executionPlacement: 'session', approval: { result: 'optional', flow: 'deferred' },
    executionPlacements: ['account', 'session', 'machine'],
    executionPlacementForInput: resolveReviewNewRoundExecutionPlacementForInput,
    requesterAccountContentDemandForInput: input => {
      const placement = resolveReviewNewRoundExecutionPlacementForInput(input);
      return placement === 'session' ? 'own-account' : placement === 'machine';
    },
    title: 'New Review round', safety: 'safe', sideEffectClass: 'external', changesAccount: containsStartThatChangesAccount, placements: [],
    description: 'Review current code in the same Review, reusing the accepted workflow or retained native reviewer, or with another Agent or model in a reviewer\'s place.',
    inputHints: { description: 'Review the current code again in the existing Review using its saved workflow or reviewer. For an app test workflow, set tryItScope to failed_only to retry failed and blocked expectations, or everything to repeat the whole test. To let another Agent or model review, for example after a usage limit, pass reviewer (one native reviewer) or reviewers by reviewer id (a workflow) as { kind: "engine", engineId, modelId }.', fields: [], },
    surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false },
    bindings: { mcpToolName: 'review_new_round', voiceClientToolName: 'review_new_round' },
    // The same own work as Review start and `execution.run.action`, which this signed root stands for.
    originalExecution: { machineAdmission: 'requester_own_work' },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'new-round'], visibility: 'canonical' }] },
    inputSchema: ReviewNewRoundInputV1Schema, outputSchema: ReviewNewRoundResultV1Schema,
    sessionAllowedOutcome: sessionAllowedReceipt(ReviewNewRoundResultV1Schema, receipt =>
      projectSessionAllowedWorkflowStart(receipt) ?? projectSessionAllowedRunStart(receipt)),
  } satisfies PreNormalizedActionSpec,
  {
    id: 'reviews.list', executionPlacement: 'account', requiredAuthority: 'account_automation',
    approval: { result: 'required' }, title: 'List Reviews', safety: 'safe', sideEffectClass: 'read',
    description: 'Read one authorized Review metadata page. Continue only when another page is explicitly requested. No Review bodies are read.',
    placements: [], surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false },
    bindings: { mcpToolName: 'reviews_list', voiceClientToolName: 'reviews_list' },
    serverTransport: { method: 'POST', path: '/v1/reviews/list' },
    cli: { acceptsServerId: true, commands: [{ path: ['reviews', 'list'], visibility: 'canonical' }] },
    inputHints: { description: 'See the Reviews you can access without opening their findings and discussion.', fields: [{ path: 'limit', title: 'Page size', widget: 'integer', required: true },
      { path: 'cursor', title: 'Page cursor', widget: 'text' },
      { path: 'projectSourceId', title: 'Project source', widget: 'text' },
      { path: 'needsDecision', title: 'Needs a decision', widget: 'boolean' }] },
    inputSchema: ReviewListRequestV1Schema, outputSchema: ReviewListResponseV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    sessionAllowedOutcome: false,
    id: REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, executionPlacement: 'machine', safety: 'safe', sideEffectClass: 'write', changesAccount: false,
    approval: { result: 'optional', flow: 'deferred' }, title: 'Start Review comparison',
    description: 'Replay the tester’s captured steps against the supplied base address.',
    approvalPolicy: { agentDefaultForInput: () => true },
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
    machineRuntimeDemandForInput: (_input, context) => context.externalActionTarget?.kind === 'machine'
      ? { target: context.externalActionTarget, serverId: context.serverId ?? undefined, activation: 'accepted-input' } : null,
    requesterAccountContentDemandForInput: () => true,
    placements: [], surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: false, rpc: false },
    bindings: { mcpToolName: 'review_try_it_compare_start' },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'try-it', 'compare', 'start'], visibility: 'canonical' }] },
    executionChildEffects: [WORKFLOW_RUN_START_ACTION_ID_V1],
    inputSchema: ReviewTryItComparisonStartV1Schema, outputSchema: ReviewTryItComparisonLinkV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1, returnsContent: 'none', executionPlacement: 'account', requiredAuthority: 'account_automation',
    approval: { result: 'required' }, title: 'Read Review comparison', safety: 'safe', sideEffectClass: 'read',
    description: 'Read the tester’s paired before and after moments.',
    requesterAccountContentDemandForInput: () => true,
    placements: [], surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: false, rpc: false },
    bindings: { mcpToolName: 'review_try_it_compare_get' },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'try-it', 'compare', 'get'], visibility: 'canonical' }] },
    executionChildEffects: [WORKFLOW_RUN_GET_ACTION_ID_V1, 'workflow.run.invocations.list', 'workflow.run.invocations.get'],
    inputSchema: ReviewTryItComparisonAddressV1Schema, outputSchema: ReviewBeforeAfterReadV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'review.get', returnsContent: 'none', executionPlacement: 'account', requiredAuthority: 'account_automation',
    approval: { result: 'required' }, title: 'Read Review', safety: 'safe', sideEffectClass: 'read',
    description: 'Read authorized Review metadata, requested people, verdicts and needs-you facts in one snapshot.',
    placements: [], surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false },
    bindings: { mcpToolName: 'review_get', voiceClientToolName: 'review_get' },
    serverTransport: { method: 'POST', path: '/v1/reviews/get' },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'get'], visibility: 'canonical' }] },
    inputHints: { description: 'See the selected Review’s current verdicts, requested reviewers and items needing your attention.', fields: [{ path: 'reviewId', title: 'Review', widget: 'text', required: true }] },
    inputSchema: ReviewGetRequestV1Schema, outputSchema: ReviewGetResponseV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1, returnsContent: 'none', executionPlacement: 'account', requiredAuthority: 'account_automation',
    approval: { result: 'required' }, title: 'Preview Review publication', safety: 'safe', sideEffectClass: 'read',
    description: 'Read supported verdicts and preview the selected findings for the addressed pull request.',
    placements: [], surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false },
    bindings: { mcpToolName: 'review_publication_preview', voiceClientToolName: 'review_publication_preview' },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'publication', 'preview'], visibility: 'canonical' }] },
    projectObservationInput: redactObservationInputPaths('verdict.body'),
    requesterAccountContentDemandForInput: () => 'own-account',
    inputHints: { fields: [
      { path: 'reviewId', title: 'Review', widget: 'text', required: true },
      { path: 'roundOrdinal', title: 'Round', widget: 'integer', required: true },
      { path: 'headRevision', title: 'Reviewed head', widget: 'text', required: true },
      { path: 'pullRequestUrl', title: 'Pull request', widget: 'text', required: true },
      { path: 'commentIds', title: 'Selected findings', widget: 'json', required: true },
      { path: 'verdict', title: 'Draft verdict', widget: 'json' },
      { path: 'includeWalkthrough', title: 'Include saved walkthrough', widget: 'boolean' },
    ] },
    inputSchema: ReviewPublicationPreviewInputV1Schema, outputSchema: ReviewPublicationPreviewOutputV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'review.history.list', executionPlacement: 'account', requiredAuthority: 'account_automation',
    approval: { result: 'required' }, title: 'Read Review history', safety: 'safe', sideEffectClass: 'read',
    description: 'Read exact finding history across authorized Reviews of the selected workflow. Decisions stay local to each Review.',
    placements: [], surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false },
    bindings: { mcpToolName: 'review_history_list', voiceClientToolName: 'review_history_list' },
    serverTransport: { method: 'POST', path: '/v1/reviews/history/list' },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'history', 'list'], visibility: 'canonical' }] },
    inputHints: { description: 'See past findings for this workflow across the Reviews you can access.', fields: [{ path: 'reviewId', title: 'Review', widget: 'text', required: true },
      { path: 'workflowId', title: 'Workflow', widget: 'text', required: true }] },
    inputSchema: ReviewHistoryRequestV1Schema, outputSchema: ReviewHistoryResponseV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: REVIEW_CREATION_AUDIENCE_PREVIEW_ACTION_ID_V1, returnsContent: 'none', executionPlacement: 'account', requiredAuthority: 'account_automation',
    approval: { result: 'required' }, title: 'Preview Review audience', safety: 'safe', sideEffectClass: 'read',
    description: 'Read the Team audience a new Review would receive for the selected Project Source.',
    placements: [], surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: true, rpc: false },
    bindings: { mcpToolName: 'review_creation_audience_preview', voiceClientToolName: 'review_creation_audience_preview' },
    serverTransport: { method: 'POST', path: REVIEW_CREATION_AUDIENCE_PATH_V1 },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'creation-audience', 'preview'], visibility: 'canonical' }] },
    inputHints: { fields: [{ path: 'projectSourceId', title: 'Project source', widget: 'text', required: true }] },
    inputSchema: ReviewCreationAudienceRequestV1Schema, outputSchema: ReviewCreationAudienceV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'review.start', executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    sessionAllowedOutcome: sessionAllowedReceipt(StrictJsonValueSchema, receipt => {
      const workflowOutcome = projectSessionAllowedWorkflowStart(receipt);
      if (workflowOutcome) return workflowOutcome;
      const nativeOutcome = projectSessionAllowedRunFanout(receipt, 'review');
      const narration = readRecord(readRecord(receipt).narration);
      return nativeOutcome === 'done' && narration.state === 'failed' ? 'partly' : nativeOutcome;
    }),
    approvalScope: { subjectKinds: ['machine'], machineRuntimeDemand: true },
    executionChildEffects: [REVIEW_HUMAN_ACTION_IDS_V1.setReviewers],
    executionPlacements: ['session', 'machine'],
    executionPlacementForInput: input => resolveReviewExecutionPlacementForInput(input),
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
    // Attached Start also persists a Review in the requester's Account.
    requesterAccountContentDemandForInput: input => resolveReviewExecutionPlacementForInput(input) === 'machine' ? true : 'own-account',
    approvalPolicy: { agentDefaultForInput: reviewStartUsesSavedSignIn },
    approvalPresentation: {
      leadInputPaths: ['instructions'],
      teamCredentialSources: selectTeamCredentialSourcesForApproval,
      summary: input => reviewStartUsesSavedSignIn(input) ? 'Opening your saved sign-in' : null,
    },
    machineRuntimeDemandForInput: (input, context) => resolveExecutionRunMachineRuntimeDemand(
      resolveReviewExecutionPlacementForInput(input) === 'machine'
        || context.actionCaller?.kind === 'workflowRun' && readRecord(input).sessionId === undefined
        ? { sessionId: null } : input, context),
    titleKey: "scmComparison.startReview",
    title: 'Start review',
    sideEffectClass: 'external', changesAccount: containsStartThatChangesAccount,
    safety: 'safe',
    placements: ['agent_input_chips', 'session_action_menu', 'command_palette', 'slash_command', 'voice_panel'],
    slash: { tokens: ['/review', '/h.review', REVIEW_QA_SLASH_TOKEN_V1] },
    bindings: { voiceClientToolName: 'startReview', mcpToolName: 'review_start' },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'start'], visibility: 'canonical' }] },
    inputHints: {
      title: 'Start a code review',
      description: 'Choose an ordered roster of engines, Sessions, models and requested people for a Review.',
      fields: [
        {
          path: 'reviewers',
          title: 'Reviewers',
          description: 'Ordered reviewer selections. Use { kind: "engine", engineId } for each engine, with the engine id from the options. Each engine selection retains its own model, profile, credentials and options.',
          widget: 'json',
          required: true,
          requireExplicitSelection: true,
          optionsSourceId: 'review.engines.available',
        },
        {
          path: 'outputs', title: 'Also write a walkthrough', widget: 'multiselect',
          options: [{ value: 'walkthrough', label: 'Walkthrough' }],
        },
        {
          path: 'comparisonId', title: 'Captured comparison', widget: 'text',
          description: 'Saved exact comparison identity required when requesting a walkthrough.',
        },
        {
          path: 'narrator.engineId', title: 'Narrator', widget: 'select',
          description: 'Optional explicit capable engine; defaults to the first selected capable reviewer.',
          optionsSourceId: 'review.engines.available',
        },
        { path: 'narrator.modelId', title: 'Narrator model', widget: 'text' },
        {
          path: 'instructions',
          title: 'Instructions',
          description: 'What you want the reviewers to focus on.',
          widget: 'textarea',
          required: true,
        },
        readOnlyExecutionRunPermissionFieldV1('review.start'),
        {
          path: 'teamCredentialModel',
          title: 'Team credential model (json)',
          description: 'Optional inherited Team credential selection for a single engine. Mixed reviewers select credentials on each engine entry.',
          widget: 'json',
          optionsSourceId: 'teams.credential_models.available',
        },
        {
          path: 'secretReferenceOverlay',
          title: 'Saved Secret overrides (json)',
          description: 'Optional value-free Saved Secret references for this launch only. Values are resolved by the exact daemon and the selected Profile is not changed.',
          widget: 'json',
        },
        {
          path: 'changeType',
          title: 'Change type',
          description: 'Which changes to review.',
          widget: 'select',
          required: true,
          // A repository Review reads the whole tree, so it has no changes to choose.
          visibleWhen: REVIEW_SCOPE_IS_CHANGES,
          options: [
            { value: 'committed', label: 'Committed' },
            { value: 'uncommitted', label: 'Uncommitted' },
            { value: 'all', label: 'All' },
          ],
        },
        {
          path: 'base.kind',
          title: 'Compare with',
          description: 'What the changes are compared with.',
          widget: 'select',
          required: true,
          visibleWhen: REVIEW_SCOPE_IS_CHANGES,
          options: [
            { value: 'none', label: 'None' },
            { value: 'branch', label: 'Base branch' },
            { value: 'commit', label: 'Base commit' },
          ],
        },
        {
          path: 'base.baseBranch',
          title: 'Base branch',
          description: 'The branch the changes are compared with.',
          widget: 'text',
          visibleWhen: { op: 'eq', path: 'base.kind', value: 'branch' },
          requiredWhen: { op: 'eq', path: 'base.kind', value: 'branch' },
        },
        {
          path: 'base.baseCommit',
          title: 'Base commit',
          description: 'The commit the changes are compared with.',
          widget: 'text',
          visibleWhen: { op: 'eq', path: 'base.kind', value: 'commit' },
          requiredWhen: { op: 'eq', path: 'base.kind', value: 'commit' },
        },
        // Declared so that the rounds below keep standing under the choice they belong to.
        {
          path: 'then', title: 'Then', widget: 'select',
          options: ReviewStartInputFieldsSchema.shape.then._zod.def.innerType.options.map(value => ({ value, label: value })),
        },
        {
          path: 'automaticFixRounds', title: 'Automatic fix rounds', widget: 'integer',
          emptyValue: { value: REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1, label: 'No limit' },
        },
      ],
    },
    examples: {
      voice: { argsExample: '{"reviewers":[{"kind":"engine","engineId":"codex"}],"instructions":"Review this.","changeType":"uncommitted","base":{"kind":"none"}}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
      },
    outputSchema: StrictJsonValueSchema,
    inputSchema: ReviewStartInputSchema,
    completion: reviewStartCompletion,
  } satisfies PreNormalizedActionSpec,
  {
    id: REVIEW_IMPORT_ACTION_ID_V1, executionPlacement: 'machine', approval: { result: 'optional', flow: 'deferred' },
    approvalScope: { subjectKinds: ['machine'], machineRuntimeDemand: true },
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'], machineAdmission: 'requester_own_work' },
    requesterAccountContentDemandForInput: () => true,
    machineRuntimeDemandForInput: input => {
      const machine = MachineTargetV1Schema.safeParse(readRecord(input).machine);
      return machine.success ? { target: { kind: 'machine', machineId: machine.data.machineId }, serverId: machine.data.serverId } : null;
    },
    projectObservationInput: redactObservationInputPaths('document'),
    title: 'Import saved review', description: 'Add a saved review result to your review history.',
    safety: 'safe', sideEffectClass: 'external', changesAccount: false, placements: ['command_palette'],
    surfaces: { ui: true, cli: true, agent: true, mcp: true, voice: false, rpc: false },
    bindings: { mcpToolName: 'review_import' },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'import'], visibility: 'canonical' }] },
    inputHints: { description: 'Add a saved review result to your review history.', fields: [
      { path: 'machine', title: 'Machine', widget: 'select', inputType: { hostType: 'machine' } },
      { path: 'engineId', title: 'Reviewer', widget: 'select', required: true, optionsSourceId: 'review.engines.available' },
      { path: 'document', title: 'Saved review document', widget: 'secret', multiline: true, required: true },
      { path: 'cwd', title: 'Project directory', widget: 'text' },
    ] },
    inputSchema: ReviewImportInputSchema, outputSchema: StrictJsonValueSchema, completion: reviewStartCompletion,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'review.apply', executionPlacement: 'session', approval: { result: 'optional', flow: 'deferred' },
    hostReviewedChildren: input => {
      const child = describeEditedReviewApplyChild(ReviewFindingsApplyInputV1Schema.parse(input));
      return child ? [child] : [];
    },
    executionPlacements: ['session', 'account'],
    executionPlacementForInput: input => readRecord(input).destination === undefined ? 'session' : 'account',
    title: 'Apply accepted review findings',
    sideEffectClass: 'external', changesAccount: false,
    sessionAllowedOutcome(result) {
      const value = result.ok ? ReviewFindingsApplyResultV1Schema.safeParse(result.result).data : undefined;
      if (!value || value.status === 'unchanged' || value.status === 'prepared' || value.status === 'grouped') return;
      if (value.status === 'spawned') return projectSessionSpawnedEffectV1(value.spawn);
      return projectSessionMessageSentEffectV1(value);
    },
    safety: 'safe',
    approvalPolicy: { agentDefaultForInput: input => {
      const apply = readRecord(input);
      return apply.sessionId !== undefined || apply.destination === 'newSession';
    } },
    placements: [],
    sessionTarget: { field: 'sessionId', cardinality: 'one' },
    bindings: { mcpToolName: 'review_apply', voiceClientToolName: 'review_apply' },
    cli: { acceptsServerId: true, commands: [{ path: ['review', 'apply'], visibility: 'canonical' }] },
    approvalPresentation: {
      referenceForField: (path, value) => path === 'reviewId' && typeof value === 'string'
        ? { kind: 'artifact', id: value, unavailableWithoutName: true } : undefined,
    },
    inputHints: { title: 'Apply accepted review findings',
      description: 'Send accepted findings to a session or prepare a prompt to apply them later.', fields: [
      { path: 'sessionId', title: 'Session', widget: 'select', optionsSourceId: 'sessions',
        description: 'Destination Session when sending. Omit when preparing a prompt.' },
      { path: 'destination', title: 'Prompt destination', widget: 'select',
        options: [{ value: 'prompt', label: 'Prepare prompt for copying or a New Session draft' }] },
      { path: 'reviewId', title: 'Review', widget: 'text',
        description: 'Apply accepted persisted findings from this Review.' },
      { path: 'commentIds', title: 'Selected comments', widget: 'json',
        description: 'Canonical comment ids within the Review. Omit to apply all accepted findings; an empty selection applies none.' },
      { path: 'reviews', title: 'Reviewed findings', widget: 'json',
        description: 'Historical Run identities and findings, instead of a Review id. Current acceptance and revisions are read before sending.' },
    ] },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: ReviewFindingsApplyInputV1Schema,
    outputSchema: ReviewFindingsApplyResultV1Schema,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'review.walkthrough', executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    executionPlacements: ['session', 'machine'],
    executionPlacementForInput: input => resolveReviewExecutionPlacementForInput(input),
    requesterAccountContentDemandForInput: input => resolveReviewExecutionPlacementForInput(input) === 'machine',
    title: 'Walk through review',
    sideEffectClass: 'external', changesAccount: false,
    safety: 'safe',
    placements: ['session_action_menu', 'command_palette', 'voice_panel'],
    bindings: { voiceClientToolName: 'reviewWalkthrough', mcpToolName: 'review_walkthrough' },
    cli: { commands: [{ path: ['review', 'walkthrough'], visibility: 'canonical' }] },
    examples: { voice: { argsExample: '{"runId":"review-1","comparisonId":"comparison-1"}' } },
    inputHints: { description: 'Have an agent walk you through a finished review, change by change.', fields: [
      { path: 'target.kind', title: 'Detached target', widget: 'select', options: [{ value: 'detached', label: 'Machine workspace (no Session)' }] },
      { path: 'runId', title: 'Reviewer Run', widget: 'text', required: true },
      { path: 'reviewRunIds', title: 'Reviewer Runs', widget: 'text_list', listSeparator: 'comma' },
      { path: 'comparisonId', title: 'Captured comparison', widget: 'text', required: true },
      { path: 'narrator.engineId', title: 'Narrator', widget: 'select', optionsSourceId: 'review.engines.available' },
      { path: 'narrator.modelId', title: 'Narrator model', widget: 'text' },
    ] },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: ReviewWalkthroughInputSchema,
    outputSchema: StrictJsonValueSchema,
    completion: reviewWalkthroughCompletion,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'review.explain_findings', executionPlacement: 'session', approval: {result: 'optional',flow: 'deferred'},
    executionPlacements: ['session', 'machine'],
    executionPlacementForInput: input => resolveReviewExecutionPlacementForInput(input),
    requesterAccountContentDemandForInput: input => resolveReviewExecutionPlacementForInput(input) === 'machine',
    title: 'Explain review findings',
    sideEffectClass: 'external', changesAccount: false,
    safety: 'safe',
    placements: ['session_action_menu', 'command_palette', 'voice_panel'],
    bindings: { voiceClientToolName: 'reviewExplainFindings', mcpToolName: 'review_explain_findings' },
    cli: { commands: [{ path: ['review', 'explain-findings'], visibility: 'canonical' }] },
    examples: { voice: { argsExample: '{"runId":"review-1","cwd":"/repo","resultId":"result-1","expectedRevision":1,"findingIds":[{"runId":"review-1","findingId":"finding-1"}]}' } },
    inputHints: { description: 'Have an agent explain chosen review findings: what is wrong, why it matters and what to do.', fields: [
      { path: 'target.kind', title: 'Detached target', widget: 'select', options: [{ value: 'detached', label: 'Machine workspace (no Session)' }] },
      { path: 'runId', title: 'Reviewer Run', widget: 'text', required: true },
      { path: 'reviewRunIds', title: 'Reviewer Runs', widget: 'text_list', listSeparator: 'comma' },
      { path: 'cwd', title: 'Repository', widget: 'text', required: true },
      { path: 'resultId', title: 'Saved result', widget: 'text', required: true },
      { path: 'expectedRevision', title: 'Current result revision', widget: 'integer', required: true },
      { path: 'findingIds', title: 'Finding Run identities', widget: 'json', required: true },
      { path: 'instructions', title: 'Instructions', widget: 'textarea' },
    ] },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputSchema: ReviewExplainFindingsInputSchema,
    outputSchema: StrictJsonValueSchema,
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const REVIEW_ACTION_SPECS: ReturnType<typeof createReviewActionSpecs> = lazyActionSpecArray(createReviewActionSpecs);



export const ReviewEnginesListInputSchema = lazyZodSchema(() => z.looseObject({
  sessionId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  includeDisabled: z.optional(z.boolean()),
  engineIds: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  scope: z.optional(ReviewEngineScopeSchema),
  profileSelections: z.optional(z.array(ReviewEngineProfileSelectionSchema)),
  includeExecutionRunProfiles: z.optional(z.boolean()),
  includeNarrationCapabilities: z.optional(z.boolean()),
  requireNativeStartReadiness: z.optional(z.boolean()),
}));

function createReviewEngineDiscoveryActionSpecs() {
  return Object.freeze([
  {
    id: REVIEW_ENGINES_LIST_ACTION_ID_V1, returnsContent: 'none', executionPlacement: 'session', approval: {result: 'required'},
    originalExecution: { daemonIngressSurfaces: ['cli'], machineAdmission: 'requester_use' },
    title: 'List review engines',
    sideEffectClass: 'read',
    description: 'List review engines available for an authorized Session or detached Machine.',
    safety: 'safe',
    placements: ['voice_panel'],
    bindings: { voiceClientToolName: 'listReviewEngines', mcpToolName: 'review_engines_list' },
    cli: { commands: [{ path: ['review', 'engines'], visibility: 'canonical' }] },
    executionPlacementForInput: (input: unknown) =>
      typeof input === 'object' && input !== null && 'sessionId' in input && input.sessionId === null
        ? 'machine' : 'session',
    examples: {
      voice: { argsExample: '{"sessionId":"{{sessionId}}","includeDisabled":false}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
      },
    inputHints: {
      description: 'See the review engines available in a Session or on a selected Machine.',
      title: 'List review engines',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' },
        { path: 'machineId', title: 'Machine id', widget: 'text' },
        { path: 'includeDisabled', title: 'Include disabled', widget: 'boolean' },
        { path: 'includeExecutionRunProfiles', title: 'Include execution-run profile options', widget: 'boolean' },
        { path: 'scope', title: 'Scope', widget: 'text' },
        { path: 'requireNativeStartReadiness', title: 'Check native Review readiness', widget: 'boolean',
          description: 'Omit to check readiness. Set false when discovering saved Review decoders.' },
      ],
    },
    outputSchema: StrictJsonValueSchema,
    inputSchema: ReviewEnginesListInputSchema,
  } satisfies PreNormalizedActionSpec,
] as const);
}

export const REVIEW_ENGINE_DISCOVERY_ACTION_SPECS: ReturnType<typeof createReviewEngineDiscoveryActionSpecs> = lazyActionSpecArray(createReviewEngineDiscoveryActionSpecs);

