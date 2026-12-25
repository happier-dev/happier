import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { MessageActionReferenceV1ProtocolSchema } from '../sessions/messages/messageActionReferenceV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { defineProtocolJsonValue, defineProtocolLiteral, defineProtocolObject, defineProtocolString, type ProtocolSchemaInput, type ProtocolSchemaOutput } from '../plugins/actions/protocolComposableSchema.js';

/** Selection and policy remain with the canonical dynamic Action executor. */
export const ActionInvokeInputProtocolSchema = lazyDefinition(() => defineProtocolObject({
  action: PluginContributionIdentityV1Schema,
  input: defineProtocolJsonValue().optional(),
  expectedContributorOccurrenceId: defineProtocolString({ minLength: 1 }).optional(),
  clientId: defineProtocolString({ minLength: 1 }).optional(),
  messageActionReference: MessageActionReferenceV1ProtocolSchema.optional(),
  /** The caller admitted only a declared read; the receiving host refuses any other operand. */
  requiredReadOnly: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' }));
export type ActionInvokeInput = ProtocolSchemaOutput<typeof ActionInvokeInputProtocolSchema>;
// Dynamic invocation admits untrusted author input at the existing host boundary;
// the portable parser remains the only owner of its validated JSON output.
export const ActionInvokeInputSchema: z.ZodMiniType<ActionInvokeInput,
  Omit<ProtocolSchemaInput<typeof ActionInvokeInputProtocolSchema>, 'input'> & { input?: unknown }
> = asProtocolZod(ActionInvokeInputProtocolSchema);

/** What a call fills in: it acts on the device it runs on, and the App holds the rest. */
export const ActionInvokeVoiceInputSchema = asProtocolZod(lazyDefinition(() => defineProtocolObject({
  action: PluginContributionIdentityV1Schema,
  input: defineProtocolJsonValue().optional(),
}, { policy: 'additive-open/drop' })));

export const ACTION_EXECUTE_TOOL_NAME = 'action_execute';

export const actionExecuteToolInputSchema = lazyZodSchema(() => z.looseObject({
  actionId: z.string().check(z.minLength(1)),
  input: z.optional(z.unknown()),
  /** External MCP selects the Machine through the same admission as an SDK target. */
  machineId: z.optional(z.string().check(z.minLength(1))),
}));
