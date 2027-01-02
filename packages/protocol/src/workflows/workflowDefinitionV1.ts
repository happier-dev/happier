import { SessionStartSettingsV1Schema } from '../sessions/creation/sessionStartProvenanceV1.js';
import { HostedRunStartedByV1Schema } from '../sessions/relations/startedByV1.js';
import { TriageEntryRefV1Schema } from '../tasks/entryRefV1.js';
import { RegistryCopyLineageV1Schema, StorePublishedAsV1Schema } from '../registries/registryCopyLineageSchemasV1.js';
import { StoreWorkflowAutomationRecipeV1Schema } from '../registries/storeWorkflowAutomationRecipeV1.js';
import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema  } from '../lazyZodSchema.js';
import { WorkflowApprovedOperationV1Schema } from '../actions/approvedOperationV1.js';
export { WorkflowApprovedOperationV1Schema, type WorkflowApprovedOperationV1 } from '../actions/approvedOperationV1.js';
import { HomeViewCheckLocatorV1Schema } from '../dataViews/homeViewCheckV1.js';
import { WorkflowMetricCrossingV1Schema } from './workflowMetricAnomalyV1.js';
import { z } from '../zodRuntimePolicy.js';
import { AdmittedPresetSecretBindingsV1Schema } from '../profiles/secretReferenceOverlayV1.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { PluginSourceCustodyV1Schema } from '../plugins/runtime/sourceCustody.js';
import { workflowDefinitionDisplayTitleV1 } from './workflowStepLabel.js';
import { WorkflowDefinitionTitleV1Schema } from './workflowDefinitionTitleV1.js';
import { WorkflowSessionCaptureProvenanceV1Schema } from './workflowSessionCaptureSourcesV1.js';
import { ReviewScopeSchema } from '../reviews/scope.js';
import { ArtifactOwnerV1Schema } from '../artifacts/artifactOwnerV1.js';

