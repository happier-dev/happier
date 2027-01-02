import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { RegistryItemPointerV1Schema } from '../registries/registryContentRefV1.js';
import { LeveledSettingChoicesV1Schema } from '../teams/leveledSettingsV1.js';
import { WorkflowStarterOriginV1Schema } from './workflowStarterOriginV1.js';
import { readActionErrorCodeV1 } from '../actions/actionErrorClassV1.js';
import { ActionFailureCauseV1Schema } from '../actions/actionFailureCauseV1.js';
import { WorkflowLocatorRepairAcceptV1Schema, WorkflowLocatorRepairSearchV1Schema, WorkflowLocatorV1Schema } from './workflowLocatorRepairV1.js';
import { WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1 } from '../actions/actionIds.js';
// These names come first: the imports below can load this file again, and a star export then reads every name here.
export { WorkflowValidationIssueV1Schema } from './workflowValidationIssueV1.js';
export { WorkflowDefinitionCaptureRequestV1Schema, WorkflowDefinitionCaptureResultV1Schema,
  WorkflowReviewCaptureRequestV1Schema, WorkflowReviewCaptureResultV1Schema } from './workflowDiscussionCaptureV1.js';
export { WorkflowSessionCaptureRequestV1Schema, WorkflowSessionCaptureResultV1Schema,
  type WorkflowSessionCaptureRequestV1, type WorkflowSessionCaptureResultV1 } from './workflowSessionCaptureV1.js';
export { WorkflowSessionCaptureSourcesV1Schema, type WorkflowSessionCaptureSourcesV1 } from './workflowSessionCaptureSourcesV1.js';
export { WorkflowDefinitionEditRequestV1Schema, WorkflowDefinitionEditResultV1Schema } from './workflowDefinitionEditV1.js';
export { WorkflowRunLastStartedSummaryV1Schema, type WorkflowRunLastStartedSummaryV1 } from './workflowProgressV1.js';
import { WorkflowAcceptedTestSelectionV1Schema, WorkflowTestSelectionRequestV1Schema } from './workflowTestSelectionV1.js';
export type { WorkflowStoreUpdateCheckResultV1 } from './workflowStoreActionsV1.js';
import { WorkflowStoreAdoptInputV1Schema, WorkflowStoreAdoptResultV1Schema, WorkflowStoreVersionInputV1Schema, WorkflowStoreVersionResultV1Schema, WorkflowStoreCheckInputV1Schema, WorkflowStoreCheckResultV1Schema, WorkflowStoreUpdateCheckResultV1Schema, WorkflowStoreApplyInputV1Schema, WorkflowStoreSetupV1Schema } from './workflowStoreActionsV1.js';
import { computeActionInputApprovalDigestV1 } from '../actions/decisionAuthority.js';
import { WORKFLOW_RUN_HANDOVER_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, WORKFLOW_RUN_EDIT_ACTION_ID_V1 } from '../actions/actionIds.js';
import { isMachineSetupCombinedActionIdV1 } from '../machines/managed/actionIdsV1.js';
import { readWorkflowStartRunIdV1 } from './workflowInvocationIdentityV1.js';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteFailureSchema } from '../actions/actionExecutionResult.js';
import { TriageEntryRefV1Schema, TriageIdentifierV1ProtocolSchema, TriageSourceInstanceIdV1Schema } from '../tasks/entryRefV1.js';
import * as zMini from '../zodRuntimePolicy.js';
import { BrokerRentalWorkflowRunV1Schema, type BrokerRentalWorkflowRunV1 } from '../broker/brokerRentalStartV1.js';
import { ScmCommitOidSchema } from '../scm/commitPublication.js';
import { WorkflowRunEditedEngineV1Schema, WorkflowRunRevisionAttributionV1Schema, WorkflowRunRevisionHistoryEntryV1Schema } from './workflowRunStepSettingsV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { lazyActionSpecRecord } from '../actions/lazyActionSpecValue.js';
import { z } from '../zodRuntimePolicy.js';
import { answerReader } from '../json/storedReadSchema.js';
import { ReviewNewRoundScopeV1Schema } from '../reviews/reviewNewRoundScopeV1.js';
import { ReviewRoundBindingV1Schema } from '../reviews/reviewRoundAddressV1.js';
import { ReviewDocumentSubjectV1Schema } from '../reviews/reviewKindsV1.js';
import { ArtifactHttpReadV1Schema } from '../artifacts/artifactAccessV1.js';
import { ArtifactOwnerV1Schema } from '../artifacts/artifactOwnerV1.js';
import { WorkflowDestinationsV1Schema } from './workflowDestinationsV1.js';
import { SessionManagedCreationV1Schema } from '../sessions/creation/sessionCreationCorrespondenceV1.js';
import { SessionProjectFilesV1Schema } from '../sessions/creation/sessionPlacementSelectionV1.js';
import {
  WorkflowTriggerListRequestV1Schema, WorkflowTriggerAddRequestV1Schema,
  WorkflowSubjectsListRequestV1Schema, WorkflowSubjectsListResultV1Schema,
  WorkflowTriggerUpdateRequestV1Schema, WorkflowTriggerRemoveRequestV1Schema,
  WorkflowTriggerRunNowRequestV1Schema,
  WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema, WorkflowTriggerRemoveResultV1Schema,
  WorkflowTriggerSummaryInputV1Schema,
  WorkflowIntendedTriggerV1Schema,
} from './triggers/workflowTriggerActionsV1.js';

import { OPAQUE_CURSOR_SCHEMA } from '../automations/automationActionSpecsV1.js';
import { AutomationV3RunMutationResponseSchema, isTerminalAutomationRunStateV3 } from '../automations/automationApiV3.js';
import { AutomationIdV1Schema } from '../automations/automationIdV1.js';
import { AutomationTriggerIdSchema } from '../automations/automationTriggerIdentity.js';
import { AutomationOccurrenceKeyV1Schema } from '../automations/automationOccurrenceKeyV1.js';
import { AutomationScheduleTriggerInputSchema } from '../automations/automationTriggerDefinition.js';
import { AutomationTriggerDispositionEntryV1Schema, DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1 } from '../automations/automationTriggerDispositionV1.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import {
  WORKFLOW_ACTION_IDS_V1,
  WORKFLOW_DEFINITION_GET_ACTION_ID_V1,
  WORKFLOW_DEFINITION_LIST_ACTION_ID_V1,
  WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1,
  WORKFLOW_VALIDATE_ACTION_ID_V1,
  type WorkflowActionIdV1,
} from '../actions/actionIds.js';
import { readRecord } from '../inputs/inputRecords.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import {
  WorkflowDefinitionArtifactHeaderV1Schema,
  WorkflowDefinitionMetadataV1Schema,
  WorkflowDefinitionSavedByV1Schema,
  WorkflowDefinitionContentUnavailableReasonV1Schema,
  WorkflowArtifactRevisionV1Schema,
  WorkflowRunExecutionTargetV1Schema,
  WorkflowRoleOverridesV1Schema,
  WorkflowMaterializedLeafV1Schema,
  WorkflowFrozenChildrenV1Schema,
  WorkflowRunStartedByV1Schema,
  WorkflowReplayAgentOverrideV1Schema,
  WorkflowAcceptedInlineSourceV1Schema,
  WorkflowAcceptedAutomationSourceV1Schema,
  WorkflowAcceptedDirectSourceV1Schema,
  WorkflowAcceptedSnapshotV1Schema,
  WorkflowMorningDigestSpanV1Schema,
  type WorkflowMorningDigestSpanV1,
  WorkflowRunMockOutputsV1Schema,
  WorkflowTriggerEventValuesV1Schema,
} from './workflowDefinitionV1.js';
import { WorkflowAcceptedWorkspaceTargetV1Schema, WorkflowRunsOnTargetV1Schema, WorkflowWorkspaceDescriptorV1Schema } from './workflowWorkspaceV1.js';
import {
  WorkflowDefinitionPurposeV1Schema,
  WorkflowSavedFromV1Schema,
  WorkflowDefinitionV1Schema,
  WorkflowIngressSchema,
  WorkflowLoopLimitV1Schema,
  WorkflowWaitMetadataV1Schema,
  WorkflowValidationIssueV1Schema,
} from './workflowV1.js';
import { WorkflowDefinitionEditabilityV1Schema } from './workflowValidationIssueV1.js';
import {
  WorkflowCheckpointEnvelopeV1Schema,
  WorkflowReviewResultSourceV1Schema,
  WorkflowPullRequestPublicationDiagnosticV1Schema,
  WorkflowLocatorRepairSearchDiagnosticV1Schema,
  WorkflowDecimalV1Schema,
  WorkflowInvocationRefV1Schema,
  WorkflowReviewFollowUpV1Schema,
  WorkflowInvocationDetailV1Schema,
  WorkflowInvocationFilmV1Schema,
  WorkflowSuiteAnswerRecordingResultV1Schema,
  WorkflowInvocationLifecycleV1Schema,
  WorkflowInvocationRecordIdSchema,
  WorkflowInvocationPathV1Schema,
  WorkflowInvocationRetryInputV1Schema,
  WorkflowMachineIdV1Schema,
  WorkflowResumeInputV1Schema,
  WorkflowRunIdV1Schema,
  WorkflowRunInvocationIndexV1Schema,
  WorkflowRunOriginV1Schema,
  WorkflowRunStateV1Schema,
  WorkflowRunSummaryV1Schema,
  type WorkflowRunSummaryV1,
  WorkflowRunLastStartedSummaryV1Schema,
  WorkflowUsageV1Schema,
  WorkflowTestOutcomeV1Schema,
  WorkflowNotificationConditionV1Schema,
  WorkflowOperationErrorCodeV1Schema,
} from './workflowProgressV1.js';
import {
  RepositoryWorkflowLookupKeyV1Schema,
  WorkflowDefinitionIdV1Schema,
  WorkflowDirectRunAdmissionIdV1Schema,
  WorkflowRunSeedAddressV1Schema,
} from './workflowIdsV1.js';
export { RepositoryWorkflowLookupKeyV1Schema } from './workflowIdsV1.js';
import { WorkflowBlockIdSchema, WorkflowInputNameSchema } from './workflowReferenceV1.js';
import { WorkflowDefinitionEditRequestV1Schema, WorkflowDefinitionEditResultV1Schema } from './workflowDefinitionEditV1.js';
import { WorkflowCaptureActionRequestV1Schema, WorkflowCaptureActionResultV1Schema } from './workflowDiscussionCaptureV1.js';
export type { WorkflowDefinitionCaptureRequestV1, WorkflowDefinitionCaptureResultV1,
  WorkflowReviewCaptureRequestV1, WorkflowReviewCaptureResultV1 } from './workflowDiscussionCaptureV1.js';
import { WorkflowDocumentAuthoredDetailsV1Schema, WorkflowDocumentV1Schema, WorkflowDocumentParseFailureV1Schema } from './workflowDocumentSchemasV1.js';
import { WorkflowDefinitionRefV1StringSchema, WorkflowRepositoryDigestV1Schema, WorkflowRepositoryPathV1Schema,
  WorkflowRepositoryRefV1Schema, WorkflowRepositorySourceLocationV1Schema, WorkflowSuiteRepositorySourceV1Schema, parseWorkflowDefinitionRefV1 } from './workflowDefinitionRefV1.js';
import { QualifiedProjectKeyV1Schema } from '../workspaces/workspaceRefV1.js';
import { WorkflowPluginSourceV1Schema } from './workflowPluginSourceContractV1.js';
import { ProjectWorkflowTrustValueV1Schema } from '../workspaces/projectSetup/projectTrustRowV1.js';
import { DiscussionAddressV1Schema, DiscussionMessageIdSchema } from '../discussions/references.js';
import { WorkflowDiscussionOriginV1Schema, WorkflowRunOnCompleteV1Schema, WorkflowDiscussionResultDeliveryV1Schema } from './workflowDestinationsV1.js';

const CursorSchema = lazyZodSchema(() => (OPAQUE_CURSOR_SCHEMA));
// Artifact cursors encode a JSON object as base64url (starting `ey`). The
// reserved phase belongs to the same list, after its Account Artifact pages.
export const WORKFLOW_DEFINITION_PLUGIN_CURSOR_PREFIX_V1 = 'plugin-workflows_';
export function workflowDefinitionListCursorPhaseV1(cursor: string | null | undefined): 'artifacts' | 'plugins-start' | 'plugins-more' {
  if (cursor === `${WORKFLOW_DEFINITION_PLUGIN_CURSOR_PREFIX_V1}0`) return 'plugins-start';
  return cursor?.startsWith(WORKFLOW_DEFINITION_PLUGIN_CURSOR_PREFIX_V1) ? 'plugins-more' : 'artifacts';
}
const PositivePagePreferenceSchema = lazyZodSchema(() => z.number().check(z.int(), z.positive(), z.int()));
const RevisionSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.int()));
/**
 * Action transport carries authored ingress to the one workflow normalizer.
 * Keeping the carrier non-recursive prevents the generic Zod boundary from
 * overflowing before that owner can return path-addressed typed issues.
 */
const WorkflowIngressCarrierV1Schema = lazyZodSchema(() => {
  const list = (): z.ZodMiniType<readonly unknown[], readonly unknown[]> => z.array(z.unknown());
  const schema = z.strictObject({
    ...WorkflowIngressSchema.shape,
    inputs: z.optional(list()),
    defaults: z.optional(z.unknown()),
    roles: z.optional(z.unknown()),
    blocks: list().check(z.minLength(1)),
    onRunFailure: z.optional(list()),
    alwaysAtEnd: z.optional(list()),
    finalOutput: z.optional(z.unknown()),
    observationFingerprint: z.optional(z.unknown()),
  });
  // Transport remains shallow so the iterative validator owns deep diagnostics.
  // Discovery describes that owner's authored grammar, including recursive
  // blocks and shorthand, rather than advertising its transport placeholders.
  schema._zod.processJSONSchema = (context, _json, params) => {
    z.core.process(WorkflowIngressSchema, context, params);
    context.seen.get(schema)!.ref = WorkflowIngressSchema;
  };
  return schema;
});
const WorkflowInputsV1Schema = lazyZodSchema(() => z.record(z.string(), StrictJsonValueSchema).check(z.superRefine((inputs, context) => {
    for (const inputName of Object.keys(inputs)) {
      if (!WorkflowInputNameSchema.safeParse(inputName).success) {
        context.addIssue({
          code: "custom",
          path: [inputName],
          message: 'Invalid Workflow input name',
        });
      }
    }
  })));

const workflowValidationOptionsV1 = () => ({ inputs: z.optional(WorkflowInputsV1Schema),
  target: z.optional(z.strictObject({ machineId: WorkflowMachineIdV1Schema })) });
export const WorkflowValidateRequestV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...workflowValidationOptionsV1(), definition: WorkflowIngressCarrierV1Schema }),
  z.strictObject({ ...workflowValidationOptionsV1(), workflow: WorkflowRepositoryRefV1Schema }),
]));
export const WorkflowValidateResultV1Schema = lazyZodSchema(() => z.strictObject({
  valid: z.boolean(), normalizedDefinition: zMini.optional(WorkflowDefinitionV1Schema),
  issues: z.array(WorkflowValidationIssueV1Schema),
  targetValidation: z.enum(['not_requested', 'checked', 'unavailable']),
}));

const WorkflowCatalogRefV1Schema = lazyZodSchema(() => WorkflowDefinitionRefV1StringSchema.check(zMini.refine(
  (ref) => { const kind = parseWorkflowDefinitionRefV1(ref)?.kind; return kind === 'builtin' || kind === 'plugin'; },
  'Catalog sources must name a built-in or plugin workflow',
)));

const WorkflowRunTestStepCutV1Schema = lazyZodSchema(() => z.strictObject({
  fromOccurrencePath: WorkflowInvocationPathV1Schema,
  seed: z.optional(WorkflowRunSeedAddressV1Schema),
}));

