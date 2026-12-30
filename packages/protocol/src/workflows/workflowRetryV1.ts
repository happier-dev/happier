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

/**
 * The one retry-consent rule: more than one attempt of something that can repeat what it already did (an Agent
 * step, Code, or an Action not declared `retrySafe`) needs the author's explicit `allowSideEffects`. Admission
 * refuses it otherwise; the editor reads the same rule to ask for consent beside Attempts.
 */
export function workflowRetryNeedsConsentV1(retry: WorkflowRetryV1 | undefined, retrySafe: boolean): boolean {
  return retry !== undefined && retry.maxAttempts > 1 && retry.allowSideEffects !== true && !retrySafe;
}

/** Action admission metadata is consumed before storing the executable Workflow contract. */
export type WorkflowActionAdmissionContractV1 = NonNullable<WorkflowMaterializedLeafV1['actionContract']>
  & Readonly<{ retrySafe?: boolean; connectionInputPaths?: readonly string[] }>;
