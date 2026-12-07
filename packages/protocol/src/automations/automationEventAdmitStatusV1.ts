import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ManagedRefusalCodeV1Schema } from '../machines/managed/managedRefusalCodeV1.js';

export const AutomationEventRefreshDefinitionStatusV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('refreshDefinition'),
  reason: z.enum(['definitionStale', 'observationTargetChanged']),
}));

export const AutomationEventBlockedStatusV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('blocked'),
  reason: z.union([z.enum(['capacity', 'temporarilyUnavailable', 'occurrenceConflict', 'noEnabledAssignment']),
    ManagedRefusalCodeV1Schema]),
}));

/**
 * The canonical unresolved Event-admission status. Webhook dead-letter
 * diagnostics retain this exact status without the live result's
 * `checkpointSafe` member; they must not copy its reason union.
 */
export const AutomationEventAdmitUnresolvedStatusV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  AutomationEventRefreshDefinitionStatusV1Schema,
  AutomationEventBlockedStatusV1Schema,
]));

export type AutomationEventAdmitUnresolvedStatusV1 = z.infer<
  typeof AutomationEventAdmitUnresolvedStatusV1Schema
>;