export const WorkflowRunSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(WorkflowAcceptedInlineSourceV1Schema, { definition: WorkflowIngressCarrierV1Schema,
    visibleTeamId: zMini.optional(preservedBoundedNfcString(191, 'Team ids')),
    /** Reviewed inline children are authored for this new start and carry no saved-source authority. */
    frozenChildren: zMini.optional(WorkflowFrozenChildrenV1Schema),
    /** Replay reopens this Run at the owner; the reviewed carrier cannot replace its frozen graph. */
    replay: z.optional(z.strictObject({ runId: WorkflowRunIdV1Schema,
      /** Explicit new-run continuation; the owner reads prior outcomes into the declared previousRoundContext input. */
      intent: z.optional(z.enum(['another_round', 'from_occurrence'])),
      steps: z.optional(z.enum(['first', 'last'])),
      fromOccurrencePath: z.optional(WorkflowInvocationPathV1Schema),
      sourceAttemptId: z.optional(WorkflowInvocationRecordIdSchema),
      targetRevision: z.optional(WorkflowArtifactRevisionV1Schema),
      /** Historical Review replay input, accepted and ignored. */
      costConsent: z.optional(z.boolean()),
      scope: z.optional(ReviewNewRoundScopeV1Schema),
      subject: z.optional(ReviewDocumentSubjectV1Schema),
      /** Another round of a Review that retries only these reviewers. */
      tryItScope: z.optional(z.literal('failed_only')),
      reviewerIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
      /** Another round of a Review with another engine per reviewer id; the Review owner reads the choices. */
      reviewers: z.optional(z.record(z.string().check(z.minLength(1)), StrictJsonValueSchema)),
      agentOverride: zMini.optional(WorkflowReplayAgentOverrideV1Schema) })),
    testStep: z.optional(z.strictObject({ ...WorkflowRunTestStepCutV1Schema.shape,
      eventSourceRunId: z.optional(WorkflowRunIdV1Schema),
      mockOutputs: z.optional(WorkflowRunMockOutputsV1Schema) })),
  })).check(zMini.superRefine((source, context) => {
    if (source.visibleTeamId !== undefined && source.sourceArtifactId === undefined) {
      context.addIssue({ code: 'custom', path: ['visibleTeamId'], message: 'Team visibility requires an Artifact source binding' });
    }
    if (source.frozenChildren !== undefined && (source.sourceArtifactId !== undefined || source.sourceSavedBy !== undefined
      || source.replay !== undefined || source.testStep !== undefined)) {
      context.addIssue({ code: 'custom', path: ['frozenChildren'], message: 'Inline children require a new unbound draft' });
    }
    const replay = source.replay;
    if (replay?.steps !== undefined && (replay.intent !== undefined || replay.agentOverride !== undefined)) {
      context.addIssue({ code: 'custom', path: ['replay', 'steps'] });
    }
    if (replay?.intent === 'from_occurrence') {
      if (!replay.fromOccurrencePath || replay.fromOccurrencePath.blockId === '$root' || !replay.sourceAttemptId
        || !source.sourceArtifactId || source.visibleTeamId !== undefined || source.testStep
        || replay.scope !== undefined || replay.tryItScope !== undefined || replay.reviewerIds !== undefined || replay.reviewers !== undefined || replay.agentOverride !== undefined) {
        context.addIssue({ code: 'custom', path: ['replay'], message: 'A partial replay needs a Workflow and exact source occurrence and attempt' });
      }
    } else if (replay && (source.sourceArtifactId !== undefined || source.visibleTeamId !== undefined
      || replay.fromOccurrencePath !== undefined || replay.sourceAttemptId !== undefined || replay.targetRevision !== undefined)) {
      context.addIssue({ code: 'custom', path: ['replay'], message: 'Replay retains the accepted source and Team visibility' });
    }
    if (source.testStep && ((source.testStep.seed && !source.sourceArtifactId) || source.visibleTeamId !== undefined || replay
      || source.testStep.fromOccurrencePath.blockId === '$root')) {
      context.addIssue({ code: 'custom', path: ['testStep'], message: 'Test Step needs a private draft and an exact occurrence; reusing earlier results requires the same saved Workflow' });
    }
    if (source.testStep?.seed && source.testStep.eventSourceRunId !== undefined) {
      context.addIssue({ code: 'custom', path: ['testStep', 'eventSourceRunId'], message: 'A seeded Test already uses its source Run’s Event' });
    }
    if ((source.replay?.reviewerIds ?? source.replay?.reviewers) !== undefined && source.replay?.intent !== 'another_round') {
      context.addIssue({ code: 'custom', path: ['replay', 'reviewerIds'], message: 'Retrying reviewers starts another round' });
    }
    if (replay?.tryItScope !== undefined && (replay.intent !== 'another_round' || replay.scope === 'new_commits'
      || replay.reviewerIds || replay.reviewers || replay.subject)) {
      context.addIssue({ code: 'custom', path: ['replay', 'tryItScope'], message: 'Trying failed expectations requires a new Try it round' });
    }
    if (replay?.subject !== undefined && replay.intent !== 'another_round') {
      context.addIssue({ code: 'custom', path: ['replay', 'subject'], message: 'A Document edition requires another Review round' });
    }
    if (replay?.scope !== undefined && replay.intent !== 'another_round') {
      context.addIssue({ code: 'custom', path: ['replay', 'scope'], message: 'A Review scope requires another round' });
    }
    if (source.replay?.intent === 'another_round' && source.replay.agentOverride !== undefined) {
      context.addIssue({ code: 'custom', path: ['replay', 'agentOverride'], message: 'Another round retains every accepted participant' });
    }
  })),
  z.strictObject({ kind: z.literal('saved'), definitionId: WorkflowDefinitionIdV1Schema, revision: WorkflowArtifactRevisionV1Schema,
    visibleTeamId: zMini.optional(preservedBoundedNfcString(191, 'Team ids')) }),
  z.strictObject({ kind: z.literal('catalog'), workflow: WorkflowCatalogRefV1Schema, pluginVersion: z.optional(z.string().check(z.minLength(1))) }),
  z.strictObject({ kind: z.literal('repo'), workflow: WorkflowRepositoryRefV1Schema,
    /** Exact conditional write results. The rerun retains inputs from its predecessor. */
    locatorRepairDigests: z.optional(z.record(WorkflowRepositoryRefV1Schema, WorkflowRepositoryDigestV1Schema)),
    /** A reference for the receiving computer to verify against its accepted Runs. */
    locatorRepair: z.optional(z.strictObject({ failedRunId: WorkflowRunIdV1Schema, searchRunId: WorkflowRunIdV1Schema,
      occurrence: WorkflowInvocationRecordIdSchema, previousLocatorYaml: z.string() })) }),
]));
export const WorkflowRunStartRequestV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowDirectRunAdmissionIdV1Schema,
  keepPassedTestFilms: z.optional(z.literal(true)),
  /** A direct Run can compare a complete observation. Omission retains ordinary bypass behavior. */
  observationComparison: z.optional(z.enum(['compare', 'bypass'])),
  testSelection: z.optional(WorkflowTestSelectionRequestV1Schema),
  brokerRental: z.optional(BrokerRentalWorkflowRunV1Schema),
  /** Exact Triage observation address. The Triage admission owner validates the source-owned locator. */
  subject: z.optional(z.strictObject({
    entryRef: asProtocolZod(TriageEntryRefV1Schema),
    sourceInstanceId: asProtocolZod(TriageSourceInstanceIdV1Schema),
    sourceInstanceRowId: z.optional(asProtocolZod(TriageIdentifierV1ProtocolSchema)),
    lastKnownLocator: z.optional(StrictJsonValueSchema),
  })),
  /** Immutable, content-free relationship admitted with the durable Run. */
  managedCreation: z.optional(SessionManagedCreationV1Schema),
  /** Opened private preset default; admitted only by the verified controller's reviewed continuation. */
  managedProjectFiles: z.optional(SessionProjectFilesV1Schema),
  source: WorkflowRunSourceV1Schema,
  /** Optional authored display metadata; admission freezes its absence as null. */
  metadata: zMini.optional(WorkflowDefinitionMetadataV1Schema),
  inputs: z.optional(WorkflowInputsV1Schema),
  settings: z.optional(LeveledSettingChoicesV1Schema),
  executionTarget: zMini.optional(WorkflowRunExecutionTargetV1Schema),
  newSessionPlacement: WorkflowAcceptedWorkspaceTargetV1Schema.shape.newSessionPlacement,
  roleOverrides: zMini.optional(WorkflowRoleOverridesV1Schema),
  origin: z.optional(z.strictObject({ kind: z.literal('discussion'), discussion: DiscussionAddressV1Schema,
    addressingMessageId: DiscussionMessageIdSchema })),
  onComplete: z.optional(WorkflowRunOnCompleteV1Schema),
}));
/** The prior Run whose contents a start may need to open under the requester’s authority. */
export function readWorkflowStartSourceRunIdV1(source: z.infer<typeof WorkflowRunSourceV1Schema>): string | undefined {
  return source.kind === 'inline'
    ? source.testStep?.seed?.seededFromRunId ?? source.testStep?.eventSourceRunId ?? source.replay?.runId
    : undefined;
}

/** The one earlier Run a start reads: the Run it repeats, or the Run whose failed tests it runs again. */
export function readWorkflowRunStartSourceRunIdV1(request: Pick<WorkflowRunStartRequestV1, 'source' | 'testSelection'>): string | undefined {
  return readWorkflowStartSourceRunIdV1(request.source)
    ?? (request.testSelection?.kind === 'failed_in_run' ? request.testSelection.runId : undefined);
}

/** What a readable start names: its own Run, the one it repeats and the Review it belongs to. */
export function readWorkflowStartRunsV1(input: unknown): Readonly<{ runId: string; sourceRunId?: string; reviewId?: string }> | undefined {
  const start = WorkflowRunStartRequestV1Schema.safeParse(input);
  if (!start.success) return undefined;
  const sourceRunId = readWorkflowRunStartSourceRunIdV1(start.data);
  const review = ReviewRoundBindingV1Schema.safeParse(start.data.inputs?.reviewRound).data;
  return { runId: start.data.runId, ...(sourceRunId === undefined ? {} : { sourceRunId }), ...(review ? { reviewId: review.reviewId } : {}) };
}

type WorkflowSourceIdentity = Readonly<{
  kind: string;
  definitionId?: string;
  sourceArtifactId?: string;
}>;

/** The saved Workflow that a start or an accepted Run belongs to. */
export function readWorkflowSourceDefinitionId(source: WorkflowSourceIdentity): string | undefined {
  return source.kind === 'inline' ? source.sourceArtifactId
    : source.kind === 'saved' || source.kind === 'automation' ? source.definitionId : undefined;
}

export function isWorkflowLocatorRepairSourceEligible(source: WorkflowSourceIdentity, seeded: boolean): boolean {
  return !seeded && (source.kind === 'repo' || readWorkflowSourceDefinitionId(source) !== undefined);
}

/** A full rerun reopens its previous Run. An editor replay seeds a specific occurrence. */
export function readWorkflowFullReplayRequestV1(source: z.infer<typeof WorkflowRunSourceV1Schema>) {
  return source.kind === 'inline' && source.replay?.intent !== 'from_occurrence' ? source.replay : undefined;
}

/** An occurrence replay targeting a saved revision uses that graph in place of its draft. */
export function readWorkflowRunMaterializationSourceV1(
  source: z.infer<typeof WorkflowRunSourceV1Schema>,
): z.infer<typeof WorkflowRunSourceV1Schema> {
  const replay = source.kind === 'inline' ? source.replay : undefined;
  return source.kind === 'inline' && source.sourceArtifactId && replay?.intent === 'from_occurrence' && replay.targetRevision
    ? { kind: 'saved', definitionId: source.sourceArtifactId, revision: replay.targetRevision }
    : source;
}

export function projectWorkflowRequesterConfirmationInputV1(
  binding: Parameters<typeof readWorkflowStartRunIdV1>[0]
    | Readonly<{ actionId: string; target: unknown; requestId: string }>,
  input: unknown,
): Readonly<{ runId: string; inputDigest: string; brokerRental?: BrokerRentalWorkflowRunV1 }> | undefined {
  const { actionId } = binding;
  if (actionId !== WORKFLOW_RUN_START_ACTION_ID_V1 && !isMachineSetupCombinedActionIdV1(actionId)) return undefined;
  const start = actionId === WORKFLOW_RUN_START_ACTION_ID_V1 ? WorkflowRunStartRequestV1Schema.safeParse(input) : undefined;
  if (start && !start.success) return undefined;
  const runId = start?.data.runId
    ?? ('serverIdentityId' in binding ? readWorkflowStartRunIdV1(binding) : undefined);
  return runId ? { runId, inputDigest: computeActionInputApprovalDigestV1(actionId, start?.data ?? input),
    ...(start?.data.brokerRental ? { brokerRental: start.data.brokerRental } : {}) } : undefined;
}

export const WorkflowRunStartResultV1Schema = lazyZodSchema(() => z.strictObject({
  run: WorkflowRunSummaryV1Schema,
  admission: z.enum(['created', 'existing']),
  testSelection: z.optional(WorkflowAcceptedTestSelectionV1Schema),
}));
const WorkflowLocatorRepairSearchResultV1Schema = lazyZodSchema(() =>
  z.union([WorkflowRunStartResultV1Schema, ActionApprovalRequestCreatedResultSchema]));
const WorkflowLocatorRepairAcceptResultV1Schema = lazyZodSchema(() => z.strictObject({
  writes: z.array(z.strictObject({ definitionRef: z.string(), outcome: z.union([
    z.strictObject({ kind: z.enum(['updated', 'already_updated']), revision: WorkflowArtifactRevisionV1Schema }),
    z.strictObject({ kind: z.enum(['updated', 'already_updated']), digest: WorkflowRepositoryDigestV1Schema }),
    ActionExecuteFailureSchema, ActionApprovalRequestCreatedResultSchema,
  ]) })),
  rerun: z.optional(z.union([WorkflowRunStartResultV1Schema, ActionExecuteFailureSchema, ActionApprovalRequestCreatedResultSchema])),
}));

export const WorkflowRunActionResultReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  origin: WorkflowRunOriginV1Schema,
}));

const WorkflowRunStartActionSuccessEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  result: WorkflowRunStartResultV1Schema,
}));

const readWorkflowRunStartResult = answerReader(WorkflowRunStartResultV1Schema);
const readWorkflowRunStartActionSuccess = answerReader(WorkflowRunStartActionSuccessEnvelopeV1Schema);

export function parseWorkflowRunStartActionResultReferenceV1(
  value: unknown,
  validation: 'exact' | 'answer' = 'exact',
): WorkflowRunActionResultReferenceV1 | null {
  const envelopeReader = validation === 'answer' ? readWorkflowRunStartActionSuccess : WorkflowRunStartActionSuccessEnvelopeV1Schema;
  const resultReader = validation === 'answer' ? readWorkflowRunStartResult : WorkflowRunStartResultV1Schema;
  const enveloped = envelopeReader.safeParse(value);
  const startResult = enveloped.success
    ? enveloped.data.result
    : resultReader.safeParse(value).data;
  return startResult
    ? { runId: startResult.run.id, origin: startResult.run.origin }
    : null;
}

/** A private Workflow's exact Automation trigger, including exact-row refreshes of that selection. */
export function isWorkflowAssignmentRunListV1(selection: Readonly<{
  sourceArtifactId?: string; triggerId?: string; origin?: 'automation' | 'direct';
  projection?: 'membership' | 'activity' | 'machine_control';
}>): boolean {
  return selection.sourceArtifactId !== undefined && selection.triggerId !== undefined
    && selection.origin === 'automation' && selection.projection === undefined;
}

export const WorkflowRunAttentionFilterV1Schema = lazyZodSchema(() => z.literal('required'));
const WorkflowRunListSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  includeAssignmentLinks: z.optional(z.literal(true)),
  subject: z.optional(asProtocolZod(TriageEntryRefV1Schema)),
  cursor: zMini.optional(CursorSchema), limit: z.optional(PositivePagePreferenceSchema),
  /** Terminal Runs by finishedAt descending, with null finish times last and descending id as the tie-breaker. */
  order: z.optional(z.literal('finished_at')),
  /** Membership or the content-free control list for an owned Machine. */
  projection: z.optional(z.enum(['membership', 'activity', 'machine_control'])),
  /**
   * Exact-Run selection for background refresh and transcript initial
   * materialization. The page stays the lean list projection — Run summaries
   * plus the sparse accepted-metadata sidecar — with zero or one rows and no
   * usage, checkpoint, definition or invocation reads. Explicit Run detail
   * keeps `workflow.run.get`.
   */
  runId: zMini.optional(WorkflowRunIdV1Schema),
  /** Exact transcript references, batched at the Run-list owner rather than read by each message. */
  runIds: z.optional(z.array(WorkflowRunIdV1Schema)),
  invocationProvenance: z.optional(z.array(z.strictObject({ runId: WorkflowRunIdV1Schema,
    invocationRecordIds: z.array(WorkflowInvocationRecordIdSchema),
  }))),
  sourceArtifactId: zMini.optional(WorkflowDefinitionIdV1Schema),
  /** Select Runs from these saved sources within the same caller audience and other filters. */
  sourceArtifactIds: z.optional(z.array(WorkflowDefinitionIdV1Schema)),
  /** Select the authenticated starter while retaining the server-owned Run audience. */
  starter: z.optional(z.literal('current_account')),
  starterOrigin: z.optional(WorkflowStarterOriginV1Schema),
  origin: z.optional(z.enum(['automation', 'direct'])),
  states: z.optional(z.array(WorkflowRunStateV1Schema).check(z.minLength(1))),
  attention: z.optional(WorkflowRunAttentionFilterV1Schema),
  originSessionId: zMini.optional(preservedBoundedNfcString(191, 'Session ids')),
  /** Select the Runs that currently report to this Session. */
  workSessionId: zMini.optional(preservedBoundedNfcString(191, 'Session ids')),
  /** Include opened waits on an exact Discussion, Session, or Triage subject page. */
  includeActiveWaits: z.optional(z.literal(true)),
  /** Open settled authored human reviews on this private page. */
  includeAnsweredReviews: z.optional(z.literal(true)),
  /** Exact non-content origin selector captured by the Run storage owner at admission. */
  originDiscussionId: z.optional(DiscussionAddressV1Schema.shape.discussionId),
  targetSessionId: zMini.optional(preservedBoundedNfcString(191, 'Session ids')),
  /** Server-proved root and readable descendants of this managed Session. */
  underSessionId: zMini.optional(preservedBoundedNfcString(191, 'Session ids')),
  automationId: zMini.optional(asProtocolZod(AutomationIdV1Schema)),
  triggerId: zMini.optional(AutomationTriggerIdSchema),
  /** The admitted occurrence within an exact Workflow. */
  occurrenceKey: z.optional(AutomationOccurrenceKeyV1Schema),
  /** Select these admitted occurrences in the same Run list and caller audience. */
  occurrences: z.optional(z.array(z.strictObject({
    automationId: asProtocolZod(AutomationIdV1Schema),
    occurrenceKey: AutomationOccurrenceKeyV1Schema,
  })).check(z.minLength(1))),
  /** Opt in to the bounded disposition trail on the first private page of an exact trigger. */
  includeTriggerDispositions: z.optional(z.literal(true)),
  machineId: zMini.optional(WorkflowMachineIdV1Schema),
}));

