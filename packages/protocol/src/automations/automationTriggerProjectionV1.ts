import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { AutomationEventSourceStatusV1Schema, AutomationEventSourceCatalogStatusStateV1Schema, UNSIGNED_DECIMAL_BIGINT_SCHEMA } from './automationEventSourceStatusV1.js';
import { AutomationEventPositiveSafeIntegerV1Schema } from './automationColumnBoundsV1.js';
import { AutomationPluginEventRefSchema, AutomationTriggerIdSchema, AutomationTriggerRevisionSchema } from './automationTriggerIdentity.js';
import { AutomationScheduleTriggerSchema } from './automationTriggerDefinition.js';
import { HomeViewCheckLocatorV1Schema } from '../dataViews/homeViewCheckV1.js';
import { AutomationOnceScheduleSchema } from './automationSchedule.js';
import { AutomationActionTriggerStructuralV1Schema, AutomationActionConsentTriggerSchema } from './automationActionTriggerV1.js';
import { AutomationSessionLifecycleStructuralConfigurationSchema } from './automationSessionLifecycle.js';
import { AutomationRunLifecycleTriggerSchema } from './automationRunLifecycle.js';
import { PluginMachineMaterializationRefV1Schema } from '../plugins/availability/materializationRefV1.js';
import { PluginJsonSchemaV2Schema } from '../plugins/contributions/publicTypes.js';
const TIMESTAMP_SCHEMA = z.number().check(z.int(), z.nonnegative(), z.int());
export { AutomationPluginEventRefSchema, type AutomationPluginEventRef } from './automationTriggerIdentity.js';

export const AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1 = 'mcp_webhook_subscription_expiring_machine_required';

const IDENTIFIER_SCHEMA = z.string().check(z.minLength(1));

/**
 * List/detail-safe catalog reconciliation facts for the current Event source.
 * Routing, Account, source, and materialization identity remain server-owned.
 */
export const AutomationEventSourceCatalogStatusSchema = lazyZodSchema(() => z.strictObject({
  observedRevision: UNSIGNED_DECIMAL_BIGINT_SCHEMA,
  adoptedRevision: z.nullable(UNSIGNED_DECIMAL_BIGINT_SCHEMA),
  state: AutomationEventSourceCatalogStatusStateV1Schema,
  scanStartedAt: z.nullable(TIMESTAMP_SCHEMA),
  nextRetryAt: z.nullable(TIMESTAMP_SCHEMA),
}));
export type AutomationEventSourceCatalogStatus = z.infer<
  typeof AutomationEventSourceCatalogStatusSchema
>;

export const AutomationCheckpointedPullObservationSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('checkpointedPull'),
  watcher: z.nullable(z.strictObject({
    machineId: IDENTIFIER_SCHEMA,
    machineInstallationId: IDENTIFIER_SCHEMA,
    pluginId: IDENTIFIER_SCHEMA,
    materializationId: IDENTIFIER_SCHEMA,
  })),
}));
export type AutomationCheckpointedPullObservation = z.infer<
  typeof AutomationCheckpointedPullObservationSchema
>;

export const AutomationSocketObservationSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('socket'),
  /** Exact materialization hosting the provider's observation session; null when unavailable. */
  watcher: z.nullable(z.strictObject({
    machineId: IDENTIFIER_SCHEMA,
    machineInstallationId: IDENTIFIER_SCHEMA,
    pluginId: IDENTIFIER_SCHEMA,
    materializationId: IDENTIFIER_SCHEMA,
  })),
}));
export type AutomationSocketObservation = z.infer<
  typeof AutomationSocketObservationSchema
>;

export const AutomationDurablePushObservationSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('durablePush'),
  webhookEndpointId: IDENTIFIER_SCHEMA,
  /** Safe current endpoint target; null when that exact endpoint is no longer available. */
  endpointMaterializationRef: z.nullable(PluginMachineMaterializationRefV1Schema),
  observationStartsAt: TIMESTAMP_SCHEMA,
}));
export type AutomationDurablePushObservation = z.infer<
  typeof AutomationDurablePushObservationSchema
>;

export const AutomationPluginEventTriggerSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('pluginEvent'),
  eventRef: AutomationPluginEventRefSchema,
  sourceSelectorId: IDENTIFIER_SCHEMA,
  sourceContractVersion: AutomationEventPositiveSafeIntegerV1Schema,
  homeViewCheck: z.optional(HomeViewCheckLocatorV1Schema),
  observation: z.union([
    AutomationCheckpointedPullObservationSchema,
    AutomationSocketObservationSchema,
    AutomationDurablePushObservationSchema,
  ]),
}));
export type AutomationPluginEventTrigger = z.infer<typeof AutomationPluginEventTriggerSchema>;

const AutomationTriggerProjectionBaseSchema = lazyZodSchema(() => z.strictObject({
  id: AutomationTriggerIdSchema,
  revision: AutomationTriggerRevisionSchema,
  enabled: z.boolean(),
  createdAt: TIMESTAMP_SCHEMA,
  updatedAt: TIMESTAMP_SCHEMA,
}));

export const AutomationScheduleTriggerProjectionSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationTriggerProjectionBaseSchema, {
  ...AutomationScheduleTriggerSchema.shape,
  nextRunAt: z.nullable(TIMESTAMP_SCHEMA),
  pausedUntil: z.optional(AutomationOnceScheduleSchema.shape.scheduledAt),
  pauseSource: z.optional(z.literal('spending_limit')),
  remainingOccurrences: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))),
})));

export const AutomationWebhookDeliveryAttentionV1Schema = z.enum(['historyGap', 'terminated']);
export type AutomationWebhookDeliveryAttentionV1 = z.infer<typeof AutomationWebhookDeliveryAttentionV1Schema>;
export const AutomationWebhookTerminationReasonV1Schema = z.enum(['access_denied', 'definitionStale', 'sourceContractIncompatible']);
export type AutomationWebhookTerminationReasonV1 = z.infer<typeof AutomationWebhookTerminationReasonV1Schema>;

export const AutomationPluginEventTriggerProjectionSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationTriggerProjectionBaseSchema, {
  ...AutomationPluginEventTriggerSchema.shape,
  /** The saved source requires its author to set it up on the Environment's new controller. */
  sourceSetupRequired: z.optional(z.literal('deploymentControllerChanged')),
  sourceStatus: z.nullable(AutomationEventSourceStatusV1Schema),
  sourceCatalogStatus: z.nullable(AutomationEventSourceCatalogStatusSchema),
  webhookRenewalWarning: z.optional(z.literal(AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1)),
  webhookSubscriptionExpiresAt: z.optional(TIMESTAMP_SCHEMA),
  webhookDeliveryAttention: z.optional(AutomationWebhookDeliveryAttentionV1Schema),
  webhookTerminationReason: z.optional(AutomationWebhookTerminationReasonV1Schema),
  /** Private editor detail only; null when the current Event declaration is unavailable. */
  payloadSchema: z.optional(z.nullable(PluginJsonSchemaV2Schema)),
  /** Optional list carrier for an observation-only Automation's private display. */
  triggerDefinitionEnvelope: z.optional(z.string().check(z.minLength(1))),
})));

export const AutomationSessionLifecycleTriggerStatusSchema = lazyZodSchema(() => z.discriminatedUnion('state', [
  z.strictObject({
    state: z.enum(['waiting', 'paused', 'sourceFailed', 'sourceCancelled', 'sourceUnavailable']),
    runId: z.null(),
  }),
  z.strictObject({
    state: z.enum(['triggered', 'running']),
    runId: IDENTIFIER_SCHEMA,
  }),
  z.strictObject({
    state: z.literal('finished'),
    runId: z.nullable(IDENTIFIER_SCHEMA),
  }),
]));
export type AutomationSessionLifecycleTriggerStatus = z.infer<
  typeof AutomationSessionLifecycleTriggerStatusSchema
>;

export const AutomationSessionLifecycleTriggerProjectionSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationTriggerProjectionBaseSchema, {
  kind: z.literal('sessionLifecycle'),
  ...AutomationSessionLifecycleStructuralConfigurationSchema.shape,
  remainingOccurrences: z.nullable(z.number().check(z.int(), z.nonnegative(), z.maximum(2_147_483_647))),
  status: AutomationSessionLifecycleTriggerStatusSchema,
})));

