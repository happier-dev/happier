import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ActionFailureCauseV1Schema } from '../actions/actionFailureCauseV1.js';
import { SessionTargetV1Schema } from '../actions/sessionTargetV1.js';
import { SessionMessageSendResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { SessionInputForgeEvidenceV1Schema } from '../sessions/messages/sessionInputForgeEvidenceV1.js';
import { ReviewCommentScopeV1Schema } from './comments/v1.js';
import { ReviewFindingSchema } from './ReviewFinding.js';
import { ReviewVerificationScopeV1Schema } from './reviewRoundBindingV1.js';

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
  commentIds: z.optional(z.array(z.string().check(z.minLength(1)))),
}), z.strictObject({
  reviewId: z.string().check(z.minLength(1)),
  /** 'prompt' prepares one text to copy; 'draft' also returns the findings as cards for a New Session draft. */
  destination: z.enum(['prompt', 'draft']),
  checkFix: z.optional(z.literal(true)),
  linkImplementation: z.optional(z.boolean()),
  commentIds: z.optional(z.array(z.string().check(z.minLength(1)))),
})]));
export type ReviewFindingsApplyInputV1 = z.infer<typeof ReviewFindingsApplyInputV1Schema>;
export const ReviewFindingsApplyResultV1Schema = lazyZodSchema(() => z.union([
  SessionMessageSendResultV1Schema,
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
