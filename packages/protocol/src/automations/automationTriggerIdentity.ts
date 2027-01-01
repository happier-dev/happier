import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { AutomationIdV1Schema } from './automationIdV1.js';

import {
  defineProtocolNumber,
  defineProtocolString,
} from '../plugins/actions/protocolComposableSchema.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';

/** Stable identity of one mutable automatic trigger. */
export const AutomationTriggerIdProtocolSchema = defineProtocolString({
  minLength: 1,
  maxLength: 191,
  pattern: '^(?!\\s)[\\s\\S]*\\S$(?![\\s\\S])',
});
export const AutomationTriggerIdSchema = lazyZodSchema(() => asProtocolZod(AutomationTriggerIdProtocolSchema)
  .brand<'AutomationTriggerId'>());
export type AutomationTriggerId = z.infer<typeof AutomationTriggerIdSchema>;

/** The fixed first ID of a trigger that can be recreated after retirement. */
export const AutomationTriggerSuccessorRequestSchema = lazyZodSchema(() => z.strictObject({
  successorTriggerId: z.uuid(),
}));
export const AutomationTriggerSuccessorResponseSchema = lazyZodSchema(() => z.strictObject({
  triggerId: AutomationTriggerIdSchema,
}));
export const AutomationTriggerSuccessorResponseAnswerSchema: typeof AutomationTriggerSuccessorResponseSchema =
  createAnswerReadSchema(AutomationTriggerSuccessorResponseSchema);
export function automationTriggerSuccessorPrefix(triggerId: string): string {
  return `${triggerId}:`;
}

/** Existing persisted parent/child locator, independent of a source's private config. */
export const AutomationTriggerReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema), triggerId: AutomationTriggerIdSchema,
}));
export type AutomationTriggerReferenceV1 = z.infer<typeof AutomationTriggerReferenceV1Schema>;

/** Independent currentness witness for one trigger definition. */
export const AutomationTriggerRevisionProtocolSchema = defineProtocolNumber({
  integer: true,
  minimum: 0,
  maximum: Number.MAX_SAFE_INTEGER,
});
export const AutomationTriggerRevisionSchema = asProtocolZod(
  AutomationTriggerRevisionProtocolSchema,
);
export type AutomationTriggerRevision = z.infer<typeof AutomationTriggerRevisionSchema>;

export const AutomationTriggerKindSchema = lazyZodSchema(() => z.enum([
    'action',
  'schedule',
  'pluginEvent',
  'sessionLifecycle',
  'runLifecycle',
  'prComment',
  'ciFailed',
]));
export type AutomationTriggerKind = z.infer<typeof AutomationTriggerKindSchema>;

/** Portable Event address, independent of the trigger's runtime projection. */
export const AutomationPluginEventRefSchema = lazyZodSchema(() => z.strictObject({
  pluginId: z.string().check(z.minLength(1)),
  localId: z.string().check(z.minLength(1)),
}));
export type AutomationPluginEventRef = z.infer<typeof AutomationPluginEventRefSchema>;
