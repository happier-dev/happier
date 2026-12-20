import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { asProtocolZod, projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { AutomationIdV1Schema } from './automationIdV1.js';

export const AutomationConversationTargetsListInputV1Schema = lazyZodSchema(() => z.strictObject({
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(100))),
  cursor: z.optional(z.nullable(asProtocolZod(AutomationIdV1Schema))),
}));
export type AutomationConversationTargetsListInputV1 = z.infer<typeof AutomationConversationTargetsListInputV1Schema>;

/**
 * Binding an Automation to a conversation delegates unattended execution to an
 * external sender, so selection and the final binding confirmation need the
 * Automation's nonsecret execution consequences, not only its name. These are
 * Account-owned columns; no prompt, recipe, secret, or template content is
 * projected, and nothing here is readable only in plain mode.
 */
export const AutomationConversationTargetExecutionV1Schema = lazyZodSchema(() => z.strictObject({
  targetType: z.nullable(z.enum(['new_session', 'existing_session', 'execution_run'])),
  enabled: z.boolean(),
}));
export type AutomationConversationTargetExecutionV1 = z.infer<typeof AutomationConversationTargetExecutionV1Schema>;

export const AutomationConversationTargetsListItemV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema),
  label: z.string().check(z.minLength(1), z.maxLength(256)),
  execution: AutomationConversationTargetExecutionV1Schema,
}));
export type AutomationConversationTargetsListItemV1 = z.infer<typeof AutomationConversationTargetsListItemV1Schema>;

export const AutomationConversationTargetsListResultV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(AutomationConversationTargetsListItemV1Schema).check(z.maxLength(100)),
  nextCursor: z.nullable(asProtocolZod(AutomationIdV1Schema)),
}));
export type AutomationConversationTargetsListResultV1 = z.infer<typeof AutomationConversationTargetsListResultV1Schema>;

/** Public author projections retain the incumbent parser and derive its JSON Schema. */
export const AutomationConversationTargetsListInputV1ProtocolSchema = projectZodProtocolSchema(AutomationConversationTargetsListInputV1Schema);
export const AutomationConversationTargetsListResultV1ProtocolSchema = projectZodProtocolSchema(AutomationConversationTargetsListResultV1Schema);
