import { HomeViewCheckLocatorV1Schema, HomeViewCheckReachedEventRefV1Schema } from '../dataViews/homeViewCheckV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { Sep3415ManagedWebhookSourceInstanceIdV1Schema, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '../mcp/protocol2026V1.js';
import { ApprovalProfileIdV1Schema } from '../actions/approvalProfileIdV1.js';
export {
  resolveDefaultSessionApprovalProfileIdForSource,
  type SessionOriginSourceKindV1,
} from '../actions/approvalProfileIdV1.js';
import { AutomationSubjectV1Schema, AutomationSubjectStructuralV1Schema, checkAutomationSubjectStructuralV1 } from './automationSubjectV1.js';
import { z } from '../zodRuntimePolicy.js';
import { AutomationPullRequestTriggerSchema } from './pullRequestTrigger.js';
export { AutomationPullRequestTriggerSchema } from './pullRequestTrigger.js';
export type { AutomationPullRequestTrigger } from './pullRequestTrigger.js';

import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PluginMachineMaterializationRefV1Schema } from '../plugins/availability/materializationRefV1.js';
import {
  PluginWebhookEndpointIdV1Schema,
  PluginWebhookEventEndpointSetupV1Schema,
} from '../plugins/webhooks/endpointV1.js';
import {
  AutomationQualifiedPluginContributionRefV1Schema,
  AutomationSourceSelectorIdV1Schema,
} from './automationEventDeclarationV1.js';
import { AutomationEventPositiveSafeIntegerV1Schema } from './automationColumnBoundsV1.js';
import {
  AutomationEventSourceConfigV1Schema,
  AutomationEventSourceDisplayLabelV1Schema,
  AutomationEventSourceInstanceIdV1Schema,
} from './automationEventJsonBoundsV1.js';
import { ArtifactRevisionV1Schema } from '../artifacts/artifactRevisionV1.js';
import { AutomationEventFilterV1Schema } from './automationEventFilterV1.js';
import { AutomationDefinitionDisplayV1Schema } from './automationDefinitionDisplayV1.js';
import { PluginEventAutomationSetupResultV1Schema } from './automationEventSetupResultV1.js';
import {
  ENCRYPTED_STORED_CONTENT_SCHEMA,
  AutomationStoredContentEnvelopeV1Schema,
  addAutomationStoredEnvelopeUtf8LimitIssue,
} from './automationStoredContentEnvelopeV1.js';
import { AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1, AutomationSessionLifecycleConfigurationSchema, AutomationSessionLifecycleStructuralConfigurationSchema, projectAutomationSessionLifecycleStructuralConfiguration, AutomationSessionLifecycleEventSchema, type AutomationSessionLifecycleEvent } from './automationSessionLifecycle.js';
import { FOLLOW_EVENT_KINDS_V1, type FollowEventKindV1 } from '../sessions/follow/sessionFollowPolicyV1.js';
import { SessionPersonalEventKindV1Schema, resolveSessionPersonalFollowEventV1, type SessionPersonalEventKindV1 } from '../sessions/personal/eventKindV1.js';
import { AutomationRunLifecycleTriggerSchema, AutomationRunLifecycleTriggerInputSchema } from './automationRunLifecycle.js';
import { AutomationActionTriggerSchema, AutomationActionEncryptedTriggerSchema, AutomationActionConsentTriggerSchema, AutomationActionTriggerInputSchema } from './automationActionTriggerV1.js';
export * from './automationActionTriggerV1.js';
export * from './automationRunLifecycle.js';

import { AutomationOnceScheduleSchema, AutomationScheduleSchema, hasSameAutomationScheduleFields, type AutomationScheduleFields } from './automationSchedule.js';
export { AutomationOnceScheduleSchema } from './automationSchedule.js';

export const AUTOMATION_OVERLAP_POLICIES_V1 = [
  'skip_duplicate',
  'keep_latest',
  'queue_all',
  'allow_concurrent',
] as const;
export const AutomationOverlapPolicyV1Schema = lazyZodSchema(() => z.enum(AUTOMATION_OVERLAP_POLICIES_V1));
export type AutomationOverlapPolicyV1 = z.infer<typeof AutomationOverlapPolicyV1Schema>;

/** Scheduled checks default to `keep_latest` (coalesce overlaps); event triggers queue per distinct subject. */
export function resolveDefaultAutomationOverlapPolicyV1(triggerKind: string): AutomationOverlapPolicyV1 {
  return triggerKind === 'schedule' ? 'keep_latest' : 'queue_all';
}