function checkWorkflowRunListSelectionV1(
  value: z.infer<typeof WorkflowRunListSelectionV1Schema>,
  context: Pick<z.core.$RefinementCtx<unknown>, 'addIssue'>,
): void {
  if (value.projection === 'machine_control' && value.order !== undefined) {
    context.addIssue({ code: 'custom', path: ['order'], message: 'Machine control uses creation order' });
    return;
  }
  if (value.order === 'finished_at' && !value.states?.every(isTerminalAutomationRunStateV3)) {
    context.addIssue({ code: 'custom', path: ['states'], message: 'Finish order requires a filter of terminal states' });
  }
  if (value.includeAssignmentLinks && !isWorkflowAssignmentRunListV1(value)) {
    context.addIssue({ code: 'custom', path: ['includeAssignmentLinks'], message: 'Assignment links require a private Workflow and Automation trigger selection' });
  }
  if (value.projection === 'machine_control') {
    if (!value.machineId || Object.keys(value).some(key => key !== 'machineId' && key !== 'projection' && key !== 'cursor' && key !== 'limit')) {
      context.addIssue({ code: 'custom', message: 'Machine control requires an exact Machine and accepts only paging options' });
    }
    return;
  }
  if (value.occurrenceKey && !value.automationId) {
    context.addIssue({ code: 'custom', path: ['occurrenceKey'], message: 'An occurrence requires an exact Workflow' });
  }
  if (value.occurrences !== undefined && value.occurrenceKey !== undefined) {
    context.addIssue({ code: 'custom', path: ['occurrences'], message: 'Select one occurrence or a batch of occurrences' });
  }
  if (value.includeTriggerDispositions && (!value.triggerId || Object.keys(value).some(key =>
    key !== 'triggerId' && key !== 'automationId' && key !== 'occurrenceKey' && key !== 'limit' && key !== 'includeTriggerDispositions' && key !== 'machineId'))) {
    context.addIssue({ code: 'custom', path: ['includeTriggerDispositions'], message: 'Dispositions require the first private page of an exact trigger' });
  }
  if (value.workSessionId !== undefined && value.originSessionId !== undefined) {
    context.addIssue({ code: 'custom', path: ['workSessionId'], message: 'Work Session and origin Session are mutually exclusive' });
  }
  if (value.includeActiveWaits && !value.originDiscussionId && !value.originSessionId && !value.workSessionId && !value.subject) {
    context.addIssue({ code: 'custom', path: ['includeActiveWaits'], message: 'Active waits require an exact Discussion, Session, or Triage subject' });
  }
  if (value.includeAnsweredReviews && (value.includeActiveWaits || value.invocationProvenance || value.subject)) {
    context.addIssue({ code: 'custom', path: ['includeAnsweredReviews'], message: 'Answered reviews require their own private selection' });
  }
  if (value.projection !== 'membership' && value.projection !== 'activity') return;
  for (const key of ['originDiscussionId', 'targetSessionId', 'underSessionId', 'invocationProvenance', 'includeActiveWaits', 'includeAnsweredReviews', 'subject'] as const) {
    if (value[key] !== undefined) context.addIssue({ code: 'custom', path: [key], message: 'Membership cannot select private facts' });
  }
}

export const WorkflowRunListRequestV1Schema = lazyZodSchema(() => z.extend(WorkflowRunListSelectionV1Schema, {
  /** Select exact repository sources from the authenticated Account's membership history. */
  repositoryWorkflowLookupKeys: z.optional(RepositoryWorkflowLookupKeysV1Schema),
}).check(z.superRefine((request, context) => {
  checkWorkflowRunListSelectionV1(request, context);
  if (request.repositoryWorkflowLookupKeys !== undefined && request.projection !== 'membership') {
    context.addIssue({ code: 'custom', path: ['repositoryWorkflowLookupKeys'], message: 'Repository Workflow history requires membership' });
  }
})));
export const WorkflowRunPrivateMetadataV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('available'), value: WorkflowDefinitionMetadataV1Schema }),
  z.strictObject({ kind: z.literal('repository_source_refusal'), file: z.nullable(z.string().check(z.minLength(1))) }),
  z.strictObject({ kind: z.literal('unavailable'), reason: WorkflowOperationErrorCodeV1Schema }),
]));
export type WorkflowRunPrivateMetadataV1 = z.infer<typeof WorkflowRunPrivateMetadataV1Schema>;
export const WorkflowRunCallerAccessV1Schema = lazyZodSchema(() => z.strictObject({
  canEdit: z.boolean(),
  historyOnly: z.optional(z.literal(true)),
}));
const workflowRunMembershipPrivateFields = ['assignmentEntry', 'assignmentIssueIdentifier', 'assignmentLink', 'where', 'sourceWorkflow', 'startedBy', 'heldStep', 'stepProgress', 'stepProgressCurrentness', 'answerRecording', 'outsideServiceOrigins', 'startWaitReason', 'usageSummary'] as const satisfies readonly (keyof WorkflowRunSummaryV1)[];

/** Project a trusted, possibly opened Run row to the public membership contract. */
export function projectWorkflowRunMembershipV1(run: WorkflowRunSummaryV1): Omit<WorkflowRunSummaryV1, typeof workflowRunMembershipPrivateFields[number]> {
  const membership = { ...run };
  for (const key of workflowRunMembershipPrivateFields) delete membership[key];
  return membership;
}

const WorkflowMachineControlRunV1Schema = lazyZodSchema(() => z.strictObject(
  z.pick(WorkflowRunSummaryV1Schema, { id: true, ownerAccountId: true, createdAt: true, state: true }).shape,
));
const WorkflowAnsweredReviewV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  invocationId: WorkflowInvocationRecordIdSchema,
  attempt: WorkflowRunInvocationIndexV1Schema.shape.attempt,
  question: z.string(),
  choices: WorkflowWaitMetadataV1Schema.shape.choices,
  answer: StrictJsonValueSchema,
  resultSource: WorkflowReviewResultSourceV1Schema,
  completedAt: z.iso.datetime(),
}));
export type WorkflowAnsweredReviewV1 = z.infer<typeof WorkflowAnsweredReviewV1Schema>;

export const WorkflowRunListResultV1Schema: z.ZodMiniObject<{
    runs: z.ZodMiniArray<typeof WorkflowRunSummaryV1Schema>;
    projection: z.ZodMiniOptional<z.ZodMiniEnum<{ "membership": "membership"; "activity": "activity"; "machine_control": "machine_control" }>>;
    machineRuns: z.ZodMiniOptional<z.ZodMiniArray<typeof WorkflowMachineControlRunV1Schema>>;
    supportsAnotherRoundByRunId: z.ZodMiniOptional<z.ZodMiniRecord<z.ZodMiniString<string>, z.ZodMiniBoolean<boolean>>>;
    callerAccessByRunId: z.ZodMiniOptional<z.ZodMiniRecord<z.ZodMiniString<string>, typeof WorkflowRunCallerAccessV1Schema>>;
    metadataByRunId: z.ZodMiniRecord<z.ZodMiniString<string>, typeof WorkflowRunPrivateMetadataV1Schema>;
    activeWaits: z.ZodMiniOptional<z.ZodMiniArray<typeof WorkflowInvocationDetailV1Schema>>;
    answeredReviews: z.ZodMiniOptional<z.ZodMiniArray<typeof WorkflowAnsweredReviewV1Schema>>;
    answeredReviewsIncomplete: z.ZodMiniOptional<z.ZodMiniLiteral<true>>;
    triggerDispositions: z.ZodMiniOptional<z.ZodMiniArray<typeof AutomationTriggerDispositionEntryV1Schema>>;
    invocationProvenance: z.ZodMiniOptional<z.ZodMiniArray<z.ZodMiniObject<{
        index: typeof WorkflowRunInvocationIndexV1Schema;
        stepOrdinal: zMini.ZodMiniOptional<typeof WorkflowDecimalV1Schema>;
        notificationCondition: zMini.ZodMiniOptional<typeof WorkflowNotificationConditionV1Schema>;
    }, z.core.$strict>>>;
    nextCursor: zMini.ZodMiniOptional<typeof CursorSchema>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  runs: z.array(WorkflowRunSummaryV1Schema),
  /** Absent means the existing complete private list projection, including readable untitled Runs. */
  projection: z.optional(z.enum(['membership', 'activity', 'machine_control'])),
  machineRuns: z.optional(z.array(WorkflowMachineControlRunV1Schema)),
  /** Private authored support opened with the page; this grants no start/control authority. */
  supportsAnotherRoundByRunId: z.optional(z.record(z.string(), z.boolean())),
  callerAccessByRunId: z.optional(z.record(z.string(), WorkflowRunCallerAccessV1Schema)),
  /** Account-private metadata opened from the accepted snapshots for this page. */
  metadataByRunId: z.record(z.string(), WorkflowRunPrivateMetadataV1Schema),
  /** Parked human waits whose content opened on this private page. */
  activeWaits: z.optional(z.array(WorkflowInvocationDetailV1Schema)),
  answeredReviews: z.optional(z.array(WorkflowAnsweredReviewV1Schema)),
  /** A Run's reviews didn't fit one response; the Run is listed and the page goes on. */
  answeredReviewsIncomplete: z.optional(z.literal(true)),
  triggerDispositions: z.optional(z.array(AutomationTriggerDispositionEntryV1Schema).check(z.maxLength(DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1))),
  /** Only requested private display facts; no invocation history, output or recovery content. */
  invocationProvenance: z.optional(z.array(z.strictObject({ index: WorkflowRunInvocationIndexV1Schema,
    stepOrdinal: zMini.optional(WorkflowDecimalV1Schema),
    notificationCondition: zMini.optional(WorkflowNotificationConditionV1Schema),
  }))),
  nextCursor: zMini.optional(CursorSchema),
}).check(z.superRefine((value, context) => {
  if (value.projection === 'machine_control') {
    if (!value.machineRuns || value.runs.length > 0 || Object.keys(value.metadataByRunId).length > 0
      || value.supportsAnotherRoundByRunId || value.callerAccessByRunId || value.invocationProvenance) {
      context.addIssue({ code: 'custom', message: 'Machine control carries only Machine control rows' });
    }
  } else if (value.machineRuns !== undefined) {
    context.addIssue({ code: 'custom', message: 'Machine control rows require their own projection' });
  }
  if (value.projection === 'membership') {
    if (Object.keys(value.metadataByRunId).length > 0 || Object.keys(value.supportsAnotherRoundByRunId ?? {}).length > 0
      || Object.keys(value.callerAccessByRunId ?? {}).length > 0 || (value.invocationProvenance?.length ?? 0) > 0) {
      context.addIssue({ code: 'custom', message: 'Membership does not carry private sidecars' });
    }
    for (const [index, run] of value.runs.entries()) {
      for (const key of workflowRunMembershipPrivateFields) {
        if (run[key] !== undefined) context.addIssue({ code: 'custom', path: ['runs', index, key], message: 'Membership does not carry opened private facts' });
      }
    }
  }
  for (const [index, run] of value.runs.entries()) {
    if (run.assignmentEntry !== undefined && (value.projection !== undefined || run.origin.kind !== 'automation')) {
      context.addIssue({ code: 'custom', path: ['runs', index, 'assignmentEntry'], message: 'Assignment entries require a private Automation Run' });
    }
    if (run.assignmentIssueIdentifier !== undefined && run.assignmentEntry === undefined) {
      context.addIssue({ code: 'custom', path: ['runs', index, 'assignmentIssueIdentifier'], message: 'An assignment identifier requires an issue address' });
    }
    if (run.assignmentLink !== undefined && (value.projection !== undefined || run.state !== 'succeeded' || run.origin.kind !== 'automation')) {
      context.addIssue({ code: 'custom', path: ['runs', index, 'assignmentLink'], message: 'Assignment links require a successful private Automation Run' });
    }
  }
  const pageRunIds = new Set(value.runs.map((run) => run.id));
  for (const [index, wait] of (value.activeWaits ?? []).entries()) {
    if (!pageRunIds.has(wait.index.runId) || wait.index.lifecycle !== 'waiting_for_review' || wait.progress.blockKind !== 'wait') {
      context.addIssue({ code: 'custom', path: ['activeWaits', index], message: 'A parked wait must belong to a Run in the same page' });
    }
  }
  if (value.triggerDispositions !== undefined && value.projection !== undefined) {
    context.addIssue({ code: 'custom', path: ['triggerDispositions'], message: 'Dispositions require a private Run page' });
  }
  if (value.activeWaits !== undefined && value.projection !== undefined) {
    context.addIssue({ code: 'custom', path: ['activeWaits'], message: 'Active waits require a private Run page' });
  }
  if (value.answeredReviewsIncomplete && value.answeredReviews === undefined) {
    context.addIssue({ code: 'custom', path: ['answeredReviewsIncomplete'], message: 'Only answered reviews can be incomplete' });
  }
  if (value.answeredReviews !== undefined && (value.projection !== undefined
    || value.answeredReviews.some(review => !pageRunIds.has(review.runId) || review.resultSource.kind !== 'human'))) {
    context.addIssue({ code: 'custom', path: ['answeredReviews'], message: 'A human review must belong to a Run in the same private page' });
  }
  for (const [index, fact] of (value.invocationProvenance ?? []).entries()) {
    if (!pageRunIds.has(fact.index.runId)) context.addIssue({ code: "custom",
      path: ['invocationProvenance', index], message: 'Provenance must belong to a Run in the same page' });
  }
  for (const runId of Object.keys(value.metadataByRunId)) {
    if (!pageRunIds.has(runId)) {
      context.addIssue({
        code: "custom",
        path: ['metadataByRunId', runId],
        message: 'Workflow Run metadata must belong to a Run in the same page',
      });
    }
  }
  for (const runId of Object.keys(value.supportsAnotherRoundByRunId ?? {})) {
    if (!pageRunIds.has(runId)) context.addIssue({ code: 'custom', path: ['supportsAnotherRoundByRunId', runId],
      message: 'Continuation support must belong to a Run in the same page' });
  }
  for (const runId of Object.keys(value.callerAccessByRunId ?? {})) {
    if (!pageRunIds.has(runId)) context.addIssue({ code: 'custom', path: ['callerAccessByRunId', runId],
      message: 'Caller access must belong to a Run in the same page' });
  }
})));
/** Canonical trigger kinds whose admitted Runs participate in retained Activity Events. */
export const WORKFLOW_ACTIVITY_TRIGGER_KINDS_V1 = ['runLifecycle', 'sessionLifecycle', 'pluginEvent'] as const;

/** Only retained Event subjects and their started Runs need names. */
export function workflowActivityDisplayRunIdsV1(runs: readonly WorkflowRunSummaryV1[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const run of runs) {
    const cause = run.origin.kind === 'automation' ? run.origin.cause : undefined;
    if (cause?.kind === 'trigger' && cause.triggerKind === 'runLifecycle') {
      ids.add(run.id);
      if (cause.evidence.source.kind === 'workflow_run') ids.add(cause.evidence.source.runId);
    } else if (cause?.kind === 'trigger' && (WORKFLOW_ACTIVITY_TRIGGER_KINDS_V1 as readonly string[]).includes(cause.triggerKind)
      || isTerminalAutomationRunStateV3(run.state) && run.finishedAt) {
      ids.add(run.id);
    }
  }
  return ids;
}

