import { type RoleWorkspaceWritesV1 } from '../prompts/roles/roleWorkspaceWritesV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/** An engine admission failure has no fabricated reviewer Run identity. */
export const ReviewLaunchFailureSchema = lazyZodSchema(() => z.strictObject({
  engineId: z.string().check(z.trim(), z.minLength(1)),
  errorCode: z.string().check(z.minLength(1)),
  error: z.string().check(z.minLength(1)),
}));
export type ReviewLaunchFailure = z.infer<typeof ReviewLaunchFailureSchema>;

import {
  REVIEW_FIX_REQUIRES_WORKSPACE_WRITES_CODE_V1,
  reviewFixRequiresWorkspaceWritesMessageV1,
} from './reviewLaunchCopyV1.js';
export {
  REVIEW_FIX_REQUIRES_WORKSPACE_WRITES_CODE_V1,
  reviewFixRequiresWorkspaceWritesMessageV1,
} from './reviewLaunchCopyV1.js';

export function readReviewFixWorkspaceWriteRefusalV1(
  workspaceWrites: RoleWorkspaceWritesV1 | undefined,
): Readonly<{ code: typeof REVIEW_FIX_REQUIRES_WORKSPACE_WRITES_CODE_V1; message: string }> | null {
  return workspaceWrites === 'deny'
    ? { code: REVIEW_FIX_REQUIRES_WORKSPACE_WRITES_CODE_V1, message: reviewFixRequiresWorkspaceWritesMessageV1 }
    : null;
}
