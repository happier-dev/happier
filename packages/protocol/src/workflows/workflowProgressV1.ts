import { POOL_WITHOUT_ACCOUNT } from '../connect/connectedServiceAuthGroupMemberRuntimeStatePolicy.js';
import { QualifiedConnectedAccountGroupRefSchema } from '../connect/qualifiedConnectedAccountProjectionsV4.js';
import { BrowserPreparedAnswerV1Schema } from '../browser/requestRules/v1.js';
import { isVersionedArtifact, WorkerDeliverablesV1Schema } from '../sessions/relations/workerUpdateV1.js';
import { GITLAB_WEBHOOK_SIGNING_UNAVAILABLE } from '../plugins/contributions/webhooks.js';
import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { projectSharedActionFailureCauseV1 } from '../actions/actionFailureCauseV1.js';
import { WorkStartPreferencesV1Schema } from '../sessions/workStartPreferencesV1.js';
import { AutomaticCheckStartRefusalV1Schema } from '../actions/actionFailurePresentation.js';
import { MachinePoolCapacityWaitV1Schema } from '../machines/pools/capacityWaitV1.js';
import { AccountNoticeListItemsV1Schema } from '../activity/usageNoticeArtifactV1.js';
import { WorkflowTurnPurposeV1Schema } from './workflowTurnPurposeV1.js';
import { BrowserRecordingOutcomeReasonV1Schema, BrowserWorkflowFilmActionChapterV1Schema } from '../browser/recording/v1.js';
import { InternalTaskStartAdmissionV1Schema } from '../todos/todoStartV1.js';
import { BinaryBlobReferenceV1Schema } from '../storage/binaryBlobV1.js';
import { WorkflowStarterOriginV1Schema } from './workflowStarterOriginV1.js';
import { WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1, WORKFLOW_REPOSITORY_SCHEDULE_REQUIRED_V1, WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1 } from './workflowDefinitionRefV1.js';
import { INSTALLATION_KEY_REFUSAL_CODES_V1 } from '../sessions/creation/sessionMachineEncryptionAdmission.js';
import { DiscussionWorkflowProducerV1Schema } from '../discussions/content.js';
import { FILESYSTEM_WRITE_GUARD_ERROR_CODES, FilesystemEffectFailureDetailsV1Schema } from '../machines/filesystemFailure.js';
import { WorkflowListedRepositorySourceV1Schema, WorkflowRepositoryDigestV1Schema, WorkflowRepositoryPathV1Schema, WorkflowRepositoryRefV1Schema } from './workflowDefinitionRefV1.js';
import { AccountRecipientEnvelopeUnavailableReasonSchema } from '../account/encryptionMode.js';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED } from '../connect/pluginConnectedAccountAuthenticationV2.js';
import { ConnectedAccountServiceIdentityV1Schema } from '../connect/qualifiedConnectedAccountPersistence.js';
import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { answerReader } from '../json/storedReadSchema.js';
import { BrowserHttpOriginV1Schema } from '../browser/url.js';
import { NotificationsDataViewOpenV1Schema } from '../account/notifications/notifyMeV1.js';
import { WorkflowMetricPeriodV1Schema } from './workflowMetricSeriesV1.js';
import { WorkflowMetricNoticeCopyV1Schema, WorkflowMetricNoticeCurveV1Schema } from './workflowMetricAnomalyV1.js';
import { WorkflowAddressedListReadingV1Schema, WorkflowAddressedReadingV1Schema, WorkflowCheckReadingV1Schema } from './workflowReadingV1.js';
import { WorkflowTargetUnavailableReasonV1Schema } from './workflowTargetUnavailableReasonV1.js';
import { WorkflowPaidWorkObservationV1Schema, WorkflowRunReportOutcomeV1Schema, WorkflowRunRevisionOperandV1Schema } from './workflowRunStorageV1.js';
import { WorkflowDocumentParseFailureV1Schema } from './workflowDocumentSchemasV1.js';
import { settlePublishedWorkflowStepImageReceipt } from './workflowResultFieldsV1.js';
import { WorkflowSkippedReasonV1Schema } from './workflowSkippedReasonV1.js';
import { PendingActivationFailureDetailsV1Schema, type PendingActivationFailureDetailsV1 } from '../sessions/pending/pendingActivationAuthorizationV1.js';
import { HealthCheckAlertChannelV1Schema } from '../deployments/healthCheckSourceV1.js';
export { WORKFLOW_SKIPPED_REASONS_V1, WorkflowSkippedReasonV1Schema, type WorkflowSkippedReasonV1 } from './workflowSkippedReasonV1.js';
export { WorkflowTargetUnavailableReasonV1Schema, type WorkflowTargetUnavailableReasonV1,
  WorkflowTargetUnavailableDiagnosticV1Schema, type WorkflowTargetUnavailableDiagnosticV1 } from './workflowTargetUnavailableReasonV1.js';
import { WorkflowDiscussionOriginV1Schema } from './workflowDestinationsV1.js';
import { SessionMessageReplyOutcomeV1Schema } from '../sessions/messages/sessionMessageReplyV1.js';
import { z } from '../zodRuntimePolicy.js';
import { LeveledSettingDecisionSourceV1Schema } from '../teams/leveledSettingChoicesV1.js';
import { ActionCompletionStateV1Schema, readActionCompletionPendingObservationCodeV1 } from '../actions/actionCompletion.js';
import { StartAgentUnavailableFailureFieldsV1Schema, StartAgentUnavailableReasonV1Schema } from '../sessions/creation/restrictedStartAgentV1.js';
import { ActionApprovalRequestCreatedResultSchema, ActionCurrentSessionScopeFailureDetailsV1Schema, ActionExecuteFailureSchema, ActionFailureCauseV1Schema, RequesterAccountMaterialUnavailableDetailsV1Schema, SAVED_CONTENT_AUTHORSHIP_REQUIRED, SavedContentAuthorshipDetailsV1Schema } from '../actions/actionExecutionResult.js';
import { ReviewHumanErrorV1Schema } from '../reviews/reviewHumanV1.js';
import { ActionOperationSnapshotV1Schema, type ActionOperationSnapshotV1 } from '../actions/operations/v1.js';
import { ACTION_INVOKE_ACTION_ID_V1, ActionIdSchema, isReviewRecordStepActionIdV1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actions/actionIds.js';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { readRecord } from '../inputs/inputRecords.js';
import { MissingPresetSecretV1Schema } from '../providers/errors.js';
import { AgentStartRefusalV1Schema } from '../account/settings/admitAgentStartV1.js';
import { PQ_ACCOUNT_FOREIGN_MACHINE } from '../sessions/creation/sessionMachineEncryptionAdmission.js';
import { AGENT_START_REFUSAL_CODES_V1 } from '../account/settings/agentStartRefusalCodesV1.js';
import { WorkflowInvocationPathV1Schema } from './workflowInvocationPathV1.js';
export { resolveWorkflowInvocationSourceV1, WorkflowInvocationPathV1Schema, type WorkflowInvocationPathV1 } from './workflowInvocationPathV1.js';
import { WorkflowDecimalV1Schema, type WorkflowDecimalV1 } from './workflowDecimalV1.js';
import { WORKFLOW_WORK_CAPACITY_RAISE_REFUSED_V1 } from '../sessions/work/workCapacityV1.js';
import type { FeatureDecision } from '../features/decision.js';
import { isWorkflowNotSetUpCodeV1, WORKFLOW_PR_HEAD_UNAVAILABLE_V1, WORKFLOW_OPERATION_ERROR_CODES_WITHOUT_DETAILS_V1, WORKFLOW_TESTS_FAILED, WorkflowOperationErrorCodeV1Schema, type WorkflowOperationErrorCodeV1 } from './workflowOperationErrorCodeV1.js';
import { LegacyAutomationWorkflowConversionReasonV1Schema } from '../automations/automationLegacyWorkflowConversionReasonV1.js';

import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { projectConnectedServiceBindingsForChild } from '../connect/connectedServiceBindings.js';
import { backendTargetKeysMatch } from '../backends/targets/backendTargetRefV2.js';
import { projectSessionModelRefToExecutionModelSelection } from '../providers/selection/v2.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { WorkflowRunStartedByV1Schema, WorkflowRunStateV1Schema, type WorkflowRunStateV1 } from './workflowRunStateV1.js';
export { WORKFLOW_RUN_STATES_V1, WorkflowRunStateV1Schema, type WorkflowRunStateV1 } from './workflowRunStateV1.js';
import { AutomationRunCauseSchema } from '../automations/automationRunCause.js';
import { AutomationIdV1Schema } from '../automations/automationIdV1.js';
import { ActionSessionAddressV1Schema } from '../actions/sessionAddressV1.js';
import { TriageEntryRefV1Schema } from '../tasks/entryRefV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { AutomationEventSourceDisplayLabelV1Schema, MAX_AUTOMATION_SOURCE_DISPLAY_LABEL_CODE_POINTS } from '../automations/automationEventJsonBoundsV1.js';
import { ExecutionRunResumeHandleProviderSessionV1Schema } from '../execution/runs/startRequest.js';
import { ExecutionRunUsageV1Schema } from '../execution/runs/runPrimitives.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import { normalizeAuthoredExecutableParticipantSelectionV1 } from '../discussions/executableParticipants.js';
import {
  WorkflowAcceptedInvocationAddressV1Schema,
  WorkflowArtifactRevisionV1Schema,
  WorkflowDefinitionIdV1Schema,
  WorkflowInvocationRecordIdSchema,
  WorkflowMachineIdV1Schema,
  WorkflowRunIdV1Schema,
} from './workflowIdsV1.js';
import {
  WorkflowArtifactImageInputV1Schema,
  WorkflowAuthoredResultReferenceSchema,
  WorkflowBlockIdSchema,
  WorkflowInputNameSchema,
  WorkflowInputReferenceV1Schema,
  WorkflowResolvedInputsV1Schema,
  WorkflowResultPathSchema,
} from './workflowReferenceV1.js';
import { WorkflowStepComposerDocumentSchema } from './workflowComposerDocumentV1.js';
import {
  WorkflowSessionAuthoringSelectionSchema,
  WorkflowAcceptedStepExecutionSelectionV1Schema,
  WORKFLOW_DETACHED_RUN_UNSUPPORTED_SELECTION_FIELD_IDS,
  WorkflowValidationIssueV1Schema,
  WorkflowWaitMetadataV1Schema,
  type WorkflowAcceptedStepExecutionSelectionV1,
} from './workflowV1.js';
import {
  readWorkflowReturnedResultTextV1,
  WorkflowProjectTargetV1Schema,
  WorkflowWorkspaceProgressV1Schema,
  type WorkflowWorkspaceDescriptorV1,
} from './workflowWorkspaceV1.js';
import { ResolvedSessionProjectFilesV1Schema } from '../machines/machineIsolationV1.js';
import { WorkflowDefinitionContentUnavailableReasonV1Schema } from './workflowDefinitionRefV1.js';
import { ArtifactSavedByV1Schema } from '../artifacts/artifactBinaryV1.js';
import { WorkflowDestinationsV1Schema } from './workflowDestinationsV1.js';
import { SessionRuntimeIssueV1Schema } from '../sessions/control/runtimeIssueV1.js';
import { StoredPluginJsonSchemaValueIssueSchema } from '../plugins/actions/jsonSchemaValidationIssue.js';

export {
  WorkflowAcceptedInvocationAddressV1Schema,
  WorkflowDefinitionIdV1Schema,
  WorkflowInvocationRecordIdSchema,
  WorkflowMachineIdV1Schema,
  WorkflowRunIdV1Schema,
} from './workflowIdsV1.js';
export { WorkflowDecimalV1Schema, type WorkflowDecimalV1 } from './workflowDecimalV1.js';

export const WorkflowCanvasDiscussionSourceV1Schema = z.strictObject({
  result: WorkflowAcceptedInvocationAddressV1Schema,
  ordinal: z.array(z.number().check(z.int(), z.nonnegative())).check(z.minLength(1)),
});
export type WorkflowCanvasDiscussionSourceV1 = z.infer<typeof WorkflowCanvasDiscussionSourceV1Schema>;

/** The sealed Action correspondence retains the admitted result for later consent. */
export const WorkflowCanvasDiscussionCreationV1Schema = lazyZodSchema(() => z.strictObject({
  source: WorkflowCanvasDiscussionSourceV1Schema,
  producer: DiscussionWorkflowProducerV1Schema,
}));
export type WorkflowCanvasDiscussionCreationV1 = z.infer<typeof WorkflowCanvasDiscussionCreationV1Schema>;

export function projectWorkflowBigIntV1(value: bigint): WorkflowDecimalV1 {
  if (value < 0n) throw new TypeError('Workflow counters must be nonnegative');
  return WorkflowDecimalV1Schema.parse(value.toString(10));
}

export const WORKFLOW_INVOCATION_LIFECYCLES_V1 = [
  'pending', 'waiting_for_capacity', 'admitting', 'running', 'waiting_for_approval',
  'needs_attention', 'waiting_for_review', 'completed', 'failed', 'skipped', 'cancel_requested',
  'cancelled', 'outcome_uncertain', 'superseded',
] as const;
export const WorkflowInvocationLifecycleV1Schema = lazyZodSchema(() => z.enum(WORKFLOW_INVOCATION_LIFECYCLES_V1));
export type WorkflowInvocationLifecycleV1 = z.infer<typeof WorkflowInvocationLifecycleV1Schema>;

/**
 * Final execution outcomes for ordinary fact publication. An uncertain outcome
 * may still retain custody until an authorized observation resolves it.
 */
const terminalInvocationLifecycles: ReadonlySet<string> = new Set([
  'completed', 'failed', 'skipped', 'cancelled', 'outcome_uncertain', 'superseded',
] as const satisfies readonly WorkflowInvocationLifecycleV1[]);

export function isTerminalWorkflowInvocationLifecycleV1(lifecycle: string): boolean {
  return terminalInvocationLifecycles.has(lifecycle);
}

/** Active indexed steps may admit a Session start, including when a wait is resumed. */
export function isActiveWorkflowSessionStartLifecycleV1(lifecycle: string): boolean {
  return lifecycle !== 'cancel_requested' && !isTerminalWorkflowInvocationLifecycleV1(lifecycle);
}

/** Indexed custody that must resolve before a terminal Run may settle. */
export const WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1 = [
  'pending', 'waiting_for_capacity', 'admitting', 'running', 'waiting_for_approval',
  'needs_attention', 'cancel_requested', 'outcome_uncertain', 'waiting_for_review',
] as const satisfies readonly WorkflowInvocationLifecycleV1[];
export const WorkflowInvocationBlockKindV1Schema = lazyZodSchema(() => z.enum(['root', 'step', 'action', 'wait', 'workflow', 'finish', 'code', 'parallel', 'loop', 'if', 'group']));

/** Lifecycle eligibility only; the authorized host validates exact initial-input and frozen leaf evidence. */
export function isWorkflowDraftPublicationLifecycleV1(lifecycle: WorkflowInvocationLifecycleV1): boolean {
  return lifecycle === 'admitting' || lifecycle === 'running' || lifecycle === 'waiting_for_approval'
    || lifecycle === 'waiting_for_review';
}

/** Canonical actionable-row vocabulary shared by storage and presentation. */
export const WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1 = [
  'waiting_for_approval', 'needs_attention', 'waiting_for_review', 'outcome_uncertain',
] as const satisfies readonly WorkflowInvocationLifecycleV1[];

export function isWorkflowInvocationInAttentionV1(row: { lifecycle: string; waitDateOnly?: boolean | null }): boolean {
  return WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1.some(lifecycle => lifecycle === row.lifecycle)
    && row.waitDateOnly !== true;
}

export const WorkflowControlV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('running') }),
  z.strictObject({ kind: z.literal('pause_requested') }),
  z.strictObject({ kind: z.literal('paused'), reason: z.literal('boundary') }),
  z.strictObject({
    kind: z.literal('interrupted'),
    reason: z.enum(['invocation_failed', 'runtime_interrupted', 'outcome_uncertain']),
  }),
  z.strictObject({ kind: z.literal('terminal') }),
]));
export type WorkflowControlV1 = z.infer<typeof WorkflowControlV1Schema>;

