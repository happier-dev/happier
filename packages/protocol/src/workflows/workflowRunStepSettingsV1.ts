import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowBlockIdSchema } from './workflowReferenceV1.js';
import { WorkflowRetryV1Schema } from './workflowRetryV1.js';
import { WorkflowLoopLimitV1Schema, WorkflowStepSchema, WorkflowStepSelectionV1Schema } from './workflowV1.js';

export const WorkflowRunEditedEngineV1Schema = lazyZodSchema(() => z.strictObject({
  agentTarget: WorkflowStepSelectionV1Schema.shape.agentTarget,
  modelSelection: WorkflowStepSelectionV1Schema.shape.modelSelection,
  roleId: WorkflowStepSelectionV1Schema.shape.roleId,
}));

export type WorkflowRunEditedEngineV1 = z.infer<typeof WorkflowRunEditedEngineV1Schema>;

export const WorkflowRunRevisionAttributionV1Schema = lazyZodSchema(() => z.strictObject({
  editorAccountId: z.string().check(z.minLength(1)),
  editedAtMs: z.number().check(z.int(), z.nonnegative()),
}));
export const WorkflowRunRevisionHistoryEntryV1Schema = lazyZodSchema(() => z.strictObject({
  revision: z.number().check(z.int(), z.positive()),
  blockIds: z.array(WorkflowBlockIdSchema),
  /** Which of `blockIds` this change left out of the Run. */
  omittedBlockIds: z.optional(z.array(WorkflowBlockIdSchema)),
  /** Which of `blockIds` this change put in another place of their list; both, where two neighbours only changed places. */
  movedBlockIds: z.optional(z.array(WorkflowBlockIdSchema)),
  attribution: z.optional(WorkflowRunRevisionAttributionV1Schema),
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
  z.strictObject({
    ...commonFields(), kind: z.literal('action'),
    literalInputs: z.optional(z.record(z.string(), StrictJsonValueSchema)),
  }),
  z.strictObject({
    blockId: WorkflowBlockIdSchema,
    kind: z.literal('loop'),
    maxIterations: z.optional(WorkflowLoopLimitV1Schema),
    maxElapsedMs: z.optional(WorkflowLoopLimitV1Schema),
  }),
]));
export type WorkflowRunStepSettingsV1 = z.infer<typeof WorkflowRunStepSettingsV1Schema>;
