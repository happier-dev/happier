import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowRunIdV1Schema } from './workflowIdsV1.js';
import { WorkflowInvocationPathV1Schema } from './workflowInvocationPathV1.js';
import { WorkflowBlockIdSchema } from './workflowReferenceV1.js';

export const WorkflowSelectedTestV1Schema = lazyZodSchema(() => z.strictObject({
  blockId: WorkflowBlockIdSchema,
  scope: z.optional(WorkflowInvocationPathV1Schema.shape.scope),
}));
export type WorkflowSelectedTestV1 = z.infer<typeof WorkflowSelectedTestV1Schema>;

const exactWorkflowTestSelection = () => z.strictObject({ kind: z.literal('exact'), tests: z.array(WorkflowSelectedTestV1Schema) });

export const WorkflowTestSelectionRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('failed_in_run'), runId: WorkflowRunIdV1Schema }),
  exactWorkflowTestSelection(),
  z.strictObject({ kind: z.literal('changed_files'), complete: z.boolean(), paths: z.optional(z.array(z.string())) }),
]));
export type WorkflowTestSelectionRequestV1 = z.infer<typeof WorkflowTestSelectionRequestV1Schema>;

export const WorkflowTriggerTestSelectionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all') }),
  exactWorkflowTestSelection(),
  z.strictObject({ kind: z.literal('changed_files') }),
]));
export type WorkflowTriggerTestSelectionV1 = z.infer<typeof WorkflowTriggerTestSelectionV1Schema>;

export const WorkflowAcceptedTestSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  request: WorkflowTestSelectionRequestV1Schema,
  testBlockIds: z.array(WorkflowBlockIdSchema),
  tests: z.array(WorkflowSelectedTestV1Schema),
  missingTests: z.optional(z.array(WorkflowSelectedTestV1Schema)),
  changedFilesIncomplete: z.optional(z.literal(true)),
}));
export type WorkflowAcceptedTestSelectionV1 = z.infer<typeof WorkflowAcceptedTestSelectionV1Schema>;