export const WorkflowRunAutomationOriginV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('automation'),
  automationId: asProtocolZod(AutomationIdV1Schema),
  originSessionId: zMini.optional(preservedBoundedNfcString(191, 'Session ids')),
  /** Bounded immutable provenance; private occurrence content is never projected here. */
  cause: zMini.optional(AutomationRunCauseSchema),
}));
export const WorkflowRunDirectOriginV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('direct'),
  originSessionId: zMini.optional(preservedBoundedNfcString(191, 'Session ids')),
  discussion: z.optional(WorkflowDiscussionOriginV1Schema),
}));
export const WorkflowRunOriginV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  WorkflowRunAutomationOriginV1Schema,
  WorkflowRunDirectOriginV1Schema,
]));
export type WorkflowRunOriginV1 = z.infer<typeof WorkflowRunOriginV1Schema>;

export const WorkflowRunCustodyStateV1Schema = lazyZodSchema(() => z.enum(['pending', 'settled']));
export type WorkflowRunCustodyStateV1 = z.infer<typeof WorkflowRunCustodyStateV1Schema>;

export const WorkflowRunAvailabilityV1Schema = lazyZodSchema(() => z.strictObject({
  pause: z.boolean(),
  resumeBoundary: z.boolean(),
  restoreWorkspace: z.boolean(),
  cancel: z.boolean(),
  inspectExecution: z.boolean(),
  disabledReasons: z.array(z.strictObject({ operation: z.enum([
    'pause', 'resume_boundary', 'recover_same_conversation', 'recover_fresh_agent',
    'retry', 'restore_workspace', 'cancel', 'inspect_execution',
  ]), code: z.string().check(z.minLength(1)) })),
}));
export type WorkflowRunAvailabilityV1 = z.infer<typeof WorkflowRunAvailabilityV1Schema>;

export const WORKFLOW_INVOCATION_NOT_RECOVERABLE = 'invocation_not_recoverable';

export const WorkflowInvocationRecoveryUnavailableReasonV1Schema = lazyZodSchema(() => z.enum([
  'run_not_interrupted',
  WORKFLOW_INVOCATION_NOT_RECOVERABLE,
  'execution_not_admitted',
  'workspace_unavailable',
  'stop_pending',
  'recovery_not_prepared',
  'causal_set_requires_batch_review',
]));
export const WorkflowInvocationRecoveryOperationAvailabilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('available') }),
  z.strictObject({
    kind: z.literal('unavailable'),
    reason: WorkflowInvocationRecoveryUnavailableReasonV1Schema,
  }),
]));
export const WorkflowInvocationRetryAvailabilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('available'),
    causalInvocationIds: z.array(WorkflowInvocationRecordIdSchema).check(z.minLength(1)),
  }),
  z.strictObject({
    kind: z.literal('unavailable'),
    reason: WorkflowInvocationRecoveryUnavailableReasonV1Schema,
  }),
]));
export const WorkflowInvocationRecoveryAvailabilityV1Schema = lazyZodSchema(() => z.strictObject({
  reattach: WorkflowInvocationRecoveryOperationAvailabilityV1Schema,
  retry: WorkflowInvocationRetryAvailabilityV1Schema,
  continueSameConversation: WorkflowInvocationRecoveryOperationAvailabilityV1Schema,
  continueFreshAgent: WorkflowInvocationRecoveryOperationAvailabilityV1Schema,
  restoreWorkspace: WorkflowInvocationRecoveryOperationAvailabilityV1Schema,
}));
export type WorkflowInvocationRecoveryAvailabilityV1 = z.infer<typeof WorkflowInvocationRecoveryAvailabilityV1Schema>;

export const WorkflowRunDestinationProgressV1Schema = lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(WorkflowDestinationsV1Schema.shape.leaves._zod.def.element, {
  observation: z.optional(z.strictObject({
    recordId: WorkflowInvocationRecordIdSchema,
    sequence: WorkflowDecimalV1Schema,
    attempt: WorkflowDecimalV1Schema,
    contentRevision: WorkflowDecimalV1Schema,
    lifecycle: WorkflowInvocationLifecycleV1Schema,
    blockKind: z.optional(WorkflowInvocationBlockKindV1Schema),
  })),
})));
export type WorkflowRunDestinationProgressV1 = z.infer<typeof WorkflowRunDestinationProgressV1Schema>;

// Serialized Workflow Run content uses the enclosing HTTP request's body limit.
export const WorkflowRunStoredEnvelopeStringSchema = lazyZodSchema(() => z.string().check(z.minLength(1)));

export const WorkflowRunDestinationWriteV1Schema = lazyZodSchema(() => z.strictObject({
  ordinal: z.number().check(z.int(), z.nonnegative()),
  contentEnvelope: WorkflowRunStoredEnvelopeStringSchema,
}));
export type WorkflowRunDestinationWriteV1 = z.infer<typeof WorkflowRunDestinationWriteV1Schema>;

export const WorkflowRunStepProgressV1Schema = lazyZodSchema(() => z.strictObject({
  completed: z.number().check(z.int(), z.nonnegative(), z.int()),
  /** Authored leaves proven skipped by settled execution; omitted history is unknown. */
  skipped: z.optional(z.number().check(z.int(), z.nonnegative())),
  total: z.number().check(z.int(), z.nonnegative(), z.int()),
  /** Accepted writers and their exact last observed facts; absence never means pending or completed. */
  destinations: z.optional(z.array(WorkflowRunDestinationProgressV1Schema)),
  currentLoop: z.optional(z.strictObject({
    completed: z.number().check(z.int(), z.nonnegative(), z.int()),
    total: z.number().check(z.int(), z.nonnegative(), z.int()),
  }).check(z.refine((value) => value.completed <= value.total))),
}).check(z.refine((value) => value.completed + (value.skipped ?? 0) <= value.total)));
export type WorkflowRunStepProgressV1 = z.infer<typeof WorkflowRunStepProgressV1Schema>;

/** Existing root row observation; counts can decrease when the current attempt changes. */
export const WorkflowRunStepProgressCurrentnessV1Schema = lazyZodSchema(() => z.strictObject({
  recordId: WorkflowInvocationRecordIdSchema,
  attempt: WorkflowDecimalV1Schema,
  contentRevision: WorkflowDecimalV1Schema,
}));
export type WorkflowRunStepProgressCurrentnessV1 = z.infer<typeof WorkflowRunStepProgressCurrentnessV1Schema>;

export const WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1 = 'machine_start_capacity';
/** The `errorCode` of a queued Run while its preset already has as many Machines as it may. The state stays `queued`. */
export const WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 = 'preset_limit_reached';
export const WORKFLOW_RUN_CLEANUP_MACHINE_OFFLINE_V1 = 'workflow_cleanup_machine_offline';
export const WORKFLOW_RUN_STOPPED_BY_MACHINE_OWNER_V1 = 'stopped_by_machine_owner';
export const WORKFLOW_RUN_REQUESTER_MACHINE_ACCESS_REDUCED_V1 = 'requester_machine_access_reduced';
/** The Run's Machine was removed or stopped for good, so nothing can finish the Run. */
export const WORKFLOW_RUN_MACHINE_ENDED_V1 = 'workflow_machine_ended';
/** Its cloud computer ended because the hours that pay for it were used up. */
export const WORKFLOW_RUN_MACHINE_HOURS_USED_V1 = 'workflow_machine_hours_used';
/** Its cloud computer ended because it had existed as long as the person allowed. */
export const WORKFLOW_RUN_MACHINE_TIME_LIMIT_V1 = 'workflow_machine_time_limit';
export type WorkflowRunMachineEndCodeV1 = typeof WORKFLOW_RUN_MACHINE_ENDED_V1
  | typeof WORKFLOW_RUN_MACHINE_HOURS_USED_V1 | typeof WORKFLOW_RUN_MACHINE_TIME_LIMIT_V1 | 'spend_limit_reached' | 'plan_lapsed';

export const WorkflowRunAssignmentLinkV1Schema = lazyZodSchema(() => z.strictObject({
  entry: asProtocolZod(TriageEntryRefV1Schema),
  session: ActionSessionAddressV1Schema,
}));

export const WorkflowRunSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  /** The admitted issue, available even if its handoff did not complete. */
  assignmentEntry: z.optional(asProtocolZod(TriageEntryRefV1Schema)),
  assignmentIssueIdentifier: z.optional(z.string().check(z.minLength(1))),
  /** Opened only on a private assignment list; omission means the link could not be established. */
  assignmentLink: z.optional(WorkflowRunAssignmentLinkV1Schema),
  /** The current assignment in Home's result-delivery record, for the Run owner. */
  resultRecipientSessionId: z.optional(preservedBoundedNfcString(191, 'Session ids')),
  resultOutstanding: z.optional(z.boolean()),
  /** Read from the same accepted origin that the handover Action uses. */
  resultFollowsRun: z.optional(z.boolean()),
  /** Public origin projected by the authorized starter-origin list. */
  starterOrigin: z.optional(WorkflowStarterOriginV1Schema),
  /** Display-only attribution from this occurrence's opened, frozen accepted source. */
  sourceSavedBy: z.optional(ArtifactSavedByV1Schema),
  /** Repository reference from the authorized list host's opened accepted source. */
  sourceWorkflow: z.optional(WorkflowListedRepositorySourceV1Schema),
  startedBy: zMini.optional(zMini.nullable(WorkflowRunStartedByV1Schema)),
  stepProgress: z.optional(z.nullable(WorkflowRunStepProgressV1Schema)),
  stepProgressCurrentness: z.optional(z.nullable(WorkflowRunStepProgressCurrentnessV1Schema)),
  answerRecording: z.optional(z.nullable(WorkflowAnswerRecordingV1Schema)),
  outsideServiceOrigins: z.optional(z.nullable(z.array(BrowserHttpOriginV1Schema))),
  /** Opened root progress. Null clears the wait; omission supplies no root observation. */
  startWaitReason: z.optional(z.nullable(z.literal(WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1))),
  /** Authorized attention-list projection; null clears a hold, omission preserves a prior observation. */
  heldStep: z.optional(z.nullable(z.union([
    z.strictObject({
      // Existing review holds have no discriminator on the wire.
      kind: z.optional(z.literal('waiting_for_review')),
      invocationId: WorkflowInvocationRecordIdSchema,
      attempt: z.optional(WorkflowDecimalV1Schema),
      label: z.string().check(z.minLength(1)),
      laneLabel: z.optional(z.string().check(z.minLength(1))),
    }),
    z.strictObject({
      kind: z.literal('child_session_permission'),
      invocationId: WorkflowInvocationRecordIdSchema,
      label: z.string().check(z.minLength(1)),
      laneLabel: z.optional(z.string().check(z.minLength(1))),
      sessionId: preservedBoundedNfcString(191, 'Session ids'),
    }),
  ]))),
  /** A succeeded or no-work Run has a failed step in the Home's invocation index. */
  hasFailedSteps: z.optional(z.literal(true)),
  /** Whether the accepted definition has cleanup handlers. Older Runs may omit this fact. */
  hasCleanup: z.optional(z.boolean()),
  /** Server-indexed current review holds; omission means the operation did not read the count. */
  heldCount: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())),
  /** Pre-aggregated usage across invocations when server-readable (`plain` mode on `get`); omitted for E2EE or unread summaries. */
  usageSummary: z.optional(WorkflowUsageV1Schema),
  /** Opened by the authorized list host; null is unreadable, omission is an operation that did not open it. */
  where: zMini.optional(zMini.nullable(WorkflowProjectTargetV1Schema)),
  /** Current server attention membership, combining the owner notice and genuine invocation holds. */
  attentionRequired: z.boolean(),
  failureUnseen: z.boolean(),
  /** Owner-private timestamp of the current failed invocation of an interrupted Run. */
  interruptedFailureAt: z.optional(z.string().check(z.iso.datetime())),
  invocationAttentionRequired: z.boolean(),
  /** Owner-private acknowledgement; non-owner projections redact it to null. */
  attentionSeenFailureAt: z.nullable(z.string().check(z.iso.datetime())),
  sourceArtifactId: zMini.nullable(WorkflowDefinitionIdV1Schema),
  ownerAccountId: preservedBoundedNfcString(191, 'Account ids'),
  visibleTeamId: zMini.nullable(preservedBoundedNfcString(191, 'Team ids')),
  id: WorkflowRunIdV1Schema,
  origin: WorkflowRunOriginV1Schema,
  /** Retained Automation scope from the Run producer; null is Account scope, omission is unread. */
  automationScopeSessionId: zMini.optional(zMini.nullable(preservedBoundedNfcString(191, 'Session ids'))),
  state: WorkflowRunStateV1Schema,
  /** Whether this scheduled Run's admitted Session binding permits moving it to another computer. */
  moveScopeEligible: z.optional(z.boolean()),
  /** Whether a worker ever claimed this cancelled schedule date. */
  wasTaken: z.optional(z.boolean()),
  /** Typed reason when a Run settles in the `skipped` terminal state (e.g. `no_work`, `unchanged`, `overlap_coalesced`). */
  skippedReason: z.optional(z.nullable(WorkflowSkippedReasonV1Schema)),
  /** Optional concise human-readable summary recorded alongside a quiet `skipped` settlement. */
  skippedSummary: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  observedAgentTurns: z.optional(z.number().check(z.int(), z.nonnegative())),
  /** Content-free refusal recorded by the existing Run terminal writer. */
  errorCode: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  revision: z.number().check(z.int(), z.nonnegative(), z.int()),
  machineId: z.nullable(WorkflowMachineIdV1Schema),
  workflowCustodyState: z.nullable(WorkflowRunCustodyStateV1Schema),
  originDeliveryAckRevision: z.nullable(z.number().check(z.int(), z.nonnegative(), z.int())),
  /** The Run succeeded, but its answer did not reach the chat that asked and nothing tries it any more. Owner only. */
  answerUndelivered: z.optional(z.literal(true)),
  availability: WorkflowRunAvailabilityV1Schema,
  createdAt: z.string().check(z.iso.datetime()),
  updatedAt: z.string().check(z.iso.datetime()),
  /**
   * When the Run reached its terminal state, as the server recorded that transition; null while it
   * has not. Unlike `updatedAt`, later custody or delivery bookkeeping never moves it.
   */
  finishedAt: z.nullable(z.string().check(z.iso.datetime())),
}));
export type WorkflowRunSummaryV1 = z.infer<typeof WorkflowRunSummaryV1Schema>;
export const WorkflowRunSummaryV1Reader = answerReader(WorkflowRunSummaryV1Schema);

