import { lazyZodSchema } from '../lazyZodSchema.js';
import { FollowNeedsYouTypeV1Schema } from '../sessions/follow/sessionFollowPolicyV1.js';
import { z } from '../zodRuntimePolicy.js';
import { ActionSurfaceSchema } from './metadata.js';

export const ApprovalProfileSurfaceListV1Schema = lazyZodSchema(() => z.array(z.keyof(ActionSurfaceSchema)));

/**
 * Narrow, closed auto-decision bounds for session attention actions
 * (`session.permission.respond` / `session.user_action.answer`) inside an
 * ApprovalProfileV1 row. `allowDanger` defaults to `false` so waiving safe
 * question answers never waives `danger`-class permission approvals without an
 * explicit person-authored rule.
 */
export const ApprovalProfileSessionAttentionBoundsV1Schema = lazyZodSchema(() => z.strictObject({
  allowedAttentionKinds: z.optional(z.array(FollowNeedsYouTypeV1Schema)),
  allowDanger: z.optional(z.boolean()),
  allowedProjectIds: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
}));
export type ApprovalProfileSessionAttentionBoundsV1 = z.infer<
  typeof ApprovalProfileSessionAttentionBoundsV1Schema
>;

/**
 * The Account Approval-settings policy fields of one Action. Placements and tool exposure
 * stay Account UI, so a stored row keeps only these keys.
 */
export const ApprovalProfileActionRowV1Schema = lazyZodSchema(() => z.strictObject({
  enabled: z.optional(z.boolean()),
  disabledSurfaces: z.optional(ApprovalProfileSurfaceListV1Schema),
  approvalRequiredSurfaces: z.optional(ApprovalProfileSurfaceListV1Schema),
  sessionAttention: z.optional(ApprovalProfileSessionAttentionBoundsV1Schema),
}));
export type ApprovalProfileActionRowV1 = z.infer<typeof ApprovalProfileActionRowV1Schema>;