export const AutomationActionTriggerProjectionSchema = lazyZodSchema(() => z.extend(AutomationTriggerProjectionBaseSchema, {
  ...AutomationActionTriggerStructuralV1Schema.shape,
}));
export const AutomationActionConsentTriggerProjectionSchema = lazyZodSchema(() => z.extend(AutomationTriggerProjectionBaseSchema, {
  ...AutomationActionConsentTriggerSchema.shape,
}));

export const AutomationPullRequestWatchProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  deadline: AutomationOnceScheduleSchema,
  nextRunAt: AutomationScheduleTriggerProjectionSchema.shape.nextRunAt,
  remainingOccurrences: z.number().check(z.int(), z.minimum(0), z.maximum(1)),
}));
const pullRequestTriggerProjectionFields = () => ({
  ...AutomationTriggerProjectionBaseSchema.shape,
  sourceSessionId: IDENTIFIER_SCHEMA,
  watch: z.optional(AutomationPullRequestWatchProjectionV1Schema),
});

export const AutomationTriggerListItemSchema = lazyZodSchema(() => z.union([
  z.strictObject({ ...pullRequestTriggerProjectionFields(), kind: z.literal('prComment') }),
  z.strictObject({ ...pullRequestTriggerProjectionFields(), kind: z.literal('ciFailed') }),
  AutomationScheduleTriggerProjectionSchema,
  AutomationPluginEventTriggerProjectionSchema,
  AutomationSessionLifecycleTriggerProjectionSchema,
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationTriggerProjectionBaseSchema, { ...AutomationRunLifecycleTriggerSchema.shape,
    remainingOccurrences: z.number().check(z.int(), z.minimum(0), z.maximum(1)), status: AutomationSessionLifecycleTriggerStatusSchema })),
  AutomationActionTriggerProjectionSchema,
  AutomationActionConsentTriggerProjectionSchema,
]));
export type AutomationTriggerListItem = z.infer<typeof AutomationTriggerListItemSchema>;

export const AutomationScheduleTriggerDetailSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationScheduleTriggerProjectionSchema, { triggerDefinitionEnvelope: z.null() })));

export const AutomationPluginEventTriggerDetailSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationPluginEventTriggerProjectionSchema, {
    triggerDefinitionEnvelope: z.string().check(z.minLength(1)),
  })));

export const AutomationRunLifecycleTriggerDetailSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationTriggerProjectionBaseSchema, { ...AutomationRunLifecycleTriggerSchema.shape,
    remainingOccurrences: z.number().check(z.int(), z.minimum(0), z.maximum(1)), status: AutomationSessionLifecycleTriggerStatusSchema,
    triggerDefinitionEnvelope: z.null() })));

export const AutomationActionConsentTriggerDetailSchema = lazyZodSchema(() => z.extend(AutomationActionConsentTriggerProjectionSchema, { triggerDefinitionEnvelope: z.null() }));

export const AutomationTriggerDetailSchema = lazyZodSchema(() => z.union([
  z.strictObject({ ...pullRequestTriggerProjectionFields(), kind: z.literal('prComment'), triggerDefinitionEnvelope: z.string().check(z.minLength(1)) }),
  z.strictObject({ ...pullRequestTriggerProjectionFields(), kind: z.literal('ciFailed'), triggerDefinitionEnvelope: z.string().check(z.minLength(1)) }),
  AutomationScheduleTriggerDetailSchema,
  AutomationPluginEventTriggerDetailSchema,
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationSessionLifecycleTriggerProjectionSchema, {
    triggerDefinitionEnvelope: z.string().check(z.minLength(1)),
  })),
  AutomationRunLifecycleTriggerDetailSchema,
  z.extend(AutomationActionTriggerProjectionSchema, { triggerDefinitionEnvelope: z.string().check(z.minLength(1)) }),
  AutomationActionConsentTriggerDetailSchema,
]));
export type AutomationTriggerDetail = z.infer<typeof AutomationTriggerDetailSchema>;