export function workflowRunPresentedFailureAt(summary: Pick<WorkflowRunSummaryV1, 'state' | 'finishedAt' | 'interruptedFailureAt'>): string | null {
  if (summary.state === 'failed') return summary.finishedAt;
  return summary.state === 'interrupted' ? summary.interruptedFailureAt ?? null : null;
}

/** Latest-started Run facts shared by Automation and selected-trigger summaries. */
export const WorkflowRunLastStartedSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.pick(WorkflowRunSummaryV1Schema, { id: true, state: true, workflowCustodyState: true,
    attentionRequired: true, failureUnseen: true, invocationAttentionRequired: true, hasFailedSteps: true, createdAt: true }).shape,
  startedAt: z.string().check(z.iso.datetime()),
}));
export type WorkflowRunLastStartedSummaryV1 = z.infer<typeof WorkflowRunLastStartedSummaryV1Schema>;

/** Public-index-only parent witness used by the exact-machine recovery reader. */
export const WorkflowRunRecoveryCandidateV1Schema = lazyZodSchema(() => z.strictObject({
  run: WorkflowRunSummaryV1Schema,
  parentAttempt: z.number().check(z.int(), z.nonnegative(), z.int()),
}));
export type WorkflowRunRecoveryCandidateV1 = z.infer<typeof WorkflowRunRecoveryCandidateV1Schema>;

export const WorkflowRunInvocationIndexV1Schema = lazyZodSchema(() => z.strictObject({
  id: WorkflowInvocationRecordIdSchema,
  runId: WorkflowRunIdV1Schema,
  sequence: WorkflowDecimalV1Schema,
  parentRecordId: zMini.nullable(WorkflowInvocationRecordIdSchema),
  memberOrdinal: WorkflowDecimalV1Schema,
  attempt: WorkflowDecimalV1Schema,
  contentRevision: WorkflowDecimalV1Schema,
  lifecycle: WorkflowInvocationLifecycleV1Schema,
  waitDateOnly: z.optional(z.literal(true)),
  createdAt: z.string().check(z.iso.datetime()),
  updatedAt: z.string().check(z.iso.datetime()),
}));
export type WorkflowRunInvocationIndexV1 = z.infer<typeof WorkflowRunInvocationIndexV1Schema>;
export const WorkflowRunInvocationIndexV1Reader = answerReader(WorkflowRunInvocationIndexV1Schema);

/** Fact acknowledgement observes the row and parent revision in the same transaction. */
export const WorkflowInvocationFactResultV1Schema = lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(z.extend(WorkflowRunInvocationIndexV1Schema, {
  parentRevision: z.number().check(z.int(), z.nonnegative(), z.int()),
  frontierCommitted: z.optional(z.strictObject({
    originSessionId: z.nullable(z.string()),
    attentionRequired: z.boolean(),
  })),
  rootProgressCommitted: z.optional(WorkflowRunInvocationIndexV1Schema),
})));

export const WorkflowInvocationFactResultV1Reader = answerReader(WorkflowInvocationFactResultV1Schema);

const WorkflowExecutionCorrespondenceBaseV1Schema = lazyZodSchema(() => z.object({
  localInputId: preservedBoundedNfcString(191, 'Execution input local ids'),
  turnId: zMini.optional(preservedBoundedNfcString(191, 'Turn ids')),
}));

/**
 * The admitted detached selection, minus workspace and conversation identities
 * that have their own fields in the saved Progress row.
 */
export const WorkflowRetainedRuntimeSelectionV1Schema = lazyZodSchema(() => {
  const unsupported = Object.fromEntries(
    WORKFLOW_DETACHED_RUN_UNSUPPORTED_SELECTION_FIELD_IDS.map(field => [field, true]),
  ) as Record<(typeof WORKFLOW_DETACHED_RUN_UNSUPPORTED_SELECTION_FIELD_IDS)[number], true>;
  return z.omit(WorkflowAcceptedStepExecutionSelectionV1Schema, { ...unsupported, conversation: true, workspace: true, sessionMessageCollect: true, profileRevision: true });
});
export type WorkflowRetainedRuntimeSelectionV1 = z.infer<typeof WorkflowRetainedRuntimeSelectionV1Schema>;

export function projectWorkflowRetainedRuntimeSelectionV1(
  selection: WorkflowAcceptedStepExecutionSelectionV1,
): WorkflowRetainedRuntimeSelectionV1 {
  const { conversation: _conversation, workspace: _workspace, sessionMessageCollect: _sessionMessageCollect,
    profileRevision: _profileRevision, ...runtimeSelection } = selection;
  return WorkflowRetainedRuntimeSelectionV1Schema.parse(runtimeSelection);
}

/**
 * Identity comparison for retained conversation reuse.
 * Invalid or missing witnesses fail closed instead of being interpreted as a
 * matching default selection.
 */
export function areWorkflowRetainedRuntimeSelectionsEqualV1(
  retained: unknown,
  requested: unknown,
): boolean {
  const retainedSelection = WorkflowRetainedRuntimeSelectionV1Schema.safeParse(retained);
  const requestedSelection = WorkflowRetainedRuntimeSelectionV1Schema.safeParse(requested);
  if (!retainedSelection.success || !requestedSelection.success) return false;
  // What a step started with belongs to that start; a step that continues it doesn't choose again.
  const { helperQuietReport: _retainedReport, startSettingsApplied: _retainedStart, modelSelection: retainedModel, ...retainedRuntime } = retainedSelection.data;
  const { helperQuietReport: _requestedReport, startSettingsApplied: _requestedStart, modelSelection: requestedModel, ...requestedRuntime } = requestedSelection.data;
  // Pool members are launch facts; the authored binding identifies the pool itself.
  if (retainedRuntime.connectedServices) {
    retainedRuntime.connectedServices = projectConnectedServiceBindingsForChild(retainedRuntime.connectedServices);
  }
  if (requestedRuntime.connectedServices) {
    requestedRuntime.connectedServices = projectConnectedServiceBindingsForChild(requestedRuntime.connectedServices);
  }
  try {
    if (createCanonicalJsonSigningInput(retainedRuntime) !== createCanonicalJsonSigningInput(requestedRuntime)) return false;
    const bindings = Object.values(requestedRuntime.connectedServices?.bindingsByServiceId ?? {});
    if (requestedModel === undefined && bindings.some(binding => binding.source === 'connected')) return true;
    if (!retainedModel || !requestedModel) return retainedModel === requestedModel;
    const retainedLaunchModel = projectSessionModelRefToExecutionModelSelection(retainedModel.ref);
    const requestedLaunchModel = projectSessionModelRefToExecutionModelSelection(requestedModel.ref);
    const retainedTeamModel = retainedLaunchModel.teamCredentialModel;
    const requestedPersonalModel = requestedLaunchModel.modelSelection;
    if (retainedTeamModel && requestedPersonalModel && !('source' in requestedPersonalModel)
      && requestedPersonalModel.providerConnectionId === null
      && Object.values(retainedSelection.data.connectedServices?.bindingsByServiceId ?? {}).some(
        binding => binding.source === 'connected' && binding.selection === 'group' && !binding.appliedProfileId,
      )) {
      // The shared pool selector admits an explicit native id against the
      // exact same catalog id. Keep the Team resource on the stored launch.
      return retainedTeamModel.modelId === requestedPersonalModel.modelId
        && backendTargetKeysMatch(retainedTeamModel.agentTargetKey, requestedPersonalModel.agentTargetKey);
    }
    return createCanonicalJsonSigningInput(retainedLaunchModel) === createCanonicalJsonSigningInput(requestedLaunchModel);
  } catch {
    // Optional object members may be explicitly present as `undefined` in
    // process-local callers even though that is not strict JSON. Such a witness
    // cannot prove retained runtime compatibility.
    return false;
  }
}

const WorkflowPaidWorkSourceV1Schema = lazyZodSchema(() => zMini.union([
  WorkflowPaidWorkObservationV1Schema,
  zMini.strictObject({
    id: zMini.string().check(zMini.minLength(1)),
    observedAt: zMini.number().check(zMini.int(), zMini.nonnegative()),
    cursor: zMini.string().check(zMini.minLength(1)),
    statementInput: zMini.optional(zMini.record(zMini.string(), StrictJsonValueSchema)),
  }),
]));
export type WorkflowPaidWorkSourceV1 = zMini.infer<typeof WorkflowPaidWorkSourceV1Schema>;

// The private Action output survives a predecessor's progress rewrite. The
// independently validated public result has no provider operand.
export const WorkflowPaidWorkSourceOutputV1Schema = lazyZodSchema(() => zMini.strictObject({
  paidWorkSourceUsage: zMini.array(WorkflowPaidWorkSourceV1Schema).check(zMini.minLength(1)),
}));

export const WorkflowExecutionCorrespondenceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('session_ready'),
    sessionId: preservedBoundedNfcString(191, 'Session ids'),
  }),
  (<T extends zMini.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(z.extend(WorkflowExecutionCorrespondenceBaseV1Schema, {
    kind: z.literal('action'),
    actionId: z.string().check(z.minLength(1)),
    actionRequestId: preservedBoundedNfcString(191, 'Action request ids'),
    input: z.record(z.string(), StrictJsonValueSchema),
    canvasDiscussionCreation: zMini.optional(WorkflowCanvasDiscussionCreationV1Schema),
    listReading: zMini.optional(WorkflowAddressedListReadingV1Schema),
    noticeListItems: zMini.optional(AccountNoticeListItemsV1Schema),
    /** A public provider locator for a compact branch create whose reply may be lost. */
    deploymentBranchProjectId: zMini.optional(z.string().check(z.minLength(1))),
    /** The Task owner admission bound to this Take, including during approval replay. */
    admittedTaskStart: zMini.optional(InternalTaskStartAdmissionV1Schema),
    output: zMini.optional(ActionCompletionStateV1Schema.shape.output),
    awaitedRuns: zMini.optional(ActionCompletionStateV1Schema.shape.awaitedRuns),
    awaitedOperations: zMini.optional(ActionCompletionStateV1Schema.shape.awaitedOperations),
    awaitedWorkflows: zMini.optional(ActionCompletionStateV1Schema.shape.awaitedWorkflows),
  })),
  (<T extends zMini.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(z.extend(WorkflowExecutionCorrespondenceBaseV1Schema, {
    kind: z.literal('session'),
    sessionId: preservedBoundedNfcString(191, 'Session ids'),
  })),
  (<T extends zMini.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(z.extend(WorkflowExecutionCorrespondenceBaseV1Schema, {
    kind: z.literal('detached_run'),
    runId: preservedBoundedNfcString(191, 'Execution Run ids'),
    runtimeSelection: WorkflowRetainedRuntimeSelectionV1Schema,
    /**
     * First provider-owned resumable identity validated by the Execution Run
     * host for this exact detached invocation. This private correspondence is
     * the durable owner; public Run projections and activity markers are not
     * restart authority.
     */
    providerResumeIdentity: zMini.optional(ExecutionRunResumeHandleProviderSessionV1Schema),
  })),
]));
export type WorkflowExecutionCorrespondenceV1 = z.infer<typeof WorkflowExecutionCorrespondenceV1Schema>;

/** A private occurrence label uses the existing Automation display-label budget, never a JSON preview. */
export function projectWorkflowLoopItemDisplayLabelV1(value: unknown): string | undefined {
  const scalar = (candidate: unknown): string | undefined => {
    if (typeof candidate !== 'string' && typeof candidate !== 'number' && typeof candidate !== 'boolean') return undefined;
    const label = String(candidate).replace(/\s+/gu, ' ').trim().normalize('NFC');
    if (!label) return undefined;
    // A single item-name line is a projection: keep useful long values with an explicit ellipsis.
    const points = Array.from(label);
    return points.length <= MAX_AUTOMATION_SOURCE_DISPLAY_LABEL_CODE_POINTS ? label
      : points.slice(0, MAX_AUTOMATION_SOURCE_DISPLAY_LABEL_CODE_POINTS - 1).join('') + '…';
  };
  if (value === null || typeof value !== 'object') return scalar(value);
  if (Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  // Participant identity is not a name. The Run reader resolves Sessions through
  // its Home-qualified title owner; a model may already carry an authored title.
  const participant = fields.kind === 'session' || fields.kind === 'bot' || fields.kind === 'model' || fields.kind === 'agent'
    ? normalizeAuthoredExecutableParticipantSelectionV1(value) : null;
  if (participant?.kind === 'model') return scalar(participant.launch.title);
  if (participant?.kind === 'agent') return participant.choice.kind === 'preset' ? scalar(participant.choice.presetName) : undefined;
  if (participant !== null) return undefined;
  for (const key of ['title', 'displayName', 'name']) {
    const label = Object.prototype.hasOwnProperty.call(fields, key) ? scalar(fields[key]) : undefined;
    if (label !== undefined) return label;
  }
  return undefined;
}

export const WorkflowInvocationFrameV1Schema = lazyZodSchema(() => z.strictObject({
  ownerBlockId: WorkflowBlockIdSchema,
  source: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('branch'), branchId: WorkflowBlockIdSchema }),
    z.strictObject({ kind: z.literal('item'), index: WorkflowDecimalV1Schema,
      /** Frozen from the selected item value, under the same private progress binding. */
      displayLabel: zMini.optional(AutomationEventSourceDisplayLabelV1Schema) }),
    z.strictObject({ kind: z.literal('iteration'), index: WorkflowDecimalV1Schema }),
  ]),
}));
export type WorkflowInvocationFrameV1 = z.infer<typeof WorkflowInvocationFrameV1Schema>;

export const WorkflowLoopOutcomeV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('decision'), value: z.string(), reason: z.optional(z.string()) }),
  z.strictObject({ kind: z.literal('stop_condition'), arm: z.optional(z.number().check(z.int(), z.nonnegative(), z.int())) }),
  z.strictObject({ kind: z.literal('exhausted'), rounds: z.number().check(z.int(), z.positive(), z.int()) }),
  z.strictObject({ kind: z.literal('time_limit'), rounds: z.number().check(z.int(), z.nonnegative()) }),
]));
export type WorkflowLoopOutcomeV1 = z.infer<typeof WorkflowLoopOutcomeV1Schema>;

