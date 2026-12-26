import { z } from 'zod/mini';
import { ApprovalProfileResolutionV1Schema } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { AccountErasureReviewV1Schema } from '@happier-dev/protocol/auth/accountErasureReviewBindingV1';
import type { ActionApprovalRequestCreatedResult } from '@happier-dev/protocol/actions/actionExecutionResult';

let approvalResultSchema: z.ZodMiniType | undefined;

function getApprovalResultSchema(): z.ZodMiniType {
  approvalResultSchema ??= z.strictObject({
    approvalProfile: z.optional(ApprovalProfileResolutionV1Schema),
    accountErasure: z.optional(AccountErasureReviewV1Schema),
    kind: z.literal('approval_request_created'),
    artifactId: z.string().check(z.trim(), z.minLength(1)),
    actionId: z.string().check(z.trim(), z.minLength(1)),
  });
  return approvalResultSchema;
}

/** Narrow a raw Action result to the canonical policy-deferral result. */
export function isHappierActionApprovalRequestCreated(
  value: unknown,
): value is ActionApprovalRequestCreatedResult {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if ((value as Readonly<Record<string, unknown>>).kind !== 'approval_request_created') return false;
  return getApprovalResultSchema().safeParse(value).success;
}
