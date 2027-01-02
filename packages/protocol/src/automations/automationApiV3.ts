import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { KeptWorkflowWorkSettingsV1Schema } from '../workflows/armedWorkflowCopyV1.js';
import { ManagedSessionDefaultsContextV1Schema } from '../teams/managedDefaults.js';
import { MANAGED_RENTAL_OWNER_WAKE_REQUIRED } from '../machines/managed/managedRefusalCodeV1.js';
import { SignedBrokerPressV1Schema } from '../broker/brokerJobV1.js';
import { BrokerDataViewDeliverySchedulePressJobV1Schema, BrokerPermissionRefV1Schema, BrokerPermissionPublicKeyV1Schema, BrokerScheduledJobV1Schema } from '../broker/brokerPermissionV1.js';
import { BrokerRentalStartV1Schema, BrokerRentalWorkflowRunV1Schema } from '../broker/brokerRentalStartV1.js';
import { ExternalActionExecutionAuthorizationV1Schema, isRestrictedWorkflowStartBindingV1 } from '../actions/externalActionApi.js';
import { ExternalActionActionIdV1Schema } from '../actions/externalActionRequestId.js';
import { WorkflowRunProviderSignInsV1Schema } from '../workflows/workflowRunSignInsV1.js';
import { AccountRecipientEnvelopeUnavailableReasonSchema } from '../account/encryptionMode.js';
import { PLUGIN_WEBHOOK_HEARTBEAT_DISABLED_V1 } from '../plugins/webhooks/endpointV1.js';
import { DeploymentIdentifierV1Schema, DeploymentTimestampV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { AutomationArmingResourceV1Schema, HostedRestrictedRunGrantOriginV2Schema, RestrictedArmingDelegationV1Schema } from '../deployments/machineSecretGrantV1.js';
import { HomeMonitorMachineOriginV1Schema, HomeMonitorPlacementDefinitionV1Schema, HomeMonitorStoredDefinitionV1Schema, MAX_HOME_MONITOR_PROBE_TIMEOUT_MS, type HealthCheckDefinitionV1, type HomeMonitorDefinitionV1 } from '../deployments/healthCheckSourceV1.js';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_KINDS_V1, HealthCheckCauseV1Schema, HealthCheckStatusV1Schema } from '../deployments/healthCheckV1.js';
import { HealthCheckSubjectV1Schema } from '../deployments/healthCheckSubjectV1.js';
import { AlwaysOnLimitFailureV1Schema } from '../plans/accountPlanV1.js';
import { HostedTermsAcceptanceSchema } from '../auth/hostedTermsAcceptance.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { AutomationTriggerReferenceV1Schema } from './automationTriggerIdentity.js';
import { SharedChartCheckOccurrenceKindV1Schema } from './sharedChartCheckConsentV1.js';
import { WorkflowMetricCrossingV1Schema } from '../workflows/workflowMetricAnomalyV1.js';
import { WorkflowRunMetricCheckSubjectV1Schema, WorkflowRunTriageSubjectIndexV1Schema } from './automationSubjectV1.js';
import { ManagedGithubRepositoryIdV1Schema, ManagedGithubRepositoryHookSaveResultV1Schema, ManagedSep3415WebhookSaveResultV1Schema } from './automationEventSetupResultV1.js';
import { AutomationTriggerActionIdV1Schema, AutomationActionPhaseV1Schema } from './automationActionIdentityV1.js';
import { AutomationActionTriggerDefinitionEnvelopeV1Schema } from './automationActionTriggerV1.js';
import { maxCodeUnits } from '../strings/maxCodeUnits.js';
import { DeploymentEnvironmentRefV1Schema, DeploymentPreviewTemplateRefV1Schema } from '../deployments/deploymentEnvironmentRefV1.js';
import * as zMini from '../zodRuntimePolicy.js';
import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { SocketRpcMachineAdmissionContextV1Schema } from '../machines/machineAccessV1.js';
import { GROWTH_INDEXNOW_KEY_PATTERN } from '../growth/growthPlacementV1.js';
import { PrivateProvisionBrokerArmV1Schema, PrivateProvisionBrokerPressV1Schema } from '../machines/managed/privateProvisionBrokerV1.js';
import { WorkflowBrokerEventRentalArmV1Schema, type WorkflowBrokerEventRentalArmV1 } from '../machines/managed/privateProvisionBrokerArmReferenceV1.js';
import { BrokerDataViewDeliveryPinV1Schema } from '../dataViews/brokerDataViewDeliveryPinV1.js';

import {
  AutomationReplyHandoffStateV1Schema,
  type AutomationReplyHandoffStateV1,
} from './automationReplyHandoffStateV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';

import { AutomationExecutionRunLifecycleSourcesResponseSchema } from './automationRunLifecycle.js';
import { AutomationRunStateV3Schema } from './automationRunStateV3.js';
import { WorkflowRunStateV1Schema } from '../workflows/workflowRunStateV1.js';
import { WorkflowRunStoredEnvelopeStringSchema, WorkflowRunSummaryV1Schema } from '../workflows/workflowProgressV1.js';
import { WorkflowRunRecipientCensusResponseV1Schema } from '../workflows/workflowRunKeyV1.js';
import { AutomationOccurrenceKeyV1Schema } from './automationOccurrenceV1.js';
import { AutomationTriggerInstallationOccurrenceV1Schema } from './automationEventTriggerEvidence.js';
import { AutomationIdV1Schema } from './automationIdV1.js';
import { AutomationTriggerDispositionEntryV1Schema, WORK_SPENDING_LIMIT_REACHED_V1 } from './automationTriggerDispositionV1.js';
import { AutomationOnceScheduleSchema, readAutomationCalendarInputTime } from './automationSchedule.js';
import {
  AutomationAccountCurrentnessWitnessV1Schema,
  AutomationEventPayloadV1Schema,
  AutomationEventSourceStatusV1Schema,
  MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES,
} from './automationEventV1.js';
import { AutomationStoredContentEnvelopeV1Schema, ENCRYPTED_STORED_CONTENT_SCHEMA } from './automationStoredContentEnvelopeV1.js';
import { AutomationKeptStartPlainPartAV1Schema, AutomationKeptStartPartBV1Schema } from './automationArmedWorkflowMaterialSchemaV1.js';
import { AutomationEventPositiveSafeIntegerV1Schema } from './automationColumnBoundsV1.js';
import { AutomationSourceSelectorIdV1Schema } from './automationEventJsonBoundsV1.js';
import {
  AutomationEventSourceCatalogStatusStateV1Schema,
  OPAQUE_CURSOR_SCHEMA,
  UNSIGNED_DECIMAL_BIGINT_SCHEMA,
} from './automationActionSpecsV1.js';
import {
  AutomationStoredDefinitionExecutionRecipeV1ReadSchema,
  AutomationStoredDefinitionExecutionRecipeV1Schema,
  AutomationStoredActionDefinitionRecipeV1Schema,
} from './automationRunRecipeSchemaV1.js';
import { AutomationManagedTargetV1Schema, AutomationObservationOnlyDefinitionV1Schema, AutomationStoredWorkflowDefinitionRecipeV2Schema, AutomationStoredWorkflowDefinitionRecipeV2ReadSchema } from './automationWorkflowRecipeSchemaV2.js';
import { ExecutionRunWaitResultSchema } from '../execution/runs/responseSchemas.js';
import { AUTOMATION_TEMPLATE_CIPHERTEXT_MAX_CHARS } from './automationTemplateEnvelope.js';
import {
  AutomationTriggerIdSchema,
  AutomationTriggerRevisionSchema,
} from './automationTriggerIdentity.js';
import {
  AutomationRunCauseSchema,
  type AutomationRunCause,
  type AutomationRunCauseDeclarationV1,
} from './automationRunCause.js';
import { PluginMachineMaterializationRefV1Schema } from '../plugins/availability/materializationRefV1.js';
export { AutomationRunCauseSchema, type AutomationRunCause, type AutomationRunCauseDeclarationV1 };
import {
  AutomationCheckChartRefV1Schema,
  AutomationEncryptedTriggerDefinitionEnvelopeV1Schema,
  AutomationScheduleTriggerSchema,
  AutomationTriggerDefinitionSchema,
  AutomationTriggerDefinitionInputSchema,
} from './automationTriggerDefinition.js';
import { AutomationSessionLifecycleConfigurationSchema } from './automationSessionLifecycle.js';
export * from './automationRunLifecycle.js';
import type { AutomationTriggerDetail, AutomationTriggerListItem } from './automationTriggerProjectionV1.js';
import {
  AutomationComposerPurposeV1Schema,
  AutomationDefinitionStoredBindingV1StringSchema,
  COMPOSER_MESSAGE_PURPOSE_V1,
  WorkflowAutomationDefinitionBindingV1StringSchema,
} from '../workflows/workflowDefinitionRefV1.js';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '../artifacts/artifactListPageV1.js';
import { WorkflowTriggerSummaryV1Schema, WorkflowIntendedPluginEventV1Schema, WorkflowAttachedTriggerPageV1Schema } from '../workflows/triggers/workflowTriggerActionsV1.js';
import { AutomationSessionSubjectV1Schema, AutomationSubjectV1Schema } from './automationSubjectV1.js';
import { WorkSpendingLimitBasisV1Schema, WorkSpendingLimitMonthV1Schema } from '../usage/workSpendingLimitV1.js';
import { WorkflowTriggerEventDeclarationV1Schema } from '../workflows/workflowTriggerEventReferenceV1.js';

export {
  AutomationEncryptedTriggerDefinitionEnvelopeV1Schema,
  AutomationPluginEventDefinitionTriggerInputSchema,
  AutomationPluginEventEncryptedDefinitionTriggerSchema,
  AutomationPluginEventDefinitionTriggerSchema,
  AutomationPluginEventObservationTransportInputSchema,
  AutomationPullRequestTriggerSchema,
  AutomationPullRequestEncryptedTriggerSchema,
  AutomationPullRequestTriggerInputSchema,
  AutomationScheduleTriggerInputSchema,
  AutomationScheduleTriggerSchema,
  AutomationSessionLifecycleRegistrationErrorCodeSchema,
  AutomationSessionLifecycleTriggerInputSchema,
  AutomationSessionLifecycleTriggerSchema,
  AutomationTriggerDefinitionInputSchema,
  AutomationTriggerDefinitionSchema,
} from './automationTriggerDefinition.js';
export type {
  AutomationEncryptedTriggerDefinitionEnvelopeV1,
  AutomationPluginEventDefinitionTrigger,
  AutomationPluginEventDefinitionTriggerInput,
  AutomationPluginEventEncryptedDefinitionTrigger,
  AutomationPluginEventObservationTransportInput,
  AutomationPullRequestTrigger,
  AutomationPullRequestTriggerInput,
  AutomationScheduleTrigger,
  AutomationScheduleTriggerInput,
  AutomationSessionLifecycleRegistrationErrorCode,
  AutomationSessionLifecycleTrigger,
  AutomationSessionLifecycleTriggerInput,
  AutomationTriggerDefinition,
  AutomationTriggerDefinitionInput,
} from './automationTriggerDefinition.js';

const TIMESTAMP_SCHEMA = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.int()));
const IDENTIFIER_SCHEMA = lazyZodSchema(() => z.string().check(z.minLength(1)));
const UTF8_ENCODER = new TextEncoder();

import { AutomationEventSourceCatalogStatusSchema, AutomationPluginEventRefSchema, AutomationCheckpointedPullObservationSchema, AutomationSocketObservationSchema, AutomationDurablePushObservationSchema, AutomationPluginEventTriggerSchema, AutomationScheduleTriggerProjectionSchema, AutomationPluginEventTriggerProjectionSchema, AutomationSessionLifecycleTriggerStatusSchema, AutomationSessionLifecycleTriggerProjectionSchema, AutomationTriggerListItemSchema, AutomationTriggerDetailSchema } from './automationTriggerProjectionV1.js';
export { AutomationEventSourceCatalogStatusSchema, AutomationPluginEventRefSchema, AutomationCheckpointedPullObservationSchema, AutomationSocketObservationSchema, AutomationDurablePushObservationSchema, AutomationPluginEventTriggerSchema, AutomationScheduleTriggerProjectionSchema, AutomationPluginEventTriggerProjectionSchema, AutomationSessionLifecycleTriggerStatusSchema, AutomationSessionLifecycleTriggerProjectionSchema, AutomationTriggerListItemSchema, AutomationTriggerDetailSchema } from './automationTriggerProjectionV1.js';
export type { AutomationEventSourceCatalogStatus, AutomationPluginEventRef, AutomationCheckpointedPullObservation, AutomationSocketObservation, AutomationDurablePushObservation, AutomationPluginEventTrigger, AutomationSessionLifecycleTriggerStatus, AutomationTriggerListItem, AutomationTriggerDetail } from './automationTriggerProjectionV1.js';

export const AUTOMATION_SHARED_CHART_CHECKS_PATH_V1 = '/v3/automations/shared-chart-checks';
export const AutomationSharedChartChecksRequestV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: AutomationCheckChartRefV1Schema.shape.artifactId,
}));
export const AutomationSharedChartCheckV1Schema = lazyZodSchema(() => z.strictObject({
  checkRef: AutomationTriggerReferenceV1Schema,
  chartRef: AutomationCheckChartRefV1Schema,
  checkOwner: z.optional(z.strictObject({ accountId: z.string(), displayName: z.string() })),
}));
export type AutomationSharedChartCheckV1 = z.infer<typeof AutomationSharedChartCheckV1Schema>;
export const AutomationSharedChartChecksResponseV1Schema = lazyZodSchema(() => z.strictObject({
  checks: z.array(AutomationSharedChartCheckV1Schema),
}));
export const AutomationSharedChartChecksResponseV1AnswerSchema: typeof AutomationSharedChartChecksResponseV1Schema =
  createAnswerReadSchema(AutomationSharedChartChecksResponseV1Schema);

/** Target vocabulary retained for 0.2-created frozen execution-input data. */
export const AutomationTargetTypeV2Schema = lazyZodSchema(() => z.enum(['new_session', 'existing_session']));
export type AutomationTargetTypeV2 = z.infer<typeof AutomationTargetTypeV2Schema>;

export const AutomationTargetTypeV3Schema = lazyZodSchema(() => z.enum([
  'newSession',
  'existingSession',
  'executionRun',
]));
export type AutomationTargetTypeV3 = z.infer<typeof AutomationTargetTypeV3Schema>;

/**
 * The currently published V3 state vocabulary. The additional terminal states
 * are intentionally accepted by the reader before their producer migration so
 * new clients can represent a current server without reinterpreting it.
 */
export {
  AutomationRunStateV3Schema,
  type AutomationRunStateV3,
  AUTOMATION_RUN_TERMINAL_STATES_V3,
  isTerminalAutomationRunStateV3,
  type AutomationRunTerminalStateV3,
} from './automationRunStateV3.js';

export const AutomationAssignmentSchema = lazyZodSchema(() => z.strictObject({
  machineId: IDENTIFIER_SCHEMA,
  enabled: z.boolean(),
  priority: z.number().check(z.int()),
  updatedAt: z.nullable(TIMESTAMP_SCHEMA),
}));
export type AutomationAssignment = z.infer<typeof AutomationAssignmentSchema>;

/** Input form for the one existing Automation-assignment owner. */
export const AutomationAssignmentInputSchema = lazyZodSchema(() => z.strictObject({
  machineId: IDENTIFIER_SCHEMA,
  enabled: z.optional(z.boolean()),
  priority: z.optional(z.number().check(z.int(), z.minimum(-100), z.maximum(100))),
}));
export type AutomationAssignmentInput = z.infer<typeof AutomationAssignmentInputSchema>;

/** Canonical last-write-wins normalization shared by parsing, liveness, and persistence. */
export function normalizeAutomationAssignments(
    assignments: ReadonlyArray<AutomationAssignmentInput> | undefined,
): ReadonlyArray<AutomationAssignmentInput> | undefined {
    if (!assignments) return undefined;

    const deduped = new Map<string, AutomationAssignmentInput>();
    for (const item of assignments) {
        deduped.set(item.machineId, item);
    }
    return Array.from(deduped.values());
}

export function automationAssignmentMatches(
    existing: Readonly<{ enabled: boolean; priority: number }>,
    requested: AutomationAssignmentInput,
): boolean {
    return existing.enabled === (requested.enabled ?? true)
        && existing.priority === (requested.priority ?? 0);
}

/** Compare the persisted set with canonical last-write-wins assignment inputs. */
export function automationAssignmentsMatch(
    existing: ReadonlyArray<Readonly<{ machineId: string; enabled: boolean; priority: number }>>,
    requested: ReadonlyArray<AutomationAssignmentInput> | undefined,
): boolean {
    const normalized = new Map((normalizeAutomationAssignments(requested) ?? [])
        .map(assignment => [assignment.machineId, assignment] as const));
    return existing.length === normalized.size && existing.every(assignment => {
        const expected = normalized.get(assignment.machineId);
        return expected !== undefined && automationAssignmentMatches(assignment, expected);
    });
}

export const AutomationAssignmentUpdateRequestSchema = lazyZodSchema(() => z.strictObject({
  assignments: z.array(AutomationAssignmentInputSchema),
}));
export type AutomationAssignmentUpdateRequest = z.infer<typeof AutomationAssignmentUpdateRequestSchema>;

/**
 * A mutable definition has no immutable occurrence evidence. Canonical
 * admission freezes the current recipe and enabled assignments onto each Run,
 * adding kind-owned evidence only when the cause has private input. The rule
 * belongs to the recipe owner so every authoring surface shares it.
 */
const AutomationDefinitionExecutionRecipeSchema = lazyZodSchema(() => z.union([
  AutomationStoredWorkflowDefinitionRecipeV2Schema,
  AutomationStoredActionDefinitionRecipeV1Schema,
  z.safeExtend(AutomationStoredDefinitionExecutionRecipeV1Schema, {
    target: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('composerMessage') }),
      z.strictObject({ kind: z.literal('composerSessionStart') }),
    ]),
  }),
]));

/**
 * Current writers leave only this neutral marker in the server-readable
 * Automation row. The authored name and description are carried by the
 * matching private template/definition payload instead.
 */
export const AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1 = 'Automation';

export const AutomationTriggerCreateRequestSchema = lazyZodSchema(() => z.strictObject({
  managedGithubRepositoryId: z.optional(ManagedGithubRepositoryIdV1Schema),
  triggerId: AutomationTriggerIdSchema,
  trigger: AutomationTriggerDefinitionInputSchema,
  intervalStartsAt: z.optional(AutomationOnceScheduleSchema.shape.scheduledAt),
}));
export type AutomationTriggerCreateRequest = z.infer<
  typeof AutomationTriggerCreateRequestSchema