export const WorkflowContainerClosingV1Schema = lazyZodSchema(() => z.strictObject({
  code: preservedBoundedNfcString(191, 'Workflow container closing codes'),
  causeInvocationRecordId: zMini.optional(WorkflowInvocationRecordIdSchema),
  outcome: z.optional(WorkflowLoopOutcomeV1Schema),
}));
export type WorkflowContainerClosingV1 = z.infer<typeof WorkflowContainerClosingV1Schema>;

export const WorkflowLoopSourceSelectionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('definition'),
    reference: z.union([
      z.strictObject({ kind: z.literal('literal'), value: StrictJsonValueSchema }),
      WorkflowInputReferenceV1Schema,
    ]),
  }),
  z.strictObject({
    kind: z.literal('result'),
    recordId: WorkflowInvocationRecordIdSchema,
    path: WorkflowResultPathSchema,
  }),
]));
export type WorkflowLoopSourceSelectionV1 = z.infer<typeof WorkflowLoopSourceSelectionV1Schema>;

const WorkflowRunSequenceCursorV1Schema = lazyZodSchema(() => z.strictObject({
  revision: WorkflowRunDefinitionRevisionV1Schema,
  passed: z.array(WorkflowBlockIdSchema),
  ahead: z.array(WorkflowBlockIdSchema),
}));
export type WorkflowRunSequenceCursorV1 = z.infer<typeof WorkflowRunSequenceCursorV1Schema>;

const WorkflowContainerBodyProgressV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('body'),
  nextBlockOrdinal: WorkflowDecimalV1Schema,
  sequenceCursor: z.optional(WorkflowRunSequenceCursorV1Schema),
  /** Inline Workflow admission binds once, including live context references. */
  frameInputs: zMini.optional(WorkflowResolvedInputsV1Schema),
  /** Selected project is distinct from the inline child's lazy default workspace. */
  frameProjectWorkspace: zMini.optional(WorkflowWorkspaceProgressV1Schema),
  closing: z.optional(WorkflowContainerClosingV1Schema),
}));
const WorkflowContainerParallelProgressV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('parallel'),
  nextBranchOrdinal: WorkflowDecimalV1Schema,
  closing: z.optional(WorkflowContainerClosingV1Schema),
}));
const WorkflowContainerIfProgressV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('if'),
  selected: z.enum(['then', 'otherwise']),
  nextBlockOrdinal: WorkflowDecimalV1Schema,
  sequenceCursor: z.optional(WorkflowRunSequenceCursorV1Schema),
  closing: z.optional(WorkflowContainerClosingV1Schema),
}));
const WorkflowContainerLoopBaseV1Schema = lazyZodSchema(() => z.object({
  kind: z.literal('loop'),
  nextMemberIndex: WorkflowDecimalV1Schema,
  nextBodyBlockOrdinal: WorkflowDecimalV1Schema,
  closing: z.optional(WorkflowContainerClosingV1Schema),
}));
export const WorkflowContainerProgressV1Schema = lazyZodSchema(() => z.union([
  WorkflowContainerBodyProgressV1Schema,
  WorkflowContainerParallelProgressV1Schema,
  WorkflowContainerIfProgressV1Schema,
  (<T extends zMini.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(z.extend(WorkflowContainerLoopBaseV1Schema, {
    mode: z.literal('count'),
    source: WorkflowLoopSourceSelectionV1Schema,
    count: WorkflowDecimalV1Schema,
  })),
  (<T extends zMini.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(z.extend(WorkflowContainerLoopBaseV1Schema, {
    mode: z.literal('items'),
    source: WorkflowLoopSourceSelectionV1Schema,
    itemCount: WorkflowDecimalV1Schema,
  })),
  (<T extends zMini.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(z.extend(WorkflowContainerLoopBaseV1Schema, { mode: z.literal('until') })),
  (<T extends zMini.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(z.extend(WorkflowContainerLoopBaseV1Schema, { mode: z.literal('evaluate') })),
]));
export type WorkflowContainerProgressV1 = z.infer<typeof WorkflowContainerProgressV1Schema>;

export const WorkflowContainerResultSelectorV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('container'),
  containerRecordId: WorkflowInvocationRecordIdSchema,
}));
export type WorkflowContainerResultSelectorV1 = z.infer<typeof WorkflowContainerResultSelectorV1Schema>;

export const WorkflowAuthoredInputV1Schema = lazyZodSchema(() => z.strictObject({
  document: WorkflowStepComposerDocumentSchema,
  input: z._default(z.array(StrictJsonValueSchema), []),
  imageInputs: z.optional(z.array(WorkflowArtifactImageInputV1Schema)),
  /** Exact producer-rendered input, reused on replay. The admitting lifecycle records its offer. */
  renderedText: z.optional(z.string()),
  workStartPreferencesV1: z.optional(WorkStartPreferencesV1Schema),
  turnPurpose: z.optional(WorkflowTurnPurposeV1Schema),
}));
export type WorkflowAuthoredInputV1 = z.infer<typeof WorkflowAuthoredInputV1Schema>;

const WorkflowRecoveryInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('original') }),
  z.strictObject({ kind: z.literal('replacement'), value: WorkflowAuthoredInputV1Schema }),
]));

export const WorkflowInvocationRecoveryV1Schema = lazyZodSchema(() => z.strictObject({
  conversation: z.enum(['same_conversation', 'fresh_agent']),
  input: WorkflowRecoveryInputV1Schema,
  acknowledgeUncertainPriorEffects: z.optional(z.literal(true)),
}));
export type WorkflowInvocationRecoveryV1 = z.infer<typeof WorkflowInvocationRecoveryV1Schema>;

/**
 * Exact provider-reported usage attributable to one Workflow leaf invocation.
 * Missing members mean the execution owner did not report that dimension.
 */
export const WorkflowUsageV1Schema = ExecutionRunUsageV1Schema;
export type WorkflowUsageV1 = z.infer<typeof WorkflowUsageV1Schema>;

export const WorkflowConversationRefV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('session'), machineId: WorkflowMachineIdV1Schema, sessionId: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('detached_run'), machineId: WorkflowMachineIdV1Schema, runId: z.string().check(z.minLength(1)) }),
]));
export const WorkflowInputRefV1Schema = lazyZodSchema(() => z.strictObject({
  conversation: WorkflowConversationRefV1Schema,
  localId: z.string().check(z.minLength(1)),
  turnId: z.optional(z.string().check(z.minLength(1))),
}));

export const WorkflowReviewResultSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('execution_input') }),
  z.strictObject({ kind: z.literal('published'), by: z.enum(['agent', 'user']),
    input: z.optional(WorkflowInputRefV1Schema) }),
  z.strictObject({ kind: z.literal('human'), accountId: preservedBoundedNfcString(191, 'Account ids') }),
]));
export type WorkflowReviewResultSourceV1 = z.infer<typeof WorkflowReviewResultSourceV1Schema>;
export const WorkflowReviewFollowUpV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('run_started'), runId: WorkflowRunIdV1Schema }),
  z.strictObject({ kind: z.literal('editing') }),
]));
export const WorkflowReviewDecisionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('use_result'), requestedFromContentRevision: WorkflowDecimalV1Schema,
    followUp: z.optional(WorkflowReviewFollowUpV1Schema), note: z.optional(z.string().check(z.minLength(1))),
    update: z.optional(WorkflowRunRevisionOperandV1Schema) }),
  z.strictObject({ kind: z.literal('generate'), requestedFromContentRevision: WorkflowDecimalV1Schema }),
  z.strictObject({ kind: z.literal('withdraw'), requestedFromContentRevision: WorkflowDecimalV1Schema }),
]));
export const WorkflowReviewV1Schema = lazyZodSchema(() => z.strictObject({
  resultSource: z.optional(WorkflowReviewResultSourceV1Schema),
  decision: z.optional(WorkflowReviewDecisionV1Schema),
}));
export type WorkflowReviewV1 = z.infer<typeof WorkflowReviewV1Schema>;

const WorkflowResultValidationIssuesV1Schema = lazyZodSchema(() => z.array(StoredPluginJsonSchemaValueIssueSchema));

/** Condition outcome, not delivery success. Absence means it has not been observed. */
export const WorkflowNotificationConditionV1Schema = lazyZodSchema(() => z.enum(['matched', 'suppressed']));
export type WorkflowNotificationConditionV1 = z.infer<typeof WorkflowNotificationConditionV1Schema>;
export const WorkflowResultProvenanceV1Schema = lazyZodSchema(() => z.record(WorkflowInvocationRecordIdSchema,
  z.strictObject({ notificationCondition: WorkflowNotificationConditionV1Schema })));
export type WorkflowResultProvenanceV1 = z.infer<typeof WorkflowResultProvenanceV1Schema>;

/** Private alert observation carried by the latest retained trigger Run with an observation. */
export const WorkflowAlertConditionStateV1Schema = lazyZodSchema(() => z.strictObject({
  conditionFingerprint: z.string().check(z.minLength(1)),
  signal: z.enum(['active', 'recovered']),
  lastDeliveredAt: z.nullable(z.number().check(z.int(), z.nonnegative())),
  lastObservedPeriodTo: z.number().check(z.int(), z.nonnegative()),
  consecutiveFailures: z.optional(z.number().check(z.int(), z.nonnegative())),
  severeNotified: z.optional(z.literal(true)),
  /** Beginning of the current observed lapse, even when notices are disabled. */
  unavailableSince: z.optional(z.number().check(z.int(), z.nonnegative())),
  /** The current lapse's selected availability notice. */
  missingUpdatesSince: z.optional(z.number().check(z.int(), z.nonnegative())),
  /** Chosen recipients reached by an active alarm, or recipients still owed a recovery notice after partial delivery. */
  reachedDestinations: z.optional(z.array(HealthCheckAlertChannelV1Schema)),
}));
export type WorkflowAlertConditionStateV1 = z.infer<typeof WorkflowAlertConditionStateV1Schema>;
const WorkflowMetricInvestigationReadingV1Schema = lazyZodSchema(() => z.strictObject({
  period: WorkflowMetricPeriodV1Schema, value: z.number(),
}));
export const WorkflowMetricInvestigationEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowMetricInvestigationReadingV1Schema.shape,
  name: z.string().check(z.minLength(1)),
  link: z.optional(NotificationsDataViewOpenV1Schema),
  limit: z.nullable(z.number()),
  readings: z.array(WorkflowMetricInvestigationReadingV1Schema),
  chart: z.optional(WorkflowMetricNoticeCurveV1Schema),
}));
export type WorkflowMetricInvestigationEvidenceV1 = z.infer<typeof WorkflowMetricInvestigationEvidenceV1Schema>;

const WorkflowMetricRunReactionV1Schema = lazyZodSchema(() => z.strictObject({
  runId: z.string().check(z.minLength(1)),
  comparable: z.boolean(),
  evidence: z.optional(WorkflowMetricInvestigationEvidenceV1Schema),
  /** A failed send still owes this specific crossing to the person. */
  untold: z.optional(z.strictObject({
    curve: WorkflowMetricNoticeCurveV1Schema,
    copy: z.optional(WorkflowMetricNoticeCopyV1Schema),
    request: z.optional(z.strictObject({ id: z.string().check(z.minLength(1)), message: z.string() })),
  })),
  notifyMissingUpdates: z.optional(z.literal(true)),
}));

/** Machine Run progress only. The Broker state deliberately uses the narrower schema above. */
const WorkflowRunAlertConditionStateV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowAlertConditionStateV1Schema.shape,
  reaction: z.optional(WorkflowMetricRunReactionV1Schema),
}));
export type WorkflowRunAlertConditionStateV1 = z.infer<typeof WorkflowRunAlertConditionStateV1Schema>;
export const WorkflowAlertConditionStatesV1Schema = lazyZodSchema(() => z.record(
  z.string().check(z.minLength(1)), WorkflowRunAlertConditionStateV1Schema,
));

export function mergeWorkflowNotificationConditionV1(
  current: WorkflowNotificationConditionV1 | undefined, incoming: WorkflowNotificationConditionV1 | undefined,
): WorkflowNotificationConditionV1 | undefined {
  return current === 'matched' || incoming === 'matched' ? 'matched' : current ?? incoming;
}

/** Several Notify me consumers may bind one physical result; a matched condition prevents quiet collapse. */
export function mergeWorkflowResultProvenanceV1(
  current: WorkflowResultProvenanceV1 | undefined, incoming: WorkflowResultProvenanceV1,
): WorkflowResultProvenanceV1 {
  const next = { ...current };
  for (const [id, fact] of Object.entries(incoming)) {
    next[id] = { notificationCondition: mergeWorkflowNotificationConditionV1(current?.[id]?.notificationCondition, fact.notificationCondition)! };
  }
  return next;
}

/** Diagnostic kinds/ids only; never raw selections, credential values or prompt content. */
export const WorkflowConversationUnavailableDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('workflow_conversation_unavailable'),
  reason: z.enum([
    ...zMini.keyof(WorkflowSessionAuthoringSelectionSchema).options,
    'recovery_execution_missing', 'target_kind_mismatch', 'session_unavailable', 'producer_conversation_missing',
    'origin_session_missing', 'session_identity_mismatch', 'machine_mismatch', 'workspace_mismatch', 'workspace_unavailable',
    'account_scope_unavailable', 'owner_metadata_unavailable', 'work_depth_unavailable',
  ]),
  expected: z.strictObject({ kind: z.enum(['unset', 'null', 'object', 'string', 'number', 'boolean', 'array', 'agent',
    'available', 'unavailable', 'session', 'session_ready', 'detached_run', 'action']), ids: z.optional(z.array(z.string().check(z.minLength(1)))) }),
  observed: z.strictObject({ kind: z.enum(['unset', 'null', 'object', 'string', 'number', 'boolean', 'array', 'agent',
    'available', 'unavailable', 'session', 'session_ready', 'detached_run', 'action']), ids: z.optional(z.array(z.string().check(z.minLength(1)))) }),
}));
export type WorkflowConversationUnavailableDetailsV1 = z.infer<typeof WorkflowConversationUnavailableDetailsV1Schema>;

export const WorkflowReasonDetailsV1Schema = lazyZodSchema(() => z.union([
  AutomaticCheckStartRefusalV1Schema,
  WorkflowConversationUnavailableDetailsV1Schema,
  StartAgentUnavailableReasonV1Schema,
  z.strictObject({
    code: z.literal('provider_secret_missing'),
    missingPresetSecret: MissingPresetSecretV1Schema,
  }),
  z.strictObject({
    code: z.literal(POOL_WITHOUT_ACCOUNT),
    poolRef: QualifiedConnectedAccountGroupRefSchema,
  }),
]));
export type WorkflowReasonDetailsV1 = z.infer<typeof WorkflowReasonDetailsV1Schema>;

