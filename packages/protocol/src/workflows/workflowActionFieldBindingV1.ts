import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowActionTextDocumentV1Schema } from './workflowActionTextV1.js';
import { WorkflowValueReferenceSchema } from './workflowReferenceV1.js';

export const WorkflowActionValueReferenceV1Schema = lazyZodSchema(() => z.union([
  WorkflowValueReferenceSchema,
  z.strictObject({ kind: z.literal('origin_session_id') }),
]));
export type WorkflowActionValueReferenceV1 = z.infer<typeof WorkflowActionValueReferenceV1Schema>;
export const WorkflowActionFieldBindingV1Schema = lazyZodSchema(() => z.union([
  WorkflowActionValueReferenceV1Schema,
  z.strictObject({ kind: z.literal('list'), items: z.array(WorkflowActionValueReferenceV1Schema) }),
  z.strictObject({ kind: z.literal('object'), fields: z.record(z.string(), WorkflowActionValueReferenceV1Schema) }),
  /** Workflow values inside the field's text, substituted at run time by the field's declared type. */
  z.strictObject({ kind: z.literal('text'), document: WorkflowActionTextDocumentV1Schema, input: z.array(WorkflowActionValueReferenceV1Schema) }),
]));
export type WorkflowActionFieldBindingV1 = z.infer<typeof WorkflowActionFieldBindingV1Schema>;