import {
  WorkflowDefinitionBaseSchema,
  WorkflowDefinitionPurposeV1Schema,
  WorkflowSavedFromV1Schema,
  WorkflowDefinitionV1Schema,
  type WorkflowDefinitionV1,
  walkWorkflowBlocks,
  workflowDefinitionInvocationBlocksV1,
  WorkflowAcceptedStepExecutionSelectionV1Schema,
  WorkflowStepExecutionSelectionSchema,
  WorkflowLiteralEngineSelectionV1Schema,
  WorkflowSelectionBindingV1Schema,
  WorkflowStepSelectionV1Schema,
  WorkflowParticipantBindingV1Schema,
} from './workflowV1.js';
// From its own file: this one is also loaded while './workflowV1.js' is still loading, and gives the schema on.
import { WorkflowLeafExecutionTargetV1Schema as WorkflowRunExecutionTargetV1Schema } from './workflowExecutionTargetV1.js';
import { WorkflowArtifactRevisionV1Schema, WorkflowDefinitionIdV1Schema, WorkflowRunIdV1Schema, WorkflowRunSeedAddressV1Schema, type WorkflowArtifactRevisionV1 } from './workflowIdsV1.js';
export { WorkflowArtifactRevisionV1Schema, type WorkflowArtifactRevisionV1 } from './workflowIdsV1.js';
import { WorkflowInvocationPathV1Schema, WorkflowProgressEnvelopeV1Schema, WorkflowRunInvocationIndexV1Schema } from './workflowProgressV1.js';
import { WorkflowRunStepSettingsV1Schema } from './workflowRunStepSettingsV1.js';
import { WorkflowSeriesConditionV1Schema } from './workflowReferenceV1.js';
import { WorkflowAcceptedTestSelectionV1Schema } from './workflowTestSelectionV1.js';
import { DiscussionAddressV1Schema, DiscussionMessageRefV1Schema } from '../discussions/references.js';
import { preservedBoundedNfcString } from '../strings/preservedBoundedNfcString.js';
import { StrictJsonValueSchema, sameStrictJsonValue } from '../json/strictJsonValue.js';
import { InputPathSchema } from '../inputs/inputPredicates.js';
import { AgentPermissionIntentV1Schema, type AgentPermissionIntentV1 } from '../runtime/permissionIntentV1.js';
import { MachineReachV1Schema } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { AgentStartCallerLimitsV1Schema } from '../account/settings/agentStartSessionCallerV1.js';
import { resolvePermissionPrivilegeOrdinal } from '../actions/permissionPrivilege.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { AutomationIdV1Schema } from '../automations/automationIdV1.js';
import { SessionInputSourceAuthorityV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { SessionWorkStateIdentifierV1Schema } from '../sessions/work/state/sessionWorkStateV1.js';
import { WorkflowBlockIdSchema, WorkflowInputNameSchema, WorkflowResolvedInputsV1Schema, WorkflowTriggerEventReferenceV1Schema } from './workflowReferenceV1.js';
export { WorkflowResolvedInputsV1Schema, type WorkflowResolvedInputsV1 } from './workflowReferenceV1.js';
export { WorkflowDefinitionContentUnavailableReasonV1Schema, type WorkflowDefinitionContentUnavailableReasonV1 } from './workflowDefinitionRefV1.js';
import { WorkflowRunStartedByV1Schema } from './workflowRunStateV1.js';
export { WorkflowRunStartedByV1Schema, type WorkflowRunStartedByV1 } from './workflowRunStateV1.js';
import { WorkflowAcceptedWorkspaceTargetV1Schema, WorkflowCommittedRevisionV1Schema } from './workflowWorkspaceV1.js';
import { resolveWorkflowStepSelectionV1 } from './workflowStepSelectionV1.js';
import { WorkflowRoleOverridesV1Schema } from './workflowRoleOverridesV1.js';
export { WorkflowRoleOverridesV1Schema, type WorkflowRoleOverridesV1 } from './workflowRoleOverridesV1.js';
import { ResolvedRoleV1Schema, RoleEngineUnavailableDisplayV1Schema } from '../prompts/roles/rolesV1.js';
import { WorkflowAcceptedRepositorySourceV1Schema, WorkflowDefinitionRefV1StringSchema, WorkflowRepositoryDigestV1Schema, WorkflowRepositoryRefV1Schema, WorkflowRepositorySourceLocationV1Schema } from './workflowDefinitionRefV1.js';
import { ARTIFACT_EXCERPT_MAX_CHARS_V1 } from '../artifacts/artifactExcerptV1.js';
import { ArtifactSavedByV1Schema } from '../artifacts/artifactBinaryV1.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { ActionSessionAddressV1Schema } from '../actions/sessionTargetV1.js';
import { AuthoredExecutableParticipantSelectionV1Schema } from '../discussions/executableParticipants.js';
import { SessionInitialTriggerV1Schema } from './triggers/sessionInitialTriggerV1.js';
import { SessionSpawnNewSelectionV2Schema } from '../sessions/creation/sessionSpawnNewSelectionV2.js';
import { ActionRequestAttributionV1Schema, ActionRequestRequesterV1Schema } from '../actions/actionRequestAttributionV1.js';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { ActionsSettingsV1Schema } from '../actions/actionSettings.js';
import { SessionApprovalProfilePolicyV1Schema } from '../actions/approvalProfileActionRowV1.js';
import { ApprovalProfileIdV1Schema, OutsideWorkflowStartSourceKindV1Schema, WorkflowApprovalProfileSourceV1Schema } from '../actions/approvalProfileIdV1.js';
import { ActionRequiredAuthoritySchema, ActionSurfaceSchema } from '../actions/metadata.js';
import { WorkflowDiscussionOriginV1Schema, WorkflowResultDeliveryV1Schema } from './workflowDestinationsV1.js';
import { ExternalActionExecutionAuthorizationV1Schema, ReviewedActionChildHttpProofV1Schema,
  type ExternalActionExecutionAuthorizationV1 } from '../actions/externalActionApi.js';
export { collectWorkflowLeavesV1, deriveWorkflowDestinationsV1, readWorkflowLeafTargetSessionIdsV1,
  resolveWorkflowDestinationsV1, WorkflowDestinationsV1Schema, type WorkflowDestinationsV1 } from './workflowDestinationsV1.js';

/**
 * One deliberate engine edit in the step's own vocabulary: a Role, or an Agent with its model and
 * effort. Replay retains every other accepted leaf fact.
 */
export const WorkflowReplayAgentOverrideV1Schema = lazyZodSchema(() => {
  const { roleId, agentTarget, modelSelection, sessionConfigOptionOverrides, teamCredentialBindings } = WorkflowStepSelectionV1Schema.shape;
  return z.strictObject({
    sourceKey: z.union([z.literal('$root'), WorkflowDefinitionRefV1StringSchema]),
    blockId: WorkflowBlockIdSchema,
    roleId, agentTarget, modelSelection, sessionConfigOptionOverrides, teamCredentialBindings,
  }).check(z.superRefine((override, context) => {
    if ((override.roleId === undefined) === (override.agentTarget === undefined)) {
      context.addIssue({ code: 'custom', path: ['roleId'], message: 'Choose a Role or an Agent' });
    }
    if (override.roleId !== undefined && (override.modelSelection !== undefined || override.sessionConfigOptionOverrides !== undefined
      || override.teamCredentialBindings !== undefined)) {
      context.addIssue({ code: 'custom', path: ['roleId'], message: 'A Role chooses its own model and effort' });
    }
  }));
});
export type WorkflowReplayAgentOverrideV1 = z.infer<typeof WorkflowReplayAgentOverrideV1Schema>;

/** Descriptive source lineage, never execution identity, source access or trusted actor authority. */
export const WorkflowDefinitionCaptureProvenanceV1Schema = lazyZodSchema(() => z.strictObject({
  discussion: DiscussionAddressV1Schema,
  messages: z.array(z.strictObject({ source: DiscussionMessageRefV1Schema, authorAccountId: z.nullable(z.string()),
    participantSessionId: z.optional(z.string()) })),
  workflow: z.optional(z.strictObject({ runId: WorkflowRunIdV1Schema, source: z.strictObject({
    kind: z.union([WorkflowAcceptedAutomationSourceV1Schema.shape.kind,
      ...WorkflowAcceptedDirectSourceV1Schema._zod.def.options.map(source => source.shape.kind)]),
    definitionId: z.optional(WorkflowDefinitionIdV1Schema),
    ref: z.optional(z.string()), revision: z.optional(WorkflowArtifactRevisionV1Schema),
    version: z.optional(z.union([z.string(), z.number()])), automationId: z.optional(z.string()),
    path: z.optional(z.string().check(z.minLength(1))), commit: z.optional(WorkflowCommittedRevisionV1Schema),
  }) })),
}));

export const WorkflowDefinitionMetadataV1Schema = lazyZodSchema(() => z.strictObject({
  title: WorkflowDefinitionTitleV1Schema,
  description: z.optional(z.string()),
  captureProvenance: z.optional(WorkflowDefinitionCaptureProvenanceV1Schema),
  sessionCaptureProvenance: z.optional(WorkflowSessionCaptureProvenanceV1Schema),
  /** Recipient-owned provenance and recipes. These are never scheduler registrations. */
  storeCopy: z.optional(z.strictObject({
    lineage: RegistryCopyLineageV1Schema,
    automations: z.array(StoreWorkflowAutomationRecipeV1Schema),
  })),
  /** Publisher-owned source listing identity so later edits publish v2 to the same listing. */
  publishedAs: z.optional(StorePublishedAsV1Schema),
}));
export type WorkflowDefinitionMetadataV1 = z.infer<typeof WorkflowDefinitionMetadataV1Schema>;

export const WorkflowDefinitionSavedByV1Schema = lazyZodSchema(() => ArtifactSavedByV1Schema);
export type WorkflowDefinitionSavedByV1 = z.infer<typeof WorkflowDefinitionSavedByV1Schema>;

export const WorkflowDefinitionArtifactHeaderV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('workflow-definition.v1'),
  definitionId: WorkflowDefinitionIdV1Schema,
  revision: WorkflowArtifactRevisionV1Schema,
  metadata: WorkflowDefinitionMetadataV1Schema,
  purpose: z.optional(WorkflowDefinitionPurposeV1Schema),
  savedFrom: z.optional(WorkflowSavedFromV1Schema),
  publication: z.optional(z.literal(true)),
  /** Static authored step labels, written atomically with the definition for header-only cards. */
  previewSteps: z.optional(z.array(z.string())),
  previewAgents: z.optional(z.array(asProtocolZod(PluginContributionIdentityV1Schema))),
  /** Explicit literal Review scopes in the authored graph; absent on older headers. */
  previewReviewScopes: z.optional(z.array(ReviewScopeSchema)),
  excerpt: z.optional(z.string().check(z.maxLength(ARTIFACT_EXCERPT_MAX_CHARS_V1))),
}));
export type WorkflowDefinitionArtifactHeaderV1 = z.infer<typeof WorkflowDefinitionArtifactHeaderV1Schema>;
export const WorkflowDefinitionArtifactHeaderV1ReadSchema = createStoredReadSchema(WorkflowDefinitionArtifactHeaderV1Schema);

