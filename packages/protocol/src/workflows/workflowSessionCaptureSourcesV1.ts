import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { ActionSessionAddressV1Schema } from '../actions/sessionAddressV1.js';
import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const WorkflowSessionCaptureItemIdV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1)));
export const WorkflowSessionCaptureItemKindV1Schema = lazyZodSchema(() => z.enum(['plan_item', 'helper_run', 'request']));
export const WorkflowSessionCapturePrivateInputKindV1Schema = lazyZodSchema(() =>
  z.enum(['saved_secret', 'account', 'key', 'folder', 'computer', 'consent']));
const WorkflowSessionCaptureItemRefV1Schema = lazyZodSchema(() => z.strictObject({
  id: WorkflowSessionCaptureItemIdV1Schema, kind: WorkflowSessionCaptureItemKindV1Schema,
}));
export const WorkflowSessionCaptureSourcesV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  kind: z.literal('session_sources'),
  items: z.array(z.extend(WorkflowSessionCaptureItemRefV1Schema, {
    title: z.string(), requestText: z.string(),
    actor: z.optional(z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('agent'), agentTarget: AgentExecutionTargetV1Schema }),
      z.strictObject({ kind: z.literal('role'), roleId: z.string().check(z.minLength(1)) }),
    ])),
    outcome: z.string(), order: z.number().check(z.int(), z.nonnegative()),
    dependsOnIds: z.array(WorkflowSessionCaptureItemIdV1Schema),
    requiredInputs: z.optional(z.array(z.strictObject({
      name: z.string().check(z.minLength(1)), kind: WorkflowSessionCapturePrivateInputKindV1Schema,
    }))),
  })).check(z.refine(items => new Set(items.map(item => item.id)).size === items.length)),
})));
export type WorkflowSessionCaptureSourcesV1 = z.infer<typeof WorkflowSessionCaptureSourcesV1Schema>;

/** Descriptive lineage. Session access and execution do not use this metadata. */
export const WorkflowSessionCaptureProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  session: ActionSessionAddressV1Schema, items: z.array(WorkflowSessionCaptureItemRefV1Schema),
}));