export const AutomationCheckChartRefV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.trim(), z.minLength(1)),
  revision: ArtifactRevisionV1Schema,
}));
export type AutomationCheckChartRefV1 = z.infer<typeof AutomationCheckChartRefV1Schema>;

export const AutomationScheduleTriggerSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('schedule'),
  schedule: AutomationScheduleSchema,
  chartRef: z.optional(AutomationCheckChartRefV1Schema),
  overlapPolicy: z.optional(AutomationOverlapPolicyV1Schema),
  /** Request a new admitted revision when a schedule's approved effect changes at the same time. */
  advanceRevision: z.optional(z.literal(true)),
}));
export type AutomationScheduleTrigger = z.infer<typeof AutomationScheduleTriggerSchema>;

export const AutomationScheduleTriggerInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationScheduleTriggerSchema, {
  enabled: z.boolean(),
})));
export type AutomationScheduleTriggerInput = z.infer<typeof AutomationScheduleTriggerInputSchema>;

/** An omitted policy preserves the predecessor's behavior only for a retained legacy schedule. */
export function resolveAutomationScheduleOverlapPolicy(
  requested: AutomationOverlapPolicyV1 | null | undefined,
  retainLegacy: boolean,
): AutomationOverlapPolicyV1 | undefined {
  return requested ?? (retainLegacy ? undefined : resolveDefaultAutomationOverlapPolicyV1('schedule'));
}

export function automationScheduleTriggerMatchesReplay(
  stored: Parameters<typeof hasSameAutomationScheduleFields>[0],
  requested: AutomationScheduleFields,
  storedPolicy: AutomationOverlapPolicyV1 | undefined,
  requestedPolicy: AutomationOverlapPolicyV1 | undefined,
): boolean {
  return hasSameAutomationScheduleFields(stored, {
    ...requested,
    scheduleExpr: requested.scheduleExpr?.trim() ?? null,
    timezone: requested.timezone?.trim() ?? null,
  }) && storedPolicy === resolveAutomationScheduleOverlapPolicy(requestedPolicy, storedPolicy === undefined);
}

export function automationTriggerMatchesReplayState(
  stored: Readonly<{ id: string; revision: number; kind: string; enabled: boolean }>,
  requested: Readonly<{ triggerId: string; trigger: AutomationTriggerDefinitionInput }>,
  mode: 'create' | 'edit',
): boolean {
  return stored.id === requested.triggerId
    && (mode === 'edit' || stored.revision === 0)
    && stored.kind === requested.trigger.kind
    && stored.enabled === requested.trigger.enabled
    && !(requested.trigger.kind === 'schedule' && requested.trigger.advanceRevision);
}

export const AutomationSessionLifecycleTriggerSchema = lazyZodSchema(() => z.strictObject({
    ...AutomationSessionLifecycleConfigurationSchema.shape,
    kind: z.literal('sessionLifecycle'),
}));
export type AutomationSessionLifecycleTrigger = z.infer<typeof AutomationSessionLifecycleTriggerSchema>;

export const AutomationSessionLifecycleStructuralTriggerSchema = lazyZodSchema(() => z.strictObject({
    ...AutomationSessionLifecycleStructuralConfigurationSchema.shape,
    kind: z.literal('sessionLifecycle'),
}).check(z.superRefine(checkAutomationSubjectStructuralV1)));
export type AutomationSessionLifecycleStructuralTrigger = z.infer<typeof AutomationSessionLifecycleStructuralTriggerSchema>;

export const AutomationSessionLifecycleEncryptedTriggerSchema = lazyZodSchema(() => z.strictObject({
    ...AutomationSessionLifecycleStructuralTriggerSchema.shape,
    triggerDefinitionEnvelope: AutomationStoredContentEnvelopeV1Schema,
}).check(z.superRefine(checkAutomationSubjectStructuralV1)));
export type AutomationSessionLifecycleEncryptedTrigger = z.infer<typeof AutomationSessionLifecycleEncryptedTriggerSchema>;

/** Initial-Session DTOs consume this named authored arm before binding birth. */
export const AutomationSessionLifecycleAuthoredTriggerInputSchema = lazyZodSchema(() => z.strictObject({
    ...AutomationSessionLifecycleTriggerSchema.shape,
    enabled: z.boolean(),
}));
export const AutomationSessionLifecycleTriggerInputSchema = lazyZodSchema(() => z.union([
    AutomationSessionLifecycleAuthoredTriggerInputSchema,
    z.strictObject({ ...AutomationSessionLifecycleEncryptedTriggerSchema.shape, enabled: z.boolean() })
        .check(z.superRefine(checkAutomationSubjectStructuralV1)),
]));
export type AutomationSessionLifecycleTriggerInput = z.infer<typeof AutomationSessionLifecycleTriggerInputSchema>;