>;

export const AutomationV3RulePrioritySchema = lazyZodSchema(() => z.enum(['normal', 'high']));
export type AutomationV3RulePriority = z.infer<typeof AutomationV3RulePrioritySchema>;

// This is the signed INTEGER storage range. An omitted or null limit reserves no quota.
export const AutomationV3RuleMaxConcurrentRunsSchema = lazyZodSchema(() =>
  z.number().check(z.int(), z.positive(), z.maximum(2_147_483_647)));

const automationDefinitionDispatchFields = () => ({
  priority: z.optional(AutomationV3RulePrioritySchema),
  maxConcurrentRuns: z.optional(z.nullable(AutomationV3RuleMaxConcurrentRunsSchema)),
});

/** Server-visible Growth placement and deployed job entry for a hosted occurrence. */
const cloudGrowthMediaBindingFields = () => ({
    requesterAccountId: z.string().check(z.minLength(1)),
    teamId: z.nullable(z.string().check(z.minLength(1))),
    scheduledPostId: z.string().check(z.minLength(1)),
    scheduledAt: z.number().check(z.int(), z.nonnegative()),
    artifactId: z.string().check(z.minLength(1)),
    revision: z.number().check(z.int(), z.nonnegative()),
    blobId: z.string().check(z.minLength(1)),
    provider: z.string().check(z.minLength(1)),
});
export const AutomationCloudGrowthMediaKeyHandoffSchema = lazyZodSchema(() => z.strictObject({
  binding: z.strictObject({ ...cloudGrowthMediaBindingFields(), recipientKeyId: z.string().check(z.minLength(1)) }),
  keyEnvelope: z.string().check(z.minLength(1)),
  bindingTag: z.string().check(z.minLength(1)),
}));
export const AutomationCloudGrowthMediaHandoffSchema = lazyZodSchema(() => z.union([
  AutomationCloudGrowthMediaKeyHandoffSchema,
  z.strictObject({ custody: z.literal('plain'),
    binding: z.strictObject({ ...cloudGrowthMediaBindingFields(), recipientKeyId: z.null() }) }),
]));
export type AutomationCloudGrowthMediaHandoff = z.infer<typeof AutomationCloudGrowthMediaHandoffSchema>;
export const AutomationScheduledSocialPostIdSchema = lazyZodSchema(() => z.string().check(z.minLength(1)));
export const AutomationRunNowSocialTargetSchema = lazyZodSchema(() => z.strictObject({
  scheduledSocialPostId: AutomationScheduledSocialPostIdSchema,
  scheduledSocialDraftRevision: z.optional(AutomationTriggerRevisionSchema),
}));
export type AutomationRunNowSocialTarget = z.infer<typeof AutomationRunNowSocialTargetSchema>;
export const AutomationRunNowBodyV1Schema = lazyZodSchema(() => z.strictObject({
  // Use the saved trigger time and revision even when retrying a failed Run.
  scheduledOccurrence: z.optional(z.strictObject({
    triggerId: AutomationTriggerIdSchema,
    triggerRevision: AutomationTriggerRevisionSchema,
    scheduledFor: TIMESTAMP_SCHEMA,
    retryOfRunId: z.optional(IDENTIFIER_SCHEMA),
  })),
  checkTriggerId: z.optional(AutomationTriggerIdSchema),
  hostedCheckPress: z.optional(BrokerDataViewDeliverySchedulePressJobV1Schema),
  scheduledSocialPostId: z.optional(AutomationRunNowSocialTargetSchema.shape.scheduledSocialPostId),
  scheduledSocialDraftRevision: AutomationRunNowSocialTargetSchema.shape.scheduledSocialDraftRevision,
  privateProvisionPress: z.optional(PrivateProvisionBrokerPressV1Schema),
  socialBrokerPress: z.optional(SignedBrokerPressV1Schema),
  brokerRental: z.optional(BrokerRentalWorkflowRunV1Schema),
  workflowDefinition: z.optional(z.strictObject({
    templateVersion: z.number().check(z.int(), z.nonnegative()),
    envelope: AutomationStoredContentEnvelopeV1Schema,
  })),
}).check(z.refine(body => body.scheduledOccurrence !== undefined
    ? Object.keys(body).length === 1
    : body.workflowDefinition !== undefined
    ? body.checkTriggerId === undefined && body.hostedCheckPress === undefined && body.scheduledSocialPostId === undefined
      && body.scheduledSocialDraftRevision === undefined && body.privateProvisionPress === undefined
      && body.socialBrokerPress === undefined && body.brokerRental === undefined
    : body.checkTriggerId !== undefined
    ? body.scheduledSocialPostId === undefined && body.scheduledSocialDraftRevision === undefined
      && body.privateProvisionPress === undefined && body.socialBrokerPress === undefined && body.brokerRental === undefined
    : body.hostedCheckPress !== undefined ? false
    : body.brokerRental
    ? body.scheduledSocialPostId === undefined && body.scheduledSocialDraftRevision === undefined
      && body.privateProvisionPress === undefined && body.socialBrokerPress === undefined
    : body.scheduledSocialPostId !== undefined
      || (body.scheduledSocialDraftRevision === undefined && (body.privateProvisionPress !== undefined || body.socialBrokerPress !== undefined)))));
export type AutomationRunNowBodyV1 = z.infer<typeof AutomationRunNowBodyV1Schema>;

/** Older Homes rejected the extended body before admitting a Run. */
export function isUnsupportedAutomationRunNowBodyV1(status: number, code: unknown): boolean {
  return status === 400 && code === 'invalid-params';
}

export const AutomationCloudSocialAdditionalPostsSchema = lazyZodSchema(() => z.strictObject({
  additionalScheduledPostIds: z.array(AutomationScheduledSocialPostIdSchema).check(z.minLength(1)),
}));
const AutomationCloudSocialTargetSchema = z.strictObject({
  siteId: z.string().check(z.minLength(1)),
  jobKind: z.literal('social_publish'),
  scheduledPostId: AutomationScheduledSocialPostIdSchema,
  teamId: z.nullable(z.string().check(z.minLength(1))),
  mediaHandoffs: z.optional(z.array(AutomationCloudGrowthMediaHandoffSchema)),
  additionalScheduledPostIds: z.optional(AutomationCloudSocialAdditionalPostsSchema.shape.additionalScheduledPostIds),
}).check(z.refine(({ scheduledPostId, additionalScheduledPostIds }) => !additionalScheduledPostIds
  || new Set([scheduledPostId, ...additionalScheduledPostIds]).size === additionalScheduledPostIds.length + 1,
'A scheduled post can appear only once in the admitted occurrence'));
export const AutomationCloudGscCredentialSchema = z.strictObject({
  resourceId: z.string().check(z.minLength(1)),
  revision: z.number().check(z.int(), z.positive()),
  issuer: z.optional(z.literal('private_broker')),
});
export const AutomationCloudGscBrokerReferenceSchema = z.strictObject({
  brokerId: z.string().check(z.minLength(1)),
  permission: BrokerPermissionRefV1Schema,
});
export const AutomationCloudGscTargetSchema = z.strictObject({
  siteId: z.string().check(z.minLength(1)),
  jobKind: z.literal('gsc_sync'),
  gscProperty: z.string().check(z.trim(), z.minLength(1)),
  connectedAccountId: z.string().check(z.minLength(1)),
  secret: z.optional(AutomationCloudGscCredentialSchema),
  broker: z.optional(AutomationCloudGscBrokerReferenceSchema),
});
export const AutomationCloudGscScheduleReviewSchema = z.strictObject({
  siteId: AutomationCloudGscTargetSchema.shape.siteId,
  property: AutomationCloudGscTargetSchema.shape.gscProperty,
  issuer: z.enum(['home', 'private_broker']),
  connectedAccountId: z.optional(AutomationCloudGscTargetSchema.shape.connectedAccountId),
  brokerPermission: z.optional(BrokerPermissionRefV1Schema),
});
export const AutomationCloudSeoCrawlTargetSchema = lazyZodSchema(() => z.strictObject({
  siteId: z.string().check(z.minLength(1)),
  jobKind: z.literal('seo_crawl'),
  baseUrl: z.url({ protocol: /^https?$/ }),
  // Absent when the site sets no limit of its own for a crawl with a sitemap.
  maxPages: z.optional(z.number().check(z.int(), z.positive())),
  // Saved definitions with one ceiling use maxPages for both discovery modes.
  noSitemapPageLimit: z.optional(z.number().check(z.int(), z.positive())),
  indexNowKey: z.optional(z.string().check(z.regex(GROWTH_INDEXNOW_KEY_PATTERN))),
}));
export const AutomationCloudGrowthLearningTargetSchema = lazyZodSchema(() => z.strictObject({
  jobKind: z.literal('workflow_template'),
  workflow: z.string().check(z.minLength(1)),
  siteId: z.nullable(z.string().check(z.minLength(1))),
  campaign: z.optional(z.string().check(z.trim(), z.minLength(1))),
  gscProperty: z.optional(z.string().check(z.minLength(1))),
  bingProperty: z.optional(z.string().check(z.minLength(1))),
  /** The SEO Site's Analytics environment, including sites without a conversion goal. */
  analyticsEnvironmentId: z.optional(z.string().check(z.minLength(1))),
  /** Analytics addresses captured from the private Site settings when saving Social learning. */
  siteAnalytics: z.optional(z.array(z.strictObject({
    siteId: z.string().check(z.minLength(1)),
    environmentId: z.string().check(z.minLength(1)),
    goalEvent: z.optional(z.string().check(z.minLength(1))),
  }))),
  /** The Site's Analytics goal. The Home cannot read it from the private Site settings. */
  conversionGoal: z.optional(z.strictObject({
    environmentId: z.string().check(z.minLength(1)), event: z.string().check(z.minLength(1)),
  })),
}));
export const AutomationPublicCloudGrowthTargetSchema = lazyZodSchema(() => z.discriminatedUnion('jobKind', [
  AutomationCloudSocialTargetSchema, AutomationCloudGscTargetSchema, AutomationCloudSeoCrawlTargetSchema,
  AutomationCloudGrowthLearningTargetSchema,
]));
export type AutomationCloudGrowthTarget = z.infer<typeof AutomationPublicCloudGrowthTargetSchema>;

export const DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND = 'deployment_version_effect';
export const AutomationCloudDeploymentVersionEffectTargetSchema = lazyZodSchema(() => z.strictObject({
  jobKind: z.literal(DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND),
  environmentId: z.string().check(z.minLength(1)),
  key: z.string().check(z.minLength(1)),
  allocationRevision: z.number().check(z.int(), z.positive()),
  expectedRevision: z.number().check(z.int(), z.positive()),
  intent: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('close'),
      newVisitorsUntilMs: z.number().check(z.int(), z.nonnegative()),
      resultOnMs: z.number().check(z.int(), z.nonnegative()),
    }),
    z.strictObject({ kind: z.literal('step'), lookAtMs: z.number().check(z.int(), z.nonnegative()) }),
  ]),
}));
export type AutomationCloudDeploymentVersionEffectTarget = z.infer<typeof AutomationCloudDeploymentVersionEffectTargetSchema>;

/** Home persistence accepts internal effects. Public Automation writes use the public schema above. */
export const AutomationCloudGrowthTargetSchema = lazyZodSchema(() => z.union([
  AutomationPublicCloudGrowthTargetSchema, AutomationCloudDeploymentVersionEffectTargetSchema,
]));
const seasonality = z.enum(['none', 'weekday', 'hour', 'weekday_hour']);
const HostedDataViewSeriesSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('alert'), seasonality }),
    z.strictObject({ kind: z.literal('digest') }),
]);

export const AutomationCloudDataViewTargetSchema = lazyZodSchema(() => z.strictObject({
  dataViewId: z.string().check(z.minLength(1)),
  revision: z.number().check(z.int(), z.positive()),
}));
export type AutomationCloudDataViewTarget = z.infer<typeof AutomationCloudDataViewTargetSchema>;

const HostedDataViewDeliveryReviewV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('source_only') }),
  z.strictObject({ kind: z.literal('unavailable') }),
  /** An alert or digest is bound to the View version it was created with. */
  z.strictObject({ kind: z.literal('view_changed') }),
  z.strictObject({
    kind: z.literal('broker_delivery'), target: AutomationCloudDataViewTargetSchema,
    brokerDelivery: BrokerDataViewDeliveryPinV1Schema,
    brokerDeliveryReview: z.string().check(z.minLength(1)),
  }),
  z.strictObject({ kind: z.literal('delivery'), target: AutomationCloudDataViewTargetSchema, series: HostedDataViewSeriesSchema }),
]));

export { AutomationArmingResourceV1Schema };

const automationArmingGrantFields = () => ({
  v: z.literal(1),
  homeId: IDENTIFIER_SCHEMA,
  automationId: asProtocolZod(AutomationIdV1Schema),
  templateVersion: AutomationEventPositiveSafeIntegerV1Schema,
  armingGrantId: z.uuid(),
  resources: z.array(AutomationArmingResourceV1Schema),
});

const keptStartCiphertextSchema = lazyZodSchema(() => IDENTIFIER_SCHEMA.check(z.refine(value => value !== 'keep_saved')));
const keptStartPartBReference = z.literal('keep_saved');

const keptStartEncryptedMaterialFields = () => ({
  mode: z.literal('e2ee'), partA: keptStartCiphertextSchema, partB: z.nullable(keptStartCiphertextSchema),
  workSettings: z.optional(keptStartCiphertextSchema),
});

const keptStartPlainMaterialFields = () => ({
  mode: z.literal('plain'), partA: AutomationKeptStartPlainPartAV1Schema, partB: z.nullable(AutomationKeptStartPartBV1Schema),
  workSettings: z.optional(z.strictObject({
    sharedProjectId: z.optional(IDENTIFIER_SCHEMA),
    choices: KeptWorkflowWorkSettingsV1Schema,
  })),
});

const keptStartGrantFields = () => ({
  ...automationArmingGrantFields(),
  issuerMode: z.literal('kept_start'),
  sharedProjectId: z.optional(IDENTIFIER_SCHEMA),
  conversationRecipient: z.optional(ENCRYPTED_STORED_CONTENT_SCHEMA.shape.c),
  machineId: SocketRpcMachineAdmissionContextV1Schema.shape.machineId,
  installationId: SocketRpcMachineAdmissionContextV1Schema.shape.installationId,
  stepActionIds: z.array(ExternalActionActionIdV1Schema),
  // The other arms use those fields. Preserve their existing presence discriminants.
  armingDelegation: z.optional(z.never()),
  brokerArm: z.optional(z.never()),
  brokerRental: z.optional(z.never()),
  hostedDelivery: z.optional(z.never()),
  sealedContent: z.optional(z.never()),
  recipientBindingDigest: z.optional(z.never()),
});

function matchesKeptStartMaterialScope(scope: z.infer<typeof AutomationKeptStartPlainPartAV1Schema>['scope'],
  grant: Omit<typeof scope, 'accountId'>): boolean {
  return scope.homeId === grant.homeId && scope.automationId === grant.automationId
    && scope.templateVersion === grant.templateVersion && scope.armingGrantId === grant.armingGrantId;
}

const keptStartRequestMaterial = () => z.discriminatedUnion('mode', [
  z.strictObject({ ...keptStartEncryptedMaterialFields(), partB: z.union([z.nullable(keptStartCiphertextSchema), keptStartPartBReference]) }),
  z.strictObject({ ...keptStartPlainMaterialFields(), partB: z.union([z.nullable(AutomationKeptStartPartBV1Schema), keptStartPartBReference]) }),
]);

export interface AutomationKeptStartGrantRequestSchemaType extends z.ZodMiniObject<ReturnType<typeof keptStartGrantFields> & {
  keptMaterial: ReturnType<typeof keptStartRequestMaterial>;
}, z.core.$strict> {}

/** Saving a start may keep the readable or sealed B part from the arm being replaced. */
export const AutomationKeptStartGrantRequestV1Schema: AutomationKeptStartGrantRequestSchemaType = lazyZodSchema(() => z.strictObject({
  ...keptStartGrantFields(),
  keptMaterial: keptStartRequestMaterial(),
}).check(z.refine(grant => (!grant.sharedProjectId || grant.keptMaterial.workSettings !== undefined)
  && (grant.keptMaterial.mode !== 'plain' || (matchesKeptStartMaterialScope(grant.keptMaterial.partA.scope, grant)
    && grant.keptMaterial.workSettings?.sharedProjectId === grant.sharedProjectId)))));
export type AutomationKeptStartGrantRequestV1 = z.infer<typeof AutomationKeptStartGrantRequestV1Schema>;

/** The Home stores opaque installation boxes or its own at-rest ciphertext. */
export const AutomationKeptStartStoredMaterialV1Schema = lazyZodSchema(() => z.discriminatedUnion('mode', [
  z.strictObject(keptStartEncryptedMaterialFields()),
  z.strictObject({ mode: z.literal('plain'), partA: keptStartCiphertextSchema, partB: z.nullable(keptStartCiphertextSchema),
    workSettings: z.optional(keptStartCiphertextSchema) }),
]));

const keptStartStoredGrantFields = () => ({
  ...keptStartGrantFields(),
  accountId: IDENTIFIER_SCHEMA,
  tokenEpoch: z.number().check(z.int(), z.nonnegative()),
  keptMaterial: AutomationKeptStartStoredMaterialV1Schema,
});

export interface AutomationKeptStartGrantSchemaType extends z.ZodMiniObject<ReturnType<typeof keptStartStoredGrantFields>, z.core.$strict> {}

export const AutomationKeptStartGrantV1Schema: AutomationKeptStartGrantSchemaType = lazyZodSchema(() => z.strictObject(keptStartStoredGrantFields()));
export type AutomationKeptStartGrantV1 = z.infer<typeof AutomationKeptStartGrantV1Schema>;

const automationRecipientBindingDigest = () => z.string().check(z.regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/));

const hostedChannelsDeliveryPin = lazyZodSchema(() => z.strictObject({
  dataViewId: IDENTIFIER_SCHEMA,
  dataViewRevision: AutomationEventPositiveSafeIntegerV1Schema,
  connectionId: IDENTIFIER_SCHEMA,
  connectionRevision: AutomationEventPositiveSafeIntegerV1Schema,
  destinationDigest: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
}));