export const WorkflowActivityListRequestV1Schema = lazyZodSchema(() => z.extend(z.omit(z.strictObject(WorkflowRunListRequestV1Schema.shape), {
  projection: true, originDiscussionId: true, targetSessionId: true, underSessionId: true, invocationProvenance: true, includeActiveWaits: true, includeAnsweredReviews: true, subject: true,
  repositoryWorkflowLookupKeys: true, workSessionId: true, includeAssignmentLinks: true, order: true,
}), { includeRunDisplay: z.optional(z.boolean()) }));
export const WorkflowActivityListResultV1Schema: z.ZodMiniObject<{
    retained: typeof WorkflowRunListResultV1Schema;
    live: z.ZodMiniObject<{
        kind: z.ZodMiniLiteral<"unavailable">;
        reason: z.ZodMiniLiteral<"ui_local_only">;
    }, z.core.$strict>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  retained: WorkflowRunListResultV1Schema.check(z.refine(page => page.projection === 'membership' || page.projection === 'activity', {
    message: 'Activity requires an activity or membership projection',
  })),
  live: z.strictObject({ kind: z.literal('unavailable'), reason: z.literal('ui_local_only') }),
}));

export type WorkflowRunEditResultV1 = z.infer<typeof WorkflowRunEditResultV1Schema>;

export const WorkflowRunGetRequestV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  /** Scope readers need the accepted frame, without opening usage history. */
  includeUsage: z.optional(z.boolean()),
  includeEditableSteps: z.optional(z.boolean()),
  /** Details that inspect run inputs can opt into the values sealed at admission. */
  includeTriggerEventValues: z.optional(z.boolean()),
  /** Read the title sealed for display separately from the accepted program. */
  includeDisplayMetadata: z.optional(z.boolean()),
}));
export const WorkflowRunReadStateSetRequestV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  revision: z.number().check(z.int(), z.nonnegative()),
  failedAt: z.string().check(z.iso.datetime()),
}));
export const WorkflowRunReadStateSetResultV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  attentionSeenFailureAt: z.nullable(z.string().check(z.iso.datetime())),
}));
const RepositoryWorkflowLookupKeysV1Schema = lazyZodSchema(() => z.array(RepositoryWorkflowLookupKeyV1Schema).check(z.superRefine((keys, context) => {
  if (new Set(keys).size !== keys.length) context.addIssue({ code: 'custom', message: 'Duplicate repository Workflow lookup keys' });
})));
const WorkflowRunRepositorySummariesRequestV1Schema = lazyZodSchema(() => z.strictObject({
  repositoryWorkflowLookupKeys: RepositoryWorkflowLookupKeysV1Schema,
  repositoryPredecessorKeys: z.optional(z.partialRecord(RepositoryWorkflowLookupKeyV1Schema, z.array(RepositoryWorkflowLookupKeyV1Schema))),
}));
export type WorkflowRunRepositorySummariesRequestV1 = z.infer<typeof WorkflowRunRepositorySummariesRequestV1Schema>;
const sourceSummariesRequestShape = () => ({
  sourceArtifactIds: z.array(WorkflowDefinitionIdV1Schema).check(z.superRefine((ids, context) => {
    if (new Set(ids).size !== ids.length) context.addIssue({ code: "custom", message: 'Duplicate source artifacts' });
  })),
  recent: PositivePagePreferenceSchema,
});
const automationSummariesRequestShape = () => ({
  automationIds: z.array(asProtocolZod(AutomationIdV1Schema)).check(z.superRefine((ids, context) => {
    if (new Set(ids).size !== ids.length) context.addIssue({ code: 'custom', message: 'Duplicate Automations' });
  })),
});
export const WorkflowRunSourceSummariesRequestV1Schema = lazyZodSchema(() => z.strictObject(sourceSummariesRequestShape()));
export const WorkflowRunAutomationSummariesRequestV1Schema = lazyZodSchema(() => z.strictObject(automationSummariesRequestShape()));
export const WorkflowRunCombinedSummariesRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...sourceSummariesRequestShape(),
  ...automationSummariesRequestShape(),
}));
export type WorkflowRunCombinedSummariesRequestV1 = z.infer<typeof WorkflowRunCombinedSummariesRequestV1Schema>;
export const WorkflowRunAddressedSummariesRequestV1Schema = lazyZodSchema(() => z.strictObject({
  runIds: z.array(WorkflowRunIdV1Schema).check(z.refine(ids => new Set(ids).size === ids.length, 'Duplicate Runs')),
  cursor: z.optional(CursorSchema),
}));
export type WorkflowRunAddressedSummariesRequestV1 = z.infer<typeof WorkflowRunAddressedSummariesRequestV1Schema>;
export function workflowRunSummariesRequireAccountContentV1(input: unknown): boolean {
  return typeof input === 'object' && input !== null && ('runIds' in input || 'repositoryWorkflows' in input);
}
/** What Home answers. A repository Workflow reaches it only as a lookup key; a request that names files is refused here. */
export const WorkflowRunListResultV1Reader = answerReader(WorkflowRunListResultV1Schema);

export const WorkflowRunSummariesRequestV1Schema = lazyZodSchema(() => z.union([
  WorkflowRunSourceSummariesRequestV1Schema, WorkflowRunAutomationSummariesRequestV1Schema, WorkflowRunCombinedSummariesRequestV1Schema,
  WorkflowRunAddressedSummariesRequestV1Schema,
  WorkflowRunRepositorySummariesRequestV1Schema,
]));
export type WorkflowRunSummariesRequestV1 = z.infer<typeof WorkflowRunSummariesRequestV1Schema>;
const RepositoryWorkflowRunSourceV1Schema = lazyZodSchema(() => z.strictObject({
  projectIdentity: QualifiedProjectKeyV1Schema.shape.projectKey,
  /** Null while the checkout is detached: no Run is remembered for it. */
  branch: z.nullable(z.string().check(z.minLength(1))),
  normalizedRef: WorkflowRepositoryRefV1Schema,
}));
const WorkflowRunListActionRequestV1Schema = lazyZodSchema(() => z.extend(WorkflowRunListSelectionV1Schema, {
  repositoryWorkflows: z.optional(z.array(RepositoryWorkflowRunSourceV1Schema)),
}).check(z.superRefine((request, context) => {
  checkWorkflowRunListSelectionV1(request, context);
  if (request.repositoryWorkflows !== undefined && request.projection !== 'membership') {
    context.addIssue({ code: 'custom', path: ['repositoryWorkflows'], message: 'Repository Workflow history requires membership' });
  }
})));

type WorkflowRunListActionResultShapeV1 = typeof WorkflowRunListResultV1Schema.shape & {
  repositoryWorkflowIndexByRunId: z.ZodMiniOptional<z.ZodMiniRecord<typeof WorkflowRunIdV1Schema, z.ZodMiniNumber<number>>>;
};

const WorkflowRunListActionResultV1Schema: z.ZodMiniObject<WorkflowRunListActionResultShapeV1, z.core.$strict> = lazyZodSchema(() =>
  z.safeExtend(WorkflowRunListResultV1Schema, {
    /** Input ordinal of the file that an opaque repository key selected for each Run. */
    repositoryWorkflowIndexByRunId: z.optional(z.record(WorkflowRunIdV1Schema, z.number().check(z.int(), z.nonnegative()))),
  }).check(z.superRefine((page, context) => {
    const indices = page.repositoryWorkflowIndexByRunId;
    if (indices !== undefined && (page.projection !== 'membership'
      || Object.keys(indices).length !== page.runs.length || page.runs.some(run => !Object.hasOwn(indices, run.id)))) {
      context.addIssue({ code: 'custom', path: ['repositoryWorkflowIndexByRunId'], message: 'Repository files must match the Runs in a membership page' });
    }
  })),
);

const WorkflowRunSummariesActionRequestV1Schema = lazyZodSchema(() => z.union([
  WorkflowRunSummariesRequestV1Schema,
  /** Repository files as a person names them. The Account's own device makes the lookup keys before Home is asked. */
  z.strictObject({ repositoryWorkflows: z.array(RepositoryWorkflowRunSourceV1Schema) }),
]));
const WorkflowRunRecentSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema, state: WorkflowRunStateV1Schema,
  workflowCustodyState: WorkflowRunSummaryV1Schema.shape.workflowCustodyState,
  hasFailedSteps: WorkflowRunSummaryV1Schema.shape.hasFailedSteps,
  attentionRequired: z.boolean(), failureUnseen: z.boolean(), invocationAttentionRequired: z.boolean(),
}));
const sourceSummariesResultShape = () => ({
  summaries: z.array(z.strictObject({
    sourceArtifactId: WorkflowDefinitionIdV1Schema,
    lastRun: z.nullable((<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowRunRecentSummaryV1Schema, { canEdit: z.boolean(), createdAt: z.string().check(z.iso.datetime()), startedAt: z.string().check(z.iso.datetime()), finishedAt: z.nullable(z.string().check(z.iso.datetime())) }))),
    recent: z.array(WorkflowRunRecentSummaryV1Schema),
    lastSuccessfulRunId: z.optional(WorkflowRunIdV1Schema),
    needsYouCount: z.number().check(z.int(), z.nonnegative(), z.int()),
    needsYouRunId: zMini.nullable(WorkflowRunIdV1Schema),
  })),
  remainingSourceArtifactIds: z.array(WorkflowDefinitionIdV1Schema),
});
const automationSummariesResultShape = () => ({
  automationSummaries: z.array(z.strictObject({
    automationId: asProtocolZod(AutomationIdV1Schema),
    lastRun: z.nullable(WorkflowRunLastStartedSummaryV1Schema),
  })),
  remainingAutomationIds: z.array(asProtocolZod(AutomationIdV1Schema)),
});
export const WorkflowRunSourceSummariesResultV1Schema = lazyZodSchema(() => z.strictObject(sourceSummariesResultShape()));
export type WorkflowRunSourceSummariesResultV1 = z.infer<typeof WorkflowRunSourceSummariesResultV1Schema>;
export const WorkflowRunAutomationSummariesResultV1Schema = lazyZodSchema(() => z.strictObject(automationSummariesResultShape()));
export type WorkflowRunAutomationSummariesResultV1 = z.infer<typeof WorkflowRunAutomationSummariesResultV1Schema>;
export const WorkflowRunCombinedSummariesResultV1Schema = lazyZodSchema(() => z.strictObject({
  ...sourceSummariesResultShape(),
  ...automationSummariesResultShape(),
}));
export type WorkflowRunCombinedSummariesResultV1 = z.infer<typeof WorkflowRunCombinedSummariesResultV1Schema>;
const testSummaryFailureFields = () => ({
  errorCode: z.optional(z.string().check(z.minLength(1))),
  /** Private authored content, projected only after opening the accepted definition. */
  failedStepTitle: z.optional(z.string().check(z.minLength(1))),
  /** The record of that step, also when it has no title. */
  failedStepInvocationId: z.optional(WorkflowInvocationRecordIdSchema),
  /** The control that step couldn't find, or found more than once, when a repair can name another one. Private like the title. */
  missingControl: z.optional(z.strictObject({ locator: WorkflowLocatorV1Schema, ambiguous: z.boolean() })),
});
const WorkflowSuiteMemberResultV1Schema = lazyZodSchema(() => z.strictObject({
  workflowRef: WorkflowDefinitionRefV1StringSchema,
  repositorySource: z.optional(WorkflowSuiteRepositorySourceV1Schema),
  blockId: WorkflowBlockIdSchema,
  /** Outermost to innermost iteration, using the retained zero-based index. */
  row: z.optional(z.array(z.strictObject({ blockId: WorkflowBlockIdSchema, index: z.number().check(z.int(), z.nonnegative()) }))),
  outcome: WorkflowTestOutcomeV1Schema,
  ...testSummaryFailureFields(),
  /** The current attempt, absent for a test the Run never entered. */
  invocationId: z.optional(WorkflowInvocationRecordIdSchema),
  at: z.string().check(z.iso.datetime()),
}));
export type WorkflowSuiteMemberResultV1 = z.infer<typeof WorkflowSuiteMemberResultV1Schema>;
export const WorkflowRunAddressedSummariesResultV1Schema = lazyZodSchema(() => z.strictObject({
  runSummaries: z.array(z.strictObject({
    runId: WorkflowRunIdV1Schema,
    purpose: z.optional(WorkflowDefinitionPurposeV1Schema),
    outcome: z.optional(WorkflowTestOutcomeV1Schema),
    ...testSummaryFailureFields(),
    /** When a finished test or suite ended. */
    at: z.optional(z.string().check(z.iso.datetime())),
    /** Whose Run it is and what started it, for a Run of an Automation: its page is addressed by them. */
    origin: z.optional(WorkflowRunSummaryV1Schema.shape.origin),
    ownerAccountId: z.optional(WorkflowRunSummaryV1Schema.shape.ownerAccountId),
    /** The accepted checkout for repository members of a suite, including saved suites. */
    workspaceRefId: WorkflowWorkspaceDescriptorV1Schema.shape.workspaceRefId,
    memberResults: z.optional(z.array(WorkflowSuiteMemberResultV1Schema)),
  })),
  nextCursor: z.optional(CursorSchema),
}));
export type WorkflowRunAddressedSummariesResultV1 = z.infer<typeof WorkflowRunAddressedSummariesResultV1Schema>;
const RepositoryWorkflowLastRunV1Schema = lazyZodSchema(() => z.nullable(z.strictObject({
  runId: WorkflowRunIdV1Schema,
  state: WorkflowRunStateV1Schema,
  errorCode: z.nullable(z.string()),
})));
export const WorkflowRunRepositorySummariesResultV1Schema = lazyZodSchema(() => z.strictObject({
  repositorySummaries: z.array(z.strictObject({
    repositoryWorkflowLookupKey: RepositoryWorkflowLookupKeyV1Schema,
    lastRun: RepositoryWorkflowLastRunV1Schema,
  })),
  remainingRepositoryWorkflowLookupKeys: z.array(RepositoryWorkflowLookupKeyV1Schema),
}));
export type WorkflowRunRepositorySummariesResultV1 = z.infer<typeof WorkflowRunRepositorySummariesResultV1Schema>;
export const WorkflowRunSummariesResultV1Schema = lazyZodSchema(() => z.union([
  WorkflowRunSourceSummariesResultV1Schema, WorkflowRunAutomationSummariesResultV1Schema, WorkflowRunCombinedSummariesResultV1Schema,
  WorkflowRunAddressedSummariesResultV1Schema,
  WorkflowRunRepositorySummariesResultV1Schema,
]));
export type WorkflowRunSummariesResultV1 = z.infer<typeof WorkflowRunSummariesResultV1Schema>;
/** The newest settled Run of each named file, in the order asked. */
export const RepositoryWorkflowRunSummariesResultV1Schema = lazyZodSchema(() => z.strictObject({
  repositoryWorkflowSummaries: z.array(z.strictObject({
    ...RepositoryWorkflowRunSourceV1Schema.shape, lastRun: RepositoryWorkflowLastRunV1Schema,
  })),
}));
export type RepositoryWorkflowRunSummariesResultV1 = z.infer<typeof RepositoryWorkflowRunSummariesResultV1Schema>;
const WorkflowRunSummariesActionResultV1Schema = lazyZodSchema(() => z.union([
  WorkflowRunSummariesResultV1Schema, RepositoryWorkflowRunSummariesResultV1Schema,
]));
const WorkflowRunRepeatSettingsV1Schema = z.optional(z.strictObject({
  repeatExactly: z.literal(false),
  firstRevision: z.literal(0),
  lastRevision: z.number().check(z.int(), z.minimum(1)),
}));
const WorkflowRunAcceptedCloudContextV1Schema = lazyZodSchema(() => z.strictObject({
  repeatSettings: WorkflowRunRepeatSettingsV1Schema,
  startedBy: WorkflowRunStartedByV1Schema,
  source: WorkflowAcceptedAutomationSourceV1Schema,
  metadata: z.optional(WorkflowDefinitionMetadataV1Schema),
  inputs: WorkflowInputsV1Schema,
  machineId: z.null(),
  executionTarget: z.null(),
  workspaceTarget: z.null(),
  roleOverrides: z.optional(WorkflowRoleOverridesV1Schema),
  materializedLeaves: z.array(WorkflowMaterializedLeafV1Schema),
  frozenChildren: WorkflowFrozenChildrenV1Schema,
}));
const WorkflowRunAcceptedSubjectV1Schema = z.optional(asProtocolZod(TriageEntryRefV1Schema));
export const WorkflowRunAcceptedContextV1Schema: z.ZodMiniUnion<readonly [
    z.ZodMiniObject<{
        startedBy: typeof WorkflowRunStartedByV1Schema;
        source: typeof WorkflowAcceptedAutomationSourceV1Schema;
        metadata: zMini.ZodMiniOptional<typeof WorkflowDefinitionMetadataV1Schema>;
        inputs: typeof WorkflowInputsV1Schema;
        morningDigestSpan: zMini.ZodMiniOptional<typeof WorkflowMorningDigestSpanV1Schema>;
        testSelection: zMini.ZodMiniOptional<typeof WorkflowAcceptedTestSelectionV1Schema>;
        repeatSettings: typeof WorkflowRunRepeatSettingsV1Schema;
        pullRequestPublication: zMini.ZodMiniOptional<typeof WorkflowPullRequestPublicationDiagnosticV1Schema>;
        locatorRepairSearch: zMini.ZodMiniOptional<typeof WorkflowLocatorRepairSearchDiagnosticV1Schema>;
        subject: typeof WorkflowRunAcceptedSubjectV1Schema;
        machineId: typeof WorkflowMachineIdV1Schema;
        executionTarget: typeof WorkflowRunExecutionTargetV1Schema;
        roleOverrides: zMini.ZodMiniOptional<typeof WorkflowRoleOverridesV1Schema>;
        materializedLeaves: z.ZodMiniArray<typeof WorkflowMaterializedLeafV1Schema>;
        frozenChildren: typeof WorkflowFrozenChildrenV1Schema;
        workspaceTarget: typeof WorkflowAcceptedWorkspaceTargetV1Schema;
    }, z.core.$strict>,
    z.ZodMiniObject<{
        startedBy: typeof WorkflowRunStartedByV1Schema;
        source: z.ZodMiniUnion<readonly [typeof WorkflowAcceptedAutomationSourceV1Schema, typeof WorkflowAcceptedDirectSourceV1Schema]>;
        metadata: zMini.ZodMiniOptional<typeof WorkflowDefinitionMetadataV1Schema>;
        inputs: typeof WorkflowInputsV1Schema;
        morningDigestSpan: zMini.ZodMiniOptional<typeof WorkflowMorningDigestSpanV1Schema>;
        testSelection: zMini.ZodMiniOptional<typeof WorkflowAcceptedTestSelectionV1Schema>;
        repeatSettings: typeof WorkflowRunRepeatSettingsV1Schema;
        pullRequestPublication: zMini.ZodMiniOptional<typeof WorkflowPullRequestPublicationDiagnosticV1Schema>;
        locatorRepairSearch: zMini.ZodMiniOptional<typeof WorkflowLocatorRepairSearchDiagnosticV1Schema>;
        subject: typeof WorkflowRunAcceptedSubjectV1Schema;
        machineId: typeof WorkflowMachineIdV1Schema;
        executionTarget: typeof WorkflowRunExecutionTargetV1Schema;
        roleOverrides: zMini.ZodMiniOptional<typeof WorkflowRoleOverridesV1Schema>;
        materializedLeaves: z.ZodMiniArray<typeof WorkflowMaterializedLeafV1Schema>;
        frozenChildren: typeof WorkflowFrozenChildrenV1Schema;
        workspaceTarget: typeof WorkflowAcceptedWorkspaceTargetV1Schema;
        origin: z.ZodMiniObject<{
            kind: z.ZodMiniLiteral<"direct">;
            originSessionId: zMini.ZodMiniOptional<ReturnType<typeof preservedBoundedNfcString>>;
            discussion: z.ZodMiniOptional<typeof WorkflowDiscussionOriginV1Schema>;
        }, z.core.$strict>;
    }, z.core.$strict>,
    typeof WorkflowRunAcceptedCloudContextV1Schema,
]> = lazyZodSchema(() => z.union([
  z.strictObject({
    startedBy: WorkflowRunStartedByV1Schema,
    source: WorkflowAcceptedAutomationSourceV1Schema,
    metadata: zMini.optional(WorkflowDefinitionMetadataV1Schema),
    inputs: WorkflowInputsV1Schema,
    morningDigestSpan: z.optional(WorkflowMorningDigestSpanV1Schema),
    testSelection: z.optional(WorkflowAcceptedTestSelectionV1Schema),
    repeatSettings: WorkflowRunRepeatSettingsV1Schema,
    pullRequestPublication: z.optional(WorkflowPullRequestPublicationDiagnosticV1Schema),
    locatorRepairSearch: z.optional(WorkflowLocatorRepairSearchDiagnosticV1Schema),
    subject: WorkflowRunAcceptedSubjectV1Schema,
    machineId: WorkflowMachineIdV1Schema,
    executionTarget: WorkflowRunExecutionTargetV1Schema,
    roleOverrides: zMini.optional(WorkflowRoleOverridesV1Schema),
    materializedLeaves: z.array(WorkflowMaterializedLeafV1Schema),
    frozenChildren: WorkflowFrozenChildrenV1Schema,
    workspaceTarget: WorkflowAcceptedWorkspaceTargetV1Schema,
  }),
  z.strictObject({
    startedBy: WorkflowRunStartedByV1Schema,
    source: z.union([
      WorkflowAcceptedAutomationSourceV1Schema,
      WorkflowAcceptedDirectSourceV1Schema,
    ]),
    metadata: zMini.optional(WorkflowDefinitionMetadataV1Schema),
    inputs: WorkflowInputsV1Schema,
    morningDigestSpan: z.optional(WorkflowMorningDigestSpanV1Schema),
    testSelection: z.optional(WorkflowAcceptedTestSelectionV1Schema),
    repeatSettings: WorkflowRunRepeatSettingsV1Schema,
    pullRequestPublication: z.optional(WorkflowPullRequestPublicationDiagnosticV1Schema),
    locatorRepairSearch: z.optional(WorkflowLocatorRepairSearchDiagnosticV1Schema),
    subject: WorkflowRunAcceptedSubjectV1Schema,
    machineId: WorkflowMachineIdV1Schema,
    executionTarget: WorkflowRunExecutionTargetV1Schema,
    roleOverrides: zMini.optional(WorkflowRoleOverridesV1Schema),
    materializedLeaves: z.array(WorkflowMaterializedLeafV1Schema),
    frozenChildren: WorkflowFrozenChildrenV1Schema,
    workspaceTarget: WorkflowAcceptedWorkspaceTargetV1Schema,
    origin: z.strictObject({
      kind: z.literal('direct'),
      originSessionId: zMini.optional(preservedBoundedNfcString(191, 'Session ids')),
      discussion: z.optional(WorkflowDiscussionOriginV1Schema),
    }),
  }),
  WorkflowRunAcceptedCloudContextV1Schema,
]).check(z.superRefine((value, context) => {
  if (value.machineId !== null && value.workspaceTarget.project.machineId !== value.machineId) {
    context.addIssue({
      code: "custom",
      path: ['workspaceTarget', 'project', 'machineId'],
      message: 'Project workspace must use the immutable Run Machine',
    });
  }
})));
export type WorkflowRunAcceptedContextV1 = z.infer<typeof WorkflowRunAcceptedContextV1Schema>;
/** Read-only provenance from the Run's immutable accepted execution seed. */
export const WorkflowRunReplayV1Schema = lazyZodSchema(() => z.strictObject({
  sourceRunId: WorkflowRunIdV1Schema,
  reused: z.array(WorkflowInvocationPathV1Schema),
  reusedFailures: z.optional(z.array(WorkflowInvocationPathV1Schema)),
}));
export type WorkflowRunReplayV1 = z.infer<typeof WorkflowRunReplayV1Schema>;
const WorkflowRunEditableStepFieldsV1Schema = lazyZodSchema(() => z.enum([
  'instructions', 'engine', 'timeLimit', 'retryLimit', 'literalInputs', 'maxIterations', 'maxElapsedMs',
]));
export type WorkflowRunEditableStepFieldV1 = z.infer<typeof WorkflowRunEditableStepFieldsV1Schema>;