/** A restored body is a new physical revision, not a rewrite of its historical row. */
export function retargetWorkflowDefinitionArtifactHeaderV1(input: Readonly<{
  artifactId: string;
  header: Readonly<Record<string, unknown>>;
  expectedRevision: WorkflowArtifactRevisionV1;
  nextRevision: WorkflowArtifactRevisionV1;
}>): WorkflowDefinitionArtifactHeaderV1 {
  const parsed = WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(input.header);
  if (!parsed.success || parsed.data.definitionId !== input.artifactId
    || parsed.data.revision.headerVersion !== input.expectedRevision.headerVersion
    || parsed.data.revision.bodyVersion !== input.expectedRevision.bodyVersion) {
    throw Object.assign(new Error('artifact_content_unavailable'), { code: 'content_unavailable' });
  }
  return { ...parsed.data, revision: WorkflowArtifactRevisionV1Schema.parse(input.nextRevision) };
}

export const WorkflowDefinitionArtifactBodyV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('workflow-definition.v1'),
  definition: WorkflowDefinitionV1Schema,
}));
export type WorkflowDefinitionArtifactBodyV1 = z.infer<typeof WorkflowDefinitionArtifactBodyV1Schema>;
export const WorkflowDefinitionArtifactBodyV1ReadSchema = createStoredReadSchema(WorkflowDefinitionArtifactBodyV1Schema);

/**
 * Default execution class frozen for the admitted Run. Workflow-only attached
 * Runs are retired; Session-attached Execution Runs outside Workflows are not.
 */
export { WorkflowRunExecutionTargetV1Schema };
export type WorkflowRunExecutionTargetV1 = z.infer<typeof WorkflowRunExecutionTargetV1Schema>;

export const WorkflowAcceptedParticipantV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('session'), session: ActionSessionAddressV1Schema,
    machineId: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('model'), launch: SessionSpawnNewSelectionV2Schema }),
]));
export type WorkflowAcceptedParticipantV1 = z.infer<typeof WorkflowAcceptedParticipantV1Schema>;

const MaterializedPresetBindings = () => z.optional(AdmittedPresetSecretBindingsV1Schema);

export const WorkflowMaterializedLeafV1Schema = lazyZodSchema(() => z.strictObject({
  authoredLocatorLeafFingerprint: z.optional(WorkflowRepositoryDigestV1Schema),
  approvalProfileSource: z.optional(WorkflowApprovalProfileSourceV1Schema),
  /** Destination Environment owner saved on the trigger. */
  automaticDeploymentOwner: z.optional(ArtifactOwnerV1Schema),
  /** Source Environment owner saved on the trigger for a promotion. */
  automaticDeploymentSourceOwner: z.optional(ArtifactOwnerV1Schema),
  sourceKey: z.string().check(z.minLength(1)), blockId: z.string().check(z.minLength(1)),
  kind: z.enum(['step', 'action', 'workflow', 'wait', 'code', 'finish']),
  selection: WorkflowAcceptedStepExecutionSelectionV1Schema,
  /** Lexical workspace intent before defaults are flattened into selection. */
  authoredWorkspace: WorkflowStepExecutionSelectionSchema.shape.workspace._zod.def.innerType,
  executionTarget: WorkflowRunExecutionTargetV1Schema,
  participant: z.optional(WorkflowAcceptedParticipantV1Schema),
  role: zMini.optional(ResolvedRoleV1Schema),
  /** Roles this Action names inside its own input, by id. Unlike `role`, they never choose the step's engine. */
  inputRoles: z.optional(z.record(z.string(), ResolvedRoleV1Schema)),
  /** Reference-only credentials for this particular admitted Session start. */
  admittedPresetSecretBindingsV1: MaterializedPresetBindings(),
  /** Automation drafts frozen with the selected setup, admitted at standing Session birth. */
  initialTriggers: z.optional(z.array(SessionInitialTriggerV1Schema)),
  /** A conditional Agent leaf with a frozen no-effect admission result. */
  unavailableEngine: z.optional(z.strictObject({
    code: z.literal('target_unavailable'), reason: z.literal('engine_unavailable'),
    roleId: z.string().check(z.minLength(1)), agentTargetKey: z.optional(z.string()),
    ...RoleEngineUnavailableDisplayV1Schema.shape,
  })),
  /** Frame-local Session inputs or this Review leaf's explicit admitted roster. */
  sessionAuthorityBindings: z.optional(z.array(z.strictObject({
    inputName: z.optional(WorkflowInputNameSchema),
    targets: z.array(z.strictObject({ address: ActionSessionAddressV1Schema, machineId: z.string().check(z.minLength(1)) })),
  }))),
  /** Verified Session placement for each immutable input admitted to this leaf. */
  sessionBindings: z.optional(z.strictObject({
    inputName: WorkflowInputNameSchema,
    defaultFrom: z.optional(z.literal('origin_session')),
    targets: z.array(z.strictObject({ address: ActionSessionAddressV1Schema, machineId: z.string().check(z.minLength(1)) })),
  })),
  /** Finite choices frozen at admission; invocation items can only select this roster. */
  engineBindings: z.optional(z.strictObject({
    reference: WorkflowSelectionBindingV1Schema,
    selections: z.array(z.strictObject({
      value: WorkflowLiteralEngineSelectionV1Schema,
      selection: WorkflowAcceptedStepExecutionSelectionV1Schema,
      executionTarget: WorkflowRunExecutionTargetV1Schema,
      role: zMini.optional(ResolvedRoleV1Schema),
      admittedPresetSecretBindingsV1: MaterializedPresetBindings(),
      initialTriggers: z.optional(z.array(SessionInitialTriggerV1Schema)),
    })),
  })),
  participantBindings: z.optional(z.strictObject({
    reference: WorkflowParticipantBindingV1Schema,
    selections: z.array(z.strictObject({
      value: AuthoredExecutableParticipantSelectionV1Schema,
      participant: WorkflowAcceptedParticipantV1Schema,
      selection: WorkflowAcceptedStepExecutionSelectionV1Schema,
      executionTarget: WorkflowRunExecutionTargetV1Schema,
      role: zMini.optional(ResolvedRoleV1Schema),
      admittedPresetSecretBindingsV1: MaterializedPresetBindings(),
      initialTriggers: z.optional(z.array(SessionInitialTriggerV1Schema)),
    })),
  })),
  childRef: zMini.optional(WorkflowDefinitionRefV1StringSchema),
  actionId: z.optional(z.string().check(z.minLength(1))),
  actionContract: z.optional(z.strictObject({ inputSchema: StrictJsonValueSchema, outputSchema: StrictJsonValueSchema,
    secretInputPaths: z.optional(z.array(InputPathSchema)),
    completion: zMini.optional(StrictJsonValueSchema) })),
  actionInput: z.optional(z.record(z.string(), StrictJsonValueSchema)),
}));
export type WorkflowMaterializedLeafV1 = z.infer<typeof WorkflowMaterializedLeafV1Schema>;
/** An interface keeps its name in declarations; written out, this list is most of every snapshot type that holds it. */
export interface WorkflowMaterializedLeavesV1SchemaType extends z.ZodMiniArray<typeof WorkflowMaterializedLeafV1Schema> {}
const WorkflowMaterializedLeavesV1Schema: WorkflowMaterializedLeavesV1SchemaType = lazyZodSchema(() => z.array(WorkflowMaterializedLeafV1Schema));
export const WorkflowFrozenChildrenV1Schema = lazyZodSchema(() => z.record(WorkflowDefinitionRefV1StringSchema, WorkflowDefinitionV1Schema));