const hostedEscrowRequestFields = () => ({
  ...automationArmingGrantFields(),
  issuerMode: z.literal('hosted_escrow'),
  hostedMaterial: StrictJsonValueSchema,
});

const privateProvisionBrokerArmFields = () => ({
  ...automationArmingGrantFields(),
  issuerMode: z.literal('private_provision_broker'),
  brokerArm: PrivateProvisionBrokerArmV1Schema,
  brokerRental: z.optional(z.never()),
  armingDelegation: z.optional(z.never()),
  hostedDelivery: z.optional(z.never()),
});

/** Exact sealed start input for one installed schedule, paired with its Broker Permission. */
export const AutomationScheduledBrokerRentalArmV1Schema = lazyZodSchema(() => z.strictObject({
  brokerId: BrokerScheduledJobV1Schema.shape.occurrence.shape.brokerId,
  permission: BrokerPermissionRefV1Schema,
  permissionReceiptPublicKey: BrokerPermissionPublicKeyV1Schema,
  triggerId: AutomationTriggerIdSchema,
  triggerRevision: AutomationTriggerRevisionSchema,
  presetId: DeploymentIdentifierV1Schema,
  input: StrictJsonValueSchema.check(z.refine(value => BrokerRentalStartV1Schema.safeParse(value).success)),
  intervalStartsAt: z.optional(DeploymentTimestampV1Schema),
}));
export type AutomationScheduledBrokerRentalArmV1 = z.infer<typeof AutomationScheduledBrokerRentalArmV1Schema>;
export type AutomationBrokerRentalArmV1 = AutomationScheduledBrokerRentalArmV1 | WorkflowBrokerEventRentalArmV1;

const scheduledBrokerRentalArmFields = () => ({
  ...automationArmingGrantFields(),
  issuerMode: z.literal('private_provision_broker'),
  brokerRental: z.union([AutomationScheduledBrokerRentalArmV1Schema, WorkflowBrokerEventRentalArmV1Schema]),
  brokerArm: z.optional(z.never()),
  armingDelegation: z.optional(z.never()),
  hostedDelivery: z.optional(z.never()),
  sealedContent: z.optional(z.never()),
});

function matchesScheduledBrokerRentalArm(grant: Pick<z.infer<typeof RestrictedArmingDelegationV1Schema>,
  'homeId' | 'armingGrantId'> & Readonly<{ brokerRental: AutomationBrokerRentalArmV1 }>): boolean {
  const request = BrokerRentalStartV1Schema.safeParse(grant.brokerRental.input);
  return (!('permission' in grant.brokerRental) || grant.armingGrantId === grant.brokerRental.permission.permissionId) && request.success
    && request.data.home.homeServerIdentityId === grant.homeId;
}

function matchesPrivateProvisionBrokerArm(input: Pick<z.infer<typeof RestrictedArmingDelegationV1Schema>,
  'homeId' | 'automationId' | 'templateVersion' | 'armingGrantId' | 'resources'> & Readonly<{
  brokerArm: z.infer<typeof PrivateProvisionBrokerArmV1Schema>;
}>): boolean {
  const { brokerArm } = input;
  return brokerArm.homeId === input.homeId && brokerArm.automationId === input.automationId
    && brokerArm.templateVersion === input.templateVersion && brokerArm.armId === input.armingGrantId
    && createCanonicalJsonSigningInput(brokerArm.armingDelegation.resources) === createCanonicalJsonSigningInput(input.resources);
}

export const AutomationArmingGrantV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    ...automationArmingGrantFields(),
    recipientBindingDigest: automationRecipientBindingDigest(),
    sealedContent: IDENTIFIER_SCHEMA,
    issuerMode: z.optional(z.never()),
    armingDelegation: z.optional(RestrictedArmingDelegationV1Schema),
  }).check(z.refine(({ armingDelegation, sealedContent }) => !armingDelegation || (
    armingDelegation.delegate.kind === 'teamController'
    && armingDelegation.sealedContentDigest === computeSha256HexDigest(sealedContent)
  ))),
  z.strictObject({
    ...hostedEscrowRequestFields(),
    hostedDelivery: hostedChannelsDeliveryPin,
    accountSignature: z.optional(IDENTIFIER_SCHEMA),
    armingDelegation: z.optional(z.never()),
    delegateSigningSeed: z.optional(z.never()),
  }),
  z.strictObject({
    ...hostedEscrowRequestFields(),
    hostedDelivery: z.optional(z.never()),
    armingDelegation: RestrictedArmingDelegationV1Schema,
    accountSignature: z.optional(z.never()),
    delegateSigningSeed: z.string().check(z.regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)),
  }),
  z.strictObject({ ...privateProvisionBrokerArmFields(), sealedContent: z.optional(z.never()) })
    .check(z.refine(matchesPrivateProvisionBrokerArm)),
  z.strictObject(scheduledBrokerRentalArmFields()).check(z.refine(matchesScheduledBrokerRentalArm)),
  AutomationKeptStartGrantRequestV1Schema,
]));
export type AutomationArmingGrantV1 = z.infer<typeof AutomationArmingGrantV1Schema>;

export type HostedChannelsArmingRequestV1 = Extract<AutomationArmingGrantV1, { hostedDelivery: unknown }>;

/** Bind the Account's approval to just this arm, selected credential, and delivery material. */
export function createHostedChannelsArmingSigningInputV1(accountId: string,
  grant: Omit<HostedChannelsArmingRequestV1, 'accountSignature'>): Uint8Array {
  const { homeId, automationId, templateVersion, armingGrantId, resources, hostedDelivery, hostedMaterial } = grant;
  const scope = { accountId, homeId, automationId, templateVersion, armingGrantId, resources, hostedDelivery,
    materialDigest: computeSha256HexDigest(createCanonicalJsonSigningInput(hostedMaterial)) };
  return new TextEncoder().encode(`happier:hosted-channels:arming:v1\0${createCanonicalJsonSigningInput(scope)}`);
}

const accountArmedWorkflowGrantFields = () => ({
  ...automationArmingGrantFields(),
  accountId: IDENTIFIER_SCHEMA,
  tokenEpoch: z.number().check(z.int(), z.nonnegative()),
  recipientBindingDigest: automationRecipientBindingDigest(),
  sealedContent: IDENTIFIER_SCHEMA,
});

export const AccountArmedWorkflowGrantV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    ...accountArmedWorkflowGrantFields(),
    issuerMode: z.optional(z.never()),
    armingDelegation: z.optional(RestrictedArmingDelegationV1Schema),
  }),
  z.strictObject({
    ...accountArmedWorkflowGrantFields(),
    issuerMode: z.literal('hosted_escrow'),
    hostedDelivery: hostedChannelsDeliveryPin,
    armingDelegation: z.optional(z.never()),
  }),
  z.strictObject({
    ...accountArmedWorkflowGrantFields(),
    issuerMode: z.literal('hosted_escrow'),
    hostedDelivery: z.optional(z.never()),
    armingDelegation: RestrictedArmingDelegationV1Schema,
  }),
  z.strictObject({
    ...accountArmedWorkflowGrantFields(), ...privateProvisionBrokerArmFields(), sealedContent: z.optional(z.never()),
  }).check(z.refine(grant => grant.accountId === grant.brokerArm.accountId && matchesPrivateProvisionBrokerArm(grant))),
  z.strictObject({ ...accountArmedWorkflowGrantFields(), ...scheduledBrokerRentalArmFields() })
    .check(z.refine(matchesScheduledBrokerRentalArm)),
  AutomationKeptStartGrantV1Schema,
]));
export type AccountArmedWorkflowGrantV1 = z.infer<typeof AccountArmedWorkflowGrantV1Schema>;

/** The requesting Account seals this arm before writing the Automation definition. */
export function automationArmingGrantXWingContextV1(input: Pick<AccountArmedWorkflowGrantV1,
  'homeId' | 'accountId' | 'automationId' | 'templateVersion' | 'armingGrantId'>): Uint8Array {
  return new TextEncoder().encode('happier:machine-secret-grant:v1\0automation-arm\0' + JSON.stringify([
    input.homeId, input.accountId, input.automationId, input.templateVersion, input.armingGrantId,
  ]));
}

const AutomationDefinitionCreateRequestBaseSchema = lazyZodSchema(() => z.strictObject({
  ...automationDefinitionDispatchFields(),
  restrictedArmingGrant: z.optional(AutomationArmingGrantV1Schema),
  termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
  automationId: asProtocolZod(AutomationIdV1Schema),
  purpose: z.optional(AutomationComposerPurposeV1Schema),
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(128)),
  description: z.optional(z.nullable(z.string().check(z.maxLength(2_000)))),
  enabled: z.boolean(),
  workflowDefinitionId: zMini.optional(zMini.nullable(WorkflowAutomationDefinitionBindingV1StringSchema)),
  scopeSessionId: z.optional(z.nullable(IDENTIFIER_SCHEMA)),
  cloudGrowth: z.optional(AutomationPublicCloudGrowthTargetSchema),
  cloudDataView: z.optional(AutomationCloudDataViewTargetSchema),
  assignments: z.optional(z.array(AutomationAssignmentInputSchema)),
  triggers: z.array(AutomationTriggerCreateRequestSchema),
}));
export const AutomationExecutionDefinitionCreateRequestSchema: ReturnType<typeof z.extend<typeof AutomationDefinitionCreateRequestBaseSchema, {
    executionRecipe: typeof AutomationDefinitionExecutionRecipeSchema;
    observationOnly: z.ZodMiniOptional<z.ZodMiniNever>;
}>> = lazyZodSchema(() => z.extend(AutomationDefinitionCreateRequestBaseSchema, {
    executionRecipe: AutomationDefinitionExecutionRecipeSchema,
    observationOnly: z.optional(z.never()),
}));
export const AutomationDefinitionCreateRequestSchema: z.ZodMiniUnion<readonly [
    typeof AutomationExecutionDefinitionCreateRequestSchema,
    ReturnType<typeof z.extend<typeof AutomationDefinitionCreateRequestBaseSchema, {
        observationOnly: typeof AutomationObservationOnlyDefinitionV1Schema;
        executionRecipe: z.ZodMiniOptional<z.ZodMiniNever>;
        assignments: z.ZodMiniOptional<z.ZodMiniArray<typeof AutomationAssignmentInputSchema>>;
        workflowDefinitionId: z.ZodMiniOptional<z.ZodMiniNull>;
        scopeSessionId: z.ZodMiniOptional<z.ZodMiniNull>;
    }>>,
]> = lazyZodSchema(() => z.union([
  AutomationExecutionDefinitionCreateRequestSchema,
  z.extend(AutomationDefinitionCreateRequestBaseSchema, {
    observationOnly: AutomationObservationOnlyDefinitionV1Schema,
    executionRecipe: z.optional(z.never()),
    assignments: z.optional(z.array(AutomationAssignmentInputSchema).check(z.length(0))),
    workflowDefinitionId: z.optional(z.null()),
    scopeSessionId: z.optional(z.null()),
  }).check(z.superRefine((value, context) => {
    if (!value.cloudDataView && (value.triggers.length === 0 || value.triggers.some(item => item.trigger.kind !== 'pluginEvent'))) {
      context.addIssue({ code: 'custom', path: ['triggers'], message: 'Observation-only definitions require plugin Event sources' });
    }
  })),
]).check(z.superRefine((value, context) => {
  if (value.purpose !== undefined && (value.workflowDefinitionId != null || value.executionRecipe === undefined)) {
    context.addIssue({ code: 'custom', path: ['purpose'], message: 'Choose one definition purpose' });
  }
  const seen = new Set<string>();
  value.triggers.forEach((item, index) => {
    if (seen.has(item.triggerId)) {
      context.addIssue({
        code: "custom",
        path: ['triggers', index, 'triggerId'],
        message: 'Automation trigger identities must be unique',
      });
    }
    seen.add(item.triggerId);
  });
})));
export type AutomationDefinitionCreateRequest = z.infer<
  typeof AutomationDefinitionCreateRequestSchema
>;

export const AutomationDefinitionPatchRequestSchema = lazyZodSchema(() => z.strictObject({
  ...automationDefinitionDispatchFields(),
  restrictedArmingGrant: z.optional(AutomationArmingGrantV1Schema),
  expectedTemplateVersion: z.number().check(z.int(), z.nonnegative(), z.int()),
  name: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(128))),
  description: z.optional(z.nullable(z.string().check(z.maxLength(2_000)))),
  enabled: z.optional(z.boolean()),
  workflowDefinitionId: zMini.optional(zMini.nullable(WorkflowAutomationDefinitionBindingV1StringSchema)),
  scopeSessionId: z.optional(z.nullable(IDENTIFIER_SCHEMA)),
  executionRecipe: zMini.optional(AutomationDefinitionExecutionRecipeSchema),
  observationOnly: z.optional(AutomationObservationOnlyDefinitionV1Schema),
  /** One-time current 0.3 format repair at the same registration and revision. */
  sessionLifecycleMigrations: z.optional(z.array(z.strictObject({
    triggerId: AutomationTriggerIdSchema, expectedRevision: AutomationTriggerRevisionSchema,
    triggerDefinitionEnvelope: AutomationStoredContentEnvelopeV1Schema,
  })).check(z.minLength(1))),
  /** Attach an admitted retained preview registration without replacing its trigger or recipe content. */
  retainedPreviewEnrollment: z.optional(z.extend(DeploymentPreviewTemplateRefV1Schema, {
    kind: z.enum(['admission', 'receipt']), triggerId: AutomationTriggerIdSchema,
    expectedRevision: AutomationTriggerRevisionSchema,
  })),
  /** CAS recovery of an already-stored predecessor template; never a current recipe writer. */
  templateCiphertext: z.optional(z.string().check(z.minLength(1), z.maxLength(AUTOMATION_TEMPLATE_CIPHERTEXT_MAX_CHARS))),
  assignments: z.optional(z.array(AutomationAssignmentInputSchema)),
}).check(z.superRefine((value, context) => {
  if (value.sessionLifecycleMigrations !== undefined && Object.keys(value).some(key => key !== 'expectedTemplateVersion' && key !== 'sessionLifecycleMigrations')) {
    context.addIssue({ code: 'custom', path: ['sessionLifecycleMigrations'], message: 'Session selection repair cannot edit a definition' });
  }
  if (value.retainedPreviewEnrollment !== undefined && Object.keys(value).some(key => key !== 'expectedTemplateVersion' && key !== 'retainedPreviewEnrollment')) {
    context.addIssue({ code: 'custom', path: ['retainedPreviewEnrollment'], message: 'A retained preview attachment cannot edit its definition' });
  }
  if ([value.executionRecipe, value.observationOnly, value.templateCiphertext].filter(item => item !== undefined).length > 1) {
    context.addIssue({ code: "custom", message: 'Choose a current recipe or retained template recovery, not both' });
  }
})));
export type AutomationDefinitionPatchRequest = z.infer<
  typeof AutomationDefinitionPatchRequestSchema
>;

/**
 * One retained row in a full-editor save. Omitting both mutation fields keeps
 * the row byte-for-byte unchanged while still supplying its exact CAS witness.
 */
export const AutomationTriggerReconcileExistingItemSchema = lazyZodSchema(() => z.strictObject({
  managedGithubRepositoryId: z.optional(ManagedGithubRepositoryIdV1Schema),
  kind: z.literal('existing'),
  triggerId: AutomationTriggerIdSchema,
  expectedRevision: AutomationTriggerRevisionSchema,
  enabled: z.optional(z.boolean()),
  /** An owner changed this trigger's limit in the replacement Workflow recipe. */
  clearSpendingLimitPause: z.optional(z.literal(true)),
  /** Reviewed first occurrence of a recurring hosted schedule. */
  intervalStartsAt: z.optional(AutomationOnceScheduleSchema.shape.scheduledAt),
  trigger: zMini.optional(AutomationTriggerDefinitionSchema),
  /**
   * A next-revision Event definition envelope. E2EE Account writers carry an
   * encrypted arm; plain Account writers carry the same canonical envelope's
   * plain arm, so a retained row can receive a new private display without the
   * server opening it.
   */
  triggerDefinitionEnvelope: zMini.optional(AutomationActionTriggerDefinitionEnvelopeV1Schema),
}).check(z.superRefine((value, context) => {
  if (
    value.triggerDefinitionEnvelope !== undefined
    && (value.enabled === undefined || value.trigger !== undefined)
  ) {
    context.addIssue({
      code: "custom",
      path: ['triggerDefinitionEnvelope'],
      message: 'A resealed trigger definition accompanies only an enable-only patch',
    });
  }
})));
export type AutomationTriggerReconcileExistingItem = z.infer<
  typeof AutomationTriggerReconcileExistingItemSchema
>;

export const AutomationTriggerReconcileNewItemSchema = lazyZodSchema(() => z.strictObject({
  managedGithubRepositoryId: z.optional(ManagedGithubRepositoryIdV1Schema),
  kind: z.literal('new'),
  triggerId: AutomationTriggerIdSchema,
  trigger: AutomationTriggerDefinitionInputSchema,
}));
export type AutomationTriggerReconcileNewItem = z.infer<
  typeof AutomationTriggerReconcileNewItemSchema
>;

/**
 * The one whole-editor mutation contract. The complete retained/new/removed
 * trigger census lets the server reject stale membership and commit the
 * definition, recipe, assignments, and trigger set in one transaction.
 */
export const AutomationDefinitionReconcileRequestSchema = lazyZodSchema(() => z.strictObject({
  ...automationDefinitionDispatchFields(),
  restrictedArmingGrant: z.optional(AutomationArmingGrantV1Schema),
  termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
  expectedTemplateVersion: z.number().check(z.int(), z.nonnegative(), z.int()),
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(128)),
  description: z.nullable(z.string().check(z.maxLength(2_000))),
  enabled: z.boolean(),
  workflowDefinitionId: zMini.optional(zMini.nullable(WorkflowAutomationDefinitionBindingV1StringSchema)),
  scopeSessionId: z.optional(z.nullable(IDENTIFIER_SCHEMA)),
  cloudGrowth: z.optional(AutomationPublicCloudGrowthTargetSchema),
  cloudDataView: z.optional(AutomationCloudDataViewTargetSchema),
  executionRecipe: zMini.optional(AutomationDefinitionExecutionRecipeSchema),
  observationOnly: z.optional(AutomationObservationOnlyDefinitionV1Schema),
  assignments: z.array(AutomationAssignmentInputSchema),
  triggers: z.array(z.union([
    AutomationTriggerReconcileExistingItemSchema,
    AutomationTriggerReconcileNewItemSchema,
  ])),
  removedTriggers: z.array(z.strictObject({
    triggerId: AutomationTriggerIdSchema,
    expectedRevision: AutomationTriggerRevisionSchema,
  })),
}).check(z.superRefine((value, context) => {
  if (value.executionRecipe !== undefined && value.observationOnly !== undefined) {
    context.addIssue({ code: 'custom', message: 'Choose one Automation definition arm' });
  }
  const seen = new Set<string>();
  const visit = (triggerId: string, path: ReadonlyArray<string | number>) => {
    if (seen.has(triggerId)) {
      context.addIssue({
        code: "custom",
        path: [...path],
        message: 'Automation trigger identities must be unique across the editor census',
      });
    }
    seen.add(triggerId);
  };
  value.triggers.forEach((item, index) => visit(item.triggerId, ['triggers', index, 'triggerId']));
  value.removedTriggers.forEach((item, index) => visit(
    item.triggerId,
    ['removedTriggers', index, 'triggerId'],
  ));
})));
export type AutomationDefinitionReconcileRequest = z.infer<
  typeof AutomationDefinitionReconcileRequestSchema
