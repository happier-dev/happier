import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { TeamCredentialDirectMaterialIdentityV1Schema } from './directMaterialCensusV1.js';
import { DirectMaterialUnavailableReasonSchema } from './directMaterialV1.js';
import { ProviderErrorCodeV1Schema } from '../../providers/errors.js';
import { TeamCredentialErrorCodeV1Schema } from './resourceV1.js';

export const TeamCredentialDirectMaterialReconcileInputV1Schema = lazyZodSchema(() => z.strictObject({
  teamId: z.nullable(TeamCredentialDirectMaterialIdentityV1Schema),
  resourceId: TeamCredentialDirectMaterialIdentityV1Schema,
}));
export type TeamCredentialDirectMaterialReconcileInputV1 = z.infer<
  typeof TeamCredentialDirectMaterialReconcileInputV1Schema
>;

export const TeamCredentialDirectMaterialReconcileOutputV1Schema = lazyZodSchema(() => z.strictObject({
  prepared: z.number().check(z.int(), z.nonnegative()),
  remaining: z.number().check(z.int(), z.nonnegative()),
  failures: z.array(z.strictObject({
    sourceMemberKey: z.optional(z.string().check(z.minLength(1), z.maxLength(256))),
    reason: z.union([
      DirectMaterialUnavailableReasonSchema,
      ProviderErrorCodeV1Schema,
      TeamCredentialErrorCodeV1Schema,
      z.enum(['source_unavailable', 'recipient_unavailable', 'upload_failed', 'cancelled', 'access_only_expiry_unavailable',
        'share_again_required', 'share_record_unavailable', 'unencrypted_recipient_not_shared']),
    ]),
  })),
}));
export type TeamCredentialDirectMaterialReconcileOutputV1 = z.infer<
  typeof TeamCredentialDirectMaterialReconcileOutputV1Schema
>;