/** Managed Code runtime discovery failed before worker launch. */
export const WORKFLOW_CODE_RUNTIME_PROBE_PHASE_V1 = 'workflow.code.runtime_probe';
export const WORKFLOW_CODE_TIMEOUT_PHASE_V1 = 'workflow.code.timeout';
export const WORKFLOW_TEST_EVENT_VALUE_MISSING = 'workflow_test_event_value_missing';

export const WorkflowAnswerRecordingV1Schema = lazyZodSchema(() => {
  const count = z.number().check(z.int(), z.nonnegative());
  return z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('recording'), count: z.optional(count) }),
    z.strictObject({ status: z.literal('saved'), count, serviceId: z.string(), file: z.string() }),
    z.strictObject({ status: z.literal('unsaved'), count, errorCode: z.string() }),
  ]);
});
export type WorkflowAnswerRecordingV1 = z.infer<typeof WorkflowAnswerRecordingV1Schema>;

export const WorkflowSuiteAnswerRecordingResultV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('suite-answer-recording.v1'),
  serviceId: z.string(),
  answers: z.array(BrowserPreparedAnswerV1Schema).check(z.minLength(1)),
  omittedCount: z.optional(z.number().check(z.int(), z.positive())),
}));
export type WorkflowSuiteAnswerRecordingResultV1 = z.infer<typeof WorkflowSuiteAnswerRecordingResultV1Schema>;

export function readWorkflowSuiteAnswerRecordingResultV1(value: unknown): WorkflowSuiteAnswerRecordingResultV1 | undefined {
  if (typeof value !== 'object' || value === null || !('kind' in value) || value.kind !== 'suite-answer-recording.v1') return;
  const parsed = WorkflowSuiteAnswerRecordingResultV1Schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

const WorkflowObservationDeadlineV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('at'), expiresAt: z.string().check(z.iso.datetime()) }),
  z.strictObject({ kind: z.literal('waiting_for_person'), remainingMs: z.number().check(z.int(), z.nonnegative()) }),
]));

// Definition revisions are ordinary non-negative safe integers on the wire.
export const WorkflowRunDefinitionRevisionV1Schema = lazyZodSchema(() => z.number().check(
  z.int(), z.nonnegative(), z.refine(value => Number.isSafeInteger(value)),
));
export type WorkflowRunDefinitionRevisionV1 = z.infer<typeof WorkflowRunDefinitionRevisionV1Schema>;
export const WORKFLOW_RUN_BASE_DEFINITION_REVISION_V1 = 0;

export function encodeWorkflowRunDefinitionRevisionV1(value: number): WorkflowRunDefinitionRevisionV1 {
  return WorkflowRunDefinitionRevisionV1Schema.parse(value);
}

export const WorkflowProgressEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('happier.workflow-progress.v1'),
  invocationPath: WorkflowInvocationPathV1Schema,
  frame: z.optional(WorkflowInvocationFrameV1Schema),
  blockKind: WorkflowInvocationBlockKindV1Schema,
  /** Visible authored position in the frame that recorded this invocation. */
  stepOrdinal: zMini.optional(WorkflowDecimalV1Schema),
  /** First admitted settings of this occurrence. Without it the base settings applied. */
  definitionRevision: z.optional(WorkflowRunDefinitionRevisionV1Schema),
  /** Executing worker's private authored-step projection, retained on the root row only. */
  stepProgress: z.optional(WorkflowRunStepProgressV1Schema),
  /** Authenticated ordered destination rows stored separately from this root envelope. */
  destinationSnapshotDigest: z.optional(z.string().check(z.regex(/^[0-9a-f]{64}$/))),
  answerRecording: z.optional(WorkflowAnswerRecordingV1Schema),
  outsideServiceOrigins: z.optional(z.array(BrowserHttpOriginV1Schema)),
  /** Evaluated Notify me conditions keyed by the exact physical result, retained only on the mutable root. */
  resultProvenance: z.optional(WorkflowResultProvenanceV1Schema),
  /** Earlier Runs could not establish alert continuity when this Run was admitted. */
  alertHistoryUnknown: z.optional(z.literal(true)),
  /** Private condition state copied from the preceding retained successful Run and updated on this root. */
  alertConditionStates: z.optional(WorkflowAlertConditionStatesV1Schema),
  checkReading: z.optional(WorkflowCheckReadingV1Schema),
  container: z.optional(WorkflowContainerProgressV1Schema),
  /** Producer-observed occurrence timing; review holds remain open and later content writes do not move a terminal finish. */
  timing: z.optional(z.strictObject({ startedAt: z.string().check(z.iso.datetime()), finishedAt: z.optional(z.string().check(z.iso.datetime())) })),
  /** Resolved loop members, counted by the same producer as the root's currentLoop view. */
  loopProgress: z.optional(z.strictObject({ completed: z.number().check(z.int(), z.nonnegative(), z.int()), total: z.number().check(z.int(), z.nonnegative(), z.int()) }).check(z.refine(value => value.completed <= value.total))),
  attempt: WorkflowDecimalV1Schema,
  input: zMini.optional(StrictJsonValueSchema),
  /** Host-resolved committed parent; never accepted from authored recovery input. */
  discussionReplyTo: z.optional(WorkflowDiscussionOriginV1Schema),
  validationIssues: z.optional(WorkflowResultValidationIssuesV1Schema),
  result: zMini.optional(StrictJsonValueSchema),
  /** Display-only publication from a step that is still producing its result. */
  provisionalResult: zMini.optional(StrictJsonValueSchema),
  /** Exact host settlement evidence, independent of authored or reviewed result JSON. */
  reading: z.optional(WorkflowAddressedReadingV1Schema),
  /** Original admitted Session input outcome; selected/reviewed result text stays independent. */
  replyOutcome: z.optional(SessionMessageReplyOutcomeV1Schema),
  reportOutcome: z.optional(WorkflowRunReportOutcomeV1Schema),
  review: z.optional(WorkflowReviewV1Schema),
  poolCapacityWait: z.optional(MachinePoolCapacityWaitV1Schema),
  /** Private metadata captured from the accepted Workflow wait leaf. */
  wait: z.optional(WorkflowWaitMetadataV1Schema),
  usage: z.optional(WorkflowUsageV1Schema),
  /**
   * Private request-state projection for this exact invocation. The incumbent
   * permission owner writes this independently from the selected step result;
   * it is not a Workflow decision or a generic execution-result ledger.
   */
  interaction: zMini.optional(StrictJsonValueSchema),
  containerResult: z.optional(WorkflowContainerResultSelectorV1Schema),
  resultContract: zMini.optional(StrictJsonValueSchema),
  execution: z.optional(WorkflowExecutionCorrespondenceV1Schema),
  /** Content-free observation from the admitted Session input. */
  sessionPermissionPending: z.optional(z.boolean()),
  /** Exact count carried by the Workflow executor. Omission means incomplete observation. */
  observedAgentTurns: z.optional(z.number().check(z.int(), z.nonnegative())),
  /** Exact admitted leaf rows; conversation targets and workspace stay leaf-owned. */
  sharedConversationInvocationRecordId: z.optional(z.strictObject({
    session: zMini.optional(WorkflowInvocationRecordIdSchema),
    detached_run: zMini.optional(WorkflowInvocationRecordIdSchema),
  })),
  observationDeadline: z.optional(WorkflowObservationDeadlineV1Schema),
  workspace: zMini.optional(WorkflowWorkspaceProgressV1Schema),
  reason: z.optional(z.strictObject({ code: z.string().check(z.minLength(1)), message: z.optional(z.string()),
    reviewUpdateRefused: z.optional(z.literal(true)),
    failureCause: z.optional(ActionFailureCauseV1Schema),
    details: z.optional(WorkflowReasonDetailsV1Schema),
    /** Exact failed input's source-owned issue; no issue or reset is inferred. */
    runtimeIssueV1: z.optional(SessionRuntimeIssueV1Schema) })),
  previousAttemptRecordId: zMini.optional(WorkflowInvocationRecordIdSchema),
  recovery: z.optional(WorkflowInvocationRecoveryV1Schema),
  uncertainPriorEffects: z.optional(z.strictObject({ activity: z.literal('stopped') })),
  logicalInvocationRecordId: WorkflowInvocationRecordIdSchema,
}).check(z.superRefine((value, context) => {
  const isRoot = value.blockKind === 'root';
  if (value.loopProgress !== undefined && (value.blockKind !== 'loop' || value.frame?.ownerBlockId === value.invocationPath.blockId)) {
    context.addIssue({ code: "custom", path: ['loopProgress'], message: 'Loop progress belongs only to the loop container' });
  }
  if (value.observedAgentTurns !== undefined && !isRoot) {
    context.addIssue({ code: 'custom', path: ['observedAgentTurns'], message: 'Agent turn count belongs to the root frame' });
  }
  if (value.outsideServiceOrigins !== undefined && !isRoot) {
    context.addIssue({ code: 'custom', path: ['outsideServiceOrigins'], message: 'Outside service origins belong to the root frame' });
  }
  if (value.answerRecording !== undefined && !isRoot) {
    context.addIssue({ code: 'custom', path: ['answerRecording'], message: 'Answer recording belongs to the root frame' });
  }
  if (value.resultProvenance !== undefined && !isRoot) {
    context.addIssue({ code: "custom", path: ['resultProvenance'],
      message: 'Result condition provenance belongs only to the root frame' });
  }
  if (value.alertHistoryUnknown !== undefined && !isRoot) {
    context.addIssue({ code: 'custom', path: ['alertHistoryUnknown'],
      message: 'Only the root invocation may retain unknown alert history.' });
  }
  if (value.alertConditionStates !== undefined && !isRoot) {
    context.addIssue({ code: 'custom', path: ['alertConditionStates'],
      message: 'Alert condition state belongs only to the root frame' });
  }
  if (value.checkReading !== undefined && !isRoot) {
    context.addIssue({ code: 'custom', path: ['checkReading'],
      message: 'A check reading belongs only to the root frame' });
  }
  if (value.stepProgress !== undefined && !isRoot) {
    context.addIssue({ code: "custom", path: ['stepProgress'],
      message: 'Authored Run progress belongs only to the root frame' });
  }
  if (isRoot !== (value.invocationPath.blockId === '$root')) {
    context.addIssue({
      code: "custom",
      path: ['invocationPath', 'blockId'],
      message: 'The reserved $root path belongs only to the structural root frame',
    });
  }
  if (value.result !== undefined && value.containerResult !== undefined) {
    context.addIssue({
      code: "custom",
      path: ['containerResult'],
      message: 'Workflow progress cannot store both a leaf result and a container selector',
    });
  }
  const isInitialAttempt = value.attempt === '0';
  if (isInitialAttempt && value.previousAttemptRecordId !== undefined) {
    context.addIssue({
      code: "custom",
      path: ['previousAttemptRecordId'],
      message: 'An initial Workflow attempt cannot name a previous attempt',
    });
  }
  if (!isInitialAttempt && value.previousAttemptRecordId === undefined) {
    context.addIssue({
      code: "custom",
      path: ['previousAttemptRecordId'],
      message: 'A retried Workflow attempt must name its previous physical attempt',
    });
  }
})));
export type WorkflowProgressEnvelopeV1 = z.infer<typeof WorkflowProgressEnvelopeV1Schema>;

/** A reported script failure or a refusal before launch needs no native execution observation. */
export function isWorkflowCodeFailureSettledV1(
  code: string | undefined,
  failureCause?: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause'],
): boolean {
  return code === 'code_step_failed' || failureCause?.phase === WORKFLOW_CODE_RUNTIME_PROBE_PHASE_V1;
}

/** A skipped dated Wait preserves its sealed content. Its lifecycle records the date outcome. */
export function workflowWaitDateSettlementReasonV1(
  lifecycle: WorkflowInvocationLifecycleV1,
  wait: WorkflowProgressEnvelopeV1['wait'],
): 'wait_date_reached' | 'wait_expired' | undefined {
  if (lifecycle === 'skipped' && wait?.waitEndsAt !== undefined) {
    return wait.dateOnly ? 'wait_date_reached' : 'wait_expired';
  }
}

/** The first admitted settings of an occurrence. Rows without an admission can still take an edit. */
export function readWorkflowInvocationDefinitionPinV1(
  progress: Pick<WorkflowProgressEnvelopeV1, 'definitionRevision' | 'previousAttemptRecordId' | 'execution' | 'resultContract'>
    & Partial<Pick<WorkflowProgressEnvelopeV1, 'blockKind' | 'frame' | 'workspace'>> & Readonly<{ input?: unknown }>,
  lifecycle: WorkflowInvocationLifecycleV1,
): WorkflowRunDefinitionRevisionV1 | undefined {
  if (progress.blockKind === 'loop' && progress.frame?.source.kind === 'iteration') {
    return progress.definitionRevision ?? WORKFLOW_RUN_BASE_DEFINITION_REVISION_V1;
  }
  if (progress.blockKind === 'wait' || progress.blockKind === 'code') return progress.definitionRevision;
  if (progress.blockKind !== 'step' && progress.blockKind !== 'action') return undefined;
  if (progress.definitionRevision !== undefined) return progress.definitionRevision;
  if (progress.execution !== undefined || progress.previousAttemptRecordId !== undefined
    || progress.blockKind === 'step' && (progress.input !== undefined || progress.resultContract !== undefined
      || progress.workspace?.sessionCreationKey !== undefined
      || lifecycle !== 'pending' && lifecycle !== 'waiting_for_capacity')) {
    return WORKFLOW_RUN_BASE_DEFINITION_REVISION_V1;
  }
  return undefined;
}

export const WorkflowTestOutcomeV1Schema = lazyZodSchema(() => z.enum([
  'passed', 'flaky', 'failed', 'not_set_up', 'skipped', 'not_run',
]));
export type WorkflowTestOutcomeV1 = z.infer<typeof WorkflowTestOutcomeV1Schema>;

type WorkflowTestAttempt = Readonly<{
  index: Pick<WorkflowRunInvocationIndexV1, 'lifecycle'>;
  progress: Pick<WorkflowProgressEnvelopeV1, 'reason'>;
}>;

/** Attempts belong to one logical test occurrence, including its loop coordinates. */
export function readWorkflowTestSettlementV1<T extends WorkflowTestAttempt>(
  attempts: readonly T[], settledRun?: Pick<WorkflowRunSummaryV1, 'errorCode'>,
): Readonly<{ current?: T; outcome?: WorkflowTestOutcomeV1; errorCode?: string }> {
  const current = attempts.find(({ index }) => index.lifecycle !== 'superseded');
  const runError = settledRun?.errorCode ?? undefined;
  if (!current) return { outcome: 'not_run', errorCode: runError };
  switch (current.index.lifecycle) {
    case 'completed': {
      // Supersession updates the public lifecycle and retains the sealed test result.
      const flaky = attempts.some(({ index, progress }) =>
        (index.lifecycle === 'failed' || index.lifecycle === 'superseded')
        && progress.reason?.code === WORKFLOW_TESTS_FAILED);
      return { current, outcome: flaky ? 'flaky' : 'passed' };
    }
    case 'failed': {
      const errorCode = runError ?? current.progress.reason?.code;
      return { current, errorCode, outcome: isWorkflowNotSetUpCodeV1(errorCode) ? 'not_set_up' : 'failed' };
    }
    case 'skipped': return { current, outcome: 'skipped' };
    default: return { current, errorCode: runError };
  }
}