>;

export const AutomationTriggerPatchRequestSchema = lazyZodSchema(() => z.strictObject({
  triggerId: AutomationTriggerIdSchema,
  expectedRevision: AutomationTriggerRevisionSchema,
  pausedUntil: z.optional(z.nullable(AutomationOnceScheduleSchema.shape.scheduledAt)),
  enabled: z.optional(z.boolean()),
  trigger: zMini.optional(AutomationTriggerDefinitionSchema),
  /**
   * Exact next-revision reseal for an enable-only encrypted Event patch. The
   * server validates it against the unchanged public row binding and current
   * Account mode; semantic edits carry their envelope in `trigger` instead.
   */
  triggerDefinitionEnvelope: zMini.optional(AutomationActionTriggerDefinitionEnvelopeV1Schema),
}).check(z.superRefine((value, context) => {
  if (value.pausedUntil !== undefined) {
    if (value.enabled !== undefined || value.trigger !== undefined || value.triggerDefinitionEnvelope !== undefined) {
      context.addIssue({ code: "custom", path: ['pausedUntil'], message: 'Pause or resume separately from editing the trigger' });
    }
  } else if (value.enabled === undefined && value.trigger === undefined) {
    context.addIssue({ code: "custom", message: 'A trigger patch must change enablement or definition' });
  }
  if (
    value.triggerDefinitionEnvelope !== undefined
    && (value.enabled === undefined || value.trigger !== undefined)
  ) {
    context.addIssue({
      code: "custom",
      path: ['triggerDefinitionEnvelope'],
      message: 'A resealed trigger definition accompanies only an enable-only patch',
    });
  }
})));
export type AutomationTriggerPatchRequest = z.infer<
  typeof AutomationTriggerPatchRequestSchema
>;

export const AutomationTriggerDeleteRequestSchema = lazyZodSchema(() => z.strictObject({
  triggerId: AutomationTriggerIdSchema,
  expectedRevision: AutomationTriggerRevisionSchema,
}));
export type AutomationTriggerDeleteRequest = z.infer<
  typeof AutomationTriggerDeleteRequestSchema
>;

/** An Environment manager withdrew an exact attachment without opening its definition. */
export const AutomationTriggerWithdrawalResponseSchema = lazyZodSchema(() => z.strictObject({
  withdrawn: z.literal(true),
}));

export const AUTOMATION_V3_HOSTED_WORKFLOW_SITE_QUERY = 'hostedWorkflowSite';

const AutomationDefinitionBaseSchema = lazyZodSchema(() => z.strictObject({
  ...automationDefinitionDispatchFields(),
  id: IDENTIFIER_SCHEMA,
  name: z.string(),
  description: z.nullable(z.string()),
  enabled: z.boolean(),
  workflowDefinitionId: zMini.optional(zMini.nullable(AutomationDefinitionStoredBindingV1StringSchema)),
  scopeSessionId: z.optional(z.nullable(IDENTIFIER_SCHEMA)),
  /** Omitted for unknown legacy indexing; null is an admitted unrelated definition. */
  managedTarget: z.optional(z.nullable(AutomationManagedTargetV1Schema)),
  deploymentEnvironment: z.optional(DeploymentEnvironmentRefV1Schema),
  /** Server execution placement, distinct from authoring context and trigger custody. */
  executionPlacement: z.optional(z.enum(['machine', 'cloud'])),
  /** Null for a managed Workflow or observation-only definition, neither of which has a legacy target. */
  targetType: z.nullable(AutomationTargetTypeV3Schema),
  /**
   * Bounded existing-Session association projected by the definition owner
   * from the current strict recipe. It is `null` for every other target and
   * for a retained predecessor template, whose association is only readable
   * by a client that can open the template.
   */
  existingSessionId: z.nullable(IDENTIFIER_SCHEMA),
  templateVersion: z.number().check(z.int(), z.nonnegative(), z.int()),
  lastRunAt: z.nullable(TIMESTAMP_SCHEMA),
  createdAt: TIMESTAMP_SCHEMA,
  updatedAt: TIMESTAMP_SCHEMA,
  assignments: z.array(AutomationAssignmentSchema),
  observationOnly: z.optional(AutomationObservationOnlyDefinitionV1Schema),
  /** Placement of a retained Workflow template on this Home. */
  hostedWorkflow: z.optional(z.literal(true)),
  /** Opaque Account Artifact reference for the hosted Data View, available before its first Run. */
  hostedDataViewArtifactId: z.optional(IDENTIFIER_SCHEMA),
}));

function requireExactlyOneDefinitionContent(
  value: Readonly<{ templateCiphertext?: string; executionRecipe?: unknown; observationOnly?: unknown }> ,
  context: z.core.$RefinementCtx,
): void {
  if ([value.templateCiphertext, value.executionRecipe, value.observationOnly].filter(item => item !== undefined).length !== 1) {
    context.addIssue({
      code: "custom",
      message: 'Definition detail requires exactly one observation-only arm, current recipe or retained legacy template',
    });
  }
}

/**
 * Bounded definition list item. Current definitions may carry their incumbent
 * opaque display carrier so Account hosts can restore a private label without
 * a per-row detail fetch; released rows omit it and retain raw labels.
 */
const AutomationRunFailureDetailEnvelopeSchema = lazyZodSchema(() =>
  z.string().check(z.minLength(1), maxCodeUnits(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES)));

export const AutomationComposerLastRunV1Schema = lazyZodSchema(() => z.strictObject({
  id: IDENTIFIER_SCHEMA,
  state: AutomationRunStateV3Schema,
  reasonCode: z.nullable(z.string()),
  errorDetailEnvelope: z.optional(z.nullable(AutomationRunFailureDetailEnvelopeSchema)),
  producedSessionId: z.optional(z.nullable(IDENTIFIER_SCHEMA)),
}));

export const AutomationDefinitionListItemSchema: z.ZodMiniObject<(ReturnType<typeof z.extend<typeof AutomationDefinitionBaseSchema, {
    triggers: z.ZodMiniArray<typeof AutomationTriggerListItemSchema>;
    lastRun: z.ZodMiniOptional<z.ZodMiniNullable<typeof AutomationComposerLastRunV1Schema>>;
    executionRecipe: z.ZodMiniOptional<z.ZodMiniUnion<readonly [
        typeof AutomationStoredDefinitionExecutionRecipeV1ReadSchema,
        typeof AutomationStoredWorkflowDefinitionRecipeV2ReadSchema,
    ]>>;
}>>)['shape'], z.core.$strict> = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationDefinitionBaseSchema, {
  triggers: z.array(AutomationTriggerListItemSchema),
  lastRun: z.optional(z.nullable(AutomationComposerLastRunV1Schema)),
  executionRecipe: z.optional(z.union([
    AutomationStoredDefinitionExecutionRecipeV1ReadSchema,
    AutomationStoredWorkflowDefinitionRecipeV2ReadSchema,
  ])),
})).check(z.superRefine((value, context) => {
  if (value.observationOnly !== undefined) return;
  for (const [index, trigger] of value.triggers.entries()) {
    if (trigger.kind === 'pluginEvent' && trigger.triggerDefinitionEnvelope !== undefined) {
      context.addIssue({ code: 'custom', path: ['triggers', index, 'triggerDefinitionEnvelope'],
        message: 'An ordinary list may carry private Event display only for observation-only definitions' });
    }
  }
})));
export const AutomationDefinitionListItemAnswerSchema: typeof AutomationDefinitionListItemSchema =
  createAnswerReadSchema(AutomationDefinitionListItemSchema);
export type AutomationDefinitionListItem = z.infer<typeof AutomationDefinitionListItemSchema>;

export const AutomationScheduleHoldV1Schema = lazyZodSchema(() => {
  const hold = { triggerId: AutomationTriggerIdSchema, reason: z.literal("open_occurrence") };
  return z.union([
    z.strictObject(hold),
    z.strictObject({ ...hold, runId: IDENTIFIER_SCHEMA, runState: WorkflowRunStateV1Schema }),
    z.strictObject({ triggerId: AutomationTriggerIdSchema, reason: z.enum([
      // Nobody shares a computer with this Account any more that the schedule could run on.
      "machine_access_ended",
      // The person's access to another person's computer is Restricted, so it doesn't keep their sign-in.
      "machine_restricted",
      // That computer lost the sign-in while access was Restricted. Access is Full again, so saving it again is enough.
      "sign_in_ended",
      // The person signed that computer out. Only they start the schedule there again.
      "signed_out",
    ]) }),
  ]);
});

/**
 * Who keeps a saved definition's arm, read back without any arm bytes: `hosted` is held by Happier,
 * for the Home's service or the person's private Broker, and `device` by a controller computer,
 * the person's own or a Team's.
 */
export const AutomationArmingReadbackV1Schema = z.strictObject({
  kind: z.enum(['hosted', 'device']),
  scope: z.enum(['own', 'team']),
});
export type AutomationArmingReadbackV1 = z.infer<typeof AutomationArmingReadbackV1Schema>;

/**
 * Authenticated definition detail, also available through explicit private-page
 * demand. Ordinary summary/status/source projections omit its private envelopes.
 */
export const AutomationDefinitionDetailSchema: z.ZodMiniObject<(ReturnType<typeof z.extend<typeof AutomationDefinitionBaseSchema, {
    hostedDataViewDeliveryReview: z.ZodMiniOptional<typeof HostedDataViewDeliveryReviewV1Schema>;
    cloudGscSchedule: z.ZodMiniOptional<typeof AutomationCloudGscScheduleReviewSchema>;
    hostedWorkflowSiteId: z.ZodMiniOptional<typeof IDENTIFIER_SCHEMA>;
    arming: z.ZodMiniOptional<typeof AutomationArmingReadbackV1Schema>;
    triggers: z.ZodMiniArray<typeof AutomationTriggerDetailSchema>;
    managedGithubRepositoryHooks: z.ZodMiniOptional<z.ZodMiniArray<z.ZodMiniObject<{
        triggerId: typeof AutomationTriggerIdSchema;
        result: typeof ManagedGithubRepositoryHookSaveResultV1Schema;
    }, z.core.$strict>>>;
    managedGithubRepositoryHookRemovalError: z.ZodMiniOptional<z.ZodMiniString<string>>;
    managedSep3415Webhooks: z.ZodMiniOptional<z.ZodMiniArray<z.ZodMiniObject<{
        triggerId: typeof AutomationTriggerIdSchema;
        result: typeof ManagedSep3415WebhookSaveResultV1Schema;
    }, z.core.$strict>>>;
    scheduleOccurrences: z.ZodMiniOptional<z.ZodMiniArray<z.ZodMiniObject<{
        triggerId: typeof AutomationTriggerIdSchema;
        triggerRevision: typeof AutomationTriggerRevisionSchema;
        scheduledFor: typeof TIMESTAMP_SCHEMA;
        startedAt: z.ZodMiniNullable<typeof TIMESTAMP_SCHEMA>;
        held: z.ZodMiniBoolean<boolean>;
        runState: z.ZodMiniOptional<typeof AutomationRunStateV3Schema>;
    }, z.core.$strict>>>;
    scheduleHolds: z.ZodMiniOptional<z.ZodMiniArray<typeof AutomationScheduleHoldV1Schema>>;
    templateCiphertext: z.ZodMiniOptional<z.ZodMiniString<string>>;
    executionRecipe: z.ZodMiniOptional<z.ZodMiniUnion<readonly [
        typeof AutomationStoredDefinitionExecutionRecipeV1ReadSchema,
        typeof AutomationStoredWorkflowDefinitionRecipeV2ReadSchema,
    ]>>;
}>>)['shape'], z.core.$strict> = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationDefinitionBaseSchema, {
  /** Present only on the opt-in exact Data View schedule review. */
  hostedDataViewDeliveryReview: z.optional(HostedDataViewDeliveryReviewV1Schema),
  cloudGscSchedule: z.optional(AutomationCloudGscScheduleReviewSchema),
  hostedWorkflowSiteId: z.optional(IDENTIFIER_SCHEMA),
  /** Present when the saved template is armed; absent when it is not. */
  arming: z.optional(AutomationArmingReadbackV1Schema),
  triggers: z.array(AutomationTriggerDetailSchema),
  /** Present only in the result of a Save that attempted managed hook registration. */
  managedGithubRepositoryHooks: z.optional(z.array(z.strictObject({
    triggerId: AutomationTriggerIdSchema,
    result: ManagedGithubRepositoryHookSaveResultV1Schema,
  }))),
  managedGithubRepositoryHookRemovalError: z.optional(z.string()),
  managedSep3415Webhooks: z.optional(z.array(z.strictObject({
    triggerId: AutomationTriggerIdSchema,
    result: ManagedSep3415WebhookSaveResultV1Schema,
  }))),
  /** Latest due occurrence per current schedule revision; absence means the server has no exact projection. */
  scheduleOccurrences: z.optional(z.array(z.strictObject({ triggerId: AutomationTriggerIdSchema, triggerRevision: AutomationTriggerRevisionSchema,
    scheduledFor: TIMESTAMP_SCHEMA, startedAt: z.nullable(TIMESTAMP_SCHEMA), held: z.boolean(),
    /** Terminal state of the exact one-time occurrence, when available. */
    runState: z.optional(AutomationRunStateV3Schema),
  }))),
  /** Server-authorized incumbents consumed by the Workflow trigger-set projection. */
  scheduleHolds: z.optional(z.array(AutomationScheduleHoldV1Schema)),
  /** Predecessor bytes for direct reads and narrow retained-template recovery; ordinary writes use executionRecipe. */
  templateCiphertext: z.optional(z.string().check(z.minLength(1))),
  /** Private-reader current recipe; ordinary summary lists never disclose it. */
  executionRecipe: z.optional(z.union([AutomationStoredDefinitionExecutionRecipeV1ReadSchema, AutomationStoredWorkflowDefinitionRecipeV2ReadSchema])),
})).check(z.superRefine(requireExactlyOneDefinitionContent)));
export const AutomationDefinitionDetailAnswerSchema: typeof AutomationDefinitionDetailSchema =
  createAnswerReadSchema(AutomationDefinitionDetailSchema);
export type AutomationDefinitionDetail = z.infer<typeof AutomationDefinitionDetailSchema>;

type AutomationCreateHeader = Pick<AutomationDefinitionDetail,
  'id' | 'templateVersion' | 'name' | 'description' | 'enabled' | 'workflowDefinitionId' | 'scopeSessionId' | 'maxConcurrentRuns'
> & Readonly<{
  priority?: AutomationDefinitionDetail['priority'] | number | null;
  targetType: string | null;
  assignments: ReadonlyArray<Pick<AutomationAssignment, 'machineId' | 'enabled' | 'priority'>>;
  triggers: readonly unknown[];
}>;

type AutomationCreateHeaderInput = Pick<AutomationDefinitionCreateRequest,
  'automationId' | 'name' | 'description' | 'enabled' | 'workflowDefinitionId' | 'scopeSessionId' | 'priority' | 'maxConcurrentRuns'
> & Readonly<{
  assignments?: readonly AutomationAssignmentInput[];
  triggers: readonly unknown[];
}>;

/** Compare the public portion of a saved create. Each caller verifies private content at its boundary. */
export function automationCreateHeaderMatches(
  existing: AutomationCreateHeader,
  requested: AutomationCreateHeaderInput,
): boolean {
  // Home stores the high priority as 1, while the API projects it as 'high'.
  const priority = existing.priority === 1 ? 'high' : existing.priority ?? 'normal';
  return existing.id === requested.automationId
    && existing.templateVersion === 1
    && existing.name === requested.name
    && existing.description === (requested.description ?? null)
    && existing.enabled === requested.enabled
    && priority === (requested.priority ?? 'normal')
    && (existing.maxConcurrentRuns ?? null) === (requested.maxConcurrentRuns ?? null)
    && existing.workflowDefinitionId === (requested.workflowDefinitionId ?? null)
    && existing.scopeSessionId === (requested.scopeSessionId ?? null)
    && existing.targetType === null
    && automationAssignmentsMatch(existing.assignments, requested.assignments)
    && existing.triggers.length === requested.triggers.length;
}

/**
 * A definition page is a transport/storage bound, never an Account-level
 * Automation ceiling. The opaque cursor is owned by the server's canonical
 * `(updatedAt DESC, id ASC)` definition ordering.
 */
export const AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS = 100;

export const AutomationEnvironmentHealthCheckSelectionV1Schema = lazyZodSchema(() =>
  z.pick(DeploymentEnvironmentRefV1Schema, { environmentId: true }));

const AutomationHealthCheckSourcesSelectionSchema = lazyZodSchema(() => z.union([
  AutomationEnvironmentHealthCheckSelectionV1Schema,
  z.strictObject({
    sources: z.optional(z.array(AutomationTriggerReferenceV1Schema)),
    includeHomeMonitors: z.optional(z.literal(true)),
  }),
]));