/** Private relation frozen by admission, inside the existing Run envelope. */
const WorkflowAcceptedTargetSessionIdsV1Schema = lazyZodSchema(() => z.optional(z.array(preservedBoundedNfcString(191, 'Session ids'))));

export const WorkflowTriggerEventValuesV1Schema = lazyZodSchema(() => z.array(z.strictObject({
  event: WorkflowTriggerEventReferenceV1Schema.shape.event, path: WorkflowTriggerEventReferenceV1Schema.shape.path, value: StrictJsonValueSchema,
})));

export const WorkflowRunMockOutputsV1Schema = lazyZodSchema(() => z.array(z.strictObject({
  occurrencePath: WorkflowInvocationPathV1Schema,
  output: StrictJsonValueSchema,
})));

const WorkflowRunOpenedSeedV1Schema = lazyZodSchema(() => {
  const { invocationPath, attempt, blockKind, frame, container, result, reading, reason, wait } = WorkflowProgressEnvelopeV1Schema.shape;
  const { waitEndsAt, dateOnly } = wait._zod.def.innerType.shape;
  return z.strictObject({
    ...WorkflowRunSeedAddressV1Schema.shape,
    definition: WorkflowDefinitionV1Schema,
    frozenChildren: WorkflowFrozenChildrenV1Schema,
    inputs: WorkflowResolvedInputsV1Schema,
    triggerEventValues: z.optional(WorkflowTriggerEventValuesV1Schema),
    facts: z.array(z.strictObject({
      index: WorkflowRunInvocationIndexV1Schema,
      progress: z.strictObject({ invocationPath, attempt, blockKind, frame, container, result, reading,
        wait: z.optional(z.strictObject({ waitEndsAt, dateOnly })),
        stepSettings: z.optional(WorkflowRunStepSettingsV1Schema),
        /** Captured Goal revision from the completed Agent step's input. */
        judgedGoalRevision: z.optional(z.nullable(SessionWorkStateIdentifierV1Schema)),
        /** The reason code and, for quiet stops, the resolved explanation. */
        reason: z.optional(z.pick(reason._zod.def.innerType, { code: true, message: true })) }),
    })),
  });
});

/** Reclaim uses the admitted requester's read-only facts inside the destination Run envelope. */
export const WorkflowRunExecutionSeedV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('replay'), fromOccurrencePath: WorkflowInvocationPathV1Schema, source: WorkflowRunOpenedSeedV1Schema }),
  z.strictObject({ kind: z.literal('test_step'), fromOccurrencePath: WorkflowInvocationPathV1Schema,
    source: z.optional(WorkflowRunOpenedSeedV1Schema), mockOutputs: z.optional(WorkflowRunMockOutputsV1Schema) }),
]));
export type WorkflowRunExecutionSeedV1 = z.infer<typeof WorkflowRunExecutionSeedV1Schema>;

export const WorkflowMorningDigestSpanV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('previous_run'), since: z.number().check(z.int(), z.nonnegative()) }),
  z.strictObject({ kind: z.literal('first'), periodMs: z.number().check(z.int(), z.positive()) }),
]));
export type WorkflowMorningDigestSpanV1 = z.infer<typeof WorkflowMorningDigestSpanV1Schema>;

/** On an encrypted Account, the Team the starting device knows this Run is for. Only its members get the Run's key. */
const workflowRunSealedTeam = () => z.optional(z.string().check(z.minLength(1)));

const workflowMaterializationFields = () => ({
  startSettingsApplied: z.optional(SessionStartSettingsV1Schema),
  keepPassedTestFilms: z.optional(z.literal(true)),
  testSelection: z.optional(WorkflowAcceptedTestSelectionV1Schema),
  triggerEventValues: z.optional(WorkflowTriggerEventValuesV1Schema),
  approvedOperation: z.optional(WorkflowApprovedOperationV1Schema),
  targetSessionIds: WorkflowAcceptedTargetSessionIdsV1Schema,
  requiresMachineStartCapacity: z.optional(z.boolean()),
  startedBy: WorkflowRunStartedByV1Schema,
  visibleTeamId: workflowRunSealedTeam(),
  workDepth: z.number().check(z.int(), z.nonnegative(), z.int()),
  workCapacityShareV1: z.optional(z.number().check(z.int(), z.nonnegative())),
  roleOverrides: z.optional(WorkflowRoleOverridesV1Schema),
  authoredDefinition: WorkflowDefinitionV1Schema,
  materializedLeaves: WorkflowMaterializedLeavesV1Schema,
  frozenChildren: WorkflowFrozenChildrenV1Schema,
  /** Who saved each saved Workflow or repository file inside this one, null when nobody is named. Absent when there is none. */
  frozenChildrenSavedBy: z.optional(z.record(WorkflowDefinitionRefV1StringSchema, z.nullable(WorkflowDefinitionSavedByV1Schema))),
  repositoryDigests: z.optional(z.record(WorkflowRepositoryRefV1Schema, WorkflowRepositoryDigestV1Schema)),
});

