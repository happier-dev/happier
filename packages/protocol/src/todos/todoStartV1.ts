import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { defineProtocolObject, defineProtocolString } from '../plugins/actions/protocolComposableSchema.js';
import { TaskResourceAddressV1Schema, TaskResourceVersionV1Schema, type TaskResourceAddressV1 } from './taskResourceV1.js';

const attemptIdentity = defineProtocolString({ minLength: 1 });
export const TodoClaimAttemptBindingV1ProtocolSchema = defineProtocolObject({
  sessionId: attemptIdentity, runId: attemptIdentity.optional(),
}, { policy: 'closed' });
export type TodoClaimAttemptBindingV1 = ReturnType<typeof TodoClaimAttemptBindingV1ProtocolSchema.parse>;

export const InternalTaskStartBaseV1Schema = lazyZodSchema(() => z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('composer'), ref: z.string().check(z.trim(), z.minLength(1)), predecessor: z.optional(TaskResourceAddressV1Schema) }),
  z.strictObject({ source: z.literal('predecessor'), ref: z.string().check(z.minLength(1)), predecessor: TaskResourceAddressV1Schema }),
  z.strictObject({ source: z.literal('project'), predecessor: z.optional(TaskResourceAddressV1Schema) }),
]));
export type InternalTaskStartBaseV1 = z.infer<typeof InternalTaskStartBaseV1Schema>;

export const InternalTaskScopeSchema = lazyZodSchema(() => z.strictObject({ serverId: z.string().check(z.minLength(1)), accountId: z.string().check(z.minLength(1)) }));
export const InternalTaskStartChoiceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('branch'), ref: z.string().check(z.trim(), z.minLength(1)) }),
  z.strictObject({ kind: z.literal('default') }),
]));
export type InternalTaskStartChoiceV1 = z.infer<typeof InternalTaskStartChoiceV1Schema>;
export const InternalTaskBaseUnavailableV1Schema = lazyZodSchema(() => z.strictObject({
  predecessor: TaskResourceAddressV1Schema,
  title: z.optional(z.string()),
  choices: z.tuple([z.literal('branch'), z.literal('default')]),
}));
export type InternalTaskBaseUnavailableV1 = z.infer<typeof InternalTaskBaseUnavailableV1Schema>;
export function internalTaskBaseUnavailableV1(predecessor: TaskResourceAddressV1, title?: string) {
  return { status: 'refused' as const, reason: 'task_base_unavailable' as const,
    baseUnavailable: { predecessor, ...(title === undefined ? {} : { title }), choices: ['branch', 'default'] } satisfies InternalTaskBaseUnavailableV1 };
}
export const InternalTaskStartAdmissionV1Schema = lazyZodSchema(() => z.strictObject({
  task: TaskResourceAddressV1Schema, scope: InternalTaskScopeSchema, version: TaskResourceVersionV1Schema,
  base: z.optional(InternalTaskStartBaseV1Schema),
  unknownSpendingLimits: z.optional(z.array(TaskResourceAddressV1Schema)),
  replaceAttempt: z.optional(asProtocolZod(TodoClaimAttemptBindingV1ProtocolSchema)),
}));
export type InternalTaskStartAdmissionV1 = z.infer<typeof InternalTaskStartAdmissionV1Schema>;
