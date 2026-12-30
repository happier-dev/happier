import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowBlockIdSchema } from './workflowReferenceV1.js';

export const WorkflowInvocationPathV1Schema = lazyZodSchema(() => z.strictObject({
  blockId: z.union([WorkflowBlockIdSchema, z.literal('$root')]),
  scope: z.array(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('branch'), blockId: WorkflowBlockIdSchema, branchId: WorkflowBlockIdSchema }),
    z.strictObject({ kind: z.literal('iteration'), blockId: WorkflowBlockIdSchema, index: z.number().check(z.int(), z.nonnegative(), z.int()) }),
    z.strictObject({ kind: z.literal('workflow'), blockId: WorkflowBlockIdSchema }),
  ])),
}));
export type WorkflowInvocationPathV1 = z.infer<typeof WorkflowInvocationPathV1Schema>;
