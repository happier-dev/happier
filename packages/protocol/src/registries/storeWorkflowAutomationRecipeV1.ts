import { AutomationPluginEventDefinitionTriggerSchema, AutomationScheduleTriggerSchema } from '../automations/automationTriggerDefinition.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

const StoreWorkflowTriggerV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: AutomationScheduleTriggerSchema.shape.kind,
    schedule: AutomationScheduleTriggerSchema.shape.schedule,
  }),
  z.strictObject({
    kind: z.literal('pluginEvent'),
    eventRef: AutomationPluginEventDefinitionTriggerSchema.shape.eventRef,
    sourceContractVersion: AutomationPluginEventDefinitionTriggerSchema.shape.sourceContractVersion,
  }),
]));

export const StoreWorkflowAutomationRecipeV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.trim(), z.minLength(1)),
  triggers: z.array(StoreWorkflowTriggerV1Schema).check(z.minLength(1)),
}));
