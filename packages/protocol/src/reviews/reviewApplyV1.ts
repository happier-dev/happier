import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ActionFailureCauseV1Schema } from '../actions/actionFailureCauseV1.js';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actions/actionIds.js';
import type { HostReviewedChildV1 } from '../actions/executor/deploymentRoleChild.js';
import { SessionTargetV1Schema } from '../actions/sessionTargetV1.js';
import { SessionDirectoryPathIntentV1Schema } from '../sessions/creation/sessionDirectoryIntentV1.js';
import { SessionExecutionTargetV1Schema } from '../sessions/creation/sessionExecutionTargetV1.js';
import { SessionSpawnNewActionResultV1Schema } from '../sessions/creation/sessionSpawnNewResultV1.js';
import { SessionMessageSendResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { SessionInputForgeEvidenceV1Schema } from '../sessions/messages/sessionInputForgeEvidenceV1.js';
import { ReviewCommentScopeV1Schema } from './comments/v1.js';
import { ReviewFindingSchema } from './ReviewFinding.js';
import { ReviewVerificationScopeV1Schema } from './reviewRoundBindingV1.js';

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
}), z.strictObject({
  sessionId: SessionTargetV1Schema,
  reviewId: z.string().check(z.minLength(1)),
  commentIds: SelectedReviewCommentIdsV1Schema,
  text: EditedReviewApplyTextV1Schema,
}), z.strictObject({
  reviewId: z.string().check(z.minLength(1)),
  destination: z.literal('newSession'),
  commentIds: SelectedReviewCommentIdsV1Schema,
  text: EditedReviewApplyTextV1Schema,
  executionTarget: z.optional(SessionExecutionTargetV1Schema),
  directory: z.optional(SessionDirectoryPathIntentV1Schema),
}), z.strictObject({
  reviewId: z.string().check(z.minLength(1)),
  /** 'prompt' prepares one text to copy; 'draft' also returns the findings as cards for a New Session draft. */
  destination: z.enum(['prompt', 'draft']),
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
      ...(apply.executionTarget ? { executionTarget: apply.executionTarget } : {}),
      ...(apply.directory ? { directory: { kind: 'path', path: apply.directory } } : {}),
      initialInput: { text: apply.text },
    },
  };
}
export const ReviewFindingsApplyResultV1Schema = lazyZodSchema(() => z.union([
  SessionMessageSendResultV1Schema,
  z.strictObject({ status: z.literal('spawned'), spawn: SessionSpawnNewActionResultV1Schema }),
  z.strictObject({ status: z.literal('prepared'), prompt: z.string(), commentIds: z.array(z.string()),
    evidence: z.optional(asProtocolZod(SessionInputForgeEvidenceV1Schema)),
    verification: z.optional(ReviewVerificationScopeV1Schema),
    linkFailure: z.optional(ActionFailureCauseV1Schema),
    /** The one folder every finding was reviewed in; absent when they differ or name none. */
    workspace: ReviewCommentScopeV1Schema.shape.workspace }),
  z.strictObject({ status: z.literal('unchanged'), commentIds: z.array(z.string()), linkFailure: z.optional(ActionFailureCauseV1Schema) }),
]));
export type ReviewFindingsApplyResultV1 = z.infer<typeof ReviewFindingsApplyResultV1Schema>;

export const REVIEW_FIX_REQUIRES_WORKSPACE_WRITES_CODE_V1 = 'review_fix_requires_workspace_writes';

export const reviewFixRequiresWorkspaceWritesMessageV1 =
  'Choose a Session or Role that can change files to implement the findings.';

export function readReviewFixWorkspaceWriteRefusalV1(
  workspaceWrites: 'allow' | 'deny' | undefined,
): Readonly<{ code: typeof REVIEW_FIX_REQUIRES_WORKSPACE_WRITES_CODE_V1; message: string }> | null {
  return workspaceWrites === 'deny'
    ? { code: REVIEW_FIX_REQUIRES_WORKSPACE_WRITES_CODE_V1, message: reviewFixRequiresWorkspaceWritesMessageV1 }
    : null;
}