/** Host-stamped cause retained inside the accepted Run's existing origin custody. */
export const WorkflowAcceptedOriginV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('direct'),
  originSessionId: zMini.optional(preservedBoundedNfcString(191, 'Session ids')),
  executionRunStarter: z.optional(HostedRunStartedByV1Schema),
  discussion: z.optional(WorkflowDiscussionOriginV1Schema),
  actionRequestAttributionV1: z.optional(ActionRequestAttributionV1Schema),
  /** The Review owner started this round with the accepted Workflow inputs. */
  reviewRoundAdmitted: z.optional(z.literal(true)),
  /** A continued Improve Run corrects the settled Review of this admitted source Run. */
  reviewImproveSource: z.optional(z.strictObject({ runId: WorkflowRunIdV1Schema, reviewId: z.string().check(z.minLength(1)) })),
  /** Root correction leaves in the host-generated Improve Workflow. */
  reviewCorrectionStepIds: z.optional(z.array(WorkflowBlockIdSchema)),
  /** Authenticated direct starter; a participant supplies its real persona later. */
  authenticatedStarterV1: z.optional(z.strictObject({
    requestRef: ActionRequestAttributionV1Schema.shape.requestRef,
    requester: ActionRequestRequesterV1Schema,
  })),
  /** The Run's owner said yes to this start, which their Agent asked for. */
  startApprovedBy: z.optional(z.strictObject({ accountId: ActionRequestRequesterV1Schema.shape.accountId })),
  /** The Run's owner pressed Run now on the trigger: it weighs as much as the schedule they switched on. */
  invokedByOwner: z.optional(z.literal(true)),
  /** The person set this Run's trigger to Ask, so no step counts as their own. */
  triggerAsks: z.optional(z.literal(true)),
  // No longer written or read. Runs admitted while outside events were restricted by default still hold both.
  outsideStartSourceKind: z.optional(OutsideWorkflowStartSourceKindV1Schema),
  newSessionApprovalProfileId: z.optional(ApprovalProfileIdV1Schema),
  /** Invoking policy for contained effects, never a durable present-person grant. */
  actionPolicy: z.optional(z.strictObject({
    surface: z.optional(z.keyof(ActionSurfaceSchema)),
    authority: ActionRequiredAuthoritySchema,
    actionsSettings: z.optional(ActionsSettingsV1Schema),
    pressedWorkflowApprovalProfiles: z.optional(z.array(SessionApprovalProfilePolicyV1Schema)),
    approvalProfileId: z.optional(z.nullable(ApprovalProfileIdV1Schema)),
    approvalProfileSource: z.optional(WorkflowApprovalProfileSourceV1Schema),
    approvalProfileTeamOrGroupDerived: z.optional(z.boolean()),
  })),
}));
export type WorkflowAcceptedOriginV1 = z.infer<typeof WorkflowAcceptedOriginV1Schema>;

export function workflowResultFollowsRunV1(accepted: Readonly<{ origin?: WorkflowAcceptedOriginV1 }>): boolean {
  return accepted.origin?.executionRunStarter !== undefined;
}

export const WorkflowAcceptedAutomationSourceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('automation'),
  automationId: asProtocolZod(AutomationIdV1Schema),
  definitionId: zMini.optional(WorkflowDefinitionIdV1Schema),
  revision: z.optional(WorkflowArtifactRevisionV1Schema),
  savedBy: zMini.optional(zMini.nullable(WorkflowDefinitionSavedByV1Schema)),
  /** Who wrote the steps straight into the trigger; there is no saved Workflow then. */
  inlineSavedBy: zMini.optional(WorkflowDefinitionSavedByV1Schema),
}));

const WorkflowHomeViewCheckCrossingV1Schema = lazyZodSchema(() => z.safeExtend(WorkflowMetricCrossingV1Schema, {
  /** Present when the crossing came from a different View than the accepted response uses. */
  originalView: z.optional(z.pick(HomeViewCheckLocatorV1Schema, { viewId: true, viewRevision: true })),
}));
export type WorkflowHomeViewCheckCrossingV1 = z.infer<typeof WorkflowHomeViewCheckCrossingV1Schema>;

const WorkflowAcceptedSnapshotAutomationV1Schema = lazyZodSchema(() => z.strictObject({
  /** The original observation, carried into the accepted Run and reused on resume. */
  homeViewCheckCrossing: z.optional(WorkflowHomeViewCheckCrossingV1Schema),
  morningDigestSpan: z.optional(WorkflowMorningDigestSpanV1Schema),
  checkNow: z.optional(WorkflowSeriesConditionV1Schema),
  subject: z.optional(asProtocolZod(TriageEntryRefV1Schema)),
  ...workflowMaterializationFields(),
  definition: WorkflowDefinitionV1Schema,
  /** Account-private display metadata frozen with the accepted program. */
  metadata: z.nullable(WorkflowDefinitionMetadataV1Schema),
  inputs: WorkflowResolvedInputsV1Schema,
  machineId: preservedBoundedNfcString(191, 'Machine ids'),
  executionTarget: WorkflowRunExecutionTargetV1Schema,
  workspaceTarget: WorkflowAcceptedWorkspaceTargetV1Schema,
  origin: z.optional(WorkflowAcceptedOriginV1Schema),
  resultDelivery: z.optional(WorkflowResultDeliveryV1Schema),
  authorization: z.lazy((): typeof WorkflowAcceptedAuthorizationV1Schema => WorkflowAcceptedAuthorizationV1Schema),
  source: WorkflowAcceptedAutomationSourceV1Schema,
}).check(z.superRefine((value, context) => {
  if (value.source.definitionId !== undefined && value.source.savedBy === undefined) {
    context.addIssue({ code: 'custom', path: ['source', 'savedBy'], message: 'Saved sources must freeze the authorship observation' });
  }
  if (value.workspaceTarget.project.machineId !== value.machineId) {
    context.addIssue({
      code: 'custom',
      path: ['workspaceTarget', 'project', 'machineId'],
      message: 'Project workspace must use the immutable Run Machine',
    });
  }
  if (value.resultDelivery?.kind === 'originating_session' && value.resultDelivery.originSessionId !== value.origin?.originSessionId) {
    context.addIssue({ code: 'custom', path: ['resultDelivery', 'originSessionId'], message: 'Delivery must use the frozen origin Session' });
  }
  if (value.resultDelivery?.kind === 'originating_discussion' && !sameStrictJsonValue(value.origin?.discussion,
    { discussion: value.resultDelivery.discussion, messageId: value.resultDelivery.messageId, throughSeq: value.resultDelivery.throughSeq })) {
    context.addIssue({ code: 'custom', path: ['resultDelivery'], message: 'Delivery must use the frozen Discussion occurrence' });
  }
})));