const WorkflowRunStructuralEditorStepV1Schema = lazyZodSchema(() => z.strictObject({
  blockId: WorkflowBlockIdSchema,
  remainingPieces: z.nullable(z.number().check(z.int(), z.nonnegative())),
}));

const WorkflowRunEditorV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('available'),
    revision: RevisionSchema,
    definition: WorkflowDefinitionV1Schema,
    omittedSteps: z.optional(z.array(WorkflowRunStructuralEditorStepV1Schema)),
    insertedSteps: z.optional(z.array(WorkflowRunStructuralEditorStepV1Schema)),
    steps: z.array(z.strictObject({
      blockId: WorkflowBlockIdSchema,
      fields: z.array(WorkflowRunEditableStepFieldsV1Schema),
      loopLimits: z.optional(z.strictObject({
        maxIterations: WorkflowLoopLimitV1Schema,
        maxElapsedMs: z.optional(WorkflowLoopLimitV1Schema),
      })),
      literalInputNames: z.optional(z.array(z.string())),
      heldEngines: z.optional(z.array(WorkflowRunEditedEngineV1Schema)),
      lastEdit: z.optional(WorkflowRunRevisionAttributionV1Schema),
      remainingPieces: z.nullable(z.number().check(z.int(), z.nonnegative())),
    })),
  }),
  z.strictObject({ kind: z.literal('unavailable'), reason: z.enum(['run_access_denied', 'ineligible_state']) }),
]));
export type WorkflowRunEditorV1 = z.infer<typeof WorkflowRunEditorV1Schema>;

export const WorkflowRunGetResultV1Schema: z.ZodMiniObject<{
    run: typeof WorkflowRunSummaryV1Schema;
    failureCause: zMini.ZodMiniOptional<typeof ActionFailureCauseV1Schema>;
    replay: zMini.ZodMiniOptional<typeof WorkflowRunReplayV1Schema>;
    testStep: zMini.ZodMiniOptional<typeof WorkflowRunTestStepCutV1Schema>;
    reviewImproveWithoutRoundLimit: zMini.ZodMiniOptional<zMini.ZodMiniLiteral<true>>;
    callerAccess: typeof WorkflowRunCallerAccessV1Schema;
    editor: zMini.ZodMiniOptional<typeof WorkflowRunEditorV1Schema>;
    definitionRevisionHistory: z.ZodMiniOptional<z.ZodMiniArray<typeof WorkflowRunRevisionHistoryEntryV1Schema>>;
    definition: typeof WorkflowDefinitionV1Schema;
    revisedDefinition: zMini.ZodMiniOptional<typeof WorkflowDefinitionV1Schema>;
    insertedStepLeaves: z.ZodMiniOptional<z.ZodMiniArray<typeof WorkflowMaterializedLeafV1Schema>>;
    acceptedContext: typeof WorkflowRunAcceptedContextV1Schema;
    triggerEventValues: zMini.ZodMiniOptional<typeof WorkflowTriggerEventValuesV1Schema>;
    displayMetadata: zMini.ZodMiniOptional<typeof WorkflowDefinitionMetadataV1Schema>;
    authoredDefinition: typeof WorkflowDefinitionV1Schema;
    checkpoint: zMini.ZodMiniNullable<typeof WorkflowCheckpointEnvelopeV1Schema>;
    result: zMini.ZodMiniOptional<typeof StrictJsonValueSchema>;
    usage: zMini.ZodMiniOptional<typeof WorkflowUsageV1Schema>;
    finalOutputInvocationId: zMini.ZodMiniOptional<typeof WorkflowInvocationRecordIdSchema>;
    finalOutputSource: z.ZodMiniOptional<z.ZodMiniObject<{
        runId: typeof WorkflowRunIdV1Schema;
        recordId: typeof WorkflowInvocationRecordIdSchema;
    }, z.core.$strict>>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  run: WorkflowRunSummaryV1Schema,
  failureCause: z.optional(ActionFailureCauseV1Schema),
  replay: z.optional(WorkflowRunReplayV1Schema),
  /** The exact cut and original attempt of an admitted private test. */
  testStep: z.optional(WorkflowRunTestStepCutV1Schema),
  /** The accepted Review owns an Improve loop that runs without a round limit. */
  reviewImproveWithoutRoundLimit: z.optional(z.literal(true)),
  /** Effective caller capabilities from the server's live Run access owner. */
  callerAccess: WorkflowRunCallerAccessV1Schema,
  editor: z.optional(WorkflowRunEditorV1Schema),
  definitionRevisionHistory: z.optional(z.array(WorkflowRunRevisionHistoryEntryV1Schema)),
  definition: WorkflowDefinitionV1Schema,
  /** Current Run structure and settings when a revision has inserted, moved or changed a step. */
  revisedDefinition: zMini.optional(WorkflowDefinitionV1Schema),
  /** Recorded Agent choices that hold now for inserted steps and for steps given another Agent, projected from retained revisions. */
  insertedStepLeaves: z.optional(z.array(WorkflowMaterializedLeafV1Schema)),
  acceptedContext: WorkflowRunAcceptedContextV1Schema,
  /** Exact qualified values selected by the accepted definition. */
  triggerEventValues: z.optional(WorkflowTriggerEventValuesV1Schema),
  displayMetadata: z.optional(WorkflowDefinitionMetadataV1Schema),
  /** Authenticated authored source before role/selection materialization; used for semantic rejoin. */
  authoredDefinition: WorkflowDefinitionV1Schema,
  checkpoint: zMini.nullable(WorkflowCheckpointEnvelopeV1Schema),
  result: zMini.optional(StrictJsonValueSchema), usage: zMini.optional(WorkflowUsageV1Schema),
  /** Authenticated producer in this Run. */
  finalOutputInvocationId: zMini.optional(WorkflowInvocationRecordIdSchema),
  /** Authenticated producer in the Run that seeded this result. */
  finalOutputSource: z.optional(z.strictObject({ runId: WorkflowRunIdV1Schema, recordId: WorkflowInvocationRecordIdSchema })),
}).check(z.superRefine((value, context) => {
  const hasResult = value.result !== undefined;
  const hasLocalProducer = value.finalOutputInvocationId !== undefined;
  const hasSourceProducer = value.finalOutputSource !== undefined;
  if (hasResult ? hasLocalProducer !== hasSourceProducer : !hasLocalProducer && !hasSourceProducer) return;
  context.addIssue({
    code: "custom",
    path: [hasResult ? (hasSourceProducer ? 'finalOutputSource' : 'finalOutputInvocationId') : 'result'],
    message: hasResult
      ? 'Workflow Run result requires exactly one producer invocation'
      : 'Workflow Run producer invocation requires a result',
  });
})));
export const WorkflowRunWaitConditionV1Schema = lazyZodSchema(() => z.enum(['terminal', 'attention', 'paused']));
export const WorkflowRunWaitConditionsV1Schema = lazyZodSchema(() => z.array(WorkflowRunWaitConditionV1Schema).check(z.minLength(1), z.refine(conditions => new Set(conditions).size === conditions.length, 'Wait conditions must be unique')));
export const WorkflowRunWaitRequestV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  conditions: z.optional(WorkflowRunWaitConditionsV1Schema),
  timeoutSeconds: z.optional(z.number().check(z.positive(), z.int())),
}));
/** Passive host sink: public summary only, including the canonical attention projection. */
export const WorkflowRunWaitSnapshotV1Schema = lazyZodSchema(() => z.strictObject({ run: WorkflowRunSummaryV1Schema }));
const WorkflowRunWaitResultBaseV1Schema = lazyZodSchema(() => z.strictObject({
  run: WorkflowRunSummaryV1Schema, result: zMini.optional(StrictJsonValueSchema),
}));
export const WorkflowRunWaitResultV1Schema: z.ZodMiniDiscriminatedUnion<[
    z.ZodMiniObject<(ReturnType<typeof z.extend<typeof WorkflowRunWaitResultBaseV1Schema, {
        observation: z.ZodMiniLiteral<"terminal">;
        matchedCondition: z.ZodMiniLiteral<"terminal">;
    }>>)['shape'], z.core.$strict>,
    z.ZodMiniObject<(ReturnType<typeof z.extend<typeof WorkflowRunWaitResultBaseV1Schema, {
        observation: z.ZodMiniLiteral<"paused">;
        matchedCondition: z.ZodMiniLiteral<"paused">;
    }>>)['shape'], z.core.$strict>,
    z.ZodMiniObject<(ReturnType<typeof z.extend<typeof WorkflowRunWaitResultBaseV1Schema, {
        observation: z.ZodMiniLiteral<"needs_attention">;
        matchedCondition: z.ZodMiniLiteral<"attention">;
    }>>)['shape'], z.core.$strict>,
    z.ZodMiniObject<(ReturnType<typeof z.extend<typeof WorkflowRunWaitResultBaseV1Schema, {
        observation: z.ZodMiniLiteral<"timeout">;
    }>>)['shape'], z.core.$strict>,
    z.ZodMiniObject<(ReturnType<typeof z.extend<typeof WorkflowRunWaitResultBaseV1Schema, {
        observation: z.ZodMiniLiteral<"not_matched_terminal">;
    }>>)['shape'], z.core.$strict>,
], "observation"> = lazyZodSchema(() => z.discriminatedUnion('observation', [
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowRunWaitResultBaseV1Schema, { observation: z.literal('terminal'), matchedCondition: z.literal('terminal') })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowRunWaitResultBaseV1Schema, { observation: z.literal('paused'), matchedCondition: z.literal('paused') })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowRunWaitResultBaseV1Schema, { observation: z.literal('needs_attention'), matchedCondition: z.literal('attention') })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowRunWaitResultBaseV1Schema, { observation: z.literal('timeout') })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(WorkflowRunWaitResultBaseV1Schema, { observation: z.literal('not_matched_terminal') })),
]));
export const WorkflowRunEditRequestV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  workCapacityShare: z.nullable(z.number().check(z.int(), z.nonnegative())),
}));
export const WorkflowRunEditResultV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowRunEditRequestV1Schema.shape,
  originSessionId: z.string().check(z.minLength(1)),
}));
const WorkflowRunUpdateOperandV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: WorkflowInvocationRecordIdSchema,
  expectedRevision: RevisionSchema,
  definition: WorkflowDefinitionV1Schema,
}));
export const WorkflowRunUpdateRequestV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  ...WorkflowRunUpdateOperandV1Schema.shape,
}));
export const WorkflowRunUpdateResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('accepted'), revision: RevisionSchema }),
  z.strictObject({ kind: z.literal('stale_revision'), revision: RevisionSchema }),
  z.strictObject({ kind: z.literal('unsupported_change') }),
  z.strictObject({ kind: z.literal('invalid_input'), issues: z.optional(z.array(WorkflowValidationIssueV1Schema)) }),
  z.strictObject({ kind: z.literal('needs_new_start'), blockId: z.optional(WorkflowBlockIdSchema) }),
  z.strictObject({ kind: z.literal('coordinator_unavailable') }),
  z.strictObject({ kind: z.literal('run_access_denied'), reason: z.optional(z.literal('credential_not_current')) }),
]));
export type WorkflowRunUpdateRequestV1 = z.infer<typeof WorkflowRunUpdateRequestV1Schema>;
export type WorkflowRunUpdateResultV1 = z.infer<typeof WorkflowRunUpdateResultV1Schema>;