/** An Account lifecycle event has no authored or structurally bound subject. */
export function isAccountSessionLifecycleTriggerV1(trigger: Readonly<{
    kind: string; subject?: unknown; subjectKind?: unknown; sourceSessionId?: string | null;
}>): boolean {
    return trigger.kind === 'sessionLifecycle' && trigger.subject === undefined
        && trigger.subjectKind == null && trigger.sourceSessionId == null;
}

export function projectAutomationSessionLifecycleStructuralTrigger(
    trigger: AutomationSessionLifecycleTrigger,
): AutomationSessionLifecycleStructuralTrigger {
    return AutomationSessionLifecycleStructuralTriggerSchema.parse({
        kind: 'sessionLifecycle', ...projectAutomationSessionLifecycleStructuralConfiguration(trigger),
    });
}

/** Stable exact-turn registration refusals derived by the Session owner. */
export const AutomationSessionLifecycleRegistrationErrorCodeSchema = lazyZodSchema(() => z.enum([
  'sourceSessionUnavailable',
  'sourceTurnNotCurrent',
  'sourceTurnUnavailable',
  'sourceTurnNotInProgress',
  'executionTargetInequalityUnproven',
  'sourceMatchesExecutionTarget',
  'session_already_started',
  'session_trigger_current_turn_requires_session',
]));
export type AutomationSessionLifecycleRegistrationErrorCode = z.infer<
  typeof AutomationSessionLifecycleRegistrationErrorCodeSchema
>;

export const AutomationPluginEventObservationTransportInputSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('checkpointedPull'),
    watcherMaterializationRef: PluginMachineMaterializationRefV1Schema,
  }),
  z.strictObject({
    kind: z.literal('socket'),
    /** The exact plugin materialization hosting the provider's observation session. */
    watcherMaterializationRef: PluginMachineMaterializationRefV1Schema,
  }),
  z.strictObject({
    kind: z.literal('durablePush'),
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    // Absent when a hosted Workflow reuses an Account endpoint that is owned by the Home.
    endpointMaterializationRef: z.optional(PluginMachineMaterializationRefV1Schema),
    webhookRoutingSourceInstanceId: AutomationEventSourceInstanceIdV1Schema,
    // Existing owned endpoints reuse their stored setup and installation consent.
    setup: z.optional(PluginWebhookEventEndpointSetupV1Schema),
  }),
]));
export type AutomationPluginEventObservationTransportInput = z.infer<
  typeof AutomationPluginEventObservationTransportInputSchema
>;

export const AutomationPluginEventDefinitionTriggerSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('pluginEvent'),
  /** Account-private Automation label carried by the incumbent Event definition envelope. */
  automationDisplay: z.optional(AutomationDefinitionDisplayV1Schema),
  subject: z.optional(AutomationSubjectV1Schema),
  eventRef: asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema),
  sourceInstanceId: AutomationEventSourceInstanceIdV1Schema,
  sourceContractVersion: AutomationEventPositiveSafeIntegerV1Schema,
  sourceConfig: asProtocolZod(AutomationEventSourceConfigV1Schema),
  displayLabel: AutomationEventSourceDisplayLabelV1Schema,
  observationTransport: AutomationPluginEventObservationTransportInputSchema,
  filter: z.nullable(AutomationEventFilterV1Schema),
  overlapPolicy: z.optional(AutomationOverlapPolicyV1Schema),
  maximumObservationAgeMs: z.nullable(z.number().check(z.int(), z.nonnegative(), z.int())),
  defaultApprovalProfileId: z.optional(z.nullable(ApprovalProfileIdV1Schema)),
  strangersCanWrite: PluginEventAutomationSetupResultV1Schema.shape.strangersCanWrite,
}));
export type AutomationPluginEventDefinitionTrigger = z.infer<
  typeof AutomationPluginEventDefinitionTriggerSchema
>;

/** Retained Events can have a descriptive declaration name even when the catalog is unavailable. */
export function readOfflineAutomationEventName(event: AutomationPluginEventDefinitionTrigger['eventRef'], locale?: string): string | null {
  const label = event.localId.split('/').at(-1)?.replace(/[-_.]v[0-9]+$/iu, '');
  if (!label || !/^\p{L}+(?:[-_.]\p{L}+)*$/u.test(label)) return null;
  const words = label.replace(/[-_.]/gu, ' ');
  return words[0]!.toLocaleUpperCase(locale) + words.slice(1);
}