export const AutomationDefinitionListRequestSchema = lazyZodSchema(() => z.strictObject({
  purpose: z.optional(AutomationComposerPurposeV1Schema),
  limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS)), AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS),
  cursor: zMini.optional(OPAQUE_CURSOR_SCHEMA),
  actionId: z.optional(AutomationTriggerActionIdV1Schema),
  phase: z.optional(AutomationActionPhaseV1Schema),
  subject: z.optional(AutomationSubjectV1Schema),
  contextSubjects: z.optional(z.array(AutomationSubjectV1Schema)),
  workflowDefinitionId: zMini.optional(WorkflowAutomationDefinitionBindingV1StringSchema),
  hostedDataViewArtifactId: z.optional(IDENTIFIER_SCHEMA),
  homeViewCheckSource: z.optional(AutomationTriggerReferenceV1Schema),
  /** Exact selected Automations, sized by the existing definition page contract. */
  automationIds: z.optional(z.array(IDENTIFIER_SCHEMA).check(z.maxLength(AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS))),
  /** Body-bearing list selection for the definitions in one demanded library page. */
  workflowDefinitionIds: z.optional(z.array(WorkflowAutomationDefinitionBindingV1StringSchema).check(z.maxLength(ARTIFACT_LIST_PAGE_MAX_ITEMS_V1))),
  /** Compact owned + shared Workflow trigger-summary projection for demanded definitions in 1 round-trip. */
  workflowSummaries: z.optional(z.literal(true)),
  scopeSessionId: z.optional(IDENTIFIER_SCHEMA),
  scope: z.optional(z.enum(['account_inline', 'account_saved'])),
  managedTarget: z.optional(AutomationManagedTargetV1Schema),
  includeUnindexedManagedTargets: z.optional(z.literal(true)),
  managedTargetUnindexed: z.optional(z.literal(true)),
  legacySessionLifecycleSelections: z.optional(z.literal(true)),
  healthCheckSources: z.optional(AutomationHealthCheckSourcesSelectionSchema),
  deploymentPreviewEnrollment: z.optional(DeploymentPreviewTemplateRefV1Schema),
  retainedPreviewEnrollments: z.optional(z.literal(true)),
}).check(z.superRefine((value, context) => {
  if (value.purpose !== undefined && (
    (value.purpose === COMPOSER_MESSAGE_PURPOSE_V1) !== (value.scopeSessionId !== undefined)
    || Object.keys(value).some(key => !['purpose', 'scopeSessionId', 'limit', 'cursor'].includes(key))
  )) {
    context.addIssue({ code: 'custom', path: ['purpose'], message: 'Scheduled messages require one Session and scheduled starts use the Account' });
  }
  if (value.automationIds !== undefined && Object.keys(value).some(key => !['automationIds', 'limit', 'cursor', 'details'].includes(key))) {
    context.addIssue({ code: 'custom', path: ['automationIds'], message: 'Automation ID selection cannot be combined with another definition selection' });
  }
  if (value.homeViewCheckSource !== undefined && Object.keys(value).some(key => !['homeViewCheckSource', 'limit', 'cursor', 'details'].includes(key))) {
    context.addIssue({ code: 'custom', path: ['homeViewCheckSource'], message: 'A Check response selection cannot be combined with another definition selection' });
  }
  if (value.hostedDataViewArtifactId !== undefined && Object.keys(value).some(key => !['hostedDataViewArtifactId', 'limit', 'cursor'].includes(key))) {
    context.addIssue({ code: 'custom', path: ['hostedDataViewArtifactId'], message: 'Hosted View selection cannot be combined with another definition selection' });
  }
  if (value.actionId === undefined && value.phase !== undefined) {
    context.addIssue({ code: 'custom', path: ['actionId'], message: 'Phase selection requires an Action' });
  }
  if (value.actionId !== undefined && Object.keys(value).some(key => !['actionId', 'phase', 'limit', 'cursor', 'details'].includes(key))) {
    context.addIssue({ code: 'custom', path: ['actionId'], message: 'Action selection cannot be combined with another definition selection' });
  }
  if (value.legacySessionLifecycleSelections !== undefined && Object.keys(value).some(key => key !== 'limit' && key !== 'cursor' && key !== 'details' && key !== 'legacySessionLifecycleSelections')) {
    context.addIssue({ code: 'custom', path: ['legacySessionLifecycleSelections'], message: 'Session selection repair requires its own inventory' });
  }
  const previewSelection = value.deploymentPreviewEnrollment !== undefined ? 'deploymentPreviewEnrollment'
    : value.retainedPreviewEnrollments !== undefined ? 'retainedPreviewEnrollments' : null;
  if (previewSelection && Object.keys(value).some(key => key !== previewSelection && key !== 'limit' && key !== 'cursor' && key !== 'details')) {
    context.addIssue({ code: 'custom', path: [previewSelection], message: 'Choose one preview enrollment selection' });
  }
  const managedSelection = value.managedTarget !== undefined || value.managedTargetUnindexed !== undefined;
  if (value.healthCheckSources && (managedSelection || value.includeUnindexedManagedTargets !== undefined
    || value.workflowDefinitionId !== undefined || value.workflowDefinitionIds !== undefined
    || value.scopeSessionId !== undefined || value.scope !== undefined || value.subject !== undefined)) {
    context.addIssue({ code: 'custom', path: ['healthCheckSources'], message: 'Saved health sources cannot be combined with another definition selection' });
  }
  if (value.contextSubjects !== undefined && value.subject === undefined) {
    context.addIssue({ code: 'custom', path: ['contextSubjects'], message: 'Context subjects require a selected subject' });
  }
  if (value.subject !== undefined && (managedSelection || value.includeUnindexedManagedTargets !== undefined
    || value.workflowDefinitionId !== undefined || value.workflowDefinitionIds !== undefined
    || value.scopeSessionId !== undefined || value.scope !== undefined)) {
    context.addIssue({ code: 'custom', path: ['subject'], message: 'Subject selection cannot be combined with another definition selection' });
  }
  if (value.includeUnindexedManagedTargets !== undefined && value.managedTarget === undefined) {
    context.addIssue({ code: 'custom', path: ['includeUnindexedManagedTargets'], message: 'Unknown fallback requires a managed target' });
  }
  if (value.managedTarget !== undefined && value.managedTargetUnindexed !== undefined) {
    context.addIssue({ code: 'custom', path: ['managedTargetUnindexed'], message: 'Choose one managed target selection' });
  }
  if (managedSelection && (value.workflowDefinitionId !== undefined || value.workflowDefinitionIds !== undefined
    || value.scopeSessionId !== undefined || value.scope !== undefined)) {
    context.addIssue({ code: 'custom', path: ['managedTarget'], message: 'Managed target selection cannot be combined with workflow or Session selection' });
  }
  if (value.workflowDefinitionId !== undefined && value.workflowDefinitionIds !== undefined) {
    context.addIssue({ code: 'custom', path: ['workflowDefinitionIds'], message: 'Choose one workflow selection' });
  }
  if (value.workflowSummaries !== undefined && (
    (value.workflowDefinitionId === undefined && value.workflowDefinitionIds === undefined)
    || Object.keys(value).some(key => !['workflowSummaries', 'workflowDefinitionId', 'workflowDefinitionIds', 'limit', 'cursor'].includes(key))
  )) {
    context.addIssue({ code: 'custom', path: ['workflowSummaries'], message: 'Workflow summary projection requires workflowDefinitionIds or workflowDefinitionId without incompatible selections' });
  }
  if (value.scope !== undefined && (value.scopeSessionId !== undefined
    || (value.scope === 'account_inline' && (value.workflowDefinitionId !== undefined || value.workflowDefinitionIds !== undefined)))) {
    context.addIssue({ code: 'custom', path: ['scope'], message: 'Account scope cannot be combined with Session selection; inline scope cannot select saved workflows' });
  }
})));
export type AutomationDefinitionListRequest = z.infer<typeof AutomationDefinitionListRequestSchema>;

/** Environment discovery exposes only the operands required for the saved watcher read. */
export const AutomationSavedHealthWatchersRequestV1Schema = lazyZodSchema(() => z.strictObject({
  savedHealthWatchers: z.strictObject({
    serverId: DeploymentEnvironmentRefV1Schema.shape.serverId,
    environmentId: z.optional(DeploymentEnvironmentRefV1Schema.shape.environmentId),
  }),
  cursor: z.optional(AutomationTriggerIdSchema),
}));
export const AutomationSavedHealthWatchersResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  savedHealthWatchers: z.array(z.strictObject({
    triggerId: AutomationTriggerIdSchema, machineId: IDENTIFIER_SCHEMA, installationId: IDENTIFIER_SCHEMA,
    authorAccountId: IDENTIFIER_SCHEMA, environmentId: DeploymentEnvironmentRefV1Schema.shape.environmentId,
  })),
  nextCursor: z.nullable(AutomationTriggerIdSchema),
})));

/** Current declarations for unsaved Event source locators; the caller supplies no schema. */
export const AutomationTriggerEventDeclarationsRequestSchema = lazyZodSchema(() => z.strictObject({
  triggerEventDeclarations: z.array(WorkflowIntendedPluginEventV1Schema),
}));
export type AutomationTriggerEventDeclarationsRequest = z.infer<typeof AutomationTriggerEventDeclarationsRequestSchema>;
export const AutomationTriggerEventDeclarationsResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  triggerEvents: z.array(WorkflowTriggerEventDeclarationV1Schema),
})));
export type AutomationTriggerEventDeclarationsResponse = z.infer<typeof AutomationTriggerEventDeclarationsResponseSchema>;

/** Explicit private-content demand; ordinary definition queries remain bodyless summaries. */
export const AutomationDefinitionDetailsRequestSchema = lazyZodSchema(() => z.safeExtend(AutomationDefinitionListRequestSchema, {
  details: z.literal(true),
  /** Private details for enabled Workflows eligible for background renewal. */
  renewalCandidates: z.optional(z.literal(true)),
}).check(z.refine(value => value.subject === undefined && value.actionId === undefined && value.workflowSummaries === undefined, 'Selected attachments return list-safe rows only')));
export type AutomationDefinitionDetailsRequest = z.infer<typeof AutomationDefinitionDetailsRequestSchema>;

export const AutomationLegacySessionLifecycleSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  triggerId: AutomationTriggerIdSchema, triggerRevision: AutomationTriggerRevisionSchema,
  subject: AutomationSessionSubjectV1Schema,
  events: AutomationSessionLifecycleConfigurationSchema.shape.events,
  policy: AutomationSessionLifecycleConfigurationSchema.shape.policy,
}));
export const AutomationLegacySessionLifecycleSelectionsV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema),
  expectedTemplateVersion: z.number().check(z.int(), z.nonnegative()),
  selections: z.array(AutomationLegacySessionLifecycleSelectionV1Schema),
}));

export const AutomationDefinitionDetailsResponseSchema: z.ZodMiniObject<{
    legacySessionLifecycleSelections: z.ZodMiniOptional<z.ZodMiniArray<typeof AutomationLegacySessionLifecycleSelectionsV1Schema>>;
    automations: z.ZodMiniArray<typeof AutomationDefinitionDetailSchema>;
    nextCursor: z.ZodMiniNullable<typeof OPAQUE_CURSOR_SCHEMA>;
}, z.core.$strict> = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  legacySessionLifecycleSelections: z.optional(z.array(AutomationLegacySessionLifecycleSelectionsV1Schema)),
  automations: z.array(AutomationDefinitionDetailSchema).check(z.maxLength(AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS)),
  nextCursor: z.nullable(OPAQUE_CURSOR_SCHEMA),
})));
export type AutomationDefinitionDetailsResponse = z.infer<typeof AutomationDefinitionDetailsResponseSchema>;

export const AutomationDefinitionListResponseSchema: z.ZodMiniObject<{
    automations: z.ZodMiniArray<typeof AutomationDefinitionListItemSchema>;
    workflowSummaries: z.ZodMiniOptional<z.ZodMiniArray<typeof WorkflowTriggerSummaryV1Schema>>;
    sharedWorkflowSummaries: z.ZodMiniOptional<z.ZodMiniArray<typeof WorkflowTriggerSummaryV1Schema>>;
    attached: z.ZodMiniOptional<typeof WorkflowAttachedTriggerPageV1Schema.shape.attached>;
    skippedNotSharedCount: z.ZodMiniOptional<typeof WorkflowAttachedTriggerPageV1Schema.shape.skippedNotSharedCount>;
    nextCursor: zMini.ZodMiniNullable<typeof OPAQUE_CURSOR_SCHEMA>;
}, z.core.$strict> = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  automations: z.array(AutomationDefinitionListItemSchema).check(z.maxLength(AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS)),
  /** Compact owned + shared Workflow trigger summaries when requested via `workflowSummaries: true`. */
  workflowSummaries: z.optional(z.array(WorkflowTriggerSummaryV1Schema)),
  /** Authorized Team facts only; never another Account's private trigger-set details. */
  sharedWorkflowSummaries: z.optional(z.array(WorkflowTriggerSummaryV1Schema)),
  attached: z.optional(WorkflowAttachedTriggerPageV1Schema.shape.attached),
  skippedNotSharedCount: z.optional(WorkflowAttachedTriggerPageV1Schema.shape.skippedNotSharedCount),
  nextCursor: zMini.nullable(OPAQUE_CURSOR_SCHEMA),
})));
export type AutomationDefinitionListResponse = z.infer<typeof AutomationDefinitionListResponseSchema>;

export const DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE = 4;
export const DEFAULT_AUTOMATION_V3_RUN_RETENTION = 'thirtyDays';

/**
 * Account-scoped Automation preferences are server-readable operational
 * policy, not Account private-settings content: the assignment and retention
 * owners must apply them while an Account is E2EE.
 *
 * Prisma `Int` is signed 32-bit on the portable PostgreSQL/MySQL schema, so
 * this upper bound is a persistence contract rather than a product ceiling.
 */
export const AutomationV3MaxActiveRunsPerMachineSchema = lazyZodSchema(() => z.number().check(z.int(), z.minimum(1), z.maximum(2_147_483_647)));
export type AutomationV3MaxActiveRunsPerMachine = z.infer<
  typeof AutomationV3MaxActiveRunsPerMachineSchema
>;

export const AutomationV3RunRetentionSchema = lazyZodSchema(() => z.enum([
  'thirtyDays',
  'keepForever',
]));
export type AutomationV3RunRetention = z.infer<typeof AutomationV3RunRetentionSchema>;

export const AutomationV3SettingsSchema = lazyZodSchema(() => z.strictObject({
  maxActiveRunsPerMachine: AutomationV3MaxActiveRunsPerMachineSchema,
  runRetention: AutomationV3RunRetentionSchema,
}));
export const AutomationV3SettingsAnswerSchema: typeof AutomationV3SettingsSchema =
  createAnswerReadSchema(AutomationV3SettingsSchema);
export type AutomationV3Settings = z.infer<typeof AutomationV3SettingsSchema>;

/** A PUT changes only the preferences it names, so overlapping saves of different ones both stay. */
export const AutomationV3SettingsUpdateRequestSchema = lazyZodSchema(() => z.strictObject({
  maxActiveRunsPerMachine: z.optional(AutomationV3MaxActiveRunsPerMachineSchema),
  runRetention: z.optional(AutomationV3RunRetentionSchema),
}).check(z.refine(update => update.maxActiveRunsPerMachine !== undefined || update.runRetention !== undefined)));
export type AutomationV3SettingsUpdateRequest = z.infer<
  typeof AutomationV3SettingsUpdateRequestSchema
>;

/** Whether this Account lets its Home hold encrypted Workflows for unattended starts. Off unless the person turns it on. */
export const AutomationV3HostedEscrowSettingSchema = lazyZodSchema(() => z.strictObject({ enabled: z.boolean() }));
export const AutomationV3HostedEscrowSettingAnswerSchema: typeof AutomationV3HostedEscrowSettingSchema =
  createAnswerReadSchema(AutomationV3HostedEscrowSettingSchema);
export type AutomationV3HostedEscrowSetting = z.infer<typeof AutomationV3HostedEscrowSettingSchema>;

/** The worker consumes only the per-machine claim cap, never retention policy. */
export const AutomationV3WorkerSettingsSchema = lazyZodSchema(() => z.strictObject({
  maxActiveRunsPerMachine: AutomationV3MaxActiveRunsPerMachineSchema,
}));
export type AutomationV3WorkerSettings = z.infer<typeof AutomationV3WorkerSettingsSchema>;

/**
 * Worker wake projection. It deliberately carries no definition/private
 * envelope: the durable claim endpoint remains the work authority.
 */
export const AutomationV3WorkerAssignmentSchema = lazyZodSchema(() => z.strictObject({
  machineId: IDENTIFIER_SCHEMA,
  automationId: IDENTIFIER_SCHEMA,
  nextClaimAt: z.nullable(TIMESTAMP_SCHEMA),
  /** Current V3 projection; null or an older omitted field needs canonical reconciliation. */
  executionRecipeVersion: z.optional(z.nullable(z.literal(2))),
  /** Opt-in residency for a current assignment. A wake for an admitted Run does not establish residency. */
  keepsMachineInUse: z.optional(z.boolean()),
  /** Server-owned signal whether this enabled workflow-v2 Automation has an enabled schedule trigger that may require backup-freshness observation. */
  hasBackupFreshnessTrigger: z.optional(z.boolean()),
}));
export type AutomationV3WorkerAssignment = z.infer<typeof AutomationV3WorkerAssignmentSchema>;

/** Exact reconciliation returns an empty list when the Automation has no Machine wake. */
export const AutomationV3WorkerExactAssignmentsResponseSchema = lazyZodSchema(() => z.object({
  assignments: z.array(AutomationV3WorkerAssignmentSchema),
  /** The requested Automation was deleted by its Account. Omission leaves deletion unproven. */
  deleted: z.optional(z.literal(true)),
}));

export const AutomationV3WorkerAssignmentsResponseSchema = lazyZodSchema(() => z.strictObject({
  assignments: z.array(AutomationV3WorkerAssignmentSchema),
  /** An explicit empty inventory withdraws prior Run lifecycle source demands. */
  runLifecycleSources: z.optional(AutomationExecutionRunLifecycleSourcesResponseSchema.shape.sources),
  /** Installed assignment residency that does not expose a requester or definition. */
  hasAdditionalAssignmentResidency: z.optional(z.boolean()),
  /** Server-owned direct lease wake facts; older V3 omission means unknown, never a polling request. */
  directRunClaimDeadlines: z.optional(z.array(z.strictObject({
    runId: IDENTIFIER_SCHEMA,
    nextClaimAt: TIMESTAMP_SCHEMA,
  }))),
  settings: AutomationV3WorkerSettingsSchema,
  /** Server-owned signal whether any unindexed managedTarget or legacy sessionLifecycle migration rows remain. */
  legacyBackfillPending: z.optional(z.boolean()),
}));
export type AutomationV3WorkerAssignmentsResponse = z.infer<
  typeof AutomationV3WorkerAssignmentsResponseSchema
>;