export const WorkflowRunHandoverResultV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  recipientSessionId: z.string().check(z.minLength(1)),
}));
export const WorkflowRunHandoverRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowRunHandoverResultV1Schema.shape,
  expectedRecipientSessionId: z.string().check(z.minLength(1)),
}));
export const WorkflowRunPauseRequestV1Schema = lazyZodSchema(() => z.strictObject({ runId: WorkflowRunIdV1Schema, expectedRevision: RevisionSchema }));
export const WorkflowRunCancelRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowRunPauseRequestV1Schema.shape,
  /** Select Stop as the owner of this exact Machine. The receipt is content-free. */
  machineId: zMini.optional(WorkflowMachineIdV1Schema),
}));
export const WorkflowRunControlResultV1Schema = lazyZodSchema(() => z.strictObject({
  run: WorkflowRunSummaryV1Schema,
  intent: z.enum(['pause_requested', 'paused', 'resumed', 'recovery_required', 'unavailable', 'cancel_requested', 'cancelled']),
}));
export const WorkflowRunResumeResultV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowRunControlResultV1Schema.shape,
  createdByRequest: z.optional(z.literal(true)),
}));
export const WorkflowRunOwnerCancelResultV1Schema = lazyZodSchema(() => z.strictObject({
  ...WorkflowRunControlResultV1Schema.shape,
  onStop: z.optional(z.discriminatedUnion('status', [
    z.strictObject({ actionId: z.string(), status: z.literal('confirmed'), result: StrictJsonValueSchema }),
    z.strictObject({ actionId: z.string(), status: z.literal('refused'), result: StrictJsonValueSchema }),
    z.strictObject({ actionId: z.string(), status: z.literal('unconfirmed'), result: z.optional(StrictJsonValueSchema) }),
  ])),
}));
export type WorkflowRunOwnerCancelResultV1 = z.infer<typeof WorkflowRunOwnerCancelResultV1Schema>;

export const WorkflowRunCancelResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  WorkflowRunOwnerCancelResultV1Schema,
  z.strictObject({ intent: z.enum(['cancel_requested', 'cancelled']) }),
])));

export const WorkflowInvocationListRequestV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema, cursor: zMini.optional(CursorSchema), limit: z.optional(PositivePagePreferenceSchema),
  /** Null selects root slots; omission selects Run history. */
  parentRecordId: zMini.optional(zMini.nullable(WorkflowInvocationRecordIdSchema)),
  /** Direct-child history of the requested parents, including superseded attempts. */
  parentRecordIds: z.optional(z.array(WorkflowInvocationRecordIdSchema).check(z.minLength(1))),
  /** Exact history record, including a superseded logical attempt. */
  invocationId: z.optional(WorkflowInvocationRecordIdSchema),
  /** Exact history records, including superseded attempts. */
  invocationIds: z.optional(z.array(WorkflowInvocationRecordIdSchema).check(z.minLength(1))),
  /** Run history omits records whose content revision the caller already holds. */
  knownContentRevisions: z.optional(z.record(WorkflowInvocationRecordIdSchema, WorkflowDecimalV1Schema)),
  /** Newest attempt of one direct-member slot. */
  memberOrdinal: z.optional(WorkflowDecimalV1Schema),
  lifecycles: z.optional(z.array(WorkflowInvocationLifecycleV1Schema).check(z.minLength(1))),
  /** Omit only the already-opened bodies, retaining all selected page indices. */
  knownProgressRevisions: z.optional(z.record(WorkflowInvocationRecordIdSchema, WorkflowDecimalV1Schema)),
  /** Open the Run's accepted edit history alongside the invocation page. */
  includeDefinitionRevisions: z.optional(z.boolean()),
  /** Open private progress beside the selected indices, without recovery-detail reads. */
  includeContent: z.optional(z.boolean()),
}).check(z.superRefine((value, context) => {
  const exactSelection = value.invocationId !== undefined || value.invocationIds !== undefined;
  if (value.knownProgressRevisions !== undefined && value.includeContent !== true) {
    context.addIssue({ code: "custom", path: ['knownProgressRevisions'], message: 'Known progress revisions require a content page' });
  }
  if (value.knownContentRevisions !== undefined && (value.parentRecordId !== undefined || value.parentRecordIds !== undefined
    || exactSelection || value.memberOrdinal !== undefined || value.lifecycles !== undefined)) {
    context.addIssue({ code: "custom", path: ['knownContentRevisions'], message: 'Known revisions select unfiltered Run history' });
  }
  if (value.memberOrdinal !== undefined && value.parentRecordId === undefined) {
    context.addIssue({ code: "custom", path: ['memberOrdinal'], message: 'A member slot requires its parent' });
  }
  if (value.parentRecordIds !== undefined && (value.parentRecordId !== undefined || value.memberOrdinal !== undefined)) {
    context.addIssue({ code: "custom", path: ['parentRecordIds'], message: 'Batched child history cannot select another window' });
  }
  if (exactSelection && ((value.invocationId !== undefined && value.invocationIds !== undefined)
    || value.parentRecordId !== undefined || value.parentRecordIds !== undefined || value.memberOrdinal !== undefined || value.lifecycles !== undefined)) {
    context.addIssue({ code: "custom", path: [value.invocationIds === undefined ? 'invocationId' : 'invocationIds'],
      message: 'An exact selection requires one invocation selector' });
  }
})));
export const WorkflowInvocationListResultV1Schema: z.ZodMiniObject<{
    invocations: z.ZodMiniArray<typeof WorkflowRunInvocationIndexV1Schema>;
    nextCursor: zMini.ZodMiniOptional<typeof CursorSchema>;
    parentRevision: typeof RevisionSchema;
    invocationDetails: z.ZodMiniOptional<z.ZodMiniArray<typeof WorkflowInvocationDetailV1Schema>>;
    definitionRevisionHistory: z.ZodMiniOptional<z.ZodMiniArray<typeof WorkflowRunRevisionHistoryEntryV1Schema>>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  invocations: z.array(WorkflowRunInvocationIndexV1Schema), nextCursor: zMini.optional(CursorSchema), parentRevision: RevisionSchema,
  /** Present for a content page, with matching known revisions omitted. */
  invocationDetails: z.optional(z.array(WorkflowInvocationDetailV1Schema)),
  definitionRevisionHistory: z.optional(z.array(WorkflowRunRevisionHistoryEntryV1Schema)),
}));

export const WorkflowInvocationListResultV1Reader = answerReader(WorkflowInvocationListResultV1Schema);

export const WorkflowInvocationGetRequestV1Schema = lazyZodSchema(() => z.strictObject({ runId: WorkflowRunIdV1Schema, invocationId: WorkflowInvocationRecordIdSchema }));
export const WorkflowInvocationGetResultV1Schema: z.ZodMiniObject<{
    invocation: typeof WorkflowInvocationDetailV1Schema;
    discussionResultDelivery: z.ZodMiniOptional<typeof WorkflowDiscussionResultDeliveryV1Schema>;
    film: z.ZodMiniOptional<typeof WorkflowInvocationFilmV1Schema>;
    suiteAnswerRecording: z.ZodMiniOptional<typeof WorkflowSuiteAnswerRecordingResultV1Schema>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  invocation: WorkflowInvocationDetailV1Schema,
  film: z.optional(WorkflowInvocationFilmV1Schema),
  suiteAnswerRecording: z.optional(WorkflowSuiteAnswerRecordingResultV1Schema),
  /** Opened from this Run's accepted snapshot, never inferred from origin or caller content. */
  discussionResultDelivery: z.optional(WorkflowDiscussionResultDeliveryV1Schema),
}));
export const WorkflowInvocationRetryResultV1Schema = lazyZodSchema(() => z.strictObject({
  run: WorkflowRunSummaryV1Schema, invocation: WorkflowRunInvocationIndexV1Schema,
  disposition: z.enum(['accepted', 'ineligible', 'conflict']),
  createdByRequest: z.optional(z.literal(true)),
}));
const workflowReviewTargetV1Shape = () => ({
  runId: WorkflowRunIdV1Schema,
  invocation: WorkflowInvocationRefV1Schema,
  expectedContentRevision: WorkflowDecimalV1Schema,
});
export const WorkflowInvocationPublishDraftRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...workflowReviewTargetV1Shape(), value: StrictJsonValueSchema,
}));
export const WorkflowInvocationPublishDraftResultV1Schema: typeof WorkflowInvocationGetResultV1Schema = WorkflowInvocationGetResultV1Schema;
export const WorkflowInvocationCompleteReviewRequestV1Schema = lazyZodSchema(() => z.discriminatedUnion('mode', [
  z.strictObject({ ...workflowReviewTargetV1Shape(), mode: z.literal('use_result'),
    value: zMini.optional(StrictJsonValueSchema), followUp: zMini.optional(WorkflowReviewFollowUpV1Schema), note: z.optional(z.string()),
    update: z.optional(WorkflowRunUpdateOperandV1Schema) }),
  z.strictObject({ ...workflowReviewTargetV1Shape(), mode: z.literal('generate'),
    acknowledgeUncertainPriorEffects: z.optional(z.literal(true)) }),
  z.strictObject({ ...workflowReviewTargetV1Shape(), mode: z.literal('withdraw') }),
]));
export const WorkflowInvocationCompleteReviewResultV1Schema = lazyZodSchema(() => z.strictObject({
  run: WorkflowRunSummaryV1Schema, invocation: WorkflowRunInvocationIndexV1Schema,
  disposition: z.enum(['completed', 'generation_requested']),
}));
export const WorkflowRunDeleteRequestV1Schema = WorkflowRunPauseRequestV1Schema;
export const WorkflowRunDeleteResultV1Schema = lazyZodSchema(() => z.strictObject({ deleted: z.literal(true), runId: WorkflowRunIdV1Schema }));

export const WorkflowDefinitionListRequestV1Schema = lazyZodSchema(() => z.strictObject({
  cursor: zMini.optional(CursorSchema), limit: z.optional(PositivePagePreferenceSchema),
  /** Add the selected checkout to the first saved-library page. */
  includeRepo: z.optional(z.boolean()),
  /** List the selected checkout without reading the saved library. */
  repositoryOnly: z.optional(z.boolean()),
  /** Exact saved identity, including retained non-UUID Artifact ids. */
  definitionId: z.optional(WorkflowDefinitionIdV1Schema),
  /** Exact saved identities, with the same selection supplied on continuation. */
  definitionIds: z.optional(z.array(WorkflowDefinitionIdV1Schema)),
  /** Exact saved/plugin demand does not traverse the saved-definition collection. */
  workflow: z.optional(WorkflowDefinitionRefV1StringSchema.check(z.refine(value => {
    const ref = parseWorkflowDefinitionRefV1(value);
    return ref?.kind === 'artifact' || ref?.kind === 'plugin';
  }))),
}).check(z.refine(value => {
  if (value.repositoryOnly) {
    return !value.includeRepo && value.cursor === undefined && value.limit === undefined
      && value.definitionId === undefined && value.definitionIds === undefined && value.workflow === undefined;
  }
  if (value.definitionIds !== undefined) {
    return value.workflow === undefined && value.definitionId === undefined && !value.includeRepo;
  }
  return (value.workflow === undefined && value.definitionId === undefined)
    || (value.cursor === undefined && value.limit === undefined && !value.includeRepo
      && (value.workflow === undefined || value.definitionId === undefined));
})));
export const WorkflowRepositoryConsentV1Schema = lazyZodSchema(() => z.enum(['trusted', 'review_required', 'changed_since_approved']));
export function resolveWorkflowRepositoryConsentV1(savedDigest: string | undefined, digest: string): z.infer<typeof WorkflowRepositoryConsentV1Schema> {
  if (savedDigest === undefined) return 'review_required';
  return savedDigest === digest ? 'trusted' : 'changed_since_approved';
}

const WorkflowListedRepositoryLocationV1Schema = lazyZodSchema(() => z.strictObject({
  branch: z.string().check(z.minLength(1)), checkout: z.nonoptional(WorkflowRepositorySourceLocationV1Schema.shape.checkout),
}));
export type WorkflowListedRepositoryLocationV1 = z.infer<typeof WorkflowListedRepositoryLocationV1Schema>;
const workflowRepositoryIdentityFields = () => ({ workflow: WorkflowRepositoryRefV1Schema, path: WorkflowRepositoryPathV1Schema });
const workflowRepositoryReceiptFields = () => ({ ...workflowRepositoryIdentityFields(), digest: WorkflowRepositoryDigestV1Schema,
  consent: WorkflowRepositoryConsentV1Schema });
export const WorkflowRepositoryDefinitionSummaryV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ ...workflowRepositoryReceiptFields(), status: z.literal('available'),
    purpose: z.optional(WorkflowDefinitionPurposeV1Schema), savedFrom: z.optional(WorkflowSavedFromV1Schema),
    title: z.optional(WorkflowDefinitionMetadataV1Schema.shape.title) }),
  z.strictObject({ ...workflowRepositoryIdentityFields(), status: z.literal('invalid'), failure: WorkflowDocumentParseFailureV1Schema }),
  z.strictObject({ ...workflowRepositoryIdentityFields(), status: z.literal('unavailable'), errorCode: z.string() }),
]));
const WorkflowDefinitionLibraryHeaderV1Schema = lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(WorkflowDefinitionArtifactHeaderV1Schema, {
  ownerAccountId: z.optional(z.string().check(z.minLength(1))), access: zMini.optional(ArtifactCallerAccessV1Schema),
  owner: ArtifactHttpReadV1Schema.shape.owner, ownerDisplayName: ArtifactHttpReadV1Schema.shape.ownerDisplayName,
  /** Effective direct Team grants visible to the admitted caller; absent on older readers. */
  sharedTeamIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  /** Opened owner-private provenance, never attribution from the stored shared header. */
  savedBy: zMini.optional(WorkflowDefinitionSavedByV1Schema),
  /** Ordering fact from the admitted Artifact page; never requires a detail read. */
  updatedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  triggers: z.array(WorkflowTriggerSummaryInputV1Schema),
  /** Summary enrichment failed; empty trigger facts are unknown, not proof of no triggers. */
  triggerSummaryErrorCode: z.optional(WorkflowOperationErrorCodeV1Schema),
  /** Earliest enabled occurrence supplied by the Automation scheduler, never calculated by a reader. */
  nextRunAt: z.nullable(z.number().check(z.int(), z.nonnegative(), z.int())),
})));
export const WorkflowDefinitionListResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({ definitions: z.array(z.discriminatedUnion('contentStatus', [
  (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(WorkflowDefinitionLibraryHeaderV1Schema, { contentStatus: z.literal('available'), stepCount: z.number().check(z.int(), z.nonnegative(), z.int()), destinations: zMini.optional(WorkflowDestinationsV1Schema) })),
  (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(WorkflowDefinitionLibraryHeaderV1Schema, { contentStatus: z.literal('unavailable'), stepCount: z.null(),
    revision: zMini.nullable(WorkflowArtifactRevisionV1Schema), metadata: zMini.nullable(WorkflowDefinitionMetadataV1Schema),
    contentUnavailableReason: WorkflowDefinitionContentUnavailableReasonV1Schema })),
])), pluginWorkflows: z.optional(z.array(WorkflowPluginSourceV1Schema)), repoWorkflows: z.optional(z.array(WorkflowRepositoryDefinitionSummaryV1Schema)),
  repoWorkflowsTruncated: z.optional(z.literal(true)),
  /** Where the listed files stand, as a Run started from them records it. Absent without a known branch. */
  repoSource: z.optional(WorkflowListedRepositoryLocationV1Schema), nextCursor: zMini.optional(CursorSchema) })));