export const AutomationEncryptedTriggerDefinitionEnvelopeV1Schema =
  ENCRYPTED_STORED_CONTENT_SCHEMA.check(z.superRefine((value, context) => {
    addAutomationStoredEnvelopeUtf8LimitIssue(
      value,
      context,
      'Stored Automation envelope exceeds its UTF-8 byte limit',
    );
  }));
export type AutomationEncryptedTriggerDefinitionEnvelopeV1 = z.infer<
  typeof AutomationEncryptedTriggerDefinitionEnvelopeV1Schema
>;

/** The optional deadline is scheduler routing, separate from the private PR selector. */
export const AutomationAuthoredPullRequestTriggerSchema = lazyZodSchema(() => z.strictObject({
  ...AutomationPullRequestTriggerSchema.shape,
  deadline: z.optional(AutomationOnceScheduleSchema),
}));

export const AutomationPullRequestEncryptedTriggerSchema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['prComment', 'ciFailed']),
  triggerDefinitionEnvelope: AutomationEncryptedTriggerDefinitionEnvelopeV1Schema,
  deadline: AutomationAuthoredPullRequestTriggerSchema.shape.deadline,
}));

export const AutomationPullRequestTriggerInputSchema = lazyZodSchema(() => z.union([
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationAuthoredPullRequestTriggerSchema, { enabled: z.boolean() })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationPullRequestEncryptedTriggerSchema, { enabled: z.boolean() })),
]));
export type AutomationPullRequestTriggerInput = z.infer<typeof AutomationPullRequestTriggerInputSchema>;

/**
 * Ciphertext-blind Event authoring arm. Public routing/currentness facts remain
 * on AutomationTrigger; the exact private definition is sealed to the
 * client-chosen Automation/trigger identity and revision in the canonical
 * stored-content envelope.
 */
export const AutomationPluginEventEncryptedDefinitionTriggerSchema = lazyZodSchema(() => z.strictObject({
  ...AutomationSubjectStructuralV1Schema.shape,
  kind: z.literal('pluginEvent'),
  eventRef: asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema),
  sourceSelectorId: AutomationSourceSelectorIdV1Schema,
  sourceContractVersion: AutomationEventPositiveSafeIntegerV1Schema,
  observationTransport: AutomationPluginEventObservationTransportInputSchema,
  managedSep3415Webhook: z.optional(z.strictObject({
    sourceInstanceId: Sep3415ManagedWebhookSourceInstanceIdV1Schema,
    enrollPrivateVerifier: z.optional(z.literal(true)),
  })),
  triggerDefinitionEnvelope: AutomationEncryptedTriggerDefinitionEnvelopeV1Schema,
}).check(z.superRefine(checkAutomationSubjectStructuralV1), z.superRefine((value, ctx) => {
  if (value.managedSep3415Webhook && (value.eventRef.pluginId !== SEP3415_MCP_EVENTS_PLUGIN_ID_V1
    || value.observationTransport.kind === 'durablePush')) {
    ctx.addIssue({ code: 'custom', path: ['managedSep3415Webhook'], message: 'Managed MCP webhook requires a declaring Machine' });
  }
})));
export type AutomationPluginEventEncryptedDefinitionTrigger = z.infer<
  typeof AutomationPluginEventEncryptedDefinitionTriggerSchema
>;

export const AutomationHomeViewCheckDefinitionTriggerSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('pluginEvent'),
  eventRef: HomeViewCheckReachedEventRefV1Schema,
  sourceSelectorId: AutomationSourceSelectorIdV1Schema,
  sourceContractVersion: z.literal(1),
  observationTransport: z.strictObject({ kind: z.literal('checkpointedPull') }),
  homeViewCheck: HomeViewCheckLocatorV1Schema,
}));
export type AutomationHomeViewCheckDefinitionTrigger = z.infer<typeof AutomationHomeViewCheckDefinitionTriggerSchema>;

export const AutomationHomeViewCheckDefinitionTriggerInputSchema = lazyZodSchema(() => z.strictObject({
  ...AutomationHomeViewCheckDefinitionTriggerSchema.shape,
  enabled: z.boolean(),
}));
export type AutomationHomeViewCheckDefinitionTriggerInput = z.infer<typeof AutomationHomeViewCheckDefinitionTriggerInputSchema>;

export const AutomationPluginEventDefinitionTriggerInputSchema =
  lazyZodSchema(() => z.union([
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationPluginEventDefinitionTriggerSchema, { enabled: z.boolean() })),
    (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationPluginEventEncryptedDefinitionTriggerSchema, { enabled: z.boolean() })),
  ]));
