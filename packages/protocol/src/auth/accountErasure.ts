import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { BrokerJobV1Schema } from '../broker/brokerJobV1.js';
import { HomeAccountDeleteResultV1Schema } from '../home/governance/accounts.js';
import { HomeGovernanceErrorV1Schema } from '../home/governance/errors.js';
import { ManagedResourceDispositionV1Schema } from '../machines/managed/managedDependencyV1.js';
import { AccountErasureStoreCancellationV1Schema, ReviewedTeamArtifactIdsV1Schema } from './accountErasureReviewBindingV1.js';

export const ACCOUNT_ERASURE_CONFIRMATION_V1 = 'DELETE' as const;
export const AccountErasureRequestV1Schema = z.strictObject({
  confirmation: z.literal(ACCOUNT_ERASURE_CONFIRMATION_V1),
  storeCancellationAcknowledged: z.optional(z.literal(true)),
  managedResourceDispositions: z.optional(z.array(ManagedResourceDispositionV1Schema)),
  reviewedTeamArtifactIds: z.optional(ReviewedTeamArtifactIdsV1Schema),
  rentalPress: z.optional(BrokerJobV1Schema),
});
export type AccountErasureRequestV1 = z.infer<typeof AccountErasureRequestV1Schema>;
// Both entry points report committed retirement separately from confirmed physical deletion.
export const AccountErasureResponseV1Schema = createAnswerReadSchema(HomeAccountDeleteResultV1Schema);
export type AccountErasureResponseV1 = z.infer<typeof AccountErasureResponseV1Schema>;
export const ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1 = 'Store subscriptions keep billing until you cancel them in their stores. Deleting your account does not cancel them.' as const;
export const AccountErasureErrorV1Schema = z.union([z.strictObject({
  error: z.enum([
    'invalid_request',
    'present_user_required',
  ]),
}), z.strictObject({
  error: z.literal('account_erasure_store_cancellation_review_required'),
  warning: z.literal(ACCOUNT_ERASURE_STORE_CANCELLATION_WARNING_V1),
  storeCancellations: z.array(AccountErasureStoreCancellationV1Schema),
}), HomeGovernanceErrorV1Schema]);
export const AccountErasureErrorV1AnswerSchema: typeof AccountErasureErrorV1Schema =
  createAnswerReadSchema(AccountErasureErrorV1Schema);
export type AccountErasureErrorV1 = z.infer<typeof AccountErasureErrorV1Schema>;
export const ACCOUNT_ERASURE_HTTP_PATH_V1 = '/v1/auth/account/delete' as const;
