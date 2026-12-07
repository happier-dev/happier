import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import type { WorkflowMaterializedLeafV1 } from './workflowDefinitionV1.js';

export const WorkflowRetryV1Schema = lazyZodSchema(() => z.strictObject({
  /** Total attempts for this occurrence, including the initial attempt. */
  maxAttempts: z.number().check(z.int(), z.positive()),
  /** Explicit opt-in when an attempt can repeat side effects. */
  allowSideEffects: z.optional(z.literal(true)),
}));

export type WorkflowRetryV1 = z.infer<typeof WorkflowRetryV1Schema>;

/** Action admission metadata is consumed before storing the executable Workflow contract. */
export type WorkflowActionAdmissionContractV1 = NonNullable<WorkflowMaterializedLeafV1['actionContract']>
  & Readonly<{ retrySafe?: boolean }>;