const AutomationV3WorkerMachineAttemptSchema = lazyZodSchema(() => z.strictObject({
  machineId: IDENTIFIER_SCHEMA,
  attempt: z.number().check(z.int(), z.positive(), z.int()),
}));

export const AUTOMATION_SHARED_CHART_CHECK_NOTICE_HTTP_PATH = '/v3/automations/runs/:runId/shared-chart-check-notice';
export const AUTOMATION_SHARED_CHART_CHECK_NOTICE_FAILED = 'shared_chart_check_notice_not_delivered';

export function automationSharedChartCheckNoticeHttpPath(runId: string): string {
  return AUTOMATION_SHARED_CHART_CHECK_NOTICE_HTTP_PATH.replace(':runId', encodeURIComponent(runId));
}

export const AutomationV3WorkerSharedChartCheckNoticeRequestSchema = lazyZodSchema(() => z.strictObject({
  ...AutomationV3WorkerMachineAttemptSchema.shape,
  kind: SharedChartCheckOccurrenceKindV1Schema,
  occurredAtMs: z.optional(z.number().check(z.int(), z.nonnegative())),
  crossing: z.optional(WorkflowMetricCrossingV1Schema),
}));

const AutomationV3WorkerLeaseDurationMsSchema = lazyZodSchema(() => z.number().check(z.int(), z.positive()));

/** A re-sealed grant for one armed Workflow Run and its admitted installation. */
export const MachineAutomationRunSecretGrantV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  homeId: IDENTIFIER_SCHEMA,
  accountId: IDENTIFIER_SCHEMA,
  automationId: IDENTIFIER_SCHEMA,
  templateVersion: z.number().check(z.int(), z.nonnegative()),
  armingGrantId: IDENTIFIER_SCHEMA,
  runId: IDENTIFIER_SCHEMA,
  automationRunId: IDENTIFIER_SCHEMA,
  managedId: IDENTIFIER_SCHEMA,
  machineId: IDENTIFIER_SCHEMA,
  installationId: IDENTIFIER_SCHEMA,
  sealedContent: IDENTIFIER_SCHEMA,
}));
export type MachineAutomationRunSecretGrantV1 = z.infer<typeof MachineAutomationRunSecretGrantV1Schema>;

// The Account origin owner parses and verifies this field before it grants any authority.
export const MachineAutomationRunClaimGrantV1Schema = lazyZodSchema(() => z.extend(MachineAutomationRunSecretGrantV1Schema, {
  originProof: z.unknown(),
}));

export const HostedRestrictedRunDeliveryV2Schema = lazyZodSchema(() => z.extend(MachineAutomationRunClaimGrantV1Schema, {
  originProof: HostedRestrictedRunGrantOriginV2Schema,
}));
export type HostedRestrictedRunDeliveryV2 = z.infer<typeof HostedRestrictedRunDeliveryV2Schema>;

/** The trusted controller re-seals only to the verified guest for this Run. */
export function automationRunGrantXWingContextV1(input: Omit<MachineAutomationRunSecretGrantV1, 'v' | 'sealedContent'>): Uint8Array {
  return new TextEncoder().encode('happier:machine-secret-grant:v1\0automation-run\0' + JSON.stringify([
    input.homeId, input.accountId, input.automationId, input.templateVersion, input.armingGrantId,
    input.runId, input.automationRunId, input.managedId, input.machineId, input.installationId,
  ]));
}


export const AutomationV3WorkerClaimRequestSchema = lazyZodSchema(() => z.strictObject({
  machineId: IDENTIFIER_SCHEMA,
  leaseDurationMs: z.optional(AutomationV3WorkerLeaseDurationMsSchema),
  /** At ordinary worker capacity, admit only session-scoped trigger runs. */
  scope: z.optional(z.enum(['session_scoped', 'workflow', 'execution'])),
  restrictedRunGrant: z.optional(MachineAutomationRunClaimGrantV1Schema),
}).check(z.superRefine((request, context) => {
  const grant = request.restrictedRunGrant;
  if (grant && (request.scope !== 'workflow' || grant.machineId !== request.machineId
    || grant.runId !== grant.automationRunId || grant.originProof === undefined)) {
    context.addIssue({ code: 'custom', path: ['restrictedRunGrant'], message: 'Restricted Workflow claim recipient mismatch' });
  }
})));
export type AutomationV3WorkerClaimRequest = z.infer<typeof AutomationV3WorkerClaimRequestSchema>;

const AutomationRunExecutionInputEnvelopeSchema = lazyZodSchema(() => z.string().check(z.minLength(1), maxCodeUnits(MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES), z.superRefine((value, context) => {
    if (UTF8_ENCODER.encode(value).byteLength > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES) {
      context.addIssue({
        code: "custom",
        message: 'Execution input exceeds its UTF-8 byte limit',
      });
    }
  })));

/** Exact physical provenance shape retained only inside the released V2 frozen-input adapter. */
const AutomationRunExecutionInputV1OriginSchema = lazyZodSchema(() => z.union([
  z.strictObject({
    kind: z.literal('scheduled'),
    scheduledFor: TIMESTAMP_SCHEMA,
  }),
  z.strictObject({
    kind: z.literal('manual'),
    invokedAt: TIMESTAMP_SCHEMA,
  }),
]));

/**
 * Physical frozen-input adapter for released V2 Definition bytes. Its
 * predecessor `origin` field is deliberately isolated here and gains no
 * current cause fields. Current Definitions, Runs, claims, and projections use
 * the canonical stored/run recipe and AutomationRunCause models instead.
 */
export const AutomationRunExecutionInputV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('happier_automation_run_execution_input_v1'),
  targetType: AutomationTargetTypeV2Schema,
  templateVersion: z.number().check(z.int(), z.nonnegative(), z.int()),
  templateCiphertext: z.string().check(z.minLength(1), z.maxLength(AUTOMATION_TEMPLATE_CIPHERTEXT_MAX_CHARS)),
  origin: AutomationRunExecutionInputV1OriginSchema,
}).check(z.superRefine((value, context) => {
  if (
    UTF8_ENCODER.encode(JSON.stringify(value)).byteLength
    > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES
  ) {
    context.addIssue({
      code: "custom",
      message: 'Execution input exceeds its UTF-8 byte limit',
    });
  }
})));
export type AutomationRunExecutionInputV1 = z.infer<typeof AutomationRunExecutionInputV1Schema>;

/**
 * Project a current cause into the retained frozen-input data carrier.
 * `null` means the cause has no legacy stored representation.
 */
export function toAutomationRunExecutionInputV1Origin(
  cause: AutomationRunCause,
): AutomationRunExecutionInputV1['origin'] | null {
  if (cause.kind === 'manual') {
    return { kind: 'manual', invokedAt: cause.invokedAt };
  }
  if (cause.kind === 'trigger' && cause.triggerKind === 'schedule') {
    return { kind: 'scheduled', scheduledFor: cause.evidence.scheduledFor };
  }
  return null;
}

/**
 * Private worker-only correspondence for the one Conversation handoff that
 * awaits a final Session result. It is omitted for ordinary claims.
 */
export const AutomationV3WorkerResultDeliverySchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('finalResult'),
  accountId: IDENTIFIER_SCHEMA,
  handoffId: IDENTIFIER_SCHEMA,
}));
export type AutomationV3WorkerResultDelivery = z.infer<
  typeof AutomationV3WorkerResultDeliverySchema
>;

function addRunTriggerCauseCorrespondenceIssue(
  value: Readonly<{
    triggerId: string | null;
    triggerRetired: boolean;
    cause: z.infer<typeof AutomationRunCauseSchema>;
  }>,
  context: z.core.$RefinementCtx,
): void {
  const corresponds = value.cause.kind === 'trigger'
    ? value.triggerId === value.cause.triggerId
    : value.cause.kind === 'conversation' && value.cause.triggerId !== undefined
      ? value.triggerId === value.cause.triggerId
      : value.triggerId === null && value.triggerRetired === false;
  if (!corresponds) {
    context.addIssue({
      code: "custom",
      path: ['triggerId'],
      message: 'Run trigger relation must correspond to its immutable cause',
    });
  }
}

const WorkflowWorkerMachineAdmissionSchema = lazyZodSchema(() => z.omit(
  SocketRpcMachineAdmissionContextV1Schema, { structuredMessageRouting: true },
));

export const AutomationV3WorkerWorkflowAdmissionSchema = lazyZodSchema(() => z.strictObject({
  createdAt: TIMESTAMP_SCHEMA,
  schedulePeriodMs: z.optional(z.number().check(z.int(), z.positive())),
}));
export type AutomationV3WorkerWorkflowAdmission = z.infer<typeof AutomationV3WorkerWorkflowAdmissionSchema>;

const AutomationV3WorkerClaimedAutomationRunBaseSchema = lazyZodSchema(() => z.strictObject({
  id: IDENTIFIER_SCHEMA,
  automationId: IDENTIFIER_SCHEMA,
  /** Exact server-granted expiry, retained unchanged by claim receipt replay. */
  leaseExpiresAt: TIMESTAMP_SCHEMA,
  attempt: z.number().check(z.int(), z.positive(), z.int()),
  /** Exact post-claim parent CAS revision for workflow snapshot finalization. */
  revision: z.number().check(z.int(), z.nonnegative(), z.int()),
  /** Boundary Resume request consumed by this claim; absent on unrelated claims. */
  workflowResumeRequestedRevision: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())),
  /** Explicit program epoch; workers never infer execution semantics from optional envelopes. */
  recipeKind: z.enum(['legacy', 'workflow-v2', 'action-v1', 'composer-v1']),
  /** The saved occurrence can finish an existing Session birth only. */
  composerBirthRecoveryOnly: z.optional(z.literal(true)),
  // Retained predecessor Runs may lack a recipe. A V3 worker must fail those
  // closed rather than consulting the mutable Automation definition.
  executionInputEnvelope: z.nullable(AutomationRunExecutionInputEnvelopeSchema),
  /** Automation-origin workflow input evidence, kept separate from the immutable accepted definition. */
  automationEvidenceEnvelope: z.optional(z.nullable(AutomationRunExecutionInputEnvelopeSchema)),
  /** Selected Session bound by the Home's scheduled Run admission. */
  admittedSelectedSessionId: z.optional(IDENTIFIER_SCHEMA),
  /** Automation-origin trigger definition envelope carrying per-source defaults (e.g. defaultApprovalProfileId). */
  triggerDefinitionEnvelope: z.optional(z.nullable(AutomationRunExecutionInputEnvelopeSchema)),
  /** This occurrence was admitted for a saved Chart Check. */
  sharedChartCheckArtifactId: z.optional(z.string().check(z.minLength(1))),
  /** The Home admitted a report-only placement. A first start must find the mark in the sealed definition. */
  requiresSealedReportOnly: z.optional(z.literal(true)),
  /** Absent before daemon materialization; subsequent claims reuse the admitted Run snapshot. */
  workflowAcceptedSnapshotEnvelope: z.optional(WorkflowRunStoredEnvelopeStringSchema),
  /** Run-owned timing for the first accepted Workflow snapshot. */
  workflowAdmission: z.optional(AutomationV3WorkerWorkflowAdmissionSchema),
  /** The claiming installation's frozen Workflow assignment. */
  machineAdmission: z.optional(WorkflowWorkerMachineAdmissionSchema),
  triggerId: zMini.nullable(AutomationTriggerIdSchema),
  triggerRetired: z.boolean(),
  /** Immutable Run-owned cause consumed by the strict recipe materializer. */
  cause: AutomationRunCauseSchema,
  /** Manual cause of a Workflow Run only: the Run's Account pressed Run now itself. Lists and details leave it out. */
  invokedByOwner: z.optional(z.literal(true)),
  /** Host-stamped firing cause depth; captured in the claim receipt, never caller input. */
  causeWorkDepth: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())),
  /** Scoped trigger only: the last succeeded run's final review checkpoint. */
  lastSucceededRun: z.optional(z.strictObject({
    runId: IDENTIFIER_SCHEMA,
    checkpointEnvelope: WorkflowRunStoredEnvelopeStringSchema,
  })),
  /** Run-owned saved check identity, omitted for ordinary claims. */
  subject: z.optional(WorkflowRunMetricCheckSubjectV1Schema),
  /** Omitted for ordinary claims. */
  resultDelivery: z.optional(AutomationV3WorkerResultDeliverySchema),
}));

function addWorkerClaimCorrespondenceIssues(
  value: Pick<z.infer<typeof AutomationV3WorkerClaimedAutomationRunBaseSchema>,
    'triggerId' | 'triggerRetired' | 'cause' | 'recipeKind' | 'subject'>,
  context: z.core.$RefinementCtx,
): void {
  addRunTriggerCauseCorrespondenceIssue(value, context);
  if (value.subject && (value.recipeKind !== 'workflow-v2' || value.cause.kind !== 'manual')) {
    context.addIssue({
      code: 'custom',
      path: ['subject'],
      message: 'A saved check subject requires a manual Workflow Run',
    });
  }
}

function validateAutomationV3WorkerClaimedAutomationRun(
  value: Pick<z.infer<typeof AutomationV3WorkerClaimedAutomationRunBaseSchema>,
    'triggerId' | 'triggerRetired' | 'cause' | 'recipeKind' | 'subject' | 'executionInputEnvelope' | 'automationEvidenceEnvelope' | 'machineAdmission' | 'workflowAcceptedSnapshotEnvelope'>,
  context: z.core.$RefinementCtx,
) {
  addWorkerClaimCorrespondenceIssues(value, context);
  if (value.recipeKind === 'workflow-v2') {
    if (value.executionInputEnvelope === null && !(value.cause.kind === 'manual' && value.workflowAcceptedSnapshotEnvelope)) {
      context.addIssue({
        code: "custom",
        path: ['executionInputEnvelope'],
        message: 'A workflow-v2 claim requires its frozen workflow definition envelope',
      });
    }
    if (!Object.hasOwn(value, 'automationEvidenceEnvelope')) {
      context.addIssue({
        code: "custom",
        path: ['automationEvidenceEnvelope'],
        message: 'A workflow-v2 claim requires explicit frozen trigger evidence, including null',
      });
    }
  } else if (Object.hasOwn(value, 'automationEvidenceEnvelope')) {
    context.addIssue({
      code: "custom",
      path: ['automationEvidenceEnvelope'],
      message: 'Only a Workflow claim can carry trigger evidence',
    });
  } else if ((value.recipeKind === 'action-v1' || value.recipeKind === 'composer-v1') && value.machineAdmission !== undefined) {
    context.addIssue({
      code: "custom",
      path: ['machineAdmission'],
      message: 'Only a Workflow or legacy claim can carry Workflow admission',
    });
  }
}

const AutomationV3WorkerClaimedAutomationRunSchema = lazyZodSchema(() => AutomationV3WorkerClaimedAutomationRunBaseSchema.check(z.superRefine(validateAutomationV3WorkerClaimedAutomationRun)));

const AutomationV3WorkerClaimedDirectWorkflowRunSchema = lazyZodSchema(() => z.strictObject({
  id: IDENTIFIER_SCHEMA,
  automationId: z.null(),
  /** Exact server-granted expiry, retained unchanged by claim receipt replay. */
  leaseExpiresAt: TIMESTAMP_SCHEMA,
  attempt: z.number().check(z.int(), z.positive(), z.int()),
  revision: z.number().check(z.int(), z.nonnegative(), z.int()),
  /** Boundary Resume request consumed by this claim; absent on unrelated claims. */
  workflowResumeRequestedRevision: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())),
  recipeKind: z.literal('workflow-v2'),
  origin: z.strictObject({
    kind: z.literal('direct'),
    originSessionId: z.optional(IDENTIFIER_SCHEMA),
  }),
  workflowAcceptedSnapshotEnvelope: WorkflowRunStoredEnvelopeStringSchema,
  machineAdmission: z.optional(WorkflowWorkerMachineAdmissionSchema),
  triggerId: z.null(),
  triggerRetired: z.literal(false),
}));

/**
 * Receipt-safe claim projection. Private Run envelopes remain null in the
 * receipt and are re-read from their transition-censused Run row on replay.
 */
export const AutomationV3WorkerClaimReceiptRunSchema = lazyZodSchema(() => z.union([
  // A receipt carries correspondence, not private workflow definition/evidence.
  // The claim owner reopens those bytes from the canonical Run on replay.
  z.extend(z.omit(AutomationV3WorkerClaimedAutomationRunBaseSchema, {
    workflowAcceptedSnapshotEnvelope: true,
    triggerDefinitionEnvelope: true,
  }), {
    lastSucceededRun: z.optional(z.strictObject({
      runId: IDENTIFIER_SCHEMA,
      checkpointEnvelope: z.null(),
    })),
  }).check(z.superRefine(addWorkerClaimCorrespondenceIssues)),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationV3WorkerClaimedDirectWorkflowRunSchema, {
    workflowAcceptedSnapshotEnvelope: z.nullable(WorkflowRunStoredEnvelopeStringSchema),
  })),
]));
export type AutomationV3WorkerClaimReceiptRun = z.infer<typeof AutomationV3WorkerClaimReceiptRunSchema>;

/** Private worker payload; public Run reads remain bounded separately. */
export const AutomationV3WorkerClaimedRunSchema = lazyZodSchema(() => z.union([
  AutomationV3WorkerClaimedAutomationRunSchema,
  AutomationV3WorkerClaimedDirectWorkflowRunSchema,
]));
export type AutomationV3WorkerClaimedRun = z.infer<typeof AutomationV3WorkerClaimedRunSchema>;

export const AutomationV3WorkerClaimedAutomationSchema = lazyZodSchema(() => z.strictObject({
  id: IDENTIFIER_SCHEMA,
  name: z.string(),
  enabled: z.boolean(),
  workflowDefinitionId: zMini.optional(zMini.nullable(AutomationDefinitionStoredBindingV1StringSchema)),
  scopeSessionId: z.optional(z.nullable(IDENTIFIER_SCHEMA)),
}));
export type AutomationV3WorkerClaimedAutomation = z.infer<
  typeof AutomationV3WorkerClaimedAutomationSchema
>;

/** Only clients that accept the additive claim projection send this header. */
export const AUTOMATION_V3_WORKFLOW_CLAIM_SNAPSHOT_HEADER = 'x-happier-workflow-claim-snapshot';
export const AUTOMATION_V3_CLAIM_SCHEDULE_ZONE_HEADER = 'x-happier-automation-claim-schedule-zone';
export const AUTOMATION_V3_CLAIM_EVENT_SUBJECT_HEADER = 'x-happier-automation-claim-event-subject';