export function readWorkflowTestOutcomeV1(
  attempts: readonly WorkflowTestAttempt[], settledRun?: Pick<WorkflowRunSummaryV1, 'errorCode'>,
): WorkflowTestOutcomeV1 | undefined {
  return readWorkflowTestSettlementV1(attempts, settledRun).outcome;
}

/** Workspace exposed by an authored reference to an exact producer invocation. */
export function readWorkflowWorkspaceReferenceDescriptorV1(
  producer: Readonly<Partial<Pick<WorkflowProgressEnvelopeV1, 'blockKind' | 'container' | 'workspace'>>> | undefined,
): WorkflowWorkspaceDescriptorV1 | undefined {
  if (producer?.blockKind === 'workflow' && producer.container?.kind === 'body') {
    return producer.container.frameProjectWorkspace?.descriptor;
  }
  return producer?.workspace?.descriptor;
}

/** One Run's aggregate across opened progress pages, preserving completeness per metric. */
export function createWorkflowRunUsageAccumulatorV1() {
  let applicableExecutions = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  let inputTokensComplete = true;
  let outputTokensComplete = true;
  let costUsdComplete = true;

  /** One execution's report; undefined means it reported nothing. */
  const addReport = (usage: WorkflowUsageV1 | undefined): void => {
    applicableExecutions += 1;
    if (usage?.inputTokens === undefined) {
      inputTokensComplete = false;
    } else if (Number.isSafeInteger(inputTokens + usage.inputTokens)) {
      inputTokens += usage.inputTokens;
    } else {
      inputTokensComplete = false;
    }
    if (usage?.outputTokens === undefined) {
      outputTokensComplete = false;
    } else if (Number.isSafeInteger(outputTokens + usage.outputTokens)) {
      outputTokens += usage.outputTokens;
    } else {
      outputTokensComplete = false;
    }
    if (usage?.costUsd === undefined) {
      costUsdComplete = false;
    } else if (Number.isFinite(costUsd + usage.costUsd)) {
      costUsd += usage.costUsd;
    } else {
      costUsdComplete = false;
    }
  };

  return {
    addReport,
    add(progress: Pick<WorkflowProgressEnvelopeV1, 'execution' | 'usage'>): void {
      // Execution correspondence is the private admission fact. Containers,
      // skipped leaves and attempts that never reached admission do not
      // contribute a synthetic zero to any usage dimension.
      if (!progress.execution) return;
      if (!progress.usage && progress.execution.kind === 'action' && isReviewRecordStepActionIdV1(progress.execution.actionId)) return;
      addReport(progress.usage);
    },
    read(): WorkflowUsageV1 | undefined {
      if (applicableExecutions === 0) return undefined;
      const usage: WorkflowUsageV1 = {
        ...(inputTokensComplete ? { inputTokens } : {}),
        ...(outputTokensComplete ? { outputTokens } : {}),
        ...(costUsdComplete ? { costUsd } : {}),
      };
      return Object.keys(usage).length === 0 ? undefined : usage;
    },
  };
}

export function classifyWorkflowHoldV1(row: Readonly<{
  isCurrent: boolean;
  lifecycle: WorkflowInvocationLifecycleV1;
  progress: Pick<WorkflowProgressEnvelopeV1, 'review'>;
}>): 'awaiting_person' | 'generate' | 'resolved' {
  if (!row.isCurrent || row.lifecycle !== 'waiting_for_review') return 'resolved';
  return row.progress.review?.decision?.kind === 'generate' ? 'generate' : 'awaiting_person';
}

/** The person's kept decision answers a hold. The Home-readable lifecycle alone doesn't: it may read completed without one. */
export function isWorkflowHoldAnsweredV1(review: WorkflowProgressEnvelopeV1['review']): boolean {
  const kind = review?.decision?.kind;
  return kind === 'use_result' || kind === 'withdraw';
}

/** An ordinary Session operation can settle with an Ask before it has created the Session. */
export function readDeferredWorkflowSessionStartupApprovalV1(operation: ActionOperationSnapshotV1) {
  if (operation.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || operation.state !== 'succeeded') return null;
  const approval = ActionApprovalRequestCreatedResultSchema.safeParse(operation.result);
  return approval.success && approval.data.actionId === operation.actionId ? approval.data : null;
}

/** The Action result or the retained startup operation identifies the Ask it is waiting on. */
export function readWorkflowInvocationActionApprovalV1(execution: WorkflowProgressEnvelopeV1['execution']) {
  if (execution?.kind !== 'action') return null;
  const published = ActionApprovalRequestCreatedResultSchema.safeParse(execution.output);
  if (published.success && (published.data.actionId === execution.actionId
    || (published.data.actionId === ACTION_INVOKE_ACTION_ID_V1
      && parseQualifiedPluginActionId(execution.actionId) !== null))) return published.data;
  if (execution.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1) return null;
  const address = execution.awaitedOperations?.find(operation => operation.key === 'startup');
  const snapshot = ActionOperationSnapshotV1Schema.safeParse(readRecord(execution.output).operation);
  if (!address || !snapshot.success || snapshot.data.operationId !== address.operationId
    || snapshot.data.scope.machineId !== address.machineId || snapshot.data.actionId !== execution.actionId) return null;
  if (snapshot.data.state === 'succeeded') return readDeferredWorkflowSessionStartupApprovalV1(snapshot.data);
  if (snapshot.data.state !== 'running') return null;
  const progress = snapshot.data.progress;
  return progress?.kind === 'phase' && progress.phase === 'waiting_for_approval'
    && progress.approval?.actionId === execution.actionId ? progress.approval : null;
}

/** Live execution and recovery use the same settled-input review boundary. */
export function classifyWorkflowReviewEntryV1(params: Readonly<{
  mayEnterReview: boolean;
  pauseForReview: boolean;
  isGeneration: boolean;
  inputCompleted: boolean;
  observation: Readonly<{
    kind: 'completed' | 'skipped' | 'failed' | 'cancelled' | 'needs_attention' | 'outcome_uncertain' | 'unresolved';
    code?: string;
  }>;
  continuationRefusedBeforeAdmission?: boolean;
}>): 'waiting_for_review' | 'not_required' {
  if (!params.mayEnterReview) return 'not_required';
  if (!params.isGeneration) return params.inputCompleted && params.pauseForReview ? 'waiting_for_review' : 'not_required';
  if (params.observation.kind === 'failed'
    || params.observation.kind === 'cancelled'
    || (params.observation.kind === 'needs_attention' && params.continuationRefusedBeforeAdmission)) {
    return 'waiting_for_review';
  }
  return 'not_required';
}

/** Observation-owned fields only. Review transitions own edits to the answer. */
export const WorkflowInvocationFactV1Schema = lazyZodSchema(() => z.strictObject({
  reading: z.optional(WorkflowAddressedReadingV1Schema),
  discussionReplyTo: z.optional(WorkflowDiscussionOriginV1Schema),
  wait: z.optional(WorkflowWaitMetadataV1Schema),
  answerRecording: z.optional(WorkflowAnswerRecordingV1Schema),
  outsideServiceOrigins: z.optional(z.array(BrowserHttpOriginV1Schema)),
  resultProvenance: z.optional(WorkflowResultProvenanceV1Schema),
  alertConditionStates: z.optional(WorkflowAlertConditionStatesV1Schema),
  checkReading: z.optional(WorkflowCheckReadingV1Schema),
  validationIssues: z.optional(WorkflowResultValidationIssuesV1Schema),
  result: zMini.optional(StrictJsonValueSchema),
  observedStepImageCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  replyOutcome: z.optional(SessionMessageReplyOutcomeV1Schema),
  reportOutcome: z.optional(WorkflowRunReportOutcomeV1Schema),
  resultContract: zMini.optional(StrictJsonValueSchema),
  usage: z.optional(WorkflowUsageV1Schema),
  interaction: zMini.optional(StrictJsonValueSchema),
  reason: z.optional(z.string().check(z.minLength(1))),
  reasonMessage: z.optional(z.string()),
  observedAgentTurns: z.optional(z.number().check(z.int(), z.nonnegative())),
  failureCause: z.optional(ActionFailureCauseV1Schema),
  poolCapacityWait: z.optional(MachinePoolCapacityWaitV1Schema),
  reasonDetails: z.optional(WorkflowReasonDetailsV1Schema),
  runtimeIssueV1: z.optional(SessionRuntimeIssueV1Schema),
  sessionPermissionPending: z.optional(z.boolean()),
  execution: z.optional(WorkflowExecutionCorrespondenceV1Schema),
  sharedConversationInvocationRecordId: z.optional(z.strictObject({
    session: zMini.optional(WorkflowInvocationRecordIdSchema), detached_run: zMini.optional(WorkflowInvocationRecordIdSchema),
  })),
  observationDeadline: z.optional(WorkflowObservationDeadlineV1Schema),
  input: zMini.optional(StrictJsonValueSchema),
  workspace: zMini.optional(WorkflowWorkspaceProgressV1Schema),
  container: z.optional(WorkflowContainerProgressV1Schema),
  containerResult: z.optional(WorkflowContainerResultSelectorV1Schema),
}));
export type WorkflowInvocationFactV1 = z.infer<typeof WorkflowInvocationFactV1Schema>;

export const WORKFLOW_STEP_STOPPED_BY_PERSON = 'stopped_by_person';
export const WORKFLOW_STEP_STOPPED_WITH_DAEMON = 'workflow_step_stopped_with_daemon';

export const WORKFLOW_SESSION_QUOTA_WAIT_REASON = 'usage_limit_recovery_waiting';

export function applyWorkflowInvocationFactV1(
  currentProgress: WorkflowProgressEnvelopeV1,
  fact: WorkflowInvocationFactV1,
  observation?: Readonly<{
    previousLifecycle: WorkflowInvocationLifecycleV1;
    lifecycle: WorkflowInvocationLifecycleV1;
    observedAtMs: number;
  }>,
): WorkflowProgressEnvelopeV1 {
  const owned = WorkflowInvocationFactV1Schema.parse(fact);
  const { result, reading, observedStepImageCount, reason, reasonMessage, reasonDetails, failureCause: nativeCause, poolCapacityWait: reportedCapacityWait, runtimeIssueV1, sharedConversationInvocationRecordId, workspace, resultProvenance, alertConditionStates, checkReading, ...fields } = owned;
  const failureCause = projectSharedActionFailureCauseV1(nativeCause);
  // An approval hold is provisional: it ends when the approved work goes on (a Code step runs again before it
  // settles) or settles, so that work's own outcome is what stays recorded. Other retained reasons stay immutable.
  const settlesApprovalStop = (observation?.previousLifecycle === 'waiting_for_approval' || observation?.previousLifecycle === 'cancel_requested')
    && (observation.lifecycle === 'cancelled'
      || (observation.lifecycle === 'cancel_requested' && reason !== undefined && failureCause !== undefined));
  const retiresApprovalHold = currentProgress.reason?.code === 'approval_required'
    && (settlesApprovalStop || (observation?.previousLifecycle === 'waiting_for_approval'
      && (observation.lifecycle === 'running' || observation.lifecycle === 'completed' || observation.lifecycle === 'failed'
        || observation.lifecycle === 'skipped' || observation.lifecycle === 'outcome_uncertain')));
  const retiresQuotaWait = observation !== undefined && observation.lifecycle !== 'running'
    && currentProgress.reason?.code === WORKFLOW_SESSION_QUOTA_WAIT_REASON;
  const retiresRunObservation = observation?.previousLifecycle === 'needs_attention'
    && (observation.lifecycle !== 'needs_attention' || reason !== undefined)
    && currentProgress.execution?.kind === 'action' && currentProgress.execution.awaitedRuns?.length
    && currentProgress.reason !== undefined
    && readActionCompletionPendingObservationCodeV1(currentProgress.execution.output) === currentProgress.reason.code;
  const retiresReason = retiresApprovalHold || retiresQuotaWait || retiresRunObservation;
  const retainedReason = retiresReason ? undefined : currentProgress.reason;
  const failureReason = retainedReason ?? (reason === undefined ? undefined : {
    code: reason, ...(reasonMessage !== undefined ? { message: reasonMessage } : {}),
    ...(reasonDetails !== undefined ? { details: reasonDetails } : {}),
    ...(failureCause !== undefined ? { failureCause } : {}),
  });
  const definedFields = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  // The daemon and human-review writer use one timing policy. Holds are not terminal, and an
  // already-running/terminal historical row cannot acquire a fabricated boundary during bookkeeping.
  const observedAt = observation === undefined ? undefined : new Date(observation.observedAtMs).toISOString();
  const timing = currentProgress.timing ?? (observedAt !== undefined && observation
    && (observation.previousLifecycle === 'pending' || observation.previousLifecycle === 'waiting_for_capacity')
    && (observation.lifecycle === 'admitting' || observation.lifecycle === 'running' || observation.lifecycle === 'waiting_for_review')
    ? { startedAt: observedAt } : undefined);
  const terminal = observation && (observation.lifecycle === 'completed' || observation.lifecycle === 'failed' || observation.lifecycle === 'cancelled');
  const wasTerminal = observation && (observation.previousLifecycle === 'completed' || observation.previousLifecycle === 'failed' || observation.previousLifecycle === 'cancelled');
  const execution = owned.execution ?? currentProgress.execution;
  const stoppedWithUncertainEffects = observation?.lifecycle === 'failed' && currentProgress.blockKind === 'step'
    && ((execution?.kind === 'detached_run' && reason === 'execution_run_host_lost')
      || (execution?.kind === 'session' && runtimeIssueV1?.source === 'agent_process_exit'
        && runtimeIssueV1.failureCause?.phase === 'turn'));
  const committedResult = currentProgress.result === undefined ? result
    : result !== undefined && observedStepImageCount !== undefined && currentProgress.blockKind === 'step'
      && currentProgress.review?.resultSource?.kind === 'published'
      ? settlePublishedWorkflowStepImageReceipt(currentProgress.result, observedStepImageCount)
      : currentProgress.result;
  const { poolCapacityWait, ...withoutCapacityWait } = currentProgress;
  const capacityWait = observation && observation.lifecycle !== 'waiting_for_capacity'
    ? undefined : reportedCapacityWait ?? poolCapacityWait;
  const { reason: _retiredReason, ...withoutReason } = withoutCapacityWait;
  const retainedProgress = retiresReason ? withoutReason : withoutCapacityWait;
  const { provisionalResult: _replacedProvisional, ...withoutProvisionalResult } = retainedProgress;
  return WorkflowProgressEnvelopeV1Schema.parse({
    ...(committedResult === undefined ? retainedProgress : withoutProvisionalResult), ...definedFields,
    ...(capacityWait ? { poolCapacityWait: capacityWait } : {}),
    ...(stoppedWithUncertainEffects ? { uncertainPriorEffects: { activity: 'stopped' } } : {}),
    ...(observation && observation.lifecycle !== 'waiting_for_approval' && currentProgress.sessionPermissionPending
      ? { sessionPermissionPending: false } : {}),
    ...(timing ? { timing: { ...timing, ...(observedAt !== undefined && terminal && !wasTerminal && timing.finishedAt === undefined
      ? { finishedAt: observedAt } : {}) } } : {}),
    ...(resultProvenance !== undefined ? { resultProvenance: mergeWorkflowResultProvenanceV1(currentProgress.resultProvenance, resultProvenance) } : {}),
    ...(alertConditionStates !== undefined ? { alertConditionStates: { ...currentProgress.alertConditionStates, ...alertConditionStates } } : {}),
    ...(currentProgress.checkReading === undefined
      ? (checkReading === undefined ? {} : { checkReading })
      : (!currentProgress.checkReading.told && checkReading?.told
        ? { checkReading: { ...currentProgress.checkReading, told: checkReading.told } }
        : {})),
    ...(committedResult !== undefined ? { result: committedResult } : {}),
    ...(currentProgress.reading === undefined && reading !== undefined ? { reading } : {}),
    ...(failureReason ? { reason: { ...failureReason,
      ...(failureReason.failureCause === undefined && failureCause !== undefined ? { failureCause } : {}),
      ...(retainedReason?.runtimeIssueV1 === undefined && runtimeIssueV1 !== undefined ? { runtimeIssueV1 } : {}) } } : {}),
    ...(sharedConversationInvocationRecordId !== undefined ? { sharedConversationInvocationRecordId: {
      ...currentProgress.sharedConversationInvocationRecordId, ...sharedConversationInvocationRecordId,
    } } : {}),
    ...(workspace !== undefined ? { workspace: { ...currentProgress.workspace, ...workspace } } : {}),
  });
}

export const WorkflowPullRequestPublicationDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({
  phase: z.enum(['source', 'pending']),
  code: z.string().check(z.regex(/^[a-zA-Z][a-zA-Z0-9_]{0,127}$/)),
}));
export type WorkflowPullRequestPublicationDiagnosticV1 = z.infer<typeof WorkflowPullRequestPublicationDiagnosticV1Schema>;

/** Why an automatic search for a moved control wasn't started. */
export const WorkflowLocatorRepairSearchDiagnosticV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.string().check(z.regex(/^[a-zA-Z][a-zA-Z0-9_]{0,127}$/)),
}));

export const WorkflowCheckpointEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('happier.workflow-checkpoint.v1'),
  /** A child ended the Workflow by cancelling its work. A Stop of the Workflow itself leaves this absent. */
  terminalCancellation: z.optional(z.literal('child_cancelled')),
  /** The number of the protected edit receipt, without any definition bytes. */
  definitionRevision: z.optional(WorkflowRunDefinitionRevisionV1Schema),
  pullRequestPublication: z.optional(WorkflowPullRequestPublicationDiagnosticV1Schema),
  locatorRepairSearch: z.optional(WorkflowLocatorRepairSearchDiagnosticV1Schema),
  workCapacityShareV1: z.optional(z.number().check(z.int(), z.nonnegative())),
  /** The chosen Project's clone recipe retained before the Run's configured Sandbox is acquired. */
  runSandboxProjectFiles: z.optional(ResolvedSessionProjectFilesV1Schema),
  /** Final panel's agreed reviewed tree, present only on succeeded review Runs. */
  endFingerprint: z.optional(z.string().check(z.minLength(1))),
  /** Committed observation fingerprint from the last accepted handoff (succeeded Run). */
  observationFingerprint: z.optional(StrictJsonValueSchema),
  /** Workflow definition revision that committed `observationFingerprint`. */
  observationFingerprintRevision: z.optional(WorkflowArtifactRevisionV1Schema),
  rootRecordId: WorkflowInvocationRecordIdSchema,
  nextSequence: WorkflowDecimalV1Schema,
  frontier: z.strictObject({
    nextBlockOrdinal: z.number().check(z.int(), z.nonnegative(), z.int()),
    sequenceCursor: z.optional(WorkflowRunSequenceCursorV1Schema),
    paused: z.boolean(),
    interruption: z.optional(z.string().check(z.minLength(1))),
  }),
}));
export type WorkflowCheckpointEnvelopeV1 = z.infer<typeof WorkflowCheckpointEnvelopeV1Schema>;

export const WorkflowInvocationDetailV1Schema = lazyZodSchema(() => z.strictObject({
  index: WorkflowRunInvocationIndexV1Schema,
  progress: WorkflowProgressEnvelopeV1Schema,
  parentRevision: z.number().check(z.int(), z.nonnegative(), z.int()),
  /** Exact private-evidence decision projected only after this invocation is opened. */
  recoveryAvailability: z.optional(WorkflowInvocationRecoveryAvailabilityV1Schema),
}));
export type WorkflowInvocationDetailV1 = z.infer<typeof WorkflowInvocationDetailV1Schema>;

export const WorkflowInvocationRefV1Schema = lazyZodSchema(() => z.strictObject({ recordId: WorkflowInvocationRecordIdSchema }));
export const WorkflowRecoveryChoiceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('reattach'), invocation: WorkflowInvocationRefV1Schema }),
  z.strictObject({
    kind: z.literal('continue'), invocation: WorkflowInvocationRefV1Schema,
    conversation: z.enum(['same_conversation', 'fresh_agent']),
    input: WorkflowAuthoredInputV1Schema,
    acknowledgeUncertainPriorEffects: z.optional(z.literal(true)),
  }),
  z.strictObject({
    kind: z.literal('restore_workspace'), invocation: WorkflowInvocationRefV1Schema,
    conversation: z.enum(['same_conversation', 'fresh_agent']),
    input: WorkflowRecoveryInputV1Schema,
    acknowledgeUncertainPriorEffects: z.optional(z.literal(true)),
  }),
]));

export const WorkflowResumeInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('boundary'), runId: WorkflowRunIdV1Schema, expectedRevision: z.number().check(z.int(), z.nonnegative(), z.int()) }),
  z.strictObject({
    mode: z.literal('recover'), runId: WorkflowRunIdV1Schema,
    expectedRevision: z.number().check(z.int(), z.nonnegative(), z.int()),
    invocations: z.array(WorkflowRecoveryChoiceV1Schema).check(z.minLength(1)),
  }),
]));
export type WorkflowResumeInputV1 = z.infer<typeof WorkflowResumeInputV1Schema>;

export const WorkflowInvocationRetryInputV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  expectedRevision: z.number().check(z.int(), z.nonnegative(), z.int()),
  invocation: WorkflowInvocationRefV1Schema,
  causalInvocationIds: z.array(WorkflowInvocationRecordIdSchema).check(z.minLength(1)),
  conversation: z.enum(['same_conversation', 'fresh_agent']),
  input: WorkflowRecoveryInputV1Schema,
  acknowledgeUncertainPriorEffects: z.optional(z.literal(true)),
}));
export type WorkflowInvocationRetryInputV1 = z.infer<typeof WorkflowInvocationRetryInputV1Schema>;

export {
  AUTOMATION_EVENT_WATCHER_NOT_CURRENT,
  AUTOMATION_EVENT_WATCHER_NOT_OWNED,
  WORKFLOW_STEP_PREPARATION_FAILED,
  WORKFLOW_NOT_SET_UP,
  WORKFLOW_TESTS_FAILED,
  isWorkflowNotSetUpCodeV1,
  WORKFLOW_PR_HEAD_UNAVAILABLE_V1,
  WORKFLOW_OPERATION_ERROR_CODES_V1,
  WorkflowOperationErrorCodeV1Schema,
  type WorkflowOperationErrorCodeV1,
} from './workflowOperationErrorCodeV1.js';

export const WORKFLOW_RUN_RECIPIENT_KEY_NEXT_STEP_V1 = 'restore_account_recipient_then_start_new_run';

import {
  AUTOMATION_ASSIGNMENT_REQUIRED,
  AUTOMATION_ONCE_TIME_IN_PAST,
  SESSION_TRIGGER_PROJECT_MISMATCH,
  WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1,
  WORKFLOW_OPERATION_PROBLEM_COPY_V1,
} from './workflowCopyV1.js';
export {
  AUTOMATION_ASSIGNMENT_REQUIRED,
  AUTOMATION_ONCE_TIME_IN_PAST,
  SESSION_TRIGGER_PROJECT_MISMATCH,
  WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1,
  WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_PROBLEM_COPY_V1,
  WORKFLOW_PROJECT_FILES_COPY_SOURCE_OFFLINE_PROBLEM_COPY_V1,
  WORKFLOW_PROJECT_FILES_COPY_SOURCE_UNREADABLE_PROBLEM_COPY_V1,
  readWorkflowProjectFilesCopyProblemCopyV1,
  WORKFLOW_OPERATION_PROBLEM_COPY_V1,
  readWorkflowOperationProblemCopyV1,
} from './workflowCopyV1.js';

export const WorkflowResultRecipientEncryptionRequiredDetailsV1Schema = createAnswerReadSchema(lazyZodSchema(() =>
  z.strictObject({ reason: z.literal(WORKFLOW_RESULT_RECIPIENT_ENCRYPTION_REQUIRED_V1) })));


/** Content-free HTTP cause only. Free-text response errors and messages are never diagnostics. */
export const WorkflowHttpErrorDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.number().check(z.int(), z.minimum(100), z.maximum(599)),
  code: z.optional(z.union([WorkflowOperationErrorCodeV1Schema, WorkflowCheckNowRefusalCodeV1Schema, z.enum([
    'FST_ERR_VALIDATION', 'credential_scope_denied',
    AUTOMATION_ASSIGNMENT_REQUIRED, AUTOMATION_ONCE_TIME_IN_PAST, SESSION_TRIGGER_PROJECT_MISMATCH, 'automation_create_conflict', 'automation_disabled', 'automation_not_found',
    'automation_stored_content_unavailable', 'automation_template_version_conflict',
    'automation_trigger_create_conflict', 'automation_trigger_revision_conflict', 'version_mismatch',
    'event_contribution_not_current',
  ])])),
}));

export const WorkflowTargetUnavailableDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('target_unavailable'), reason: WorkflowTargetUnavailableReasonV1Schema,
  blockId: zMini.optional(WorkflowBlockIdSchema), agentId: z.optional(z.string().check(z.minLength(1))),
  errorCode: z.optional(z.string().check(z.minLength(1))),
  platformReason: z.optional(z.enum(['os', 'arch'])),
  settingSource: z.optional(LeveledSettingDecisionSourceV1Schema),
  settingId: z.optional(z.string().check(z.minLength(1))),
  issues: z.optional(z.array(WorkflowValidationIssueV1Schema)),
}));
export type WorkflowTargetUnavailableDetailsV1 = z.infer<typeof WorkflowTargetUnavailableDetailsV1Schema>;

/** Project ordinary start details onto the content-free Workflow refusal shape. */
export function readActionStartTargetUnavailableDetailsV1(input: unknown): WorkflowTargetUnavailableDetailsV1 | undefined {
  const { name: _name, ...details } = readRecord(input);
  return WorkflowTargetUnavailableDetailsV1Schema.safeParse(details).data;
}

const WorkflowContentNeedsSessionMachineV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('placement_requires_session_machine'), blockId: WorkflowBlockIdSchema,
}));
const WorkflowPrivatePresetUnavailableV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('placement_cannot_read_private_session_preset'), blockId: WorkflowBlockIdSchema,
}));
const WorkflowDeploymentEnvironmentCreateUnavailableV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('placement_cannot_create_deployment_environment'), blockId: WorkflowBlockIdSchema,
}));
const WorkflowNeedsOwnComputerV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('placement_requires_own_computer'), blockId: WorkflowBlockIdSchema,
}));
const WorkflowProviderUnavailableV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('placement_cannot_use_provider'), blockId: WorkflowBlockIdSchema,
}));
export type WorkflowSessionContentPlacementRefusalV1 = z.infer<typeof WorkflowContentNeedsSessionMachineV1Schema>
  | z.infer<typeof WorkflowPrivatePresetUnavailableV1Schema>
  | z.infer<typeof WorkflowDeploymentEnvironmentCreateUnavailableV1Schema>
  | z.infer<typeof WorkflowNeedsOwnComputerV1Schema>;

/** Why an Account can't receive a Workflow result. */
export const WorkflowRecipientKeyUnavailableDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  reason: z.union([AccountRecipientEnvelopeUnavailableReasonSchema, z.literal('update_required')]),
}));

const WorkflowHomeDisabledDetailsV1Schema = lazyZodSchema(() => z.strictObject({ featureId: z.literal('workflows') }));
export const WORKFLOW_HOME_DISABLED_DETAILS_V1 = { featureId: 'workflows' } as const;

export function projectWorkflowHomeDisabledActionFailureV1(decision: FeatureDecision | null | undefined) {
  if (decision?.featureId !== 'workflows' || decision.blockedBy !== 'server' || decision.blockerCode !== 'feature_disabled') return undefined;
  return { ok: false, errorCode: decision.blockerCode, error: WORKFLOW_OPERATION_PROBLEM_COPY_V1.feature_disabled.text,
    details: WORKFLOW_HOME_DISABLED_DETAILS_V1, effectAttempted: false } as const;
}

/** Closed semantic failure returned by the Workflow Action family dependency. */
const WorkflowReviewFixRequiresWorkspaceWritesV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.literal('review_fix_requires_workspace_writes'), blockId: WorkflowBlockIdSchema,
}));
export type WorkflowReviewFixRequiresWorkspaceWritesV1 = z.infer<typeof WorkflowReviewFixRequiresWorkspaceWritesV1Schema>;

export const WorkflowCheckNowRefusalCodeV1Schema = lazyZodSchema(() => z.enum([
  'check_now_paused', 'machine_offline', 'check_now_unsupported',
]));
export type WorkflowCheckNowRefusalCodeV1 = z.infer<typeof WorkflowCheckNowRefusalCodeV1Schema>;

export function isWorkflowCheckNowRefusalCodeV1(value: unknown): value is WorkflowCheckNowRefusalCodeV1 {
  return WorkflowCheckNowRefusalCodeV1Schema.safeParse(value).success;
}

/** Why an answer that also changes the Run's steps was refused: nothing was written, and the same answer without the change goes through. */
export const WorkflowReviewUpdateRefusalCodeV1Schema = lazyZodSchema(() => z.enum(['needs_new_start', 'unsupported_change', 'stale_revision']));

