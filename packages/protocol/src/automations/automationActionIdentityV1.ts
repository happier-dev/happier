import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ActionIdSchema, type ActionId } from '../actions/actionIds.js';
import { QualifiedPluginActionIdSchema, type QualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';

export type AutomationTriggerActionIdV1 = ActionId | QualifiedPluginActionId;

/** Action routing identities remain independent of private subject definitions. */
export const AutomationTriggerActionIdV1Schema: z.ZodMiniType<string> = lazyZodSchema(() => z.union([
  ActionIdSchema,
  QualifiedPluginActionIdSchema,
]));
export const AutomationActionPhaseV1Schema = lazyZodSchema(() => z.enum(['before', 'after']));

/** Shared safe terminal outcome; native producer declarations map their domain state once. */
export const AutomationActionOutcomeV1Schema = lazyZodSchema(() => z.enum(['succeeded', 'failed', 'cancelled', 'outcome_unknown']));
export type AutomationActionOutcomeV1 = z.infer<typeof AutomationActionOutcomeV1Schema>;
