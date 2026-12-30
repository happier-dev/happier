import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const accountErasureSharedEnvironmentFieldsV1 = {
  environmentId: DeploymentIdentifierV1Schema,
  memberCount: z.number().check(z.int(), z.positive()),
};

export const accountErasureSharedEnvironmentDetailFieldsV1 = {
  projectName: z.optional(z.string()),
  memberNames: z.optional(z.array(z.string())),
};

/** An app the deletion can't remove: it stays on a computer or at a hosting platform. */
export const accountErasureRemainingDeploymentFieldsV1 = {
  environmentId: DeploymentIdentifierV1Schema,
  targetLinkId: DeploymentIdentifierV1Schema,
  targetKind: DeploymentIdentifierV1Schema,
  place: z.enum(['computer', 'platform']),
  /** The computers it was deployed to; absent at a platform. */
  machineIds: z.optional(z.array(DeploymentIdentifierV1Schema)),
};

/** `cloudflare-workers` reads as "Cloudflare Workers" where no platform catalog is loaded. */
export const deploymentTargetKindLabelV1 = (targetKind: string) => targetKind.split(/[-_\s]+/).filter(Boolean)
  .map(word => word[0]!.toUpperCase() + word.slice(1)).join(' ');

export const AccountErasureStoreCancellationV1Schema = z.strictObject({
  store: z.enum(['app_store', 'play_store', 'amazon']),
  url: z.string().check(z.url()),
});

export const ReviewedTeamArtifactIdsV1Schema = z.array(z.string().check(z.minLength(1)));

export const AccountErasureReviewV1Schema = lazyZodSchema(() => z.strictObject({
  sharedEnvironments: z.array(z.strictObject({ ...accountErasureSharedEnvironmentFieldsV1, name: z.string().check(z.trim(), z.minLength(1)) })),
  storeCancellations: z.optional(z.array(AccountErasureStoreCancellationV1Schema)),
  teamItemsEnding: z.optional(z.array(z.strictObject({ artifactId: z.string().check(z.minLength(1)), name: z.string() }))),
  /** One per target. Titles that can't be read are left out of the name; that never holds up the deletion. */
  remainingDeployments: z.optional(z.array(z.strictObject({ ...accountErasureRemainingDeploymentFieldsV1, name: z.string() }))),
}));
export type AccountErasureReviewV1 = z.infer<typeof AccountErasureReviewV1Schema>;

/** Detailed App disclosure is adjacent to the existing strict approval binding. */
export const AccountErasureSharedEnvironmentReviewV1Schema = lazyZodSchema(() => z.strictObject({
  unavailable: z.boolean(),
  environments: z.array(z.strictObject({ environmentId: DeploymentIdentifierV1Schema, ...accountErasureSharedEnvironmentDetailFieldsV1 })),
  teamEnvironmentsLosingOwnComputer: z.optional(z.array(z.string())),
  teamEnvironmentsEnding: z.optional(z.array(z.string())),
  teamEnvironmentsLosingContent: z.optional(z.array(z.string())),
}));
export type OpenedAccountErasureReviewV1 = AccountErasureReviewV1 & {
  sharedEnvironmentDetails?: z.infer<typeof AccountErasureSharedEnvironmentReviewV1Schema>;
};

export const AccountErasureConsentV1Schema = lazyZodSchema(() => z.strictObject({
  accountErasureStoreCancellationReviewed: z.optional(z.literal(true)),
  reviewedTeamArtifactIds: z.optional(ReviewedTeamArtifactIdsV1Schema),
}));
export type AccountErasureConsentV1 = z.infer<typeof AccountErasureConsentV1Schema>;

export function readConfirmedAccountErasureConsentV1(preview: unknown): AccountErasureConsentV1 | undefined {
  const review = AccountErasureReviewV1Schema.safeParse(readRecord(preview).accountErasure);
  if (!review.success) return undefined;
  const ids = review.data.teamItemsEnding?.map(({ artifactId }) => artifactId);
  if (!ids?.length && !review.data.storeCancellations?.length) return undefined;
  return {
    ...(review.data.storeCancellations?.length ? { accountErasureStoreCancellationReviewed: true as const } : {}),
    ...(ids?.length ? { reviewedTeamArtifactIds: ids } : {}),
  };
}

export const ACCOUNT_ERASURE_REVIEW_UNAVAILABLE_CODE = 'account_erasure_review_unavailable' as const;
export const accountErasureReviewUnavailable = () => ({ ok: false as const,
  errorCode: ACCOUNT_ERASURE_REVIEW_UNAVAILABLE_CODE, error: ACCOUNT_ERASURE_REVIEW_UNAVAILABLE_CODE });