export type AutomationPluginEventDefinitionTriggerInput = z.infer<
  typeof AutomationPluginEventDefinitionTriggerInputSchema
>;

export const AutomationTriggerDefinitionSchema = lazyZodSchema(() => z.union([
  AutomationScheduleTriggerSchema,
  AutomationPluginEventDefinitionTriggerSchema,
  AutomationPluginEventEncryptedDefinitionTriggerSchema,
  AutomationHomeViewCheckDefinitionTriggerSchema,
  AutomationSessionLifecycleTriggerSchema,
  AutomationSessionLifecycleEncryptedTriggerSchema,
  AutomationRunLifecycleTriggerSchema,
  AutomationAuthoredPullRequestTriggerSchema,
  AutomationPullRequestEncryptedTriggerSchema,
  AutomationActionTriggerSchema,
  AutomationActionEncryptedTriggerSchema,
  AutomationActionConsentTriggerSchema,
]));
export type AutomationTriggerDefinition = z.infer<typeof AutomationTriggerDefinitionSchema>;

export const AutomationTriggerDefinitionInputSchema = lazyZodSchema(() => z.union([
  AutomationScheduleTriggerInputSchema,
  AutomationPluginEventDefinitionTriggerInputSchema,
  AutomationHomeViewCheckDefinitionTriggerInputSchema,
  AutomationSessionLifecycleTriggerInputSchema,
  AutomationRunLifecycleTriggerInputSchema,
  AutomationPullRequestTriggerInputSchema,
  AutomationActionTriggerInputSchema,
]));
export type AutomationTriggerDefinitionInput = z.infer<
  typeof AutomationTriggerDefinitionInputSchema
>;

/** Picker vocabulary only. Execution remains with each existing source schema. */
export type FollowEventConditionV1 = Readonly<{
  kind: FollowEventKindV1 | Extract<AutomationSessionLifecycleEvent, 'sessionStarted' | 'sessionArchived'>
    | Exclude<AutomationTriggerDefinition['kind'], 'sessionLifecycle'>;
}>;
export type FollowEventConditionChoiceV1 = Readonly<{
  condition: FollowEventConditionV1;
  followEligible: boolean;
  lifecycleEvents?: readonly AutomationSessionLifecycleEvent[];
  personalEvents?: readonly SessionPersonalEventKindV1[];
}>;

/** Shared Follow and Automation choices, filtered by the actual caller. */
export function projectFollowEventConditionPickerV1(input: Readonly<{
  usage: 'follow' | 'automation';
  supportedFollowEvents?: readonly FollowEventKindV1[];
  supportedTriggerKinds?: readonly AutomationTriggerDefinition['kind'][];
}>): readonly FollowEventConditionChoiceV1[] {
  const lifecycle: Partial<Record<FollowEventKindV1, readonly AutomationSessionLifecycleEvent[]>> = {
    needs_you: AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1.needsYou,
    finished: [AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1.turnEnds[0]],
    failed_or_stopped: AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1.turnEnds.slice(1),
  };
  const follows = FOLLOW_EVENT_KINDS_V1.filter(kind => !input.supportedFollowEvents || input.supportedFollowEvents.includes(kind))
    .flatMap((kind): FollowEventConditionChoiceV1[] => {
      const events = lifecycle[kind];
      if (input.usage === 'automation' && (!events || input.supportedTriggerKinds && !input.supportedTriggerKinds.includes('sessionLifecycle'))) return [];
      const personalEvents = SessionPersonalEventKindV1Schema.options.filter(event => resolveSessionPersonalFollowEventV1(event)?.kind === kind);
      return [{ condition: { kind }, followEligible: true, ...(events ? { lifecycleEvents: events } : {}),
        ...(personalEvents.length ? { personalEvents } : {}) }];
    });
  if (input.usage === 'follow') return follows;
  const lifecycleOnly = AutomationSessionLifecycleEventSchema.options
    .filter(event => event === 'sessionStarted' || event === 'sessionArchived')
    .flatMap((event): FollowEventConditionChoiceV1[] => input.supportedTriggerKinds && !input.supportedTriggerKinds.includes('sessionLifecycle')
      ? [] : [{ condition: { kind: event }, followEligible: false, lifecycleEvents: [event] }]);
  const otherKinds = ['schedule', 'pluginEvent', 'prComment', 'ciFailed', 'runLifecycle', 'action'] as const satisfies readonly AutomationTriggerDefinition['kind'][];
  return [...follows, ...lifecycleOnly, ...otherKinds.filter(kind => !input.supportedTriggerKinds || input.supportedTriggerKinds.includes(kind))
    .map(kind => ({ condition: { kind }, followEligible: false }))];
}
