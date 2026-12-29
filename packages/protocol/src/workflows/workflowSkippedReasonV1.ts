import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const WORKFLOW_SKIPPED_REASONS_V1 = [
  'no_work',
  'no_matching_tests',
  'unchanged',
  'overlap_coalesced',
  'stale',
  'source_unavailable',
  'abstain',
] as const;
export const WorkflowSkippedReasonV1Schema = lazyZodSchema(() => z.enum(WORKFLOW_SKIPPED_REASONS_V1));
export type WorkflowSkippedReasonV1 = z.infer<typeof WorkflowSkippedReasonV1Schema>;
