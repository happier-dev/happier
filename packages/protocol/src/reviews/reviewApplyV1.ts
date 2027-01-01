import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ActionFailureCauseV1Schema } from '../actions/actionFailureCauseV1.js';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actions/actionIds.js';
import type { HostReviewedChildV1 } from '../actions/executor/deploymentRoleChild.js';
import { SessionTargetV1Schema } from '../actions/sessionTargetV1.js';
import { SessionDirectoryPathIntentV1Schema } from '../sessions/creation/sessionDirectoryIntentV1.js';
import { SessionExecutionTargetV1Schema } from '../sessions/creation/sessionExecutionTargetV1.js';
import { SessionCreationKeyV1Schema } from '../sessions/creation/sessionCreationIdentityV1.js';
import { SessionSpawnNewActionResultV1Schema } from '../sessions/creation/sessionSpawnNewResultV1.js';
import { SessionMessageSendResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { SessionInputForgeEvidenceV1Schema } from '../sessions/messages/sessionInputForgeEvidenceV1.js';
import { ReviewCommentScopeV1Schema } from './comments/v1.js';
import { ReviewFindingSchema } from './ReviewFinding.js';
import { TaskResourceAddressV1Schema } from '../todos/taskResourceAddressV1.js';
import { ReviewRoundBindingV1Schema } from './reviewRoundAddressV1.js';
import { ReviewBoundVerificationScopeV1Schema } from './reviewRoundBindingV1.js';
import type { WorkflowLoopOutcomeV1 } from '../workflows/workflowProgressV1.js';

export const REVIEW_IMPROVE_STOP_REASON_V1 = {
  unchangedWork: 'unchanged_work',
  noConfirmedFindings: 'no_confirmed_findings',
  reviewerRetry: 'reviewer_retry',
  nothingConfirmed: 'nothing_confirmed',
  confirmedFindingsFixed: 'confirmed_findings_fixed',
} as const;

const ReviewImproveStopReasonV1Schema = lazyZodSchema(() => z.enum(REVIEW_IMPROVE_STOP_REASON_V1));
export type ReviewImproveStopReasonV1 = z.infer<typeof ReviewImproveStopReasonV1Schema>;

export function readReviewImproveStopReasonV1(outcome: WorkflowLoopOutcomeV1 | null | undefined): ReviewImproveStopReasonV1 | null {
  return outcome?.kind === 'decision' ? ReviewImproveStopReasonV1Schema.safeParse(outcome.value).data ?? null : null;
}

const EditedReviewApplyTextV1Schema = lazyZodSchema(() => z.string().check(z.refine(text => text.trim().length > 0)));
const SelectedReviewCommentIdsV1Schema = lazyZodSchema(() => z.array(z.string().check(z.minLength(1))));

export const REVIEW_APPLY_FINDINGS_CHANGED_V1 = 'review_apply_findings_changed';
export const ReviewApplyFindingsChangedDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  commentIds: SelectedReviewCommentIdsV1Schema.check(z.minLength(1)),
}));

/** Reviewed findings are untrusted data; current acceptance and CAS always come from ReviewComment. */
export const ReviewFindingsApplyInputV1Schema = lazyZodSchema(() => z.union([z.strictObject({
  sessionId: SessionTargetV1Schema,
  reviews: z.array(z.strictObject({
    runId: z.string().check(z.minLength(1)),
    findings: z.array(z.extend(z.object(ReviewFindingSchema.shape), {
      threadRefs: z.optional(z.array(z.string().check(z.minLength(1)))),
    })),
  })).check(z.minLength(1)),
}), z.strictObject({
  sessionId: SessionTargetV1Schema,
  reviewId: z.string().check(z.minLength(1)),
  commentIds: z.optional(SelectedReviewCommentIdsV1Schema),
  roundOrdinal: z.optional(ReviewRoundBindingV1Schema.shape.roundOrdinal),
  task: z.optional(TaskResourceAddressV1Schema),
  /** Finish an automatic Fix without asking when nothing is accepted. */
  skipIfNoAcceptedFindings: z.optional(z.literal(true)),
}), z.strictObject({
  sessionId: SessionTargetV1Schema,
  reviewId: z.string().check(z.minLength(1)),
  roundOrdinal: z.optional(ReviewRoundBindingV1Schema.shape.roundOrdinal),
  task: z.optional(TaskResourceAddressV1Schema),
  commentIds: SelectedReviewCommentIdsV1Schema,
  text: EditedReviewApplyTextV1Schema,
}), z.strictObject({
  reviewId: z.string().check(z.minLength(1)),
  destination: z.literal('newSession'),
  creationKey: z.optional(SessionCreationKeyV1Schema),
  roundOrdinal: z.optional(ReviewRoundBindingV1Schema.shape.roundOrdinal),
  task: z.optional(TaskResourceAddressV1Schema),
  commentIds: SelectedReviewCommentIdsV1Schema,
  text: EditedReviewApplyTextV1Schema,
  executionTarget: z.optional(SessionExecutionTargetV1Schema),
  directory: z.optional(SessionDirectoryPathIntentV1Schema),
}).check(z.refine(input => input.task === undefined || input.roundOrdinal !== undefined, { path: ['roundOrdinal'] })), z.strictObject({
  reviewId: z.string().check(z.minLength(1)),
  /** Improve selects findings still eligible in the addressed Workflow round. */
  destination: z.enum(['prompt', 'draft', 'improve']),
  roundOrdinal: z.optional(ReviewRoundBindingV1Schema.shape.roundOrdinal),
  workUnchanged: z.optional(z.literal(true)),
  retryReviewers: z.optional(z.array(z.string())),
  /** Comment IDs previously selected for correction by this Improve Run. */
  correctionCommentIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  checkFix: z.optional(z.literal(true)),
  linkImplementation: z.optional(z.boolean()),
  commentIds: z.optional(SelectedReviewCommentIdsV1Schema),
})]));
export type ReviewFindingsApplyInputV1 = z.infer<typeof ReviewFindingsApplyInputV1Schema>;