export const WorkflowDefinitionGetRequestV1Schema = lazyZodSchema(() => z.strictObject({ definitionId: WorkflowDefinitionIdV1Schema }));
export const WorkflowDefinitionGetResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({ definitionId: WorkflowDefinitionIdV1Schema, revision: WorkflowArtifactRevisionV1Schema, definition: WorkflowDefinitionV1Schema, editability: z.optional(WorkflowDefinitionEditabilityV1Schema), destinations: zMini.optional(WorkflowDestinationsV1Schema), metadata: WorkflowDefinitionMetadataV1Schema, access: ArtifactCallerAccessV1Schema, savedBy: zMini.optional(WorkflowDefinitionSavedByV1Schema), savedAt: z.optional(z.number().check(z.int(), z.nonnegative())) })));
export const WorkflowRepositoryDefinitionGetRequestV1Schema = lazyZodSchema(() => z.strictObject({
  workflow: WorkflowRepositoryRefV1Schema,
  commit: z.optional(ScmCommitOidSchema),
}));
export const WorkflowRepositoryDefinitionGetResultV1Schema = lazyZodSchema(() => z.strictObject({ ...workflowRepositoryReceiptFields(),
  ...WorkflowRepositorySourceLocationV1Schema.shape,
  document: WorkflowDocumentV1Schema, yaml: z.string(), editability: z.optional(WorkflowDefinitionEditabilityV1Schema) }));
export const WorkflowDefinitionGetActionRequestV1Schema = lazyZodSchema(() => z.union([WorkflowDefinitionGetRequestV1Schema, WorkflowRepositoryDefinitionGetRequestV1Schema]));
export const WorkflowDefinitionGetActionResultV1Schema = lazyZodSchema(() => z.union([WorkflowDefinitionGetResultV1Schema, WorkflowRepositoryDefinitionGetResultV1Schema]));
// New definitions use the Artifact creation identity contract; readers retain the broader stored-id schema.
export const WorkflowDefinitionCreateRequestV1Schema = lazyZodSchema(() => z.strictObject({ definitionId: z.optional(z.string().check(z.uuid())), owner: z.optional(ArtifactOwnerV1Schema), definition: WorkflowIngressCarrierV1Schema, metadata: WorkflowDefinitionMetadataV1Schema,
  intendedTriggers: z.optional(z.array(WorkflowIntendedTriggerV1Schema)),
  schedule: z.optional(z.strictObject({
    project: WorkflowRunsOnTargetV1Schema,
    // Empty saves only where the Workflow runs: a check the Home watches adds its own trigger next.
    triggers: z.array(z.strictObject({
      triggerId: AutomationTriggerIdSchema,
      trigger: z.strictObject({ ...AutomationScheduleTriggerInputSchema.shape, enabled: z.literal(true) }),
    })),
  })),
}));
export const WorkflowDefinitionCreateResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.extend(WorkflowDefinitionGetResultV1Schema, {
  createdByRequest: z.optional(z.literal(true)),
})));
export const WorkflowDefinitionUpdateRequestV1Schema = lazyZodSchema(() => z.strictObject({ definitionId: WorkflowDefinitionIdV1Schema, expectedRevision: WorkflowArtifactRevisionV1Schema, definition: WorkflowIngressCarrierV1Schema, metadata: WorkflowDefinitionMetadataV1Schema,
  intendedTriggers: z.optional(z.array(WorkflowIntendedTriggerV1Schema)),
}));
export const WorkflowDefinitionUpdateResultV1Schema = WorkflowDefinitionGetResultV1Schema;
export const WorkflowStoreApplyResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('separate'), definitionId: WorkflowDefinitionIdV1Schema, version: z.string(),
    receipt: z.optional(WorkflowDefinitionCreateResultV1Schema) }),
  z.strictObject({ kind: z.literal('needs_setup'), source: RegistryItemPointerV1Schema, setup: WorkflowStoreSetupV1Schema,
    storeCopy: WorkflowDefinitionMetadataV1Schema.shape.storeCopy._zod.def.innerType }),
  z.strictObject({ kind: z.literal('needs_choice'), update: WorkflowStoreUpdateCheckResultV1Schema }),
  z.strictObject({ kind: z.literal('replaced'), definitionId: WorkflowDefinitionIdV1Schema, version: z.string(), receipt: WorkflowDefinitionUpdateResultV1Schema }),
]));

const workflowRepositoryWriteIdentity = () => ({ workflow: WorkflowRepositoryRefV1Schema, expectedHash: z.nullable(WorkflowRepositoryDigestV1Schema) });
export const WorkflowRepositoryDefinitionUpdateRequestV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...workflowRepositoryWriteIdentity(), ...WorkflowDocumentAuthoredDetailsV1Schema.shape, definition: WorkflowIngressCarrierV1Schema,
    locatorEdits: z.optional(z.array(WorkflowBlockIdSchema).check(z.minLength(1))) }),
  z.strictObject({ ...workflowRepositoryWriteIdentity(), yaml: z.string() }),
]));
export const WorkflowRepositoryDefinitionUpdateResultV1Schema = lazyZodSchema(() => z.strictObject(workflowRepositoryReceiptFields()));
export const WorkflowDefinitionUpdateActionRequestV1Schema = lazyZodSchema(() => z.union([WorkflowDefinitionUpdateRequestV1Schema, WorkflowRepositoryDefinitionUpdateRequestV1Schema]));
export const WorkflowDefinitionUpdateActionResultV1Schema = lazyZodSchema(() => z.union([WorkflowDefinitionUpdateResultV1Schema, WorkflowRepositoryDefinitionUpdateResultV1Schema]));
export type WorkflowRepositoryDefinitionGetResultV1 = z.infer<typeof WorkflowRepositoryDefinitionGetResultV1Schema>;
export const WorkflowRepositoryTrustSnapshotV1Schema = lazyZodSchema(() => z.strictObject({
  ...ProjectWorkflowTrustValueV1Schema.shape,
  expectedRevision: z.union([z.literal('absent'), RevisionSchema]),
}));
export type WorkflowRepositoryTrustSnapshotV1 = z.infer<typeof WorkflowRepositoryTrustSnapshotV1Schema>;
export const WorkflowRepositoryRunReviewV1Schema = lazyZodSchema(() => z.strictObject({
  files: z.array(WorkflowRepositoryDefinitionGetResultV1Schema).check(z.minLength(1)),
}));
export type WorkflowRepositoryRunReviewV1 = z.infer<typeof WorkflowRepositoryRunReviewV1Schema>;
export const WorkflowRepositoryRunReviewCustodyV1Schema: z.ZodMiniObject<
  typeof WorkflowRepositoryRunReviewV1Schema.shape & {
    accepted: typeof WorkflowAcceptedSnapshotV1Schema;
    trust: z.ZodMiniOptional<typeof WorkflowRepositoryTrustSnapshotV1Schema>;
  },
  z.core.$strict
> = lazyZodSchema(() => z.strictObject({
  ...WorkflowRepositoryRunReviewV1Schema.shape,
  accepted: WorkflowAcceptedSnapshotV1Schema,
  trust: z.optional(WorkflowRepositoryTrustSnapshotV1Schema),
}));
export type WorkflowRepositoryRunReviewCustodyV1 = z.infer<typeof WorkflowRepositoryRunReviewCustodyV1Schema>;
export type WorkflowRepositoryDefinitionSummaryV1 = z.infer<typeof WorkflowRepositoryDefinitionSummaryV1Schema>;
export type WorkflowRepositoryDefinitionUpdateRequestV1 = z.infer<typeof WorkflowRepositoryDefinitionUpdateRequestV1Schema>;
export type WorkflowRepositoryDefinitionUpdateResultV1 = z.infer<typeof WorkflowRepositoryDefinitionUpdateResultV1Schema>;
export const WorkflowDefinitionDeleteRequestV1Schema = lazyZodSchema(() => z.strictObject({ definitionId: WorkflowDefinitionIdV1Schema }));
export const WorkflowDefinitionDeleteResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  deleted: z.literal(true), definitionId: WorkflowDefinitionIdV1Schema,
  postWriteFailure: z.optional(ActionExecuteFailureSchema),
})));
export const WorkflowDefinitionImportRequestV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ json: z.string() }), z.strictObject({ yaml: z.string() }),
]));
export const WorkflowDefinitionImportResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), classification: z.literal('unsaved_definition'), document: WorkflowDocumentV1Schema,
    editability: z.optional(WorkflowDefinitionEditabilityV1Schema) }),
  WorkflowDocumentParseFailureV1Schema,
]));
export const WorkflowDefinitionExportRequestV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...WorkflowDefinitionGetRequestV1Schema.shape, format: z.optional(z.literal('yaml')) }),
  z.strictObject({ workflow: WorkflowCatalogRefV1Schema, format: z.optional(z.literal('yaml')) }),
  z.strictObject({ draft: WorkflowIngressCarrierV1Schema, ...WorkflowDocumentAuthoredDetailsV1Schema.shape, format: z.optional(z.literal('yaml')) }),
]));
export const WorkflowDefinitionExportResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({
    definitionId: WorkflowDefinitionIdV1Schema, revision: WorkflowArtifactRevisionV1Schema,
    metadata: WorkflowDefinitionMetadataV1Schema, document: WorkflowDocumentV1Schema, json: z.string(), yaml: z.optional(z.string()),
  }),
  z.strictObject({ document: WorkflowDocumentV1Schema, json: z.string(), yaml: z.optional(z.string()) }),
])));

export { WORKFLOW_ACTION_IDS_V1, type WorkflowActionIdV1 };
export function workflowActionAddressesRepositoryV1(actionId: WorkflowActionIdV1, input: unknown): boolean {
  const operands = readRecord(input);
  switch (actionId) {
    case WORKFLOW_DEFINITION_LIST_ACTION_ID_V1: return operands.includeRepo === true || operands.repositoryOnly === true;
    case WORKFLOW_DEFINITION_GET_ACTION_ID_V1:
    case WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1:
    case WORKFLOW_VALIDATE_ACTION_ID_V1: return typeof operands.workflow === 'string';
    case 'workflow.run.start': return readRecord(operands.source).kind === 'repo';
    default: return false;
  }
}

export const WorkflowActionInputSchemasV1: {
  readonly [WORKFLOW_RUN_EDIT_ACTION_ID_V1]: typeof WorkflowRunEditRequestV1Schema;
  readonly 'workflow.validate': typeof WorkflowValidateRequestV1Schema;
  readonly 'workflow.run.start': typeof WorkflowRunStartRequestV1Schema;
  readonly [WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1]: typeof WorkflowLocatorRepairSearchV1Schema;
  readonly [WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1]: typeof WorkflowLocatorRepairAcceptV1Schema;
  readonly 'workflow.activity.list': typeof WorkflowActivityListRequestV1Schema;
  readonly 'workflow.run.list': typeof WorkflowRunListActionRequestV1Schema;
  readonly 'workflow.run.summaries': typeof WorkflowRunSummariesActionRequestV1Schema;
  readonly 'workflow.run.get': typeof WorkflowRunGetRequestV1Schema;
  readonly 'workflow.run.read_state.set': typeof WorkflowRunReadStateSetRequestV1Schema;
  readonly 'workflow.run.wait': typeof WorkflowRunWaitRequestV1Schema;
  readonly 'workflow.run.pause': typeof WorkflowRunPauseRequestV1Schema;
  readonly 'workflow.run.resume': typeof WorkflowResumeInputV1Schema;
  readonly 'workflow.run.update': typeof WorkflowRunUpdateRequestV1Schema;
  readonly 'workflow.run.cancel': typeof WorkflowRunCancelRequestV1Schema;
  readonly [WORKFLOW_RUN_HANDOVER_ACTION_ID_V1]: typeof WorkflowRunHandoverRequestV1Schema;
  readonly 'workflow.run.invocations.list': typeof WorkflowInvocationListRequestV1Schema;
  readonly 'workflow.run.invocations.get': typeof WorkflowInvocationGetRequestV1Schema;
  readonly 'workflow.run.invocations.retry': typeof WorkflowInvocationRetryInputV1Schema;
  readonly 'workflow.run.invocations.publish_draft': typeof WorkflowInvocationPublishDraftRequestV1Schema;
  readonly 'workflow.run.invocations.complete_review': typeof WorkflowInvocationCompleteReviewRequestV1Schema;
  readonly 'workflow.run.delete': typeof WorkflowRunDeleteRequestV1Schema;
  readonly 'workflow.definition.list': typeof WorkflowDefinitionListRequestV1Schema;
  readonly 'workflow.definition.get': typeof WorkflowDefinitionGetActionRequestV1Schema;
  readonly 'workflow.definition.create': typeof WorkflowDefinitionCreateRequestV1Schema;
  readonly 'workflow.definition.update': typeof WorkflowDefinitionUpdateActionRequestV1Schema;
  readonly 'workflow.definition.edit': typeof WorkflowDefinitionEditRequestV1Schema;
  readonly 'workflow.definition.delete': typeof WorkflowDefinitionDeleteRequestV1Schema;
  readonly 'workflow.definition.import': typeof WorkflowDefinitionImportRequestV1Schema;
  readonly 'workflow.store.adopt': typeof WorkflowStoreAdoptInputV1Schema;
  readonly 'workflow.store.version': typeof WorkflowStoreVersionInputV1Schema;
  readonly 'workflow.store.updates.check': typeof WorkflowStoreCheckInputV1Schema;
  readonly 'workflow.store.updates.apply': typeof WorkflowStoreApplyInputV1Schema;
  readonly 'workflow.definition.capture': typeof WorkflowCaptureActionRequestV1Schema;
  readonly 'workflow.definition.export': typeof WorkflowDefinitionExportRequestV1Schema;
  readonly 'workflow.subjects.list': typeof WorkflowSubjectsListRequestV1Schema;
  readonly 'workflow.trigger.list': typeof WorkflowTriggerListRequestV1Schema;
  readonly 'workflow.trigger.add': typeof WorkflowTriggerAddRequestV1Schema;
  readonly 'workflow.trigger.update': typeof WorkflowTriggerUpdateRequestV1Schema;
  readonly 'workflow.trigger.remove': typeof WorkflowTriggerRemoveRequestV1Schema;
  readonly 'workflow.trigger.run_now': typeof WorkflowTriggerRunNowRequestV1Schema;
} = lazyActionSpecRecord(() => ({
  'workflow.validate': WorkflowValidateRequestV1Schema,
  'workflow.run.start': WorkflowRunStartRequestV1Schema,
  [WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1]: WorkflowLocatorRepairSearchV1Schema,
  [WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1]: WorkflowLocatorRepairAcceptV1Schema,
  'workflow.activity.list': WorkflowActivityListRequestV1Schema,
  'workflow.run.list': WorkflowRunListActionRequestV1Schema,
  'workflow.run.summaries': WorkflowRunSummariesActionRequestV1Schema,
  'workflow.run.get': WorkflowRunGetRequestV1Schema,
  'workflow.run.read_state.set': WorkflowRunReadStateSetRequestV1Schema,
  'workflow.run.wait': WorkflowRunWaitRequestV1Schema,
  [WORKFLOW_RUN_EDIT_ACTION_ID_V1]: WorkflowRunEditRequestV1Schema,
  'workflow.run.pause': WorkflowRunPauseRequestV1Schema,
  'workflow.run.resume': WorkflowResumeInputV1Schema,
  'workflow.run.update': WorkflowRunUpdateRequestV1Schema,
  'workflow.run.cancel': WorkflowRunCancelRequestV1Schema,
  [WORKFLOW_RUN_HANDOVER_ACTION_ID_V1]: WorkflowRunHandoverRequestV1Schema,
  'workflow.run.invocations.list': WorkflowInvocationListRequestV1Schema,
  'workflow.run.invocations.get': WorkflowInvocationGetRequestV1Schema,
  'workflow.run.invocations.retry': WorkflowInvocationRetryInputV1Schema,
  'workflow.run.invocations.publish_draft': WorkflowInvocationPublishDraftRequestV1Schema,
  'workflow.run.invocations.complete_review': WorkflowInvocationCompleteReviewRequestV1Schema,
  'workflow.run.delete': WorkflowRunDeleteRequestV1Schema,
  'workflow.definition.list': WorkflowDefinitionListRequestV1Schema,
  'workflow.definition.get': WorkflowDefinitionGetActionRequestV1Schema,
  'workflow.definition.create': WorkflowDefinitionCreateRequestV1Schema,
  'workflow.definition.update': WorkflowDefinitionUpdateActionRequestV1Schema,
  'workflow.definition.edit': WorkflowDefinitionEditRequestV1Schema,
  'workflow.definition.delete': WorkflowDefinitionDeleteRequestV1Schema,
  'workflow.definition.import': WorkflowDefinitionImportRequestV1Schema,
  'workflow.store.adopt': WorkflowStoreAdoptInputV1Schema,
  'workflow.store.version': WorkflowStoreVersionInputV1Schema,
  'workflow.store.updates.check': WorkflowStoreCheckInputV1Schema,
  'workflow.store.updates.apply': WorkflowStoreApplyInputV1Schema,
  'workflow.definition.capture': WorkflowCaptureActionRequestV1Schema,
  'workflow.definition.export': WorkflowDefinitionExportRequestV1Schema,
  'workflow.subjects.list': WorkflowSubjectsListRequestV1Schema,
  'workflow.trigger.list': WorkflowTriggerListRequestV1Schema,
  'workflow.trigger.add': WorkflowTriggerAddRequestV1Schema,
  'workflow.trigger.update': WorkflowTriggerUpdateRequestV1Schema,
  'workflow.trigger.remove': WorkflowTriggerRemoveRequestV1Schema,
  'workflow.trigger.run_now': WorkflowTriggerRunNowRequestV1Schema,
}));

