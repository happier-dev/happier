import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowBlockIdSchema } from './workflowReferenceV1.js';
import { WorkflowRetryV1Schema } from './workflowRetryV1.js';
import { WorkflowStepSchema, WorkflowStepSelectionV1Schema } from './workflowV1.js';

const WorkflowRunEditedEngineV1Schema = lazyZodSchema(() => z.strictObject({
  agentTarget: WorkflowStepSelectionV1Schema.shape.agentTarget,
  modelSelection: WorkflowStepSelectionV1Schema.shape.modelSelection,
  roleId: WorkflowStepSelectionV1Schema.shape.roleId,
}));

const commonFields = () => ({
  blockId: WorkflowBlockIdSchema,
  timeoutMs: WorkflowStepSchema.shape.timeoutMs,
  maxAttempts: z.optional(WorkflowRetryV1Schema.shape.maxAttempts),
});

export const WorkflowRunStepSettingsV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    ...commonFields(), kind: z.literal('step'),
    instructions: WorkflowStepSchema.shape.document.shape.text,
    engine: WorkflowRunEditedEngineV1Schema,
  }),
  z.strictObject({ ...commonFields(), kind: z.literal('action') }),
]));
export type WorkflowRunStepSettingsV1 = z.infer<typeof WorkflowRunStepSettingsV1Schema>;