export const WorkflowActionFailureV1Schema = lazyZodSchema(() => {
  // Public Action metadata survives every Workflow consumer; semantic details
  // remain closed by the owning variant below.
  const envelope = z.omit(ActionExecuteFailureSchema, { errorCode: true, details: true });
  const sessionResumeFailureDetails: z.ZodMiniType<PendingActivationFailureDetailsV1> = PendingActivationFailureDetailsV1Schema;
  return z.discriminatedUnion('errorCode', [
  z.extend(envelope, StartAgentUnavailableFailureFieldsV1Schema.shape),
  z.extend(envelope, {
    errorCode: WorkflowCheckNowRefusalCodeV1Schema,
    effectAttempted: z.literal(false),
  }),
  z.extend(envelope, {
    errorCode: WorkflowReviewUpdateRefusalCodeV1Schema,
  }),
  z.extend(envelope, {
    errorCode: z.literal('feature_disabled'),
    details: WorkflowHomeDisabledDetailsV1Schema,
  }),
  z.extend(envelope, {
    errorCode: z.enum(INSTALLATION_KEY_REFUSAL_CODES_V1),
    details: z.object({ machineId: z.string(), recovery: z.literal('restart_daemon') }),
  }),
  z.extend(envelope, {
    errorCode: z.enum(['cancelled', 'server_unreachable', 'plugin_account_execution_artifact_unavailable', 'session_data_key_unavailable', WORKFLOW_INVOCATION_NOT_RECOVERABLE]),
  }),
  z.extend(envelope, {
    errorCode: z.literal('plugin_host_access_resource_not_selected'),
  }),
  z.extend(envelope, {
    errorCode: z.literal('permission_denied'),
  }),
  z.extend(envelope, {
    errorCode: z.literal('resume_failed'),
    details: sessionResumeFailureDetails,
  }),
  z.extend(envelope, {
    errorCode: z.literal('review_not_found'),
    details: z.optional(z.extend(ReviewHumanErrorV1Schema, { error: z.literal('review_not_found') })),
  }),
  z.extend(envelope, {
    errorCode: z.literal('client_required'),
    effectAttempted: z.literal(false),
    details: z.strictObject({ requiredFact: z.literal('api_token_encryption_access'), remedy: z.string() }),
  }),
  z.extend(envelope, {
    errorCode: z.literal('e2ee_machine_required'),
    effectAttempted: z.literal(false),
  }),
  z.extend(envelope, {
    errorCode: z.literal(CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED),
    details: z.strictObject({ service: asProtocolZod(ConnectedAccountServiceIdentityV1Schema) }),
    effectAttempted: z.literal(false),
  }),
  z.extend(envelope, {
    // A schedule for another person's computer uses a saved secret that can't go there. The sentence names it.
    errorCode: z.literal('saved_secret_unavailable'),
    details: z.strictObject({ name: z.string(), reason: z.string() }),
  }),
  z.extend(envelope, {
    errorCode: z.literal('requester_account_material_unavailable'),
    details: z.optional(z.union([
      RequesterAccountMaterialUnavailableDetailsV1Schema,
      z.strictObject({ blockId: WorkflowBlockIdSchema, blockTitle: z.optional(z.string()), actionId: ActionIdSchema }),
    ])),
  }),
  z.extend(envelope, {
    errorCode: z.literal('artifact_encryption_material_unavailable'),
  }),
  z.extend(envelope, {
    errorCode: z.literal(SAVED_CONTENT_AUTHORSHIP_REQUIRED),
    details: z.optional(SavedContentAuthorshipDetailsV1Schema),
  }),
  z.extend(envelope, {
    errorCode: z.literal('workflow_http_error'),
    details: WorkflowHttpErrorDetailsV1Schema,
  }),
  z.extend(envelope, {
    errorCode: z.literal('workflow_conversation_unavailable'),
    details: z.optional(WorkflowConversationUnavailableDetailsV1Schema),
  }),
  z.extend(envelope, {
    errorCode: z.literal('recipient_key_unavailable'),
    details: z.optional(WorkflowRecipientKeyUnavailableDetailsV1Schema),
  }),
  z.extend(envelope, {
    errorCode: z.literal('content_unavailable'),
    details: z.optional(z.union([
      WorkflowResultRecipientEncryptionRequiredDetailsV1Schema,
      z.strictObject({ reason: z.union([WorkflowDefinitionContentUnavailableReasonV1Schema,
        z.literal('account_role_overrides_unavailable')]) }),
      // Nothing was ever sealed for this Run: its listed row is all there is to read.
      z.strictObject({ reason: z.literal('ended_before_start'), state: z.enum(['failed', 'cancelled', 'skipped']),
        errorCode: z.optional(z.string().check(z.minLength(1))) }),
    ])),
  }),
  z.extend(envelope, {
    errorCode: z.enum(AGENT_START_REFUSAL_CODES_V1.filter((code) => code !== 'target_unavailable' && code !== 'run_access_denied')),
    details: zMini.optional(AgentStartRefusalV1Schema),
  }),
  z.extend(envelope, {
    errorCode: z.literal('run_access_denied'),
    details: z.optional(z.union([AgentStartRefusalV1Schema, z.strictObject({ reason: z.enum(['run_agent_start_not_granted', 'credential_not_current']) })])),
  }),
  z.extend(envelope, {
    errorCode: z.literal('target_unavailable'),
    // Admission policy refusals retain their canonical ORC contract. Concrete
    // machine availability refusals use the Workflow owner's diagnostic facts.
    details: z.optional(z.union([WorkflowTargetUnavailableDetailsV1Schema, AgentStartRefusalV1Schema, ActionCurrentSessionScopeFailureDetailsV1Schema])),
  }),
  z.extend(envelope, {
    errorCode: z.literal('role_policy_unenforceable'),
    details: z.optional(z.strictObject({ code: z.literal('role_policy_unenforceable'),
      blockId: z.optional(WorkflowBlockIdSchema), field: z.optional(z.string()) })),
  }),
  z.extend(envelope, {
    errorCode: WorkflowReviewFixRequiresWorkspaceWritesV1Schema.shape.code,
    effectAttempted: z.optional(z.literal(false)),
    details: WorkflowReviewFixRequiresWorkspaceWritesV1Schema,
  }),
  z.extend(envelope, {
    errorCode: WorkflowContentNeedsSessionMachineV1Schema.shape.code,
    details: z.optional(WorkflowContentNeedsSessionMachineV1Schema),
  }),
  z.extend(envelope, {
    errorCode: WorkflowPrivatePresetUnavailableV1Schema.shape.code,
    details: z.optional(WorkflowPrivatePresetUnavailableV1Schema),
  }),
  z.extend(envelope, {
    errorCode: WorkflowDeploymentEnvironmentCreateUnavailableV1Schema.shape.code,
    details: z.optional(WorkflowDeploymentEnvironmentCreateUnavailableV1Schema),
  }),
  z.extend(envelope, {
    errorCode: WorkflowNeedsOwnComputerV1Schema.shape.code,
    details: z.optional(WorkflowNeedsOwnComputerV1Schema),
  }),
  z.extend(envelope, {
    errorCode: WorkflowProviderUnavailableV1Schema.shape.code,
    details: z.optional(WorkflowProviderUnavailableV1Schema),
  }),
  z.extend(envelope, {
    errorCode: z.literal('invalid_input'),
    details: z.optional(z.strictObject({
      yamlLocation: WorkflowDocumentParseFailureV1Schema.shape.yamlLocation,
      yaml: z.optional(z.string()),
      workflow: z.optional(WorkflowRepositoryRefV1Schema), path: z.optional(WorkflowRepositoryPathV1Schema),
      digest: z.optional(WorkflowRepositoryDigestV1Schema),
      code: z.optional(z.union([WorkflowDocumentParseFailureV1Schema.shape.code, z.enum(['invalid_input', 'invalid_trigger_target',
        'session_trigger_scope_required', 'session_trigger_kind_unsupported', 'session_trigger_source_mismatch', SESSION_TRIGGER_PROJECT_MISMATCH, 'session_trigger_current_turn_requires_session',
        'trigger_definition_envelope_not_allowed', 'legacy_conversion_review_invalid',
        'workflow_trigger_target_mismatch', 'workflow_trigger_placement_mismatch', 'inline_trigger_team_not_allowed', AUTOMATION_ASSIGNMENT_REQUIRED, AUTOMATION_ONCE_TIME_IN_PAST,
        WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1, WORKFLOW_REPOSITORY_SCHEDULE_REQUIRED_V1, WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1,
        'workflow_schedule_sharing_conflict', 'trigger_approval_profile_choice_required', 'trigger_stranger_choice_required',
        'conflicting_locator_proposals'])])), blockId: zMini.optional(WorkflowBlockIdSchema), blockTitle: z.optional(z.string()),
      scheduleSharing: z.optional(z.enum(['personal', 'already_shared', 'another_environment', 'incompatible_placement'])),
      issues: z.optional(z.array(z.union([WorkflowValidationIssueV1Schema, z.strictObject({
        code: z.enum(['unknown_block_id', 'invalid_target']), path: z.tuple([z.literal('ops'), z.number().check(z.int(), z.nonnegative())]),
      })]))),
    })),
  }),
  z.extend(envelope, {
    errorCode: z.literal('legacy_conversion_unsupported'),
    details: z.strictObject({ reason: LegacyAutomationWorkflowConversionReasonV1Schema }),
  }),
  z.extend(envelope, {
    errorCode: z.literal('ineligible_state'),
    details: z.optional(z.strictObject({ reason: z.literal(WORKFLOW_WORK_CAPACITY_RAISE_REFUSED_V1) })),
  }),
  z.extend(envelope, {
    errorCode: z.literal('currentness_conflict'),
    details: z.optional(z.union([
      z.strictObject({ revision: z.number().check(z.int(), z.nonnegative(), z.int()) }),
      z.strictObject({ currentRevision: WorkflowArtifactRevisionV1Schema }),
      z.strictObject({ errorCode: z.enum(FILESYSTEM_WRITE_GUARD_ERROR_CODES),
        filesystem: z.optional(FilesystemEffectFailureDetailsV1Schema) }),
      z.strictObject({ reason: z.literal('event_contribution_not_current') }),
    ])),
  }),
  z.extend(envelope, {
    errorCode: z.literal('workflow_wait_self_dependency'),
    details: z.strictObject({ runId: WorkflowRunIdV1Schema }),
  }),
  z.extend(envelope, {
    errorCode: z.literal('source_unavailable'),
    details: z.optional(z.union([
      z.strictObject({ workflow: WorkflowRepositoryRefV1Schema, path: WorkflowRepositoryPathV1Schema }),
      z.strictObject({ blockId: WorkflowBlockIdSchema, blockTitle: z.string() }),
    ])),
  }),
  z.extend(envelope, {
    errorCode: z.enum([...WORKFLOW_OPERATION_ERROR_CODES_WITHOUT_DETAILS_V1, PQ_ACCOUNT_FOREIGN_MACHINE,
      'action_forbidden', 'credential_scope_denied', GITLAB_WEBHOOK_SIGNING_UNAVAILABLE]),
  }),
  ]);
});
export type WorkflowActionFailureV1 = z.infer<typeof WorkflowActionFailureV1Schema>;

export const WorkflowErrorV1Schema = lazyZodSchema(() => z.strictObject({
  code: WorkflowOperationErrorCodeV1Schema,
  message: z.optional(z.string()),
}));
export type WorkflowErrorV1 = z.infer<typeof WorkflowErrorV1Schema>;

export const WorkflowResultRefV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), value: z.string() }),
  z.strictObject({ kind: z.literal('decision'), value: z.string() }),
  z.strictObject({ kind: z.literal('json'), value: StrictJsonValueSchema }),
]));
export type WorkflowResultRefV1 = z.infer<typeof WorkflowResultRefV1Schema>;
export const WorkflowStepObservationV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pending'), input: WorkflowInputRefV1Schema }),
  z.strictObject({ kind: z.literal('completed'), input: WorkflowInputRefV1Schema, result: z.optional(WorkflowResultRefV1Schema) }),
  z.strictObject({ kind: z.literal('failed'), input: z.optional(WorkflowInputRefV1Schema), error: WorkflowErrorV1Schema }),
  z.strictObject({ kind: z.literal('cancelled'), input: WorkflowInputRefV1Schema }),
  z.strictObject({ kind: z.literal('outcome_uncertain'), input: z.optional(WorkflowInputRefV1Schema), error: WorkflowErrorV1Schema }),
]));
export type WorkflowStepObservationV1 = z.infer<typeof WorkflowStepObservationV1Schema>;

export const WorkflowFinalOutputSelectionV1Schema = lazyZodSchema(() => WorkflowAuthoredResultReferenceSchema);

export const WorkflowFinalResultV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('happier.workflow-final-result.v1'),
  result: WorkflowResultRefV1Schema,
  /** Card words and versioned pages from the final report, including return recording warnings. */
  report: z.optional(z.strictObject({
    summary: z.string(),
    deliverables: WorkerDeliverablesV1Schema.check(z.minLength(1),
      z.refine(refs => refs.every(isVersionedArtifact))),
  })),
  /** Exact persisted producer selected by the authored final-output binding. */
  producerInvocation: WorkflowInvocationRefV1Schema,
  /** Present when the producer belongs to a seeded source Run. */
  producerRunId: z.optional(WorkflowRunIdV1Schema),
}));
export type WorkflowFinalResultV1 = z.infer<typeof WorkflowFinalResultV1Schema>;

export function projectWorkflowFinalResultProducerV1(finalResult: WorkflowFinalResultV1, runId: string) {
  const { producerRunId, producerInvocation: { recordId } } = finalResult;
  return producerRunId !== undefined && producerRunId !== runId
    ? { kind: 'source_run' as const, runId: producerRunId, recordId }
    : { kind: 'same_run' as const, recordId };
}

/** The sole direct-delivery projection for an exact persisted Workflow result. */
export function projectWorkflowFinalResultDeliverableTextV1(
  finalResult: WorkflowFinalResultV1,
): string | null {
  return readWorkflowReturnedResultTextV1(finalResult.result.value);
}

export const WorkflowInvocationFilmDroppedReasonV1Schema = lazyZodSchema(() => z.literal('passed'));
export const WorkflowInvocationFilmNotKeptReasonV1Schema = lazyZodSchema(() => z.union([
  BrowserRecordingOutcomeReasonV1Schema,
  z.enum(['capture_unavailable', 'storage_unavailable', 'quota_exceeded']),
]));
export const WorkflowInvocationFilmV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('saving') }),
  z.strictObject({ status: z.literal('kept'), chapters: z.array(BrowserWorkflowFilmActionChapterV1Schema),
    download: BinaryBlobReferenceV1Schema }),
  z.strictObject({ status: z.literal('dropped'), reason: WorkflowInvocationFilmDroppedReasonV1Schema }),
  z.strictObject({ status: z.literal('not_kept'), reason: WorkflowInvocationFilmNotKeptReasonV1Schema }),
]));
export type WorkflowInvocationFilmV1 = z.infer<typeof WorkflowInvocationFilmV1Schema>;
