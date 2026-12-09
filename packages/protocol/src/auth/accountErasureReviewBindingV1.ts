import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const accountErasureSharedEnvironmentFieldsV1 = {
  environmentId: DeploymentIdentifierV1Schema,
  memberCount: z.number().check(z.int(), z.positive()),
};

export const AccountErasureStoreCancellationV1Schema = z.strictObject({
  store: z.enum(['app_store', 'play_store', 'amazon']),
  url: z.string().check(z.url()),
});

export const AccountErasureReviewV1Schema = lazyZodSchema(() => z.strictObject({
  sharedEnvironments: z.array(z.strictObject({ ...accountErasureSharedEnvironmentFieldsV1, name: z.string().check(z.trim(), z.minLength(1)) })),
  storeCancellations: z.optional(z.array(AccountErasureStoreCancellationV1Schema)),
}));
export type AccountErasureReviewV1 = z.infer<typeof AccountErasureReviewV1Schema>;

export const ACCOUNT_ERASURE_REVIEW_UNAVAILABLE_CODE = 'account_erasure_review_unavailable' as const;
export const accountErasureReviewUnavailable = () => ({ ok: false as const,
  errorCode: ACCOUNT_ERASURE_REVIEW_UNAVAILABLE_CODE, error: ACCOUNT_ERASURE_REVIEW_UNAVAILABLE_CODE });