export const WorkflowActionOutputSchemasV1: {
  readonly [WORKFLOW_RUN_EDIT_ACTION_ID_V1]: typeof WorkflowRunEditResultV1Schema;
  readonly 'workflow.validate': typeof WorkflowValidateResultV1Schema;
  readonly 'workflow.run.start': typeof WorkflowRunStartResultV1Schema;
  readonly [WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1]: typeof WorkflowLocatorRepairSearchResultV1Schema;
  readonly [WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1]: typeof WorkflowLocatorRepairAcceptResultV1Schema;
  readonly 'workflow.activity.list': typeof WorkflowActivityListResultV1Schema;
  readonly 'workflow.run.list': typeof WorkflowRunListActionResultV1Schema;
  readonly 'workflow.run.summaries': typeof WorkflowRunSummariesActionResultV1Schema;
  readonly 'workflow.run.get': typeof WorkflowRunGetResultV1Schema;
  readonly 'workflow.run.read_state.set': typeof WorkflowRunReadStateSetResultV1Schema;
  readonly 'workflow.run.wait': typeof WorkflowRunWaitResultV1Schema;
  readonly 'workflow.run.pause': typeof WorkflowRunControlResultV1Schema;
  readonly 'workflow.run.resume': typeof WorkflowRunResumeResultV1Schema;
  readonly 'workflow.run.update': typeof WorkflowRunUpdateResultV1Schema;
  readonly 'workflow.run.cancel': typeof WorkflowRunCancelResultV1Schema;
  readonly [WORKFLOW_RUN_HANDOVER_ACTION_ID_V1]: typeof WorkflowRunHandoverResultV1Schema;
  readonly 'workflow.run.invocations.list': typeof WorkflowInvocationListResultV1Schema;
  readonly 'workflow.run.invocations.get': typeof WorkflowInvocationGetResultV1Schema;
  readonly 'workflow.run.invocations.retry': typeof WorkflowInvocationRetryResultV1Schema;
  readonly 'workflow.run.invocations.publish_draft': typeof WorkflowInvocationPublishDraftResultV1Schema;
  readonly 'workflow.run.invocations.complete_review': typeof WorkflowInvocationCompleteReviewResultV1Schema;
  readonly 'workflow.run.delete': typeof WorkflowRunDeleteResultV1Schema;
  readonly 'workflow.definition.list': typeof WorkflowDefinitionListResultV1Schema;
  readonly 'workflow.definition.get': typeof WorkflowDefinitionGetActionResultV1Schema;
  readonly 'workflow.definition.create': typeof WorkflowDefinitionCreateResultV1Schema;
  readonly 'workflow.definition.update': typeof WorkflowDefinitionUpdateActionResultV1Schema;
  readonly 'workflow.definition.edit': typeof WorkflowDefinitionEditResultV1Schema;
  readonly 'workflow.definition.delete': typeof WorkflowDefinitionDeleteResultV1Schema;
  readonly 'workflow.definition.import': typeof WorkflowDefinitionImportResultV1Schema;
  readonly 'workflow.store.adopt': typeof WorkflowStoreAdoptResultV1Schema;
  readonly 'workflow.store.version': typeof WorkflowStoreVersionResultV1Schema;
  readonly 'workflow.store.updates.check': typeof WorkflowStoreCheckResultV1Schema;
  readonly 'workflow.store.updates.apply': typeof WorkflowStoreApplyResultV1Schema;
  readonly 'workflow.definition.capture': typeof WorkflowCaptureActionResultV1Schema;
  readonly 'workflow.definition.export': typeof WorkflowDefinitionExportResultV1Schema;
  readonly 'workflow.subjects.list': typeof WorkflowSubjectsListResultV1Schema;
  readonly 'workflow.trigger.list': typeof WorkflowTriggerListResultV1Schema;
  readonly 'workflow.trigger.add': typeof WorkflowTriggerWriteResultV1Schema;
  readonly 'workflow.trigger.update': typeof WorkflowTriggerWriteResultV1Schema;
  readonly 'workflow.trigger.remove': typeof WorkflowTriggerRemoveResultV1Schema;
  readonly 'workflow.trigger.run_now': typeof AutomationV3RunMutationResponseSchema;
} = lazyActionSpecRecord(() => ({
  'workflow.validate': WorkflowValidateResultV1Schema,
  'workflow.run.start': WorkflowRunStartResultV1Schema,
  [WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1]: WorkflowLocatorRepairSearchResultV1Schema,
  [WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1]: WorkflowLocatorRepairAcceptResultV1Schema,
  'workflow.activity.list': WorkflowActivityListResultV1Schema,
  'workflow.run.list': WorkflowRunListActionResultV1Schema,
  'workflow.run.summaries': WorkflowRunSummariesActionResultV1Schema,
  'workflow.run.get': WorkflowRunGetResultV1Schema,
  'workflow.run.read_state.set': WorkflowRunReadStateSetResultV1Schema,
  'workflow.run.wait': WorkflowRunWaitResultV1Schema,
  [WORKFLOW_RUN_EDIT_ACTION_ID_V1]: WorkflowRunEditResultV1Schema,
  'workflow.run.pause': WorkflowRunControlResultV1Schema,
  'workflow.run.resume': WorkflowRunResumeResultV1Schema,
  'workflow.run.update': WorkflowRunUpdateResultV1Schema,
  'workflow.run.cancel': WorkflowRunCancelResultV1Schema,
  [WORKFLOW_RUN_HANDOVER_ACTION_ID_V1]: WorkflowRunHandoverResultV1Schema,
  'workflow.run.invocations.list': WorkflowInvocationListResultV1Schema,
  'workflow.run.invocations.get': WorkflowInvocationGetResultV1Schema,
  'workflow.run.invocations.retry': WorkflowInvocationRetryResultV1Schema,
  'workflow.run.invocations.publish_draft': WorkflowInvocationPublishDraftResultV1Schema,
  'workflow.run.invocations.complete_review': WorkflowInvocationCompleteReviewResultV1Schema,
  'workflow.run.delete': WorkflowRunDeleteResultV1Schema,
  'workflow.definition.list': WorkflowDefinitionListResultV1Schema,
  'workflow.definition.get': WorkflowDefinitionGetActionResultV1Schema,
  'workflow.definition.create': WorkflowDefinitionCreateResultV1Schema,
  'workflow.definition.update': WorkflowDefinitionUpdateActionResultV1Schema,
  'workflow.definition.edit': WorkflowDefinitionEditResultV1Schema,
  'workflow.definition.delete': WorkflowDefinitionDeleteResultV1Schema,
  'workflow.definition.import': WorkflowDefinitionImportResultV1Schema,
  'workflow.store.adopt': WorkflowStoreAdoptResultV1Schema,
  'workflow.store.version': WorkflowStoreVersionResultV1Schema,
  'workflow.store.updates.check': WorkflowStoreCheckResultV1Schema,
  'workflow.store.updates.apply': WorkflowStoreApplyResultV1Schema,
  'workflow.definition.capture': WorkflowCaptureActionResultV1Schema,
  'workflow.definition.export': WorkflowDefinitionExportResultV1Schema,
  'workflow.subjects.list': WorkflowSubjectsListResultV1Schema,
  'workflow.trigger.list': WorkflowTriggerListResultV1Schema,
  'workflow.trigger.add': WorkflowTriggerWriteResultV1Schema,
  'workflow.trigger.update': WorkflowTriggerWriteResultV1Schema,
  'workflow.trigger.remove': WorkflowTriggerRemoveResultV1Schema,
  'workflow.trigger.run_now': AutomationV3RunMutationResponseSchema,
} as const satisfies Record<WorkflowActionIdV1, z.ZodMiniType>));

export type WorkflowValidateRequestV1 = z.infer<typeof WorkflowValidateRequestV1Schema>;
export type WorkflowValidateResultV1 = z.infer<typeof WorkflowValidateResultV1Schema>;
export type WorkflowRunStartRequestV1 = z.infer<typeof WorkflowRunStartRequestV1Schema>;
export type WorkflowRunStartResultV1 = z.infer<typeof WorkflowRunStartResultV1Schema>;
export type WorkflowRunActionResultReferenceV1 = z.infer<typeof WorkflowRunActionResultReferenceV1Schema>;
export type WorkflowActivityListRequestV1 = z.infer<typeof WorkflowActivityListRequestV1Schema>;
export type WorkflowActivityListResultV1 = z.infer<typeof WorkflowActivityListResultV1Schema>;
export type WorkflowRunListRequestV1 = z.infer<typeof WorkflowRunListRequestV1Schema>;
export type WorkflowRunListResultV1 = z.infer<typeof WorkflowRunListResultV1Schema>;

const readWorkflowRunMembershipStoragePage = answerReader(lazyZodSchema(() => z.object({
  projection: z.literal('membership'),
  runs: WorkflowRunListResultV1Schema.shape.runs,
  nextCursor: WorkflowRunListResultV1Schema.shape.nextCursor,
})));

type WorkflowMorningDigestScope =
  | { origin: 'direct'; sourceArtifactId: WorkflowRunSummaryV1['sourceArtifactId'] }
  | { origin: 'automation'; automationId: NonNullable<WorkflowRunListRequestV1['automationId']>;
      cause: NonNullable<Extract<WorkflowRunSummaryV1['origin'], { kind: 'automation' }>['cause']> };

function isSameMorningDigestScope(run: WorkflowRunSummaryV1, scope: WorkflowMorningDigestScope): boolean {
  if (scope.origin === 'direct') return run.origin.kind === 'direct' && run.sourceArtifactId === scope.sourceArtifactId;
  if (run.origin.kind !== 'automation' || run.origin.automationId !== scope.automationId) return false;
  const cause = run.origin.cause;
  if (!cause || cause.kind !== scope.cause.kind) return false;
  return ('triggerId' in cause ? cause.triggerId : undefined)
    === ('triggerId' in scope.cause ? scope.cause.triggerId : undefined);
}

/** Freeze the span from the caller's existing Run history before sealing accepted content. */
export async function readMorningDigestAdmissionSpanV1(params: Readonly<{
  accountId: string;
  runId: string;
  scope: WorkflowMorningDigestScope;
  createdAt?: number;
  periodMs?: number;
  readPage: (request: WorkflowRunListRequestV1) => Promise<unknown>;
  isDigest: (runId: string) => Promise<boolean>;
  readCandidateErrorCode?: (error: unknown) => string | null;
}>): Promise<WorkflowMorningDigestSpanV1> {
  const { scope } = params;
  const first = { kind: 'first', periodMs: params.periodMs ?? 24 * 60 * 60 * 1000 } as const;
  let filters: Pick<WorkflowRunListRequestV1, 'sourceArtifactId' | 'automationId' | 'triggerId'>;
  if (scope.origin === 'direct') {
    if (scope.sourceArtifactId === null) return first;
    filters = { sourceArtifactId: scope.sourceArtifactId };
  } else {
    filters = { automationId: scope.automationId, ...('triggerId' in scope.cause ? { triggerId: scope.cause.triggerId } : {}) };
  }
  let cursor: WorkflowRunListRequestV1['cursor'];
  do {
    const page = readWorkflowRunMembershipStoragePage.parse(await params.readPage({
      origin: scope.origin, starter: 'current_account', states: ['succeeded'], projection: 'membership', ...filters,
      ...(cursor === undefined ? {} : { cursor }),
    }));
    for (const run of page.runs) {
      if (run.id === params.runId || run.ownerAccountId !== params.accountId || run.state !== 'succeeded'
        || run.finishedAt === null || !isSameMorningDigestScope(run, scope)) continue;
      const since = Date.parse(run.createdAt);
      if (params.createdAt !== undefined && (since >= params.createdAt || Date.parse(run.finishedAt) > params.createdAt)) continue;
      try {
        if (await params.isDigest(run.id)) return { kind: 'previous_run', since };
      } catch (error) {
        const code = params.readCandidateErrorCode?.(error) ?? readActionErrorCodeV1(error);
        if (code !== 'content_unavailable' && code !== 'history_not_readable'
          && code !== 'waiting_for_keys' && code !== 'encryption_setup_required') throw error;
      }
    }
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return first;
}

export type WorkflowRunGetRequestV1 = z.infer<typeof WorkflowRunGetRequestV1Schema>;
export type WorkflowRunGetResultV1 = z.infer<typeof WorkflowRunGetResultV1Schema>;
export type WorkflowRunWaitRequestV1 = z.infer<typeof WorkflowRunWaitRequestV1Schema>;
export type WorkflowRunWaitConditionV1 = z.infer<typeof WorkflowRunWaitConditionV1Schema>;
export type WorkflowRunWaitSnapshotV1 = z.infer<typeof WorkflowRunWaitSnapshotV1Schema>;
export type WorkflowRunWaitResultV1 = z.infer<typeof WorkflowRunWaitResultV1Schema>;
export type WorkflowRunPauseRequestV1 = z.infer<typeof WorkflowRunPauseRequestV1Schema>;
export type WorkflowRunCancelRequestV1 = z.infer<typeof WorkflowRunCancelRequestV1Schema>;
export type WorkflowRunControlResultV1 = z.infer<typeof WorkflowRunControlResultV1Schema>;
export type WorkflowInvocationListRequestV1 = z.infer<typeof WorkflowInvocationListRequestV1Schema>;
export type WorkflowInvocationListResultV1 = z.infer<typeof WorkflowInvocationListResultV1Schema>;
export type WorkflowInvocationGetRequestV1 = z.infer<typeof WorkflowInvocationGetRequestV1Schema>;
export type WorkflowInvocationGetResultV1 = z.infer<typeof WorkflowInvocationGetResultV1Schema>;
export type WorkflowInvocationRetryResultV1 = z.infer<typeof WorkflowInvocationRetryResultV1Schema>;
export type WorkflowInvocationPublishDraftRequestV1 = z.infer<typeof WorkflowInvocationPublishDraftRequestV1Schema>;
export type WorkflowInvocationPublishDraftResultV1 = z.infer<typeof WorkflowInvocationPublishDraftResultV1Schema>;
export type WorkflowInvocationCompleteReviewRequestV1 = z.infer<typeof WorkflowInvocationCompleteReviewRequestV1Schema>;
export type WorkflowInvocationCompleteReviewResultV1 = z.infer<typeof WorkflowInvocationCompleteReviewResultV1Schema>;
export type WorkflowRunDeleteRequestV1 = z.infer<typeof WorkflowRunDeleteRequestV1Schema>;
export type WorkflowRunDeleteResultV1 = z.infer<typeof WorkflowRunDeleteResultV1Schema>;
export type WorkflowDefinitionListRequestV1 = z.infer<typeof WorkflowDefinitionListRequestV1Schema>;
export type WorkflowDefinitionListResultV1 = z.infer<typeof WorkflowDefinitionListResultV1Schema>;
export type WorkflowDefinitionGetRequestV1 = z.infer<typeof WorkflowDefinitionGetRequestV1Schema>;
export type WorkflowDefinitionGetResultV1 = z.infer<typeof WorkflowDefinitionGetResultV1Schema>;
export type WorkflowDefinitionCreateRequestV1 = z.infer<typeof WorkflowDefinitionCreateRequestV1Schema>;
export type WorkflowDefinitionCreateResultV1 = z.infer<typeof WorkflowDefinitionCreateResultV1Schema>;
export type WorkflowDefinitionUpdateRequestV1 = z.infer<typeof WorkflowDefinitionUpdateRequestV1Schema>;
export type WorkflowDefinitionUpdateResultV1 = z.infer<typeof WorkflowDefinitionUpdateResultV1Schema>;
export type WorkflowDefinitionDeleteRequestV1 = z.infer<typeof WorkflowDefinitionDeleteRequestV1Schema>;
export type WorkflowDefinitionDeleteResultV1 = z.infer<typeof WorkflowDefinitionDeleteResultV1Schema>;
export type WorkflowDefinitionImportRequestV1 = z.infer<typeof WorkflowDefinitionImportRequestV1Schema>;
export type WorkflowDefinitionImportResultV1 = z.infer<typeof WorkflowDefinitionImportResultV1Schema>;
export type WorkflowDefinitionExportRequestV1 = z.infer<typeof WorkflowDefinitionExportRequestV1Schema>;
export type WorkflowDefinitionExportResultV1 = z.infer<typeof WorkflowDefinitionExportResultV1Schema>;
import { ArtifactCallerAccessV1Schema } from '../artifacts/artifactAccessV1.js';