/** The accepted facts without the signed authority a host keeps for the Run. */
export const WorkflowAcceptedAuthorizationBaseV1Schema = lazyZodSchema(() => z.strictObject({
  admittedPermissionCeiling: asProtocolZod(AgentPermissionIntentV1Schema),
  machineDriveReach: zMini.optional(MachineReachV1Schema),
  machineDriveReachCallerMachineId: zMini.optional(preservedBoundedNfcString(191, 'Machine ids')),
  /** What the Run whose Agent started this one may not do. Every step is held to it. */
  callerLimits: zMini.optional(AgentStartCallerLimitsV1Schema),
  principal: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('host') }),
    z.strictObject({ kind: z.literal('session'), sessionId: preservedBoundedNfcString(191, 'Session ids') }),
    z.strictObject({
      kind: z.literal('plugin'),
      pluginId: preservedBoundedNfcString(191, 'Plugin ids'),
      contributionLocalId: zMini.optional(preservedBoundedNfcString(191, 'Plugin contribution ids')),
      sourceCustody: PluginSourceCustodyV1Schema,
    }),
    z.strictObject({
      kind: z.literal('api'),
      accountId: preservedBoundedNfcString(191, 'Account ids'),
      principalId: preservedBoundedNfcString(191, 'API principal ids'),
      credentialId: preservedBoundedNfcString(191, 'API credential ids'),
    }),
  ]),
  sourceAuthority: zMini.optional(SessionInputSourceAuthorityV1Schema),
}));

// A signed root can itself carry a Workflow origin. Name this recursive wire
// boundary instead of asking inference to expand the root back into its Run.
export type WorkflowAcceptedAuthorizationV1 = z.infer<typeof WorkflowAcceptedAuthorizationBaseV1Schema> & Readonly<{
  externalActionExecutionAuthorization?: Pick<ExternalActionExecutionAuthorizationV1, 'v' | 'token' | 'binding' | 'requesterAccountContext'>;
  reviewedChild?: z.infer<typeof ReviewedActionChildHttpProofV1Schema>;
}>;

const WorkflowAcceptedExternalActionAuthorizationV1Schema: z.ZodMiniType<NonNullable<WorkflowAcceptedAuthorizationV1['externalActionExecutionAuthorization']>> = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), token: z.string().check(z.minLength(1)),
  binding: ExternalActionExecutionAuthorizationV1Schema.shape.binding,
  requesterAccountContext: ExternalActionExecutionAuthorizationV1Schema.shape.requesterAccountContext,
}));

export const WorkflowAcceptedAuthorizationV1Schema: z.ZodMiniType<WorkflowAcceptedAuthorizationV1> = lazyZodSchema(() => z.extend(WorkflowAcceptedAuthorizationBaseV1Schema, {
  /** Original signed authority and sealed requester custody; no host-private readers or unsealed Account material. */
  externalActionExecutionAuthorization: z.optional(WorkflowAcceptedExternalActionAuthorizationV1Schema),
  reviewedChild: z.optional(ReviewedActionChildHttpProofV1Schema),
}).check(z.superRefine((value, context) => {
  const binding = value.externalActionExecutionAuthorization?.binding;
  if (binding && ('authentication' in binding ? value.principal.kind === 'api'
    : value.principal.kind !== 'api' || value.principal.accountId !== binding.accountId
      || value.principal.principalId !== binding.principalId || value.principal.credentialId !== binding.credentialId)
    || value.reviewedChild && !binding) {
    context.addIssue({ code: 'custom', path: ['externalActionExecutionAuthorization'],
      message: 'Retained external authority must match the accepted principal' });
  }
})));

/**
 * The signed Session turn that started a Run for another person. It proves who may answer the Run's
 * Asks and nothing else: the Run's steps are the Account's own work, so it never joins their admission.
 */
export function readWorkflowRunRequesterStartV1(authorization: Pick<WorkflowAcceptedAuthorizationV1, 'externalActionExecutionAuthorization'>):
  WorkflowAcceptedAuthorizationV1['externalActionExecutionAuthorization'] {
  const start = authorization.externalActionExecutionAuthorization;
  return start && 'authentication' in start.binding && start.binding.sessionActionOrigin
    && start.binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 ? start : undefined;
}

const WORKFLOW_PERMISSION_CEILING_BY_ORDINAL = [
  'read-only',
  'default',
  'safe-yolo',
  'yolo',
] as const;

/**
 * Derives the least privileged canonical ceiling that admits every effective
 * leaf in one normalized frozen Workflow program. Agent steps use the canonical
 * `default` permission when omitted; other leaves grant only declared authority.
 * Materialized child starts contribute their effective permissions separately.
 * Same-privilege aliases (`plan`, `acceptEdits`, `bypassPermissions`) collapse
 * to one stable admitted intent rather than making definition order authority.
 */
