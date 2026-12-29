import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const HomeMtlsMappingReviewV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.literal('home_mtls_mapping_review'),
  confirmation: z.nullable(z.string().check(z.regex(/^[0-9a-f]{64}$/))),
  impact: z.strictObject({
    counts: z.strictObject({
      automatic: z.number().check(z.int(), z.minimum(0)),
      needsAttention: z.number().check(z.int(), z.minimum(0)),
      blocked: z.number().check(z.int(), z.minimum(0)),
    }),
    items: z.array(z.strictObject({
      accountId: z.string().check(z.minLength(1)),
      displayName: z.nullable(z.string()),
      status: z.enum(['automatic', 'needs_attention', 'blocked']),
      reason: z.nullable(z.enum(['relink_required', 'collision', 'last_login', 'team_required'])),
    })),
    teamRequiresCertificate: z.optional(z.literal(true)),
    nextCursor: z.nullable(z.string()),
  }),
}));
export type HomeMtlsMappingReviewV1 = z.infer<typeof HomeMtlsMappingReviewV1Schema>;