const AutomationV3WorkerWorkflowSnapshotSchema = lazyZodSchema(() => z.strictObject({
  run: WorkflowRunSummaryV1Schema,
  keyCensus: WorkflowRunRecipientCensusResponseV1Schema,
  compareObservation: z.optional(z.literal(true)),
  checkpointEnvelope: z.null(),
  resultEnvelope: z.null(),
}));
export type AutomationV3WorkerWorkflowSnapshot = z.infer<typeof AutomationV3WorkerWorkflowSnapshotSchema>;

/** One due Run as the Home froze it, for the person's own computer that opens its sealed start. */
export const ArmedWorkflowRunFrozenInputsV1Schema = lazyZodSchema(() => z.strictObject({
  runId: IDENTIFIER_SCHEMA,
  automationRunId: IDENTIFIER_SCHEMA,
  definitionEnvelope: AutomationRunExecutionInputEnvelopeSchema,
  triggerEvidenceEnvelope: z.nullable(IDENTIFIER_SCHEMA),
  triggerDefinitionEnvelope: z.nullable(IDENTIFIER_SCHEMA),
  accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  triggerOccurrence: z.optional(AutomationTriggerInstallationOccurrenceV1Schema),
}));
export type ArmedWorkflowRunFrozenInputsV1 = z.infer<typeof ArmedWorkflowRunFrozenInputsV1Schema>;

export const AutomationKeptStartMaterialV1Schema = lazyZodSchema(() => z.discriminatedUnion('mode', [
  z.strictObject(keptStartEncryptedMaterialFields()),
  z.strictObject(keptStartPlainMaterialFields()),
]));
export type AutomationKeptStartMaterialV1 = z.infer<typeof AutomationKeptStartMaterialV1Schema>;

export const AUTOMATION_V3_KEPT_WORK_SETTINGS_HEADER = 'x-happier-kept-work-settings';

const AutomationKeptSharedDefaultsV1Schema = lazyZodSchema(() => z.pick(ManagedSessionDefaultsContextV1Schema, {
  readFailures: true, projectDefaults: true, teamDefaults: true, teamDefaultsStatus: true, groupIds: true, homeDefaults: true, teamName: true,
}));
export type AutomationKeptSharedDefaultsV1 = z.infer<typeof AutomationKeptSharedDefaultsV1Schema>;

const automationKeptStartClaimFields = () => ({
  sharedProjectId: z.optional(IDENTIFIER_SCHEMA),
  v: z.literal(1),
  runId: IDENTIFIER_SCHEMA,
  homeId: IDENTIFIER_SCHEMA,
  automationId: asProtocolZod(AutomationIdV1Schema),
  templateVersion: AutomationEventPositiveSafeIntegerV1Schema,
  armingGrantId: z.uuid(),
  ...z.pick(SocketRpcMachineAdmissionContextV1Schema, {
    actorAccountId: true, custodianAccountId: true, machineId: true, installationId: true, role: true, encryptionMode: true,
  }).shape,
  tokenEpoch: z.number().check(z.int(), z.nonnegative()),
  stepActionIds: z.array(ExternalActionActionIdV1Schema),
});

/** The admitted start and its authority are frozen on the first claim. */
export const AutomationKeptStartClaimV1Schema = lazyZodSchema(() => z.strictObject({
  ...automationKeptStartClaimFields(),
  sharedWorkSettings: z.optional(AutomationKeptSharedDefaultsV1Schema),
  keptMaterial: AutomationKeptStartMaterialV1Schema,
}).check(z.refine(claim => claim.encryptionMode === claim.keptMaterial.mode
  && (!claim.sharedProjectId || claim.keptMaterial.workSettings !== undefined)
  && (!claim.sharedWorkSettings || claim.keptMaterial.workSettings !== undefined)
  && (claim.keptMaterial.mode !== 'plain' || (
  claim.keptMaterial.workSettings?.sharedProjectId === claim.sharedProjectId
  && claim.keptMaterial.partA.scope.accountId === claim.actorAccountId && matchesKeptStartMaterialScope(claim.keptMaterial.partA.scope, claim)
)))));
export type AutomationKeptStartClaimV1 = z.infer<typeof AutomationKeptStartClaimV1Schema>;

/** The same claim record at rest, before opening Plain material for its assigned installation. */
export const AutomationKeptStartStoredClaimV1Schema = lazyZodSchema(() => z.strictObject({
  ...automationKeptStartClaimFields(),
  keptMaterial: AutomationKeptStartStoredMaterialV1Schema,
}).check(z.refine(claim => claim.encryptionMode === claim.keptMaterial.mode)));
export type AutomationKeptStartStoredClaimV1 = z.infer<typeof AutomationKeptStartStoredClaimV1Schema>;

export const AutomationV3WorkerClaimResponseSchema = lazyZodSchema(() => z.strictObject({
  run: z.nullable(AutomationV3WorkerClaimedRunSchema),
  automation: z.nullable(AutomationV3WorkerClaimedAutomationSchema),
  /** Negotiated zone for a schedule date or saved Workflow Run now. Null permits the Workflow fallback. */
  admittedScheduleTimezone: z.optional(z.nullable(IDENTIFIER_SCHEMA)),
  /** Negotiated structural subject of the admitted Event Workflow. */
  eventSubject: z.optional(WorkflowRunTriageSubjectIndexV1Schema),
  /** The exact fresh Workflow state at the returned claim revision, when requested and available. */
  workflowSnapshot: z.optional(AutomationV3WorkerWorkflowSnapshotSchema),
  /** Returned only to the installed Restricted guest for the exact admitted hosted Run. */
  restrictedRunGrant: z.optional(HostedRestrictedRunDeliveryV2Schema),
  pressedWorkflowStart: z.optional(ExternalActionExecutionAuthorizationV1Schema),
  keptStart: z.optional(AutomationKeptStartClaimV1Schema),
  workflowRunProviderSignIns: z.optional(WorkflowRunProviderSignInsV1Schema),
  /** The accounts that Run's signed start names for its steps, sealed to the same guest and never stored. */
  sealedRunSignIns: z.optional(IDENTIFIER_SCHEMA),
  /** Content identity observed under the claim fence; version is not revocation. */
  accountCurrentness: zMini.nullable(AutomationAccountCurrentnessWitnessV1Schema),
}).check(z.superRefine((value, context) => {
  const runNeedsAutomation = value.run?.automationId !== null;
  if ((value.run === null) !== (value.accountCurrentness === null)
    || (value.run !== null && runNeedsAutomation !== (value.automation !== null))
    || (value.run === null && value.automation !== null)) {
    context.addIssue({
      code: "custom",
      path: ['accountCurrentness'],
      message: 'A worker claim contains Account currentness with its Run and an Automation only for Automation origin',
    });
  }
  const run = value.run;
  const cause = run && run.automationId !== null ? run.cause : undefined;
  if (value.admittedScheduleTimezone !== undefined
      && (readAutomationCalendarInputTime(cause) === undefined || (cause?.kind === 'manual' && run?.recipeKind !== 'workflow-v2'))) {
    context.addIssue({ code: 'custom', path: ['admittedScheduleTimezone'], message: 'The admitted zone belongs to a schedule date or saved Workflow Run now' });
  }
  const snapshot = value.workflowSnapshot;
  const restricted = value.restrictedRunGrant;
  const pressed = value.pressedWorkflowStart;
  const kept = value.keptStart;
  const admission = value.run?.machineAdmission;
  if (kept && (restricted || pressed || value.run?.recipeKind !== 'workflow-v2'
    || value.run.id !== kept.runId || value.run.automationId !== kept.automationId || value.automation?.id !== kept.automationId
    || value.accountCurrentness?.mode !== kept.encryptionMode || !admission
    || admission.actorAccountId !== kept.actorAccountId || admission.custodianAccountId !== kept.custodianAccountId
    || admission.machineId !== kept.machineId || admission.installationId !== kept.installationId
    || admission.role !== kept.role || admission.encryptionMode !== kept.encryptionMode
    || (snapshot && snapshot.run.ownerAccountId !== kept.actorAccountId))) {
    context.addIssue({ code: 'custom', path: ['keptStart'], message: 'A kept start belongs to its admitted Workflow and installation' });
  }
  if (value.workflowRunProviderSignIns && pressed?.binding.accountEncryptionMode !== 'plain') {
    context.addIssue({ code: 'custom', path: ['workflowRunProviderSignIns'], message: 'Readable provider material belongs to the exact Plain Workflow claim' });
  }
  const pressedAutomation = value.run && value.run.automationId !== null && value.run.recipeKind === 'workflow-v2'
    && value.run.executionInputEnvelope === null && value.run.cause.kind === 'manual';
  if (pressedAutomation && !pressed) {
    context.addIssue({ code: 'custom', path: ['pressedWorkflowStart'], message: 'A manual Workflow claim without a frozen recipe requires its pressed start' });
  }
  if (pressed && (restricted || !value.run || (value.run.automationId !== null && !pressedAutomation)
    || !value.run.workflowAcceptedSnapshotEnvelope
    || !isRestrictedWorkflowStartBindingV1(pressed.binding) || pressed.binding.workflowRequesterConfirmation.runId !== value.run.id
    || value.run.machineAdmission?.encryptionMode !== pressed.binding.accountEncryptionMode
    || snapshot && pressed.binding.accountId !== snapshot.run.ownerAccountId
    || pressed.binding.accountEncryptionMode === 'e2ee' && pressed.requesterAccountContext === undefined)) {
    context.addIssue({ code: 'custom', path: ['pressedWorkflowStart'], message: 'A pressed Workflow claim carries the admitted start for this Run' });
  }
  if (restricted && (snapshot || !value.run
    || value.run.id !== restricted.runId || restricted.automationRunId !== restricted.runId
    || value.run.automationId !== restricted.automationId)) {
    context.addIssue({ code: 'custom', path: ['restrictedRunGrant'], message: 'Restricted delivery must match the admitted Run' });
  }
  if (value.sealedRunSignIns && !restricted) {
    context.addIssue({ code: 'custom', path: ['sealedRunSignIns'], message: 'Sign-ins belong to a Restricted delivery' });
  }
  if (snapshot && (!value.run?.workflowAcceptedSnapshotEnvelope
    || snapshot.run.id !== value.run.id || snapshot.run.revision !== value.run.revision
    || snapshot.run.state !== 'claimed' || snapshot.keyCensus.runId !== value.run.id
    || snapshot.keyCensus.ownerAccountId !== snapshot.run.ownerAccountId)) {
    context.addIssue({ code: 'custom', path: ['workflowSnapshot'], message: 'Workflow snapshot must match the admitted claim' });
  }
})));
export type AutomationV3WorkerClaimResponse = z.infer<typeof AutomationV3WorkerClaimResponseSchema>;

export const AutomationV3WorkerHeartbeatRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationV3WorkerMachineAttemptSchema, {
  leaseDurationMs: z.optional(AutomationV3WorkerLeaseDurationMsSchema),
})));
export type AutomationV3WorkerHeartbeatRequest = z.infer<typeof AutomationV3WorkerHeartbeatRequestSchema>;

export const AutomationV3WorkerHeartbeatResponseSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  leaseExpiresAt: z.nullable(TIMESTAMP_SCHEMA),
}));
export type AutomationV3WorkerHeartbeatResponse = z.infer<typeof AutomationV3WorkerHeartbeatResponseSchema>;

/** C must be echoed before a worker may transition a claimed Run to running. */
export const AutomationV3WorkerStartRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationV3WorkerMachineAttemptSchema, {
  accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
})));
export type AutomationV3WorkerStartRequest = z.infer<typeof AutomationV3WorkerStartRequestSchema>;

/** Current writers carry a result envelope; predecessor summary bytes stay V2-only. */
export const AutomationV3WorkerSucceedRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationV3WorkerMachineAttemptSchema, {
  /** S: the post-start Account witness, echoed unchanged from the successful start. */
  accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  producedSessionId: z.optional(z.nullable(IDENTIFIER_SCHEMA)),
  resultEnvelope: z.optional(z.nullable(z.string().check(z.minLength(1)))),
})));
export type AutomationV3WorkerSucceedRequest = z.infer<typeof AutomationV3WorkerSucceedRequestSchema>;

export const AutomationV3WorkerFailRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationV3WorkerMachineAttemptSchema, {
  /** S: the post-start Account witness, echoed unchanged from the successful start. */
  accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  /** A known canonical new-Session id survives input failure/cancellation settlement. */
  producedSessionId: z.optional(z.nullable(IDENTIFIER_SCHEMA)),
  errorCode: z.optional(z.nullable(z.string().check(z.minLength(1), z.maxLength(128)))),
  /** Claimed-only trigger admission refusal; ordinary failures remain failed. */
  terminalState: z.optional(z.literal('skipped')),
  /** Only the upcoming resume date travels with a spending-limit skip. */
  spendingLimitPausedUntil: z.optional(AutomationOnceScheduleSchema.shape.scheduledAt),
  /** Private Account-mode-correct detail; errorCode remains the structural outcome. */
  errorDetailEnvelope: z.optional(z.nullable(AutomationRunFailureDetailEnvelopeSchema)),
})).check(z.refine(body => body.errorCode === WORK_SPENDING_LIMIT_REACHED_V1
  ? body.spendingLimitPausedUntil !== undefined && body.terminalState === 'skipped'
    && body.errorDetailEnvelope == null && body.producedSessionId == null
  : body.spendingLimitPausedUntil === undefined)));
export type AutomationV3WorkerFailRequest = z.infer<typeof AutomationV3WorkerFailRequestSchema>;

export const AutomationV3WorkerExecutionDispatchOutcomeSchema: z.ZodMiniDiscriminatedUnion<[
    z.ZodMiniObject<{
        kind: z.ZodMiniLiteral<"noRunCreated">;
        errorCode: z.ZodMiniString<string>;
    }, z.core.$strict>,
    z.ZodMiniObject<{
        kind: z.ZodMiniLiteral<"outcomeUnknown">;
        errorCode: z.ZodMiniString<string>;
    }, z.core.$strict>,
    z.ZodMiniObject<{
        kind: z.ZodMiniLiteral<"started">;
        runId: typeof IDENTIFIER_SCHEMA;
        callId: typeof IDENTIFIER_SCHEMA;
        sidechainId: typeof IDENTIFIER_SCHEMA;
        wait: zMini.ZodMiniOptional<typeof ExecutionRunWaitResultSchema>;
    }, z.core.$strict>,
], "kind"> = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('noRunCreated'),
    errorCode: z.string().check(z.minLength(1), z.maxLength(128)),
  }),
  z.strictObject({
    kind: z.literal('outcomeUnknown'),
    errorCode: z.string().check(z.minLength(1), z.maxLength(128)),
  }),
  z.strictObject({
    kind: z.literal('started'),
    runId: IDENTIFIER_SCHEMA,
    callId: IDENTIFIER_SCHEMA,
    sidechainId: IDENTIFIER_SCHEMA,
    wait: zMini.optional(ExecutionRunWaitResultSchema),
  }),
]));
export type AutomationV3WorkerExecutionDispatchOutcome = z.infer<
  typeof AutomationV3WorkerExecutionDispatchOutcomeSchema
>;

export const AutomationV3WorkerExecutionDispatchSettlementRequestSchema: z.ZodMiniObject<(ReturnType<typeof z.extend<typeof AutomationV3WorkerMachineAttemptSchema, {
    accountCurrentness: typeof AutomationAccountCurrentnessWitnessV1Schema;
    outcome: typeof AutomationV3WorkerExecutionDispatchOutcomeSchema;
}>>)['shape'], z.core.$strict> =
  lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationV3WorkerMachineAttemptSchema, {
    accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
    outcome: AutomationV3WorkerExecutionDispatchOutcomeSchema,
  })));
export type AutomationV3WorkerExecutionDispatchSettlementRequest = z.infer<
  typeof AutomationV3WorkerExecutionDispatchSettlementRequestSchema
>;

export const AutomationExecutionDispatchStateV3Schema = lazyZodSchema(() => z.enum([
  'notStarted',
  'dispatchPermitted',
  'retryWaiting',
  'started',
  'settled',
  'outcomeUnknown',
]));
export type AutomationExecutionDispatchStateV3 = z.infer<
  typeof AutomationExecutionDispatchStateV3Schema
>;

export const AutomationReplyHandoffStateV3Schema = lazyZodSchema(() => AutomationReplyHandoffStateV1Schema);
export type AutomationReplyHandoffStateV3 = AutomationReplyHandoffStateV1;

/**
 * Bounded, non-secret Run list item. It intentionally omits equality tags,
 * error text, legacy summaries, request/result envelopes, reply context, and
 * receipt bytes.
 */
const AutomationV3RunListItemShape = lazyDefinition(() => ({
  id: IDENTIFIER_SCHEMA,
  automationId: IDENTIFIER_SCHEMA,
  /** Exact persisted Run revision used by user-authorized lifecycle mutations. */
  revision: z.number().check(z.int(), z.nonnegative(), z.int()),
  triggerId: zMini.nullable(AutomationTriggerIdSchema),
  triggerRetired: z.boolean(),
  state: AutomationRunStateV3Schema,
  /** Canonical Workflow lifecycle when this retained row belongs to a Workflow Run. */
  workflowRunState: z.optional(WorkflowRunStateV1Schema),
  cause: exactAnswerPart(AutomationRunCauseSchema),
  dueAt: TIMESTAMP_SCHEMA,
  claimedAt: z.nullable(TIMESTAMP_SCHEMA),
  startedAt: z.nullable(TIMESTAMP_SCHEMA),
  finishedAt: z.nullable(TIMESTAMP_SCHEMA),
  claimedByMachineId: z.nullable(IDENTIFIER_SCHEMA),
  leaseExpiresAt: z.nullable(TIMESTAMP_SCHEMA),
  attempt: z.number().check(z.int(), z.nonnegative(), z.int()),
  errorCode: z.nullable(z.string()),
  producedSessionId: z.nullable(IDENTIFIER_SCHEMA),
  executionDispatchState: z.nullable(AutomationExecutionDispatchStateV3Schema),
  executionAttempt: z.number().check(z.int(), z.nonnegative(), z.int()),
  replyHandoffState: AutomationReplyHandoffStateV3Schema,
  replyHandoffAttempt: z.number().check(z.int(), z.nonnegative(), z.int()),
  replyHandoffDueAt: z.nullable(TIMESTAMP_SCHEMA),
  createdAt: TIMESTAMP_SCHEMA,
  updatedAt: TIMESTAMP_SCHEMA,
} as const));
export const AutomationV3RunListItemSchema = lazyZodSchema(() => z.strictObject(AutomationV3RunListItemShape).check(z.superRefine(addRunTriggerCauseCorrespondenceIssue)));
export type AutomationV3RunListItem = z.infer<typeof AutomationV3RunListItemSchema>;