export function deriveWorkflowAcceptedPermissionCeilingV1(
  definition: WorkflowDefinitionV1,
  additionalDefinitions: readonly WorkflowDefinitionV1[] = [],
  additionalPermissions: readonly AgentPermissionIntentV1[] = [],
): AgentPermissionIntentV1 {
  let maximumOrdinal = 0;
  for (const permission of additionalPermissions) {
    const ordinal = resolvePermissionPrivilegeOrdinal(permission);
    if (ordinal === null) throw new TypeError('Workflow permission mode is invalid');
    maximumOrdinal = Math.max(maximumOrdinal, ordinal);
  }
  for (const program of [definition, ...additionalDefinitions]) {
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(program))) {
      if (block.kind === 'step' || block.kind === 'action' || block.kind === 'wait' || block.kind === 'workflow' || block.kind === 'code') {
        const ordinal = resolvePermissionPrivilegeOrdinal(
          block.kind === 'code'
            ? (program.defaults.permissionMode ?? 'default')
            : (resolveWorkflowStepSelectionV1({ defaults: program.defaults, step: block.execution }).selection.permissionMode
              ?? (block.kind === 'step' ? 'default' : 'read-only')),
        );
        if (ordinal === null) throw new TypeError('Workflow step permission mode is invalid');
        maximumOrdinal = Math.max(maximumOrdinal, ordinal);
      }
    }
  }
  return WORKFLOW_PERMISSION_CEILING_BY_ORDINAL[maximumOrdinal];
}

/** Reviewed content stays inline; an authorized Artifact binding supplies grant lineage only. */
export const WorkflowAcceptedInlineSourceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('inline'),
  sourceArtifactId: zMini.optional(WorkflowDefinitionIdV1Schema),
  /** Saver of a source Workflow, or null when source ownership did not qualify at admission.
   * An inline draft without source provenance is its starter's own request. */
  sourceSavedBy: zMini.optional(zMini.nullable(WorkflowDefinitionSavedByV1Schema)),
}));

export function isSavedSuiteForRepositoryMemberSources(
  source: z.infer<typeof WorkflowAcceptedDirectSourceV1Schema> | z.infer<typeof WorkflowAcceptedAutomationSourceV1Schema>,
  purpose: WorkflowDefinitionV1['purpose'],
  originKind: string | undefined,
): boolean {
  return purpose === 'suite' && originKind !== 'automation'
    && (source.kind === 'saved' || (source.kind === 'inline' && source.sourceArtifactId !== undefined));
}

export const WorkflowAcceptedDirectSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  WorkflowAcceptedInlineSourceV1Schema,
  WorkflowAcceptedRepositorySourceV1Schema,
  z.strictObject({
    kind: z.literal('saved'),
    definitionId: WorkflowDefinitionIdV1Schema,
    revision: WorkflowArtifactRevisionV1Schema,
    savedBy: zMini.nullable(WorkflowDefinitionSavedByV1Schema),
  }),
  z.strictObject({ kind: z.literal('catalog'), ref: WorkflowDefinitionRefV1StringSchema,
    version: z.union([z.number().check(z.int(), z.nonnegative(), z.int()), z.string().check(z.minLength(1))]) }),
]));

const WorkflowAcceptedSnapshotDirectV1Schema = lazyZodSchema(() => z.strictObject({
  morningDigestSpan: z.optional(WorkflowMorningDigestSpanV1Schema),
  subject: z.optional(asProtocolZod(TriageEntryRefV1Schema)),
  ...workflowMaterializationFields(),
  definition: WorkflowDefinitionV1Schema,
  /** Inline sources may have no display metadata; admission freezes that absence. */
  metadata: z.nullable(WorkflowDefinitionMetadataV1Schema),
  source: WorkflowAcceptedDirectSourceV1Schema,
  frozenRepositoryTestSources: z.optional(z.partialRecord(WorkflowRepositoryRefV1Schema,
    z.pick(WorkflowRepositorySourceLocationV1Schema, { branch: true, checkout: true }))),
  inputs: WorkflowResolvedInputsV1Schema,
  machineId: preservedBoundedNfcString(191, 'Machine ids'),
  executionTarget: WorkflowRunExecutionTargetV1Schema,
  workspaceTarget: WorkflowAcceptedWorkspaceTargetV1Schema,
  origin: WorkflowAcceptedOriginV1Schema,
  authorization: WorkflowAcceptedAuthorizationV1Schema,
  resultDelivery: z.optional(WorkflowResultDeliveryV1Schema),
  executionSeed: z.optional(WorkflowRunExecutionSeedV1Schema),
  startChoicesReceipt: z.optional(z.string().check(z.base64())),
}).check(z.superRefine((value, context) => {
  if (value.frozenRepositoryTestSources && (!isSavedSuiteForRepositoryMemberSources(value.source, value.definition.purpose, value.origin?.kind)
    || Object.keys(value.frozenRepositoryTestSources).some(ref => value.frozenChildren[ref]?.purpose !== 'test'))) {
    context.addIssue({ code: 'custom', path: ['frozenRepositoryTestSources'], message: 'Sources must describe repository Tests in a saved Suite' });
  }
  if (value.workspaceTarget.project.machineId !== value.machineId) {
    context.addIssue({
      code: 'custom',
      path: ['workspaceTarget', 'project', 'machineId'],
      message: 'Project workspace must use the immutable Run Machine',
    });
  }
  if (value.resultDelivery?.kind === 'originating_session' && value.origin.originSessionId !== value.resultDelivery.originSessionId) {
    context.addIssue({
      code: 'custom',
      path: ['resultDelivery', 'originSessionId'],
      message: 'Result delivery must target the frozen originating Session',
    });
  }
  if (value.executionSeed && (value.resultDelivery || value.origin.discussion
    || (value.source.kind !== 'inline' && (value.executionSeed.kind !== 'replay' || value.source.kind !== 'saved')))) {
    context.addIssue({ code: 'custom', path: ['executionSeed'], message: 'A seeded start needs a private Workflow draft or saved replay' });
  }
  if (value.resultDelivery?.kind === 'originating_discussion' && !sameStrictJsonValue(value.origin.discussion,
    { discussion: value.resultDelivery.discussion, messageId: value.resultDelivery.messageId, throughSeq: value.resultDelivery.throughSeq })) {
    context.addIssue({ code: 'custom', path: ['resultDelivery'], message: 'Delivery must use the frozen Discussion occurrence' });
  }
})));

