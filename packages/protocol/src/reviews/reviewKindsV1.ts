import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { defineProtocolLiteral, defineProtocolUnion } from '../plugins/actions/protocolComposableSchema.js';

export const ReviewEngineIdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export type ReviewEngineId = z.infer<typeof ReviewEngineIdSchema>;

export const ReviewSubjectKindV1ProtocolSchema = defineProtocolUnion([
  defineProtocolLiteral('comparison'), defineProtocolLiteral('pull_request'), defineProtocolLiteral('repository'),
]);
export const ReviewSubjectKindV1Schema = asProtocolZod(ReviewSubjectKindV1ProtocolSchema);
export const ReviewSourceKindV1Schema = z.enum(['direct', 'workflow']);
export const ReviewRoundStateV1Schema = z.enum(['running', 'completed', 'partial', 'failed', 'cancelled']);
export type ReviewSubjectKindV1 = z.infer<typeof ReviewSubjectKindV1Schema>;
export type ReviewSourceKindV1 = z.infer<typeof ReviewSourceKindV1Schema>;
export type ReviewRoundStateV1 = z.infer<typeof ReviewRoundStateV1Schema>;