/** S: returned atomically with a successful start and required for settlement. */
export const AutomationV3WorkerStartResponseSchema = lazyZodSchema(() => z.strictObject({
  run: AutomationV3RunListItemSchema,
  accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
}));
export type AutomationV3WorkerStartResponse = z.infer<typeof AutomationV3WorkerStartResponseSchema>;

/**
 * One committed Run lifecycle transition, as the user can read it. Every field
 * is a server-authored, bounded, non-secret fact: no envelope bytes, prompt
 * text, provider payload, or free-form message ever reaches this projection.
 */
export const AutomationV3RunEventSchema = lazyZodSchema(() => z.strictObject({
  at: TIMESTAMP_SCHEMA,
  /** Server-authored transition name, e.g. `run_started`, `run_outcome_uncertain`. */
  type: z.string().check(z.minLength(1), z.maxLength(64)),
  machineId: z.nullable(IDENTIFIER_SCHEMA),
  /** Bounded rejection/outcome code exactly as the Run recorded it. */
  errorCode: z.nullable(z.string().check(z.minLength(1), z.maxLength(128))),
  /** Dispatch attempt this transition belongs to; the Run's own claim attempt stays on the Run. */
  executionAttempt: z.nullable(z.number().check(z.int(), z.nonnegative(), z.int())),
  /** Which dispatch result the settlement owner committed. */
  outcome: z.nullable(z.string().check(z.minLength(1), z.maxLength(64))),
  /** Why a lifecycle owner other than the worker terminalized the Run. */
  reason: z.nullable(z.string().check(z.minLength(1), z.maxLength(128))),
}));
export type AutomationV3RunEvent = z.infer<typeof AutomationV3RunEventSchema>;

/**
 * How much ordered transition history one Run detail carries. Claim attempts
 * are not themselves bounded — lease recovery may requeue a Run indefinitely —
 * so the detail keeps the most recent transitions rather than an unbounded
 * history, which holds this array under ~20 KB at the ~200-byte ceiling each
 * projected event above can reach.
 */
export const AUTOMATION_V3_RUN_DETAIL_MAX_EVENTS = 100;

/**
 * Exact Run detail deliberately permits only direct user request/result and
 * private failure-detail envelopes. Opaque reply routing/receipt content
 * remains Channels-owned.
 */
const AutomationWorkflowRunCorrespondenceSchema = lazyZodSchema(() => z.strictObject({
  recipeKind: z.literal('workflow-v2'),
  workflowRunId: IDENTIFIER_SCHEMA,
}));

function addWorkflowRunCorrespondenceIssue(value: Readonly<{ id: string; workflowRun?: Readonly<{ workflowRunId: string }> }>, context: z.core.$RefinementCtx): void {
  if (value.workflowRun && value.workflowRun.workflowRunId !== value.id) {
    context.addIssue({ code: "custom", path: ['workflowRun', 'workflowRunId'],
      message: 'Workflow correspondence must identify the same Run' });
  }
}

/** Opt-in before sending the rental variant to clients with a closed hold union. */
export const AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY = 'includeManagedRentalWakeHold';

/** Presentation-only hold produced by Home for an admitted, queued Run. */
export const AutomationRunReadinessHoldV1Schema = lazyZodSchema(() => z.discriminatedUnion('reason', [
  z.strictObject({ reason: z.literal('recipient_unavailable'), recipientReason: AccountRecipientEnvelopeUnavailableReasonSchema }),
  z.strictObject({ reason: z.literal('machine_delivery_pending'), machineId: IDENTIFIER_SCHEMA }),
  z.strictObject({ reason: z.literal(MANAGED_RENTAL_OWNER_WAKE_REQUIRED), machineId: IDENTIFIER_SCHEMA, ownerAccountId: IDENTIFIER_SCHEMA }),
]));
export type AutomationRunReadinessHoldV1 = z.infer<typeof AutomationRunReadinessHoldV1Schema>;

export const AutomationV3RunDetailSchema = lazyZodSchema(() => z.strictObject({
  ...AutomationV3RunListItemShape,
  /** The route exposes this only for Runs admitted with a hosted Data View. */
  hostedDataViewRun: z.optional(z.literal(true)),
  /** Cutoff confirmed by the Broker for this Run’s scheduled rental. */
  brokerRentalEndsAt: z.optional(TIMESTAMP_SCHEMA),
  /** Saved View behind the Run's exact Account-owned hosted publication. */
  hostedDataViewArtifactId: z.optional(IDENTIFIER_SCHEMA),
  triggerEvidenceEnvelope: z.nullable(z.string().check(z.minLength(1))),
  executionInputEnvelope: z.nullable(z.string().check(z.minLength(1))),
  resultEnvelope: z.nullable(z.string().check(z.minLength(1))),
  /** Full accepted snapshot/progress belongs to the canonical Workflow Run reader. */
  workflowRun: z.optional(AutomationWorkflowRunCorrespondenceSchema),
  legacySummaryCiphertext: z.nullable(z.string().check(z.minLength(1))),
  /**
   * The native execution this Run started. It is the only pointer back to work
   * that may still be running when the Run itself is uncertain, so the detail
   * shows it instead of leaving the user with an unexplained outcome.
   */
  executionNativeRunId: z.nullable(IDENTIFIER_SCHEMA),
  executionNativeCallId: z.nullable(IDENTIFIER_SCHEMA),
  executionNativeSidechainId: z.nullable(IDENTIFIER_SCHEMA),
  /**
   * Whether a present user can still act on a `blocked` Conversation reply
   * handoff. `false` means the handoff facts frozen at admission are themselves
   * invalid, so no retry, machine change, or plugin update can ever dispatch
   * it and the product must not offer one. `null` on every non-blocked state,
   * and absent from a supported older server that does not classify it — a
   * client must then keep its previous behaviour rather than assume either
   * answer.
   */
  replyHandoffRecoverable: z.optional(z.nullable(z.boolean())),
  /** Committed lifecycle transitions in ascending time order. */
  events: z.array(AutomationV3RunEventSchema).check(z.maxLength(AUTOMATION_V3_RUN_DETAIL_MAX_EVENTS)),
  retainedReadinessHold: z.optional(AutomationRunReadinessHoldV1Schema),
  /** Exact private Run failure detail; never emitted by list or mutation projections. */
  errorDetailEnvelope: z.optional(z.nullable(AutomationRunFailureDetailEnvelopeSchema)),
}).check(z.superRefine((value, context) => {
  addRunTriggerCauseCorrespondenceIssue(value, context);
  addWorkflowRunCorrespondenceIssue(value, context);
  if (value.resultEnvelope !== null && value.legacySummaryCiphertext !== null) {
    context.addIssue({
      code: "custom",
      path: ['resultEnvelope'],
      message: 'A Run detail has either a current result envelope or a predecessor summary, not both',
    });
  }
})));
export const AutomationV3RunDetailAnswerSchema: typeof AutomationV3RunDetailSchema =
  createAnswerReadSchema(AutomationV3RunDetailSchema);
export type AutomationV3RunDetail = z.infer<typeof AutomationV3RunDetailSchema>;

/** Canonical public Run-list/API page bound. */
export const AUTOMATION_V3_RUN_LIST_MAX_ITEMS = 100;

export const AutomationV3RunListResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  runs: z.array(AutomationV3RunListItemSchema).check(z.maxLength(AUTOMATION_V3_RUN_LIST_MAX_ITEMS)),
  nextCursor: z.nullable(z.string()),
  dispositions: z.optional(z.array(AutomationTriggerDispositionEntryV1Schema)),
})));
export type AutomationV3RunListResponse = z.infer<typeof AutomationV3RunListResponseSchema>;

export const AUTOMATION_V3_SCHEDULE_SPENDING_USAGE_PATH = '/v3/automations/:id/triggers/:triggerId/spending-usage';
export const AutomationV3ScheduleSpendingUsageParamsSchema = lazyZodSchema(() => z.strictObject({
  id: asProtocolZod(AutomationIdV1Schema),
  triggerId: AutomationTriggerIdSchema,
}));
export const AutomationV3ScheduleSpendingUsageQuerySchema = lazyZodSchema(() => z.strictObject({
  basis: WorkSpendingLimitBasisV1Schema,
  timeZoneOffsetMinutes: z.pipe(z.coerce.number(), WorkSpendingLimitMonthV1Schema.shape.timeZoneOffsetMinutes),
}));
export const AutomationV3ScheduleSpendingUsageNotFoundSchema = lazyZodSchema(() => z.strictObject({
  error: z.literal('automation_schedule_not_found'),
}));

export const AUTOMATION_V3_MISSED_ISSUE_EVIDENCE_PATH = '/v3/automations/:id/trigger-dispositions/:dispositionId/issue-evidence';

export function bindAutomationV3MissedIssueEvidencePath(automationId: string, dispositionId: string): string {
  return AUTOMATION_V3_MISSED_ISSUE_EVIDENCE_PATH
    .replace(':id', () => encodeURIComponent(automationId))
    .replace(':dispositionId', () => encodeURIComponent(dispositionId));
}

export const AutomationV3MissedIssueEvidenceResponseSchema = lazyZodSchema(() => z.strictObject({
  envelope: z.nullable(AutomationStoredContentEnvelopeV1Schema),
}));
export const AutomationV3MissedIssueEvidenceResponseAnswerSchema: typeof AutomationV3MissedIssueEvidenceResponseSchema =
  createAnswerReadSchema(AutomationV3MissedIssueEvidenceResponseSchema);

/** Result of removing eligible terminal history for one Automation. */
export const AutomationV3ClearRunHistoryResponseSchema = lazyZodSchema(() => z.strictObject({
  clearedRuns: z.number().check(z.int(), z.nonnegative(), z.int()),
}));
export type AutomationV3ClearRunHistoryResponse = z.infer<
  typeof AutomationV3ClearRunHistoryResponseSchema
>;

/**
 * A present user's conscious authorization to deliver an accepted Conversation
 * result again after its external outcome stayed ambiguous. The exact Run
 * revision the user acted on is required: it is what makes a replayed
 * authorization lose its compare-and-swap instead of creating a second
 * delivery, so it is part of the request rather than a server-side guess.
 */
export const AutomationV3RunReplyHandoffRedeliverRequestSchema = lazyZodSchema(() => z.strictObject({
  expectedRevision: z.number().check(z.int(), z.nonnegative(), z.int()),
}));
export type AutomationV3RunReplyHandoffRedeliverRequest = z.infer<
  typeof AutomationV3RunReplyHandoffRedeliverRequestSchema
>;

export function createAutomationV3RunMoveRequestSchema<const Shape extends z.core.$ZodShape>(fields: Shape) {
  const shape = { ...fields, expectedRevision: AutomationV3RunReplyHandoffRedeliverRequestSchema.shape.expectedRevision };
  return z.union([
    z.strictObject({ ...shape, machineId: z.string().check(z.trim(), z.minLength(1)) }),
    z.strictObject({ ...shape, presetTarget: z.strictObject({
      homeId: z.string().check(z.trim(), z.minLength(1)),
      presetId: z.string().check(z.trim(), z.minLength(1)),
    }) }),
  ]);
}
export const AutomationV3RunMoveRequestSchema = lazyZodSchema(() => createAutomationV3RunMoveRequestSchema({}));
export type AutomationV3RunMoveRequest = z.infer<typeof AutomationV3RunMoveRequestSchema>;

export const AutomationV3RunUndoSkipRequestSchema = lazyZodSchema(() => z.strictObject({
  expectedRevision: AutomationV3RunReplyHandoffRedeliverRequestSchema.shape.expectedRevision,
}));

export const AutomationV3RunMutationResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  run: AutomationV3RunListItemSchema,
  workflowRun: z.optional(exactAnswerPart(AutomationWorkflowRunCorrespondenceSchema)),
}).check(z.superRefine((value, context) => {
  addWorkflowRunCorrespondenceIssue({ id: value.run.id, workflowRun: value.workflowRun }, context);
}))));
export type AutomationV3RunMutationResponse = z.infer<typeof AutomationV3RunMutationResponseSchema>;

export const AutomationDeleteResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  /** The live templateVersion removed by deletion; older servers omit this evidence. */
  managedGithubRepositoryHookRemovalError: z.optional(z.string()),
  removedRevision: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())),
})));
export type AutomationDeleteResponse = z.infer<typeof AutomationDeleteResponseSchema>;

/** The Home's own trigger for a check, with what its worker keeps about it. */
export const HomeMonitorStoredAutomationDefinitionV1Schema = lazyZodSchema(() => z.extend(HomeMonitorStoredDefinitionV1Schema, {
  /** The last settled result of the Home's own look; absent before the first one. */
  previousStatus: z.optional(HealthCheckStatusV1Schema),
  /** Why it fails; absent while it doesn't. */
  cause: z.optional(HealthCheckCauseV1Schema),
  /** A failure whose Run the Home could not start yet, and why. It tries again while the check still fails. */
  pending: z.optional(z.object({
    dueMs: z.int().check(z.nonnegative()),
    status: HealthCheckStatusV1Schema,
    reason: z.optional(z.string()),
  })),
}));

export function readHomeMonitorStoredAutomationDefinitionV1(envelope: string) {
  try {
    const parsed = HomeMonitorStoredAutomationDefinitionV1Schema.safeParse(JSON.parse(envelope));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** What the Home's last look said; absent before the first one. The Home saves the check each time it looks. */
export function readHomeMonitorResultV1(
  { previousStatus, pending, cause }: z.infer<typeof HomeMonitorStoredAutomationDefinitionV1Schema>, trigger: Readonly<{ updatedAt: number }>,
) {
  const status = pending?.status ?? previousStatus;
  return status && { status, observedAt: trigger.updatedAt, ...(cause && { cause }) };
}

export const HomeMonitorPlacementSetInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('placement', [
  z.strictObject({
    placement: z.literal('server'), automationId: DeploymentIdentifierV1Schema, triggerId: AutomationTriggerIdSchema,
    expectedRevision: z.nullable(z.int().check(z.nonnegative())), definition: HomeMonitorPlacementDefinitionV1Schema,
    /** A definition edit preserves the current enabled state. */
    preserveEnabled: z.optional(z.literal(true)),
    /** A new check that takes over from a Machine source holding nothing else: they share its selector, and the source is switched off. */
    sourceSelectorId: z.optional(AutomationSourceSelectorIdV1Schema),
    movedFrom: z.optional(HomeMonitorMachineOriginV1Schema),
    /** A new check whose Machine already treated the current failure as one: it starts nothing a second time. */
    previousStatus: z.optional(z.enum(['down', 'degraded'])),
    /** A new check with no Workflow: the Home saves it under `automationId`, and a failure only tells the person. */
    startsNothing: z.optional(z.literal(true)),
    /** The Environment or Machine service a new check is about. An edit keeps that subject. */
    subject: z.optional(HealthCheckSubjectV1Schema),
  }),
  z.strictObject({
    placement: z.literal('disabled'), automationId: DeploymentIdentifierV1Schema, triggerId: AutomationTriggerIdSchema,
    expectedRevision: z.int().check(z.nonnegative()),
  }),
]));
export type HomeMonitorPlacementSetInputV1 = z.infer<typeof HomeMonitorPlacementSetInputV1Schema>;
export type HomeCheckPlacementInputV1 = Extract<HomeMonitorPlacementSetInputV1, { placement: 'server' }>;
/** `expectedRevision: null`: a check the Home does not run yet. */
export type HealthCheckMonitorPlacementInputV1 = Readonly<Pick<HomeCheckPlacementInputV1, 'sourceSelectorId' | 'previousStatus' | 'startsNothing' | 'subject' | 'expectedRevision' | 'preserveEnabled' | 'movedFrom'> & {
  automationId: string;
  triggerId: string;
  check: HealthCheckDefinitionV1;
  timeoutMs?: number;
}>;

/** Builds the placement Action input that puts one check on the Home. Checks the Home cannot represent return null. */
export function buildHealthCheckMonitorPlacementInputV1(
  input: HealthCheckMonitorPlacementInputV1,
): HomeCheckPlacementInputV1 | null {
  const { check, timeoutMs, ...target } = input;
  if (check.binding.kind !== 'healthCheck' || check.kind.pluginId !== HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1
      || !HEALTH_CHECK_KINDS_V1.some(kind => kind === check.kind.localId)) return null;
  const result = HomeMonitorPlacementSetInputV1Schema.safeParse({
    ...target,
    placement: 'server',
    definition: {
      ...(check.name !== undefined && { name: check.name }),
      kind: check.kind.localId,
      target: check.config,
      intervalSeconds: check.periodMs / 1_000,
      timeoutMs: timeoutMs ?? Math.min(MAX_HOME_MONITOR_PROBE_TIMEOUT_MS, check.periodMs),
      consecutiveFailuresBeforeAlerting: check.consecutiveFailuresBeforeAlerting,
    },
  });
  return result.success && result.data.placement === 'server' ? result.data : null;
}

/** The check a Home definition describes: what the builder above put there, as a Machine source saves it. */
export function readHomeMonitorHealthCheckV1(definition: HomeMonitorDefinitionV1, checkId: string): HealthCheckDefinitionV1 {
  return {
    checkId, ...(definition.name !== undefined && { name: definition.name }),
    kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: definition.kind }, binding: { kind: 'healthCheck' },
    config: definition.target, periodMs: definition.intervalSeconds * 1_000,
    consecutiveFailuresBeforeAlerting: definition.consecutiveFailuresBeforeAlerting,
  };
}

export const HomeMonitorPlacementSetResultV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true), placement: z.enum(['server', 'disabled']), revision: z.int().check(z.nonnegative()),
}));
export const HomeMonitorPlacementSetFailureV1Schema = lazyZodSchema(() => z.union([
  AlwaysOnLimitFailureV1Schema,
  z.strictObject({ ok: z.literal(false), error: z.enum(['not_found', 'revision_conflict', 'plan_config_unavailable',
    'monitor_interval_too_short', 'monitor_address_not_public', 'heartbeat_endpoint_unavailable', 'environment_unavailable',
    'machine_monitor_unavailable', PLUGIN_WEBHOOK_HEARTBEAT_DISABLED_V1.error]) }),
]));