/** Immutable admitted program; Artifact edits and caller-turn lifetime cannot alter it. */
export const WorkflowAcceptedSnapshotV1Schema: z.ZodMiniUnion<readonly [
  typeof WorkflowAcceptedSnapshotAutomationV1Schema,
  typeof WorkflowAcceptedSnapshotDirectV1Schema,
]> = lazyZodSchema(() => z.union([
  WorkflowAcceptedSnapshotAutomationV1Schema,
  WorkflowAcceptedSnapshotDirectV1Schema,
]));
export type WorkflowAcceptedSnapshotV1 = z.infer<typeof WorkflowAcceptedSnapshotV1Schema>;

/**
 * Whether the origin Session's own Agent started this Run. Only then may the Run's work wake that Session.
 * A Run that a step started is also `agent`, but its result goes to the step and not to a Session.
 */
export function isWorkflowRunStartedByOriginAgentV1(
  accepted: Readonly<{ startedBy: WorkflowAcceptedSnapshotV1['startedBy']; resultDelivery?: Readonly<{ kind: string }> }>,
): boolean {
  return accepted.startedBy === 'agent' && accepted.resultDelivery?.kind === 'originating_session';
}

/** Home admits a deployed template without a workspace or Machine assignment. */
export const WorkflowAcceptedCloudSnapshotV1Schema = lazyZodSchema(() => z.strictObject({
  ...workflowMaterializationFields(),
  definition: WorkflowDefinitionV1Schema,
  metadata: z.nullable(WorkflowDefinitionMetadataV1Schema),
  inputs: WorkflowResolvedInputsV1Schema,
  machineId: z.null(),
  executionTarget: z.null(),
  workspaceTarget: z.null(),
  authorization: WorkflowAcceptedAuthorizationV1Schema,
  source: WorkflowAcceptedAutomationSourceV1Schema,
}));
export type WorkflowAcceptedCloudSnapshotV1 = z.infer<typeof WorkflowAcceptedCloudSnapshotV1Schema>;

export const WorkflowRunAcceptedContentV1Schema: z.ZodMiniUnion<readonly [
  typeof WorkflowAcceptedSnapshotV1Schema,
  typeof WorkflowAcceptedCloudSnapshotV1Schema,
]> = lazyZodSchema(() => z.union([
  WorkflowAcceptedSnapshotV1Schema,
  WorkflowAcceptedCloudSnapshotV1Schema,
]));
export type WorkflowRunAcceptedContentV1 = z.infer<typeof WorkflowRunAcceptedContentV1Schema>;

/**
 * The accepted facts a Run list row shows: names, starter, origin, place and
 * destinations. A stored read through this projection drops the frozen
 * program (definitions, leaves, approvals) without admitting it; Run detail
 * and authored-step labels open the complete snapshot.
 */
export const WorkflowAcceptedSnapshotListingV1Schema = lazyZodSchema(() => z.object({
  targetSessionIds: WorkflowAcceptedTargetSessionIdsV1Schema,
  startedBy: WorkflowRunStartedByV1Schema,
  visibleTeamId: workflowRunSealedTeam(),
  authoredDefinition: z.pipe(z.object({
    inputs: WorkflowDefinitionBaseSchema.shape.inputs,
    blocks: z.unknown(),
  }), z.transform(({ inputs, blocks }) => ({
    inputs,
    // Derive display text without admitting/copying executable declarations;
    // the list drops the frozen program after counting its authored leaves.
    displayTitle: workflowDefinitionDisplayTitleV1(Array.isArray(blocks) ? blocks : []),
  }))),
  metadata: z.nullable(WorkflowDefinitionMetadataV1Schema),
  source: z.union([WorkflowAcceptedDirectSourceV1Schema, WorkflowAcceptedAutomationSourceV1Schema]),
  machineId: z.nullable(preservedBoundedNfcString(191, 'Machine ids')),
  workspaceTarget: z.nullable(WorkflowAcceptedWorkspaceTargetV1Schema),
  origin: z.optional(WorkflowAcceptedOriginV1Schema),
}));
export type WorkflowAcceptedSnapshotListingV1 = z.infer<typeof WorkflowAcceptedSnapshotListingV1Schema>;

/**
 * A Run row's display summary: the listing facts above, sealed beside the
 * accepted snapshot at admission (stored purpose `display_summary`) so a Run
 * list does not ship the frozen program. Destinations are always resolved.
 */
export const ASSIGNED_ISSUE_INPUT_V1 = 'assignedIssue';

export const WorkflowRunDisplaySummaryV1Schema = lazyZodSchema(() => z.strictObject({
  targetSessionIds: z.array(preservedBoundedNfcString(191, 'Session ids')),
  entryRef: z.optional(asProtocolZod(TriageEntryRefV1Schema)),
  entryIdentifier: z.optional(z.string().check(z.minLength(1))),
  startedBy: WorkflowRunStartedByV1Schema,
  visibleTeamId: workflowRunSealedTeam(),
  authoredDefinition: z.strictObject({
    inputs: WorkflowDefinitionBaseSchema.shape.inputs,
    displayTitle: z.nullable(z.string()),
  }),
  metadata: z.nullable(WorkflowDefinitionMetadataV1Schema),
  source: z.union([WorkflowAcceptedDirectSourceV1Schema, WorkflowAcceptedAutomationSourceV1Schema]),
  machineId: z.nullable(preservedBoundedNfcString(191, 'Machine ids')),
  workspaceTarget: z.nullable(WorkflowAcceptedWorkspaceTargetV1Schema),
  origin: z.optional(WorkflowAcceptedOriginV1Schema),
  /**
   * The authored names a held step's row shows (Inbox attention), so an attention page reads this
   * summary instead of the frozen program. Keyed by `workflowRunStepNameKeyV1`: the enclosing
   * workflow-block chain plus the block (steps) or the parallel block and branch (lanes).
   * Absent on summaries sealed before it existed: the row then shows the step's kind.
   */
  stepNames: z.optional(z.strictObject({
    steps: z.record(z.string(), z.strictObject({ kind: z.string(), name: z.string() })),
    lanes: z.record(z.string(), z.string()),
  })),
}));
export type WorkflowRunDisplaySummaryV1 = z.infer<typeof WorkflowRunDisplaySummaryV1Schema>;
/** One owner for the summary's step/lane name keys (writer and reader). */
export function workflowRunStepNameKeyV1(workflowChain: readonly string[], ...ids: readonly string[]): string {
  return JSON.stringify([...workflowChain, '|', ...ids]);
}
