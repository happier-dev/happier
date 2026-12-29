import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { WorkflowAutomationDefinitionRefV1StringSchema } from '../workflowDefinitionRefV1.js';
import { WorkflowDefinitionV1Schema } from '../workflowV1.js';
import { WorkflowTriggerTestSelectionV1Schema } from '../workflowTestSelectionV1.js';

export const TriggerTargetV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workflow'), ref: WorkflowAutomationDefinitionRefV1StringSchema, testSelection: z.optional(WorkflowTriggerTestSelectionV1Schema) }),
  z.strictObject({ kind: z.literal('inline'), definition: WorkflowDefinitionV1Schema, testSelection: z.optional(WorkflowTriggerTestSelectionV1Schema) }),
]));
export type TriggerTargetV1 = z.infer<typeof TriggerTargetV1Schema>;