/** The saved Ask and the Review dispatcher share this exact destination and edited text. */
export function describeEditedReviewApplyChild(apply: ReviewFindingsApplyInputV1): HostReviewedChildV1<
  typeof SESSION_MESSAGE_SEND_ACTION_ID_V1 | typeof SESSION_SPAWN_NEW_ACTION_ID_V1
> | null {
  if (!('text' in apply) || apply.commentIds.length === 0) return null;
  if ('sessionId' in apply) return {
    action: SESSION_MESSAGE_SEND_ACTION_ID_V1,
    role: SESSION_MESSAGE_SEND_ACTION_ID_V1,
    input: { sessionId: apply.sessionId, message: apply.text },
  };
  return {
    action: SESSION_SPAWN_NEW_ACTION_ID_V1,
    role: SESSION_SPAWN_NEW_ACTION_ID_V1,
    input: {
      ...(apply.creationKey ? { creationKey: apply.creationKey } : {}),
      ...(apply.executionTarget ? { executionTarget: apply.executionTarget } : {}),
      ...(apply.directory ? { directory: { kind: 'path', path: apply.directory } } : {}),
      initialInput: { text: apply.text },
      ...(apply.roundOrdinal === undefined ? {} : { reviewHandover: { reviewId: apply.reviewId, roundOrdinal: apply.roundOrdinal, ...(apply.task ? { task: apply.task } : {}) } }),
    },
  };
}
export const ReviewFindingsApplyResultV1Schema = lazyZodSchema(() => z.union([
  SessionMessageSendResultV1Schema,
  z.strictObject({ status: z.literal('spawned'), spawn: SessionSpawnNewActionResultV1Schema }),
  z.strictObject({ status: z.literal('prepared'), prompt: z.string(), commentIds: z.array(z.string()),
    evidence: z.optional(asProtocolZod(SessionInputForgeEvidenceV1Schema)),
    verification: z.optional(ReviewBoundVerificationScopeV1Schema),
    linkFailure: z.optional(ActionFailureCauseV1Schema),
    /** The one folder every finding was reviewed in; absent when they differ or name none. */
    workspace: ReviewCommentScopeV1Schema.shape.workspace }),
  z.strictObject({ status: z.literal('grouped'), decision: z.literal('continue'),
    groups: z.array(z.strictObject({ prompt: z.string() })),
    correctionCommentIds: z.optional(z.array(z.string())) }),
  z.strictObject({ status: z.literal('unchanged'),
    decision: ReviewImproveStopReasonV1Schema, commentIds: z.array(z.string()) }),
  z.strictObject({ status: z.literal('unchanged'), commentIds: z.array(z.string()), linkFailure: z.optional(ActionFailureCauseV1Schema) }),
]));
export type ReviewFindingsApplyResultV1 = z.infer<typeof ReviewFindingsApplyResultV1Schema>;

export { REVIEW_FIX_REQUIRES_WORKSPACE_WRITES_CODE_V1, readReviewFixWorkspaceWriteRefusalV1,
  reviewFixRequiresWorkspaceWritesMessageV1 } from './reviewLaunchFailure.js';
