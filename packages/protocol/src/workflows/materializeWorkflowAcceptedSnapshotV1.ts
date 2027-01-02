import { isSavedSuiteForRepositoryMemberSources } from './workflowDefinitionV1.js';
import { resolvePermissionPrivilegeOrdinal } from '../actions/permissionPrivilege.js';
import type { RoleWorkspaceWritesV1 } from '../prompts/roles/roleWorkspaceWritesV1.js';
import { resolveWorkspaceWritesV1 } from '../prompts/roles/roleWorkspaceWritesV1.js';
import { resolveWorkStartSettingDecisionsV1, type WorkflowJobPresetWorkSettingsV1, type WorkStartSettingDecisionsV1 } from '../sessions/workStartPreferencesV1.js';
import { LeveledSettingDecisionSourceV1Schema } from '../teams/managedDefaults.js';
import { readEmptyOptionalWorkflowCommandInputV1, readWorkflowShellCommandInputV1, WorkflowMachineCommandInputV1Schema } from './workflowMachineCommandInputV1.js';
import { projectWorkflowReadingReportInputV1 } from './workflowReportDeclarationV1.js';
import { readWorkflowBrowserDefaultFieldsV1 } from '../actions/specs/browser.js';
import type { ReviewedConnectedAccountV1 } from '../connect/qualifiedConnectedAccountPersistence.js';
import type { QualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { isNormalizedStrictPluginJsonObject } from '../plugins/contributions/strictJsonValue.js';
import { resolveWorkflowApprovalProfileSelectionV1, workflowApprovalProfileReachesStepV1,
  workflowStepWritesIntoExistingSessionV1, type WorkflowApprovalProfileSelectionV1 } from '../actions/approvalProfiles.js';
import { projectRecordedWorkflowTriggerEventValuesV1, sealWorkflowTriggerEventValuesV1,
  type WorkflowTriggerEventOccurrenceV1, type WorkflowTriggerEventValueV1 } from './workflowTriggerEventReferenceV1.js';
import { buildBackendTargetKeyV2, parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import type { AgentExecutionTargetV1 } from '../agents/executionTargetV1.js';
import { capturePresetSecretBindingsV1, readLaunchValuesPresetIdV1, type AdmittedPresetSecretBindingsV1, type SecretReferenceOverlayV1 } from '../profiles/secretReferenceOverlayV1.js';
import type { AgentStartAdmissionV1, AgentStartRefusalV1, AgentStartRequestV1, MaterializedWorkflowLeafV1, Unresolved } from '../account/settings/admitAgentStartV1.js';
import { isAgentStartActionV1, projectActionWorkflowSelectionInputV1, projectAgentStartSelectionV1, resolveActionAgentStartRequestsV1, resolveWorkflowAgentDefaultV1, workflowActionAwaitsAgentV1 } from '../actions/executor/agentStartAdmission.js';
import { isJsonObject, projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '../json/strictJsonValue.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { WorkspaceAddressV1Schema } from '../workspaces/workspaceRefV1.js';
import type { ActionCaller } from '../actions/executor/types.js';
import { EXECUTION_RUN_START_ACTION_ID_V1, isExecutionRunStartActionIdV1, isSessionSpawnNewActionIdV1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1, REVIEW_APPLY_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1,
  REVIEW_PREPARE_ROUND_ACTION_ID_V1, WORKSPACE_FILES_EXEC_ACTION_ID_V1 } from '../actions/actionIds.js';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '../actions/workflowTriggerActionIds.js';
import { describePluginJsonSchemaValueIssues } from '../plugins/actions/jsonSchemaValidation.js';
import { compileActionInputJsonSchema } from '../actions/actionInputJsonSchemaValidation.js';
import { completeActionSchemaConditionalInput, readActionInputLocalKinds } from '../actions/schemaInputHints.js';
import { matchesConfidentialInputPath } from '../actions/actionInputHintsRuntime.js';
import { findActionSpec } from '../actions/actionSpecs.js';
import { getProfileDefaultBackendTarget } from '../profiles/profileCompatibility.js';
import { readOpenedLaunchProfileRevisionV1 } from '../profiles/launchProfileRevisionV1.js';
import { isLaunchProfileV2, type AiLaunchProfile } from '../profiles/read.js';
import type { ResolvedRoleV1 } from '../prompts/roles/rolesV1.js';
import { resolveRoleSelectionV1 } from '../prompts/roles/resolveRoleSelectionV1.js';
import { readRoleStartKindRefusalV1, roleEffortToSessionConfigOptionOverridesV1, roleEngineModelFieldsV1, type RoleEngineV1 } from '../prompts/roles/roleArtifactV1.js';
import { PROVIDER_REASONING_EFFORT_OPTION_ID, readProviderReasoningEffortSelection } from '../providers/catalog/reasoningEffort.js';
import { findAssignedProviderModelCredentialBinding, mergeSessionTeamCredentialBindingIntents, needsOwnStartTeamKeyV1, readAuthoredSessionModelSelection } from '../teams/credentials/sessionBindingIntentV1.js';
import { parseAgentPermissionIntentV1Alias, type AgentPermissionIntentV1 } from '../runtime/permissionIntentV1.js';
import { formatWorkflowDefinitionRefV1, hasWorkflowPullRequestEventInputs, parseWorkflowDefinitionRefV1, type WorkflowAcceptedRepositorySourceV1, type WorkflowDefinitionRefV1 } from './workflowDefinitionRefV1.js';
import { WorkflowAcceptedSnapshotV1Schema, WorkflowMaterializedLeafV1Schema, WorkflowRoleOverridesV1Schema, WorkflowReplayAgentOverrideV1Schema, deriveWorkflowAcceptedPermissionCeilingV1,
  type WorkflowAcceptedAuthorizationV1, type WorkflowAcceptedSnapshotV1, type WorkflowDefinitionMetadataV1, type WorkflowDefinitionSavedByV1,
  type WorkflowMaterializedLeafV1, type WorkflowResolvedInputsV1, type WorkflowRoleOverridesV1,
  type WorkflowReplayAgentOverrideV1,
  type WorkflowRunExecutionSeedV1, type WorkflowRunExecutionTargetV1 } from './workflowDefinitionV1.js';
import { listWorkflowAcceptedLeafSelectionsV1, parseWorkflowLiteralEngineSelectionV1, readWorkflowEngineChoiceV1, resolveWorkflowAcceptedStepSelectionV1, resolveWorkflowEngineSelectionV1, resolveWorkflowStepSelectionV1, workflowActionInheritsRunPermissionModeV1, workflowActionSelectionOverridesEngineV1, WorkflowStepSelectionErrorV1, type ResolveWorkflowStepSelectionV1Input, type WorkflowResolvedStepSelectionV1, type WorkflowStepSelectionRefusalV1, type WorkflowRoleSelectionContextV1 } from './workflowStepSelectionV1.js';
import { validateWorkflowActionLiteralInputV1, validateWorkflowDefinition } from './workflowValidationV1.js';
import { omitWorkflowSavedFromV1, WorkflowAcceptedStepExecutionSelectionV1Schema, WORKFLOW_AGENT_STEP_ONLY_SELECTION_FIELD_IDS, findWorkflowUnsupportedSelectionFieldV1, type WorkflowBlock, type WorkflowDefinitionV1,
  walkWorkflowBlocks, workflowChildLists, workflowDefinitionInvocationBlocksV1,
  type WorkflowIngressContextV1, type WorkflowLeafV1,
  type WorkflowActionValueReferenceV1, type WorkflowActionFieldBindingV1,
  type WorkflowValidationIssue } from './workflowV1.js';
import type { WorkflowAcceptedWorkspaceTargetV1 } from './workflowWorkspaceV1.js';
import { fingerprintWorkflowLocatorRepairLeafV1, readWorkflowLocatorRepairSearchStepV1 } from './workflowLocatorRepairV1.js';
import { workflowRetryNeedsConsentV1, type WorkflowActionAdmissionContractV1 } from './workflowRetryV1.js';
import { readWorkflowValuePathV1 } from './workflowReferenceV1.js';
import { createWorkflowAuthoredOccurrenceLocatorV1, resolveWorkflowExecutionSeedTargetV1 } from './workflowInvocationStructureV1.js';
import { listWorkflowActionFieldReferencesV1, listWorkflowActionTextInputIndexesV1, readWorkflowActionFieldTextEncodingV1,
  renderWorkflowActionTextV1, type WorkflowActionTextEncodingV1 } from './workflowActionTextV1.js';
import { collectWorkflowLeavesV1 as leavesOf, deriveWorkflowDestinationsV1, isExactSelectedSessionWorkflowV1, isReportOnlyWorkflowV1, readWorkflowLeafTargetSessionIdsV1 } from './workflowDestinationsV1.js';
import { readActionStartTargetUnavailableDetailsV1, type WorkflowReviewFixRequiresWorkspaceWritesV1, type WorkflowSessionContentPlacementRefusalV1, type WorkflowTargetUnavailableDetailsV1 } from './workflowProgressV1.js';
import type { ArmedWorkflowCopyV1 } from './armedWorkflowCopyV1.js';
import type { WorkflowArtifactRevisionV1 } from './workflowIdsV1.js';
import { readWorkflowContextConsumerV1, readWorkflowSessionContentPlacementRefusalV1, type WorkflowSessionContentPlacementV1 } from './workflowSessionContentPlacementV1.js';
import { normalizeAuthoredExecutableParticipantSelectionV1, type AuthoredAgentParticipantSelectionV1 } from '../discussions/executableParticipants.js';
import { mergeSessionStartAutomationsV1, prepareSessionStartV1, projectSessionStartPresetV1, type SessionStartRoutingV1 } from '../sessions/creation/resolveSessionStartV1.js';
import type { SessionStartConnectedServiceRefusalV1 } from '../sessions/creation/sessionStartConnectedServicesV1.js';
import { projectAdmittedWorkCapacityHoldV1, readSessionBirthSettingHoldV1, resolveSessionBirthSettingsV1,
  type LeveledSettingDecisionV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext,
  type ManagedSessionDefaultsV1 } from '../teams/managedDefaults.js';
import { HELPER_QUIET_REPORT_SETTING_ID, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID, type LeveledSettingChoicesV1 } from '../teams/leveledSettingsV1.js';
import { SessionSpawnNewSelectionV2Schema, type SessionSpawnNewSelectionV2 } from '../sessions/creation/sessionSpawnNewSelectionV2.js';
import { SessionSpawnNewMachineActionInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import { prepareSessionSpawnStartV1, readSessionStartSetupConnectedAccountsV1 } from '../sessions/creation/projectSessionSpawnStartV1.js';
import { readSessionStartConnectedAccountLayersV1 } from '../sessions/creation/sessionStartConnectedServicesV1.js';
import { isWorkflowSessionListInputV1, readWorkflowInputSessionListV1, workflowStepAcceptsExistingSessionV1 } from './workflowInputSessionV1.js';
import { resolveWorkflowContextInputsV1, workflowInputErrorV1, WorkflowInputErrorV1, type ResolveWorkflowSessionTargetV1, type WorkflowResolvedSessionTargetV1 } from './workflowStartPreparationV1.js';
import { requiresReviewWorkflowCompositionV1, readReviewEnginePresetIdV1, readReviewReviewerListsV1,
  readReviewSessionScopeAddressesV1, ReviewEngineReviewerSelectionV1Schema, ReviewStartInputSchema } from '../reviews/reviewStart.js';
import { tryNormalizeExecutionBackendOptionValue } from '../actions/resolveActionBackendTargetSelection.js';
import { readReviewFixWorkspaceWriteRefusalV1 } from '../reviews/reviewApplyV1.js';
import { normalizeSessionTargetV1 } from '../actions/sessionTargetV1.js';
import { ReviewSessionInputV1Schema } from '../reviews/reviewRoundActionsV1.js';
import type { ReviewNewRoundScopeV1 } from '../reviews/reviewNewRoundScopeV1.js';
import type { AutomationRunCause } from '../automations/automationRunCause.js';
import { buildSessionConfigOptionOverridesFromServerStart } from '../sessions/metadata/metadataOverridesV1.js';
import { isKeepGoingTriggerTargetV1 } from './triggers/triggerTargetV1.js';
import type { bindKeepGoingGoalSourcesV1 } from './builtins/keepGoing.js';

export type WorkflowMaterializationContextV1 = Readonly<{
  /** Host-stamped admitting caller; private input, never authored Workflow content. */
  actionCaller?: ActionCaller;
  source: WorkflowAcceptedSnapshotV1['source']; inputs: WorkflowResolvedInputsV1;
  subject?: WorkflowAcceptedSnapshotV1['subject'];
  testSelection?: WorkflowAcceptedSnapshotV1['testSelection'];
  keepPassedTestFilms?: true;
  /** The saved trigger target used when previewing a Run before it has a source. */
  triggerWorkflowRef?: string;
  machineId: string; executionTarget: WorkflowRunExecutionTargetV1; workspaceTarget: WorkflowAcceptedWorkspaceTargetV1;
  metadata?: WorkflowDefinitionMetadataV1;
  origin?: WorkflowAcceptedSnapshotV1['origin'];
  resultDelivery?: WorkflowAcceptedSnapshotV1['resultDelivery'];
  authorization: Omit<WorkflowAcceptedAuthorizationV1, 'admittedPermissionCeiling'>;
}>;

/** Admission and durable approval capture share this descriptive classification, never an authorization decision. */
export function resolveWorkflowRunStartedByForActionCallerV1(caller: ActionCaller): WorkflowAcceptedSnapshotV1['startedBy'] {
  switch (caller.kind) {
    case 'host': return 'user';
    case 'session':
    case 'workflowRun': return 'agent';
    case 'automationRun': return caller.cause.kind === 'manual' ? 'user' : 'trigger';
    case 'plugin': return caller.initiatingCaller
      ? resolveWorkflowRunStartedByForActionCallerV1(caller.initiatingCaller)
      : caller.startedBy ?? 'trigger';
  }
}
export type WorkflowRolePolicyRefusalV1 = Readonly<{
  code: 'role_policy_unenforceable'; blockId?: string; field?: string;
}>;

export type ReadWorkflowFixedReadConnectedAccountV1 = (request: Readonly<{
  actionId: QualifiedPluginActionId;
  input: Readonly<Record<string, JsonValue>>;
}>) => Promise<ReviewedConnectedAccountV1>;

export type WorkflowMaterializationEffectsV1 = Readonly<{
  resolveSessionTarget?: ResolveWorkflowSessionTargetV1;
  /** Effective Role policy for an admitted existing Session, read with the same authorization as its placement. */
  readSessionWorkspaceWrites?: (sessionId: string) => Promise<RoleWorkspaceWritesV1 | undefined>;
  readOriginGoal?: (sessionId: string) => Promise<Parameters<typeof bindKeepGoingGoalSourcesV1>[1] | null>;
  /** Admission against the original caller's canonical Session corpus, not Account access. */
  admitSessionAuthority?: (target: WorkflowResolvedSessionTargetV1) => Promise<boolean>;
  readWorkflowDefinition?: (ref: WorkflowDefinitionRefV1, signal?: AbortSignal) => Promise<Readonly<{ definition: unknown; sourceKey: string; version?: number | string;
    savedBy?: WorkflowDefinitionSavedByV1 | null; acceptedSource?: Pick<WorkflowAcceptedRepositorySourceV1, 'branch' | 'checkout'> }> | null>;
  readReplayRepositorySource?: (ref: string) => Promise<WorkflowAcceptedRepositorySourceV1 | undefined>;
  readLaunchProfile?: (profileId: string) => Promise<AiLaunchProfile | null>;
  jobPresetWorkSettings?: WorkflowJobPresetWorkSettingsV1;
  readDefaultSessionAgentTarget?: () => Promise<AgentExecutionTargetV1 | undefined>;
  sessionActionPermissionDefaults?: ManagedSessionDefaultsV1['permissionModeByAgentTargetKey'];
  readScheduledRoleManagedDefaults?: (project: WorkflowAcceptedWorkspaceTargetV1['project']) => Promise<ManagedSessionDefaultsContext>;
  readScheduledRoleAgentInventory?: () => Promise<readonly Readonly<{ target: AgentExecutionTargetV1; title: string }>[] | undefined>;
  readSetupConnectedServiceFacts?: (choices: import('../sessions/creation/sessionStartConnectedServicesV1.js').SessionStartConnectedAccountLayersV1,
    agentTarget: import('../agents/executionTargetV1.js').AgentExecutionTargetV1,
    overrides: import('../sessions/creation/sessionStartConnectedServicesV1.js').SessionStartConnectedServiceOverridesV1)
    => Promise<import('../sessions/creation/sessionStartConnectedServicesV1.js').SessionStartConnectedServiceFactsV1>;
  /** Fresh ambient or named Role facts actually consumed by this admission. */
  readRoleSelection?: (roleId?: string) => Promise<NonNullable<MaterializeWorkflowAcceptedSnapshotV1Input['roleSelection']>>;
  resolveTargetAvailability: (leaf: Readonly<{
    blockId: string; selection: WorkflowResolvedStepSelectionV1;
    executionTarget: WorkflowRunExecutionTargetV1; actionId?: string; kind?: WorkflowMaterializedLeafV1['kind'];
    participant?: WorkflowMaterializedLeafV1['participant'];
  }>, context: Readonly<{ sessionIds: readonly string[]; selectionAlreadyAdmitted?: true; launchProfile?: AiLaunchProfile;
    /** A replay never reopens its accepted Preset, so the launch checks the program that Preset chose. */
    presetAlreadyAdmitted?: true; freshSessionPool?: true }>)
    => Promise<boolean | WorkflowTargetUnavailableDetailsV1 | WorkflowRolePolicyRefusalV1>;
  readFixedReadConnectedAccount?: ReadWorkflowFixedReadConnectedAccountV1;
  readActionContract?: (actionId: string) => Promise<WorkflowActionAdmissionContractV1 | null>;
}>;
type WorkflowStartAdmissionV1 = AgentStartAdmissionV1
  | Readonly<{ ok: false; refusal: WorkflowTargetUnavailableDetailsV1 }>;

type WorkflowChildrenSavedByV1 = NonNullable<WorkflowAcceptedSnapshotV1['frozenChildrenSavedBy']>;

export function readFrozenWorkflowChildV1(
  accepted: Pick<WorkflowAcceptedSnapshotV1, 'frozenChildren' | 'frozenChildrenSavedBy'>,
  ref: WorkflowDefinitionRefV1,
): Readonly<{ definition: WorkflowDefinitionV1; sourceKey: string; savedBy?: WorkflowDefinitionSavedByV1 | null }> | null {
  const sourceKey = formatWorkflowDefinitionRefV1(ref);
  const definition = accepted.frozenChildren[sourceKey];
  return definition ? { definition, sourceKey, savedBy: accepted.frozenChildrenSavedBy?.[sourceKey] } : null;
}

export type WorkflowMaterializationAdmissionV1 =
  | Readonly<{ kind: 'user'; admittedWorkCapacityShareV1?: WorkflowAcceptedSnapshotV1['workCapacityShareV1'] }>
  | Readonly<{ kind: 'agent'; needsRunWorkCapacityAdmission?: boolean;
    admittedWorkCapacityShareV1?: WorkflowAcceptedSnapshotV1['workCapacityShareV1']; admitRun?: (facts: Readonly<{ permissionCeiling: AgentPermissionIntentV1; frozenChildrenSavedBy: WorkflowChildrenSavedByV1 }>) => Promise<WorkflowStartAdmissionV1>; admitLeaf: (leaf: MaterializedWorkflowLeafV1,
    facts: Readonly<{ permissionCeiling: AgentPermissionIntentV1; role?: ResolvedRoleV1; frozenChildrenSavedBy: WorkflowChildrenSavedByV1 }>) => Promise<WorkflowStartAdmissionV1> }>
  | Readonly<{ kind: 'trigger'; eventOccurrence?: WorkflowTriggerEventOccurrenceV1;
    /** A trusted repository trigger's normal policy when the Run takes no values from the occurrence. */
    approvalProfileWithoutEventValues?: WorkflowApprovalProfileSelectionV1;
    workDepth: number; reportOnly?: true; selectedSessionId?: string; admitLeaf: (leaf: MaterializedWorkflowLeafV1,
    facts: Readonly<{ permissionCeiling: AgentPermissionIntentV1; role?: ResolvedRoleV1 }>) => Promise<WorkflowStartAdmissionV1> }>;
export type MaterializeWorkflowAcceptedSnapshotV1Input = Readonly<{
  definition: unknown; context: WorkflowMaterializationContextV1; ingressContext?: WorkflowIngressContextV1;
  /** Host validation of this unchanged root with the same ingress context; never authored Action input. */
  definitionValidation?: ReturnType<typeof validateWorkflowDefinition>;
  roleOverrides?: WorkflowRoleOverridesV1;
  /** Sparse choices reviewed for this start. */
  requestSettings?: LeveledSettingChoicesV1;
  /** Authored settings from the saved Automation that admitted this Run. */
  automationSettings?: LeveledSettingChoicesV1;
  /** Work settings authorized for the kept schedule, including its private choices at Save. */
  keptBirthSettingsDefaults?: ManagedSessionDefaultsContext;
  /** A kept schedule lacks requester-authorized work settings. */
  deferQuietReport?: true;
  testStepPath?: WorkflowRunExecutionSeedV1['fromOccurrencePath'];
  /** Accepted Event values opened by the Test start owner. */
  recordedTriggerEventValues?: readonly WorkflowTriggerEventValueV1[];
  /** Host-opened immutable source, never an authored/client-supplied snapshot. */
  replay?: Readonly<{ snapshot: WorkflowAcceptedSnapshotV1; agentOverride?: WorkflowReplayAgentOverrideV1;
    reviewScope?: ReviewNewRoundScopeV1; anotherRound?: boolean; reviewedStart?: true }>;
  /** Original values from the same signed proposal. */
  originalProposalInputs?: WorkflowResolvedInputsV1;
  /** A Run edit prepares only new root leaves. Existing producers keep their admitted selections. */
  insertion?: Readonly<{
    blockIds: ReadonlySet<string>;
    priorLeaves: readonly WorkflowMaterializedLeafV1[];
    permissionCeiling: AgentPermissionIntentV1;
  }>;
  roleSelection?: Omit<WorkflowRoleSelectionContextV1, 'workflowRoles' | 'runOverrides'>;
  /** Host fact: this executor lacks access to Session content on its Machine. */
  sessionContentPlacement?: WorkflowSessionContentPlacementV1;
  /** Custody on a shared computer includes the Run key only. */
  holdsOnlyRunKey?: boolean;
  /** From the Start owner after review preparation or a present-person decision. */
  allowsSuppliedShellCommand?: true;
  /** Trigger writes preview the same target decision as a scheduled claim. */
  useScheduledRoleAgentDefaults?: boolean;
  admission: WorkflowMaterializationAdmissionV1; effects: WorkflowMaterializationEffectsV1;
}>;

export type WorkflowMaterializationErrorV1 = AgentStartRefusalV1 | WorkflowTargetUnavailableDetailsV1 | WorkflowRolePolicyRefusalV1
  | WorkflowSessionContentPlacementRefusalV1 | WorkflowReviewFixRequiresWorkspaceWritesV1 | (WorkflowStepSelectionRefusalV1 & Readonly<{ blockId: string }>)
  | (SessionStartConnectedServiceRefusalV1 & Readonly<{ blockId: string }>)
  | Readonly<{ code: 'session_trigger_project_mismatch'; blockId?: never }>
  | Readonly<{ code: 'source_unavailable'; blockId: string; blockTitle: string }>
  | Readonly<{
  code: 'invalid_input' | 'target_unavailable'; blockId?: string; issues?: readonly WorkflowValidationIssue[];
}>;
export type WorkflowReadyAcceptedSnapshotV1 = WorkflowAcceptedSnapshotV1;
type WorkflowMaterializationFailure = Readonly<{ ok: false; error: WorkflowMaterializationErrorV1 }>;
export type MaterializeWorkflowAcceptedSnapshotV1Result =
  | Readonly<{ ok: true; snapshot: WorkflowReadyAcceptedSnapshotV1; agentStartLeaves: readonly MaterializedWorkflowLeafV1[];
    hasSuppliedShellCommand?: true }>
  | WorkflowMaterializationFailure;
export type MaterializeWorkflowDefinitionAuthorityV1Result =
  | Readonly<{ ok: true; agentStartLeaves: readonly MaterializedWorkflowLeafV1[];
    permissionCeiling: AgentPermissionIntentV1;
    materializedLeaves: readonly WorkflowMaterializedLeafV1[] }>
  | WorkflowMaterializationFailure;

function invalidInput(blockId?: string, issues?: readonly WorkflowValidationIssue[]): WorkflowMaterializationFailure {
  return { ok: false, error: { code: 'invalid_input', ...(blockId === undefined ? {} : { blockId }), ...(issues === undefined ? {} : { issues }) } };
}

/** Reuse the start materializer's authored input check without rematerializing the admitted Run. */
export function materializeWorkflowRunActionLiteralEditV1(
  definition: WorkflowDefinitionV1, leaf: Extract<WorkflowBlock, { kind: 'action' }>,
): WorkflowMaterializationFailure | undefined {
  const issues = validateWorkflowActionLiteralInputV1(definition, leaf);
  if (issues.some(issue => issue.severity === 'error')) return invalidInput(leaf.id, issues);
}

type FixCheckoutRefusal = Readonly<{ code: 'session_checkout_choice_required' | 'session_checkout_choice_unavailable' }>;
function isFixCheckoutRefusal<Refusal extends Readonly<{ code: string }>>(refusal: Refusal): refusal is Extract<Refusal, FixCheckoutRefusal> {
  return refusal.code === 'session_checkout_choice_required' || refusal.code === 'session_checkout_choice_unavailable';
}

/** Only Fix asks for a checkout this way, so a Workflow step carries that cause as an unavailable selection. */
function sessionStartRefusal<Refusal extends Readonly<{ code: string }>>(refusal: Refusal, blockId: string) {
  return isFixCheckoutRefusal(refusal)
    ? { code: 'target_unavailable' as const, reason: 'selection_unavailable' as const, errorCode: refusal.code, blockId }
    : { ...refusal as Exclude<Refusal, FixCheckoutRefusal>, blockId };
}

type RoleStepSelection = NonNullable<ResolveWorkflowStepSelectionV1Input['roleSelection']>;
type SessionBirthSettings = ReturnType<typeof resolveSessionBirthSettingsV1>;
type WorkflowBirthSettings = Readonly<{
  quietReport: SessionBirthSettings['quietReport'];
  sessionMessageCollect: SessionBirthSettings['sessionMessageCollect'] | null;
  workCapacity: SessionBirthSettings['workCapacity'] | null;
  startSettingsApplied?: WorkflowResolvedStepSelectionV1['startSettingsApplied'];
  workStartPreferencesV1?: WorkflowResolvedStepSelectionV1['workStartPreferencesV1'];
}>;
type WorkflowBirthSettingsScope = Readonly<{ quietReport: boolean; sessionMessageCollect: boolean; workCapacity: boolean }>;

function projectHeldBirthSetting(
  decision: Exclude<LeveledSettingDecisionV1<unknown>, { status: 'available' }>,
) {
  if (decision.status === 'repair_required') return decision;
  const { automationNotices, ...failure } = decision.failure;
  return { ...decision, failure: {
    ...failure, ...(automationNotices === undefined ? {} : { automationNotices: [...automationNotices] }),
  } };
}

function projectHelperQuietReport(blockId: string, decision: WorkflowBirthSettings['quietReport'], sessionBirth: boolean):
  WorkflowMaterializationFailure | { ok: true; report: NonNullable<WorkflowResolvedStepSelectionV1['helperQuietReport']> } {
  if (decision.status !== 'available') {
    if (sessionBirth && readSessionBirthSettingHoldV1(decision)) return { ok: true, report: projectHeldBirthSetting(decision) };
    return unavailable(blockId, { code: 'target_unavailable', reason: 'selection_unavailable', settingSource: decision.source, settingId: HELPER_QUIET_REPORT_SETTING_ID,
      errorCode: decision.status === 'unavailable' ? decision.failure.errorCode : 'settings_repair_required' });
  }
  const { value, source, lock, groupConflict } = decision;
  return { ok: true, report: { value, source, lock, groupConflict } };
}

function projectWorkflowBirthSettings(blockId: string, scope: WorkflowBirthSettingsScope, decision: WorkflowBirthSettings, sessionBirth: boolean, admitted?: WorkflowResolvedStepSelectionV1['startSettingsApplied']) {
  const quiet = scope.quietReport ? projectHelperQuietReport(blockId, decision.quietReport, sessionBirth) : undefined;
  if (quiet && !quiet.ok) return quiet;
  const collect = scope.sessionMessageCollect ? decision.sessionMessageCollect : null;
  const capacity = scope.workCapacity && decision.workCapacity ? projectAdmittedWorkCapacityHoldV1(decision.workCapacity) : undefined;
  const startSettings = decision.startSettingsApplied ?? {};
  const { coordinationWorkAtOnce: _capacity, ...withoutCapacity } = startSettings;
  return { ok: true as const, selection: {
    ...(quiet ? { helperQuietReport: quiet.report } : {}),
    ...(capacity ? { workCapacityHold: capacity } : {}),
    ...(collect ? { sessionMessageCollect: collect.status === 'available' ? collect : projectHeldBirthSetting(collect) } : {}),
    ...(sessionBirth ? { startSettingsApplied: scope.workCapacity || admitted?.coordinationWorkAtOnce ? startSettings : withoutCapacity } : {}),
  } };
}

/** Steps an If may skip. A Run keeps such a step when its Role has no Agent, and refuses it only when reached. */
function collectConditionalStepIds(definition: WorkflowDefinitionV1): ReadonlySet<string> {
  const conditional = new Set<string>();
  const pending = [...workflowDefinitionInvocationBlocksV1(definition)];
  while (pending.length > 0) {
    const block = pending.pop()!;
    for (const { blocks, path } of workflowChildLists(block)) {
      if (block.kind === 'if' && (path[0] === 'then' || path[0] === 'otherwise')) {
        for (const child of walkWorkflowBlocks(blocks)) {
          if (child.kind === 'step') conditional.add(child.id);
        }
      } else {
        pending.push(...blocks);
      }
    }
  }
  return conditional;
}

/** Whether this start's own inputs already switch a step off. Anything decided while the Run works counts as able to run. */
function isStepSwitchedOffByInput(definition: WorkflowDefinitionV1 | undefined, blockId: string,
  frames: readonly WorkflowResolvedInputsV1[]): boolean {
  const step = definition && walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).find(block => block.id === blockId);
  const condition = step?.kind === 'step' ? step.onlyWhen : undefined;
  if (condition?.kind !== 'compare' || condition.operator !== 'eq'
    || condition.left.kind !== 'input' || condition.right.kind !== 'literal') return false;
  const { left: { name, path }, right: { value: expected } } = condition;
  const fallback = definition?.inputs.find(field => field.name === name)?.default;
  return frames.length > 0 && frames.every(inputs => {
    const value = Object.hasOwn(inputs, name) ? inputs[name] : fallback;
    if (value === undefined || hasUnresolvedValue(value)) return false;
    const selected = readWorkflowValuePathV1(value, path ?? []);
    return selected !== undefined && !sameStrictJsonValue(selected, expected);
  });
}

function unavailable(blockId: string, details?: WorkflowTargetUnavailableDetailsV1 | WorkflowRolePolicyRefusalV1,
  field?: string): WorkflowMaterializationFailure {
  if (details?.code === 'role_policy_unenforceable') {
    return { ok: false, error: { ...details, blockId, ...(field === undefined ? {} : { field }) } };
  }
  return { ok: false, error: { code: 'target_unavailable', reason: 'selection_unavailable', ...details, blockId } };
}
function mayAdmitSessionWithoutDedicatedAuthority(input: MaterializeWorkflowAcceptedSnapshotV1Input): boolean {
  return input.context.authorization.principal.kind === 'host'
    && (input.admission.kind === 'user' && (!input.context.actionCaller || input.context.actionCaller.kind === 'host')
      || input.admission.kind === 'trigger' && input.context.actionCaller?.kind === 'automationRun');
}
function invalidDefinition(issues: readonly WorkflowValidationIssue[], blockId?: string): WorkflowMaterializationFailure {
  const targetIssue = issues.find((issue) => issue.code === 'target_unavailable' && issue.blockId !== undefined);
  if (targetIssue && !issues.some((issue) => issue.severity === 'error' && issue.code !== 'target_unavailable')) {
    return unavailable(targetIssue.blockId!);
  }
  return invalidInput(blockId ?? issues.find((entry) => entry.blockId !== undefined)?.blockId, issues);
}

function readWorkflowStartRouting(key: string): SessionStartRoutingV1 | undefined {
  const canonical = readBackendTargetKeyV2(key);
  if (!canonical) return undefined;
  const target = parseBackendTargetKeyV2(canonical);
  return target.kind === 'agent' ? { target, key: canonical } : undefined;
}

function profileAllowsWorkflowExecutionTarget(profile: AiLaunchProfile, target: WorkflowRunExecutionTargetV1): boolean {
  if (target.kind !== 'detached_run') return true;
  return isLaunchProfileV2(profile)
    ? profile.extraEnvironmentVariables.length === 0 && (profile.envVarRequirements?.length ?? 0) === 0
      && profile.placement === undefined && profile.checkout === undefined
    : profile.environmentVariables.length === 0 && profile.envVarRequirements.length === 0 && profile.authMode === undefined
      && profile.requiresMachineLogin === undefined && profile.requiresMachineLoginTargetKey === undefined;
}

function agentLeaf(snapshot: Pick<WorkflowAcceptedSnapshotV1, 'machineId' | 'workspaceTarget'>,
  leaf: WorkflowMaterializedLeafV1): MaterializedWorkflowLeafV1 | null {
  if (leaf.kind !== 'step' || !leaf.selection.agentTarget) return null;
  const selection = leaf.selection;
  const launch = leaf.participant?.kind === 'model' ? leaf.participant.launch : undefined;
  if (launch && leaf.executionTarget.kind === 'session') {
    const requested = resolveActionAgentStartRequestsV1({ actionId: 'session.spawn_new', input: launch,
      context: { executionRunTargetMachineId: snapshot.machineId },
      baseline: { machineId: snapshot.machineId, directory: snapshot.workspaceTarget.project.directory } });
    const start = requested.ok ? requested.requests.find(request => request.kind === 'spawn_new') : undefined;
    if (!start || start.kind !== 'spawn_new') throw new WorkflowMaterializationFailureV1({ code: 'invalid_input', blockId: leaf.blockId });
    return { sourceKey: leaf.sourceKey, blockId: leaf.blockId, kind: 'session',
      ...(launch.roleId ? { roleId: launch.roleId } : {}),
      engine: { agentTargetKey: buildBackendTargetKeyV2(launch.agentTarget),
        ...roleEngineModelFieldsV1(readAuthoredSessionModelSelection(launch)?.ref) },
      runsAs: { kind: 'session' },
      workspaceWrites: resolveWorkspaceWritesV1(launch.configuration?.workspaceWrites, leaf.role?.workspaceWrites) ?? 'allow',
      facts: start.facts };
  }
  const agentTargetKey = buildBackendTargetKeyV2(selection.agentTarget!);
  const effort = readProviderReasoningEffortSelection(selection.sessionConfigOptionOverrides?.overrides);
  const modelSelection = readAuthoredSessionModelSelection(selection);
  return {
    sourceKey: leaf.sourceKey, blockId: leaf.blockId, kind: leaf.executionTarget.kind,
    ...(leaf.role ? { roleId: leaf.role.roleId } : {}),
    engine: { agentTargetKey, ...roleEngineModelFieldsV1(modelSelection?.ref),
      ...(effort !== undefined ? { effort } : {}) },
    runsAs: leaf.executionTarget.kind === 'session' ? { kind: 'session' }
      : { kind: 'background_run', intent: leaf.role?.runsAs.kind === 'background_run' ? leaf.role.runsAs.intent : 'delegate' },
    workspaceWrites: resolveWorkspaceWritesV1(selection.workspaceWrites, leaf.role?.workspaceWrites) ?? 'allow',
    facts: {
      machineId: snapshot.machineId,
      directory: (selection.conversation?.kind === 'fresh' ? selection.conversation.directory : undefined)
        ?? snapshot.workspaceTarget.project.directory,
      agentTarget: selection.agentTarget!, ...(modelSelection !== undefined ? { modelSelection } : {}),
      permissionMode: parseAgentPermissionIntentV1Alias(selection.permissionMode ?? 'default') ?? { kind: 'unresolved' },
      ...(selection.acpSessionModeId === undefined ? {} : { agentModeId: selection.acpSessionModeId }),
      ...(selection.profileId === undefined ? {} : { profileId: selection.profileId }),
      // Same fact Session spawn admission derives from the same `environmentVariables` field.
      ...(selection.environmentVariables === undefined ? {} : { hasEnvironmentVariables: true }),
      ...(selection.connectedServices !== undefined ? { connectedServices: selection.connectedServices } : {}),
      ...(selection.capabilitySelection !== undefined ? { capabilitySelection: selection.capabilitySelection } : {}),
      ...(selection.transcriptStorage ? { transcriptStorage: selection.transcriptStorage } : {}),
      ...(selection.sessionConfigOptionOverrides !== undefined ? { configOptions: selection.sessionConfigOptionOverrides === null ? null
        : Object.fromEntries(Object.entries(selection.sessionConfigOptionOverrides.overrides)
          .map(([name, option]) => [name, { value: option.value, updatedAtMs: option.updatedAt }])) } : {}),
    },
  };
}

function startsAgentInWorkflow(actionId: string, actionInput: WorkflowMaterializedLeafV1['actionInput']): boolean {
  return isAgentStartActionV1(actionId)
    && (actionId !== 'review.start' || !requiresReviewWorkflowCompositionV1(actionInput ?? {}));
}

function workflowConversationStartsAgent(conversation: WorkflowResolvedStepSelectionV1['conversation'], firstIteration = false): boolean {
  if (conversation?.kind === 'from_step') return conversation.producer.scope.kind === 'previous_iteration' && firstIteration;
  return conversation?.kind !== 'existing_session' && conversation?.kind !== 'origin_session';
}

/** Whether a step starts an Agent instead of continuing one, for any of the engines or people it may run with. */
export function workflowStepStartsAgentV1(leaf: WorkflowMaterializedLeafV1): boolean {
  return leaf.kind === 'step' && listWorkflowAcceptedLeafSelectionsV1(leaf).some(({ selection: { conversation } }) =>
    workflowConversationStartsAgent(conversation));
}

/** A parent-turn Keep going Run continues its Session. Its detached checks have their own budget. */
export function workflowRequiresMachineStartCapacityV1(
  leaves: readonly WorkflowMaterializedLeafV1[],
  run?: Pick<WorkflowAcceptedSnapshotV1, 'source' | 'origin' | 'requiresMachineStartCapacity'>,
  cause?: AutomationRunCause,
): boolean {
  if (cause?.kind === 'trigger' && cause.triggerKind === 'sessionLifecycle'
    && cause.evidence.event === 'parentTurnCompleted'
    && run?.origin?.originSessionId === cause.evidence.sourceSessionId && run.source.kind === 'catalog'
    && isKeepGoingTriggerTargetV1({ kind: 'workflow', ref: run.source.ref })) return false;
  return run?.requiresMachineStartCapacity ?? leaves.some(leaf => workflowStepStartsAgentV1(leaf)
    || leaf.kind === 'action' && listWorkflowAcceptedLeafSelectionsV1(leaf).some(({ actionId, actionInput }) =>
      actionId !== undefined && startsAgentInWorkflow(actionId, actionInput)));
}

export class WorkflowMaterializationFailureV1 extends Error {
  readonly code: WorkflowMaterializationErrorV1['code'];
  constructor(readonly error: WorkflowMaterializationErrorV1) { super(error.code); this.code = error.code; }
}

/** The accepted Machine supplies only a default; authored choices keep their own admission path. */
export function projectWorkflowFiniteActionInputV1(input: Readonly<{
  machineId: string; actionId: string; input: Record<string, JsonValue>;
}>): Record<string, JsonValue> {
  if ((input.actionId !== 'projects.script.run' && input.actionId !== 'projects.compute.exec')
    || Object.hasOwn(input.input, 'choice')) return input.input;
  const workspace = WorkspaceAddressV1Schema.safeParse(input.input.workspace);
  // Deferred bindings resolve at invocation. Do not invent their primary/worker classification.
  if (!workspace.success) return input.input;
  return {
    ...input.input,
    choice: workspace.data.machineId === input.machineId
      ? { kind: 'primary' }
      : { kind: 'workers', destination: { kind: 'machine', machineId: input.machineId } },
  };
}

function projectActionStart(snapshot: Pick<WorkflowAcceptedSnapshotV1, 'machineId' | 'workspaceTarget'>, leaf: WorkflowMaterializedLeafV1,
  overrideEngine = leaf.role !== undefined, deferAuthorityErrors = hasUnresolvedValue(leaf.actionInput),
  permissionDefaults?: WorkflowMaterializationEffectsV1['sessionActionPermissionDefaults'], inheritsPermissionMode = false): Readonly<{
  leaves: readonly MaterializedWorkflowLeafV1[]; effectiveInput?: WorkflowMaterializedLeafV1['actionInput'];
}> {
  if (leaf.actionId === 'projects.script.run' || leaf.actionId === 'projects.compute.exec') {
    return { leaves: [], effectiveInput: projectWorkflowFiniteActionInputV1({
      machineId: snapshot.machineId, actionId: leaf.actionId, input: leaf.actionInput ?? {},
    }) };
  }
  if (!leaf.actionId || !startsAgentInWorkflow(leaf.actionId, leaf.actionInput)) return { leaves: [] };
  const selection = leaf.selection;
  const baseline = { machineId: snapshot.machineId, directory: snapshot.workspaceTarget.project.directory };
  const actionInput = { ...leaf.actionInput };
  const pendingAgent = workflowActionAwaitsAgentV1(leaf.actionId, actionInput, selection);
  const requested = resolveActionAgentStartRequestsV1({ actionId: leaf.actionId, input: actionInput,
    context: { executionRunTargetMachineId: snapshot.machineId }, baseline,
    effectiveSelection: { selection, overrideEngine, inheritsPermissionMode } });
  let admittedPermission: AgentPermissionIntentV1 | undefined;
  const projectRequest = (request: AgentStartRequestV1): MaterializedWorkflowLeafV1[] => {
    if (request.kind !== 'spawn_new' && request.kind !== 'execution_run') return [];
    const facts = { ...request.facts,
      machineId: request.facts.machineId ?? baseline.machineId, directory: request.facts.directory ?? baseline.directory,
      permissionMode: request.facts.permissionMode ?? (request.kind === 'spawn_new' ? admittedPermission : undefined) ?? 'default',
    };
    if (pendingAgent) {
      facts.agentTarget = { kind: 'unresolved' };
      if (actionInput.modelSelection === undefined && actionInput.modelId === undefined && actionInput.teamCredentialModel === undefined) delete facts.modelSelection;
      if (actionInput.connectedServices === undefined) delete facts.connectedServices;
      if (actionInput.agentModeId === undefined && actionInput.acpSessionModeId === undefined) delete facts.agentModeId;
      if (actionInput.sessionConfigOptionOverrides === undefined && actionInput.configOptions === undefined) delete facts.configOptions;
    }
    const target = facts.agentTarget;
    if (!pendingAgent && (!target || target.kind === 'unresolved') && !deferAuthorityErrors && !(requested.ok && requested.deferredTarget)) {
      throw new WorkflowMaterializationFailureV1({ code: 'target_unavailable', reason: 'selection_unavailable', blockId: leaf.blockId });
    }
    const model = facts.modelSelection;
    const modelRef = model && !('kind' in model) ? ('ref' in model ? model.ref : model) : undefined;
    return [{ sourceKey: leaf.sourceKey, blockId: leaf.blockId, kind: 'action', actionId: leaf.actionId,
      ...(leaf.role ? { roleId: leaf.role.roleId } : request.roleId ? { roleId: request.roleId } : {}),
      ...(target && target.kind !== 'unresolved' ? { engine: { agentTargetKey: buildBackendTargetKeyV2(target), ...roleEngineModelFieldsV1(modelRef) } } : {}),
      runsAs: request.kind === 'spawn_new' ? { kind: 'session' } : { kind: 'background_run', intent: request.intent },
      workspaceWrites: leaf.role?.workspaceWrites ?? 'allow', facts,
    }];
  };
  if (!requested.ok) {
    if (deferAuthorityErrors && requested.errorCode === 'target_unavailable') return { leaves: [
      ...(requested.knownRequests ?? []).flatMap(projectRequest),
      { sourceKey: leaf.sourceKey, blockId: leaf.blockId, kind: 'action', actionId: leaf.actionId,
        ...(leaf.role ? { roleId: leaf.role.roleId, engine: leaf.role.engine } : {}),
        runsAs: { kind: 'background_run', intent: 'delegate' }, workspaceWrites: leaf.role?.workspaceWrites ?? 'allow',
        facts: { ...requested.knownFacts, permissionMode: requested.knownFacts?.permissionMode ?? 'default', agentTarget: { kind: 'unresolved' } },
      },
    ] };
    const refusal = readActionStartTargetUnavailableDetailsV1(requested.details);
    throw new WorkflowMaterializationFailureV1(refusal ? { ...refusal, blockId: leaf.blockId } : {
      code: requested.errorCode === 'invalid_parameters' ? 'invalid_input' : requested.errorCode, blockId: leaf.blockId,
    });
  }
  if (permissionDefaults && isSessionSpawnNewActionIdV1(leaf.actionId)) {
    const request = requested.requests.find(candidate => candidate.kind === 'spawn_new');
    const target = request?.facts.agentTarget;
    if (request && target?.kind === 'agent' && request.facts.permissionMode === undefined) {
      const key = buildBackendTargetKeyV2(target);
      if (permissionDefaults[key] !== undefined) {
        const prepared = prepareSessionSpawnStartV1({ agentTarget: target }, {
          managed: { memberDefaults: { permissionModeByAgentTargetKey: permissionDefaults } },
          routingFor: () => undefined, deferredRouting: true,
        });
        const completed = prepared.ok ? prepared.complete({ selectedTarget: { target, key } }) : prepared;
        if (!completed.ok) throw new WorkflowMaterializationFailureV1(sessionStartRefusal(completed.refusal, leaf.blockId));
        admittedPermission = completed.input.permissionMode;
      }
    }
  }
  const effectiveInput = WorkflowMaterializedLeafV1Schema.shape.actionInput.safeParse(admittedPermission === undefined
    ? requested.effectiveInput : { ...requested.effectiveInput, permissionMode: admittedPermission });
  if (!effectiveInput.success || effectiveInput.data === undefined) throw new WorkflowMaterializationFailureV1({ code: 'invalid_input', blockId: leaf.blockId });
  return { leaves: requested.requests.flatMap(projectRequest), effectiveInput: effectiveInput.data };
}

type WorkflowBoundItem = Readonly<{ value: JsonValue; index: number; position: number; count: number;
  loopBlockId?: string; parentItem?: WorkflowBoundItem; previousItem?: WorkflowBoundItem }>;

function readWorkflowBoundLoopItem(item: WorkflowBoundItem | undefined, loopBlockId: string): WorkflowBoundItem | undefined {
  for (let current = item; current; current = current.parentItem) {
    if (current.loopBlockId === loopBlockId) return current;
  }
  return undefined;
}
type WorkflowBindingContext = Pick<WorkflowMaterializationContextV1, 'inputs' | 'origin'>;

/** Enumerate only items already frozen in Run inputs, never future result choices. */
function actionItemContexts(definition: WorkflowDefinitionV1, blockId: string, context: WorkflowBindingContext): readonly (WorkflowBoundItem | undefined)[] | null {
  const pending: { blocks: readonly WorkflowBlock[]; items: readonly (WorkflowBoundItem | undefined)[] | null }[] = [
    { blocks: workflowDefinitionInvocationBlocksV1(definition), items: [undefined] },
  ];
  while (pending.length > 0) {
    const { blocks, items } = pending.pop()!;
    for (const block of blocks) {
      if (block.id === blockId) return items;
      if (block.kind === 'loop') {
        let bodyItems = items;
        if (block.repetition.kind === 'items') {
          const expanded: WorkflowBoundItem[] = [];
          bodyItems = expanded;
          if (items === null) bodyItems = null;
          else for (const item of items) {
            const source = block.repetition.items;
            if (source.kind === 'input' && !Object.hasOwn(context.inputs, source.name)
              && definition.inputs.some(field => field.name === source.name && !field.required)) continue;
            const values = boundValue(source, context, block.id, 'run', item);
            if (!Array.isArray(values)) { bodyItems = null; break; }
            let previousItem: WorkflowBoundItem | undefined;
            values.forEach((value, index) => {
              const current = { value, index, position: index + 1, count: values.length,
                loopBlockId: block.id, parentItem: item, previousItem };
              expanded.push(current);
              previousItem = current;
            });
          }
        }
        pending.push({ blocks: block.body, items: bodyItems });
        if (block.repetition.kind === 'evaluate') pending.push({ blocks: [block.repetition.evaluator], items });
      } else for (const { blocks: children } of workflowChildLists(block)) pending.push({ blocks: children, items });
    }
  }
  return null;
}

export async function readWorkflowAcceptedAgentStartLeavesV1(snapshot: Pick<WorkflowAcceptedSnapshotV1,
  'machineId' | 'workspaceTarget' | 'materializedLeaves' | 'authoredDefinition' | 'frozenChildren' | 'inputs' | 'origin'>): Promise<readonly MaterializedWorkflowLeafV1[]> {
  const result: MaterializedWorkflowLeafV1[] = [];
  const authoredLeavesBySourceKey = new Map<string, ReadonlyMap<string, WorkflowLeafV1>>();
  const getAuthoredLeaf = (sourceKey: string, definition: WorkflowDefinitionV1 | undefined, blockId: string): WorkflowLeafV1 | undefined => {
    if (!definition) return undefined;
    let byId = authoredLeavesBySourceKey.get(sourceKey);
    if (!byId) {
      byId = new Map(leavesOf(definition).map((block) => [block.id, block] as const));
      authoredLeavesBySourceKey.set(sourceKey, byId);
    }
    return byId.get(blockId);
  };
  for (const leaf of snapshot.materializedLeaves) {
    for (const selected of listWorkflowAcceptedLeafSelectionsV1(leaf)) {
      const agent = agentLeaf(snapshot, selected);
      if (agent) result.push(agent);
    }
    const definition = leaf.sourceKey === '$root' ? snapshot.authoredDefinition : snapshot.frozenChildren[leaf.sourceKey];
    const authored = getAuthoredLeaf(leaf.sourceKey, definition, leaf.blockId);
    const context = { inputs: leaf.sourceKey === '$root' ? snapshot.inputs : {}, origin: snapshot.origin };
    const items = definition !== undefined && leaf.kind === 'action' && authored?.kind === 'action' && hasUnresolvedValue(leaf.actionInput)
      ? actionItemContexts(definition, leaf.blockId, context) : null;
    if (items === null || authored?.kind !== 'action') {
      result.push(...projectActionStart(snapshot, leaf).leaves);
      continue;
    }
    const inputSchema = leaf.actionContract?.inputSchema;
    for (const item of items) {
      const actionInput = { ...leaf.actionInput };
      for (const [field, binding] of Object.entries(authored.input)) {
        if (!hasUnresolvedValue(actionInput[field])
          || !listWorkflowActionFieldReferencesV1(binding).some((reference) => reference.kind === 'item')) continue;
        actionInput[field] = bindWorkflowActionFieldV1(binding, context, leaf.blockId, 'run', item,
          inputSchema !== undefined && binding.kind === 'text' ? readWorkflowActionFieldTextEncodingV1(inputSchema, field) : undefined);
      }
      result.push(...projectActionStart(snapshot, { ...leaf, actionInput }).leaves);
    }
  }
  return result;
}

/** Concrete Action selections already passed admission; deferred authority binds at invocation. */
export function readWorkflowAcceptedActionStartDepthV1(snapshot: Pick<WorkflowAcceptedSnapshotV1,
  'machineId' | 'workspaceTarget' | 'workDepth'>, leaf: WorkflowMaterializedLeafV1): number | undefined {
  const starts = projectActionStart(snapshot, leaf).leaves;
  return starts.length > 0 && starts.every(start => !hasUnresolvedValue(start.facts)) ? snapshot.workDepth : undefined;
}

function boundValue(reference: WorkflowActionValueReferenceV1, context: WorkflowBindingContext, blockId: string, purpose: 'run' | 'definition', item?: WorkflowBoundItem): JsonValue | Unresolved {
  if (reference.kind === 'literal') return reference.value;
  if (reference.kind === 'input') {
    const value = Object.hasOwn(context.inputs, reference.name)
      ? readWorkflowValuePathV1(context.inputs[reference.name]!, reference.path ?? []) : undefined;
    return value === undefined ? { kind: 'unresolved' } : value;
  }
  if (reference.kind === 'origin_session_id') {
    if (purpose === 'definition' && !context.origin?.originSessionId) return { kind: 'unresolved' };
    if (!context.origin?.originSessionId) throw new WorkflowMaterializationFailureV1({ code: 'invalid_input', blockId });
    return context.origin.originSessionId;
  }
  if (reference.kind === 'item' && item) {
    const selected = readWorkflowValuePathV1(item[reference.field], reference.path ?? []);
    return selected === undefined ? { kind: 'unresolved' } : selected;
  }
  return { kind: 'unresolved' };
}

/**
 * Execution and read projections bind authored Action operands through the same value owner.
 * Text with deferred references resolves at run time. The admitted Session scope can also
 * bind text whose values and frozen field encoding are already known.
 */
export function bindWorkflowActionFieldV1(binding: WorkflowActionFieldBindingV1,
  context: WorkflowBindingContext, blockId: string, purpose: 'run' | 'definition', item?: WorkflowBoundItem,
  textEncoding?: WorkflowActionTextEncodingV1) {
  if (binding.kind === 'text') {
    const unresolved = { kind: 'unresolved' } satisfies Unresolved;
    if (textEncoding === undefined) return unresolved;
    const values = new Map<number, JsonValue>();
    for (const index of listWorkflowActionTextInputIndexesV1(binding.document)) {
      const reference = binding.input[index];
      if (reference === undefined) return unresolved;
      const value = boundValue(reference, context, blockId, purpose, item);
      if (hasUnresolvedValue(value)) return unresolved;
      values.set(index, value);
    }
    const rendered = renderWorkflowActionTextV1(binding.document, textEncoding, index => values.get(index));
    return rendered.ok ? rendered.value : unresolved;
  }
  if (binding.kind === 'object') return Object.fromEntries(Object.entries(binding.fields)
    .map(([field, reference]) => [field, boundValue(reference, context, blockId, purpose, item)]));
  return binding.kind === 'list' ? binding.items.map(reference => boundValue(reference, context, blockId, purpose, item))
    : boundValue(binding, context, blockId, purpose, item);
}

/** The person left out this part of a Workflow input whose value is known, so its field is absent rather than pending. */
function isUnsetInputPart(binding: WorkflowActionFieldBindingV1, context: WorkflowBindingContext): boolean {
  if (binding.kind !== 'input' || !Object.hasOwn(context.inputs, binding.name)) return false;
  const value = context.inputs[binding.name]!;
  return !hasUnresolvedValue(value) && readWorkflowValuePathV1(value, binding.path ?? []) === undefined;
}

export function bindWorkflowActionInputV1(bindings: Readonly<Record<string, WorkflowActionFieldBindingV1>>,
  context: WorkflowBindingContext, blockId: string, purpose: 'run' | 'definition', item?: WorkflowBoundItem, inputSchema?: unknown) {
  return Object.fromEntries(Object.entries(bindings)
    .filter(([, binding]) => purpose !== 'run' || !isUnsetInputPart(binding, context)).map(([field, binding]) => [field,
    bindWorkflowActionFieldV1(binding, context, blockId, purpose, item,
      inputSchema !== undefined && binding.kind === 'text' ? readWorkflowActionFieldTextEncodingV1(inputSchema, field) : undefined)]));
}

/** Read projections share execution's enumeration of already-bound loop items. */
export function bindWorkflowLeafInputsV1(definition: WorkflowDefinitionV1,
  leaf: Readonly<{ id: string; input: Readonly<Record<string, WorkflowActionFieldBindingV1>> }>,
  context: WorkflowBindingContext, purpose: 'run' | 'definition', inputSchema?: unknown) {
  return (actionItemContexts(definition, leaf.id, context) ?? [undefined])
    .map(item => bindWorkflowActionInputV1(leaf.input, context, leaf.id, purpose, item, inputSchema));
}

function hasUnresolvedValue(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current !== null && typeof current === 'object') {
      if ('kind' in current && current.kind === 'unresolved') return true;
      pending.push(...Object.values(current));
    }
  }
  return false;
}
export { hasUnresolvedValue as hasUnresolvedWorkflowValueV1 };

/** A fixer gets the prepared findings prompt or asks an existing Session to fix directly. */
function mayFixReviewFindings(definition: WorkflowDefinitionV1, leaf: WorkflowLeafV1, preparedFindings: ReadonlySet<string>,
  frames: readonly WorkflowResolvedInputsV1[], origin: WorkflowBindingContext['origin'], purpose: 'run' | 'definition'): boolean {
  // Improve hands each group's prompt to its own correction step; the host names those steps.
  if (leaf.kind === 'step') return origin?.reviewCorrectionStepIds?.includes(leaf.id) || leaf.input.some(reference => reference.kind === 'result'
    && reference.path.length === 1 && reference.path[0] === 'prompt' && preparedFindings.has(reference.producer.blockId));
  if (leaf.kind !== 'action') return false;
  if (leaf.actionId === REVIEW_APPLY_ACTION_ID_V1) return !Object.hasOwn(leaf.input, 'destination');
  const then = leaf.actionId === REVIEW_START_ACTION_ID_V1 ? leaf.input.then : undefined;
  if (!then) return false;
  const defaults = Object.fromEntries(definition.inputs.flatMap(field => field.default === undefined ? [] : [[field.name, field.default]]));
  return frames.some(frame => {
    const inputs = { ...defaults, ...frame };
    // An optional input the person left out is a known absence once the Run starts.
    if (purpose === 'run' && then.kind === 'input' && !Object.hasOwn(inputs, then.name)) return false;
    return bindWorkflowLeafInputsV1(definition, { id: leaf.id, input: { then } }, { inputs, origin }, purpose)
      .some(bound => bound.then === 'fix' || bound.then === 'improve' || hasUnresolvedValue(bound.then));
  });
}

/** Host-only Run admission; unresolved Action choices finish admission at invocation. */
export function readWorkflowRunLeafStartRequestV1(leaf: MaterializedWorkflowLeafV1): Extract<AgentStartRequestV1, { kind: 'workflow_run_leaf' }> {
  if (leaf.kind === 'action' && Object.values(leaf.facts).some(value =>
    value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'unresolved')) {
    return { kind: 'workflow_run_leaf', leaf, selection: 'deferred' };
  }
  return { kind: 'workflow_run_leaf', leaf };
}

/** The authored order, except that a later step comes before the one that continues its previous round. */
function orderByConversationProducer(leaves: readonly WorkflowLeafV1[],
  fallback: WorkflowDefinitionV1['defaults']['conversation']): readonly WorkflowLeafV1[] {
  const producerOf = (leaf: WorkflowLeafV1) => {
    const conversation = leaf.kind === 'step' ? leaf.execution?.conversation ?? fallback : undefined;
    return conversation?.kind === 'from_step' ? conversation.producer : undefined;
  };
  if (!leaves.some(leaf => producerOf(leaf)?.scope.kind === 'previous_iteration')) return leaves;
  const byId = new Map(leaves.map(leaf => [leaf.id, leaf]));
  const ordered = new Set<WorkflowLeafV1>();
  for (const leaf of leaves) {
    // Each step continues at most one other, so its producers form one chain. A chain that comes back starts here.
    const chain = new Set<WorkflowLeafV1>();
    for (let next: WorkflowLeafV1 | undefined = leaf; next && !ordered.has(next); next = byId.get(producerOf(next)?.blockId ?? '')) {
      if (chain.has(next)) { chain.clear(); chain.add(leaf); break; }
      chain.add(next);
    }
    for (const entry of [...chain].reverse()) ordered.add(entry);
  }
  return [...ordered];
}

/** Freezes a frame's declared round bounds before its first leaf can admit input. */
export function freezeWorkflowLoopLimitsV1(
  authored: WorkflowDefinitionV1,
  inputs: WorkflowResolvedInputsV1,
): WorkflowDefinitionV1 | null {
  const definition = structuredClone(authored);
  const declaredInputsByName = new Map(authored.inputs.map((input) => [input.name, input] as const));
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
    if (block.kind !== 'loop') continue;
    const repetition = block.repetition;
    if (repetition.kind !== 'until' && repetition.kind !== 'evaluate') continue;
    const resolveBound = (bound: typeof repetition.maxIterations): number | undefined => {
      if (typeof bound === 'number') return bound;
      const declared = declaredInputsByName.get(bound.name);
      const value = Object.prototype.hasOwnProperty.call(inputs, bound.name) ? inputs[bound.name] : declared?.default;
      if (declared?.valueType === 'number' && typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
    };
    const maxIterations = resolveBound(repetition.maxIterations);
    if (maxIterations === undefined) return null;
    if (repetition.kind === 'until' && repetition.maxElapsedMs !== undefined) {
      const maxElapsedMs = resolveBound(repetition.maxElapsedMs);
      if (maxElapsedMs === undefined) return null;
      Object.assign(block, { repetition: { ...repetition, maxIterations, maxElapsedMs } });
    } else {
      Object.assign(block, { repetition: { ...repetition, maxIterations } });
    }
  }
  return definition;
}

type WorkflowDefinitionForestInput = Readonly<{
  root: WorkflowDefinitionV1;
  executionProgram?: boolean;
  includeRootLeaf?: (leaf: WorkflowLeafV1) => boolean;
  sourceRef?: string;
  ingressContext?: MaterializeWorkflowAcceptedSnapshotV1Input['ingressContext'];
  readChild?: (ref: WorkflowDefinitionRefV1) => Promise<Readonly<{ definition: unknown; savedBy?: WorkflowDefinitionSavedByV1 | null;
    acceptedSource?: Pick<WorkflowAcceptedRepositorySourceV1, 'branch' | 'checkout'> }> | null>;
  captureRepositoryTests?: boolean;
}>;

/**
 * The copy of a Workflow and every Workflow inside it that a trigger's sealed start carries. Reads the same source graph as the
 * start itself, so a child the device can't open is named by the step that uses it.
 */
export async function readArmedWorkflowCopyV1(input: Readonly<{
  definition: WorkflowDefinitionV1;
  target?: Omit<NonNullable<ArmedWorkflowCopyV1['target']>, 'definition'>;
  readChild: (ref: WorkflowDefinitionRefV1) => Promise<Readonly<Omit<ArmedWorkflowCopyV1['children'][string], 'definition'> & { definition: unknown }> | null>;
}>): Promise<Readonly<{ ok: true; copy: ArmedWorkflowCopyV1 }> | WorkflowMaterializationFailure> {
  const revisions = new Map<string, WorkflowArtifactRevisionV1 | undefined>();
  const forest = await readWorkflowDefinitionForest({ root: input.definition, sourceRef: input.target?.ref, executionProgram: true,
    readChild: async ref => {
      const child = await input.readChild(ref);
      revisions.set(formatWorkflowDefinitionRefV1(ref), child?.revision);
      return child;
    } });
  if (!forest.ok) return forest;
  const children: ArmedWorkflowCopyV1['children'] = {};
  for (const [ref, definition] of forest.definitions) {
    if (ref === '$root') continue;
    const revision = revisions.get(ref);
    children[ref] = { definition, ...(revision ? { revision, savedBy: forest.childSavedBy.get(ref) ?? null } : {}) };
  }
  return { ok: true, copy: { ...(input.target ? { target: { ...input.target, definition: omitWorkflowSavedFromV1(input.definition) } } : {}), children } };
}

async function readWorkflowDefinitionForest({ root, sourceRef, ingressContext, readChild, includeRootLeaf, captureRepositoryTests, executionProgram }: WorkflowDefinitionForestInput):
  Promise<Readonly<{ ok: true; definitions: ReadonlyMap<string, WorkflowDefinitionV1>;
    /** Whose authority a child carries. Authored inline children and unknown authors are null. */
    childSavedBy: ReadonlyMap<string, WorkflowDefinitionSavedByV1 | null>;
    repositoryTestSources: ReadonlyMap<string, Pick<WorkflowAcceptedRepositorySourceV1, 'branch' | 'checkout'>> }> | WorkflowMaterializationFailure> {
  const definitions = new Map<string, WorkflowDefinitionV1>([['$root', root]]);
  const childSavedBy = new Map<string, WorkflowDefinitionSavedByV1 | null>();
  const repositoryTestSources = new Map<string, Pick<WorkflowAcceptedRepositorySourceV1, 'branch' | 'checkout'>>();
  const visiting = new Set<string>(sourceRef === undefined ? [] : [sourceRef]);
  type ResolveTask = { kind: 'enter'; leaf: Extract<WorkflowLeafV1, { kind: 'workflow' }> }
    | { kind: 'exit'; ref: string };
  const pending: ResolveTask[] = leavesOf(root).filter((leaf) => leaf.kind === 'workflow')
    .filter((leaf) => includeRootLeaf?.(leaf) ?? true)
    .reverse().map((leaf) => ({ kind: 'enter', leaf }));
  while (pending.length > 0) {
    const task = pending.pop()!;
    if (task.kind === 'exit') { visiting.delete(task.ref); continue; }
    const ref = parseWorkflowDefinitionRefV1(task.leaf.workflowRef);
    if (!ref) return invalidInput(task.leaf.id);
    const key = formatWorkflowDefinitionRefV1(ref);
    if (visiting.has(key)) return invalidInput(task.leaf.id, [{ code: 'invalid_input', blockId: task.leaf.id,
      path: `/blocks/${task.leaf.id}/workflowRef`, severity: 'error', message: 'Workflow composition cannot contain a cycle.' }]);
    if (definitions.has(key)) continue;
    const source = await readChild?.(ref);
    if (!source) return { ok: false, error: { code: 'source_unavailable',
      blockId: task.leaf.id, blockTitle: task.leaf.name?.trim() || task.leaf.id } };
    const child = validateWorkflowDefinition(source.definition, { context: ingressContext });
    if (!child.valid || !child.normalizedDefinition) return invalidDefinition(child.issues, task.leaf.id);
    definitions.set(key, executionProgram ? omitWorkflowSavedFromV1(child.normalizedDefinition) : child.normalizedDefinition);
    const location = source.acceptedSource;
    if (captureRepositoryTests && ref.kind === 'repo' && child.normalizedDefinition.purpose === 'test' && location?.checkout) {
      repositoryTestSources.set(key, { ...(location.branch === undefined ? {} : { branch: location.branch }), checkout: location.checkout });
    }
    if (source.savedBy !== undefined || ref.kind === 'artifact' || ref.kind === 'repo') childSavedBy.set(key, source.savedBy ?? null);
    visiting.add(key);
    pending.push({ kind: 'exit', ref: key });
    pending.push(...leavesOf(child.normalizedDefinition).filter((leaf) => leaf.kind === 'workflow')
      .reverse().map((leaf): ResolveTask => ({ kind: 'enter', leaf })));
  }

  return { ok: true, definitions, childSavedBy, repositoryTestSources };
}

/** Trigger Save validates the same source graph before persisting a placement without Session access. */
export async function validateWorkflowSessionContentPlacementV1(input: WorkflowDefinitionForestInput, placement: WorkflowSessionContentPlacementV1):
  Promise<WorkflowMaterializationErrorV1 | undefined> {
  const forest = await readWorkflowDefinitionForest(input);
  return forest.ok ? readWorkflowSessionContentPlacementRefusalV1(forest.definitions.values(), placement) : forest.error;
}

export function workflowInputDefaults(definition: WorkflowDefinitionV1): WorkflowResolvedInputsV1 {
  return Object.fromEntries(definition.inputs.filter(input => input.default !== undefined).map(input => [input.name, input.default!]));
}

type WorkflowSourceInputFrame = Readonly<{ sourceKey: string; inputs: WorkflowResolvedInputsV1 }>;
type WorkflowSourceInputOccurrence = WorkflowSourceInputFrame & Readonly<{ path: readonly string[] }>;

async function collectWorkflowSourceInputsV1(definitions: ReadonlyMap<string, WorkflowDefinitionV1>, context: WorkflowBindingContext,
  purpose: 'run' | 'definition', resolveSessionTarget?: ResolveWorkflowSessionTargetV1,
  includeRootLeaf?: (leaf: WorkflowLeafV1) => boolean, occurrences?: WorkflowSourceInputOccurrence[]) {
  // Placement and contract checks use distinct value sets. Approval edits also track each authored invocation path.
  const sourceInputs = new Map<string, WorkflowResolvedInputsV1[]>([['$root', [context.inputs]]]);
  const { origin } = context;
  const inputFrames: Array<WorkflowSourceInputFrame & { path?: readonly string[] }> =
    [{ sourceKey: '$root', inputs: context.inputs, path: occurrences ? [] : undefined }];
  while (inputFrames.length > 0) {
    const frame = inputFrames.pop()!;
    if (frame.path) occurrences?.push({ ...frame, path: frame.path });
    const authored = definitions.get(frame.sourceKey)!;
    for (const leaf of leavesOf(authored)) {
      if (leaf.kind !== 'workflow' || (frame.sourceKey === '$root' && includeRootLeaf && !includeRootLeaf(leaf))) continue;
      const child = definitions.get(leaf.workflowRef);
      if (!child) continue;
      const frameContext = { inputs: frame.inputs, origin };
      for (const item of actionItemContexts(authored, leaf.id, frameContext) ?? [undefined]) {
        const inputs: WorkflowResolvedInputsV1 = workflowInputDefaults(child);
        for (const [name, reference] of Object.entries(leaf.input)) inputs[name] = boundValue(reference, frameContext, leaf.id, purpose, item);
        if (purpose === 'run') {
          try {
            // Ordinary data may still depend on a prior invocation. Session
            // selections and participants must be concrete at parent admission.
            const contextFields = child.inputs.filter(field => field.defaultFrom === 'origin_session'
              || isWorkflowSessionListInputV1(field)
              || field.inputType && 'hostType' in field.inputType && field.inputType.hostType === 'agentParticipant');
            Object.assign(inputs, await resolveWorkflowContextInputsV1({ definition: { ...child, inputs: contextFields },
              inputs: Object.fromEntries(contextFields.filter(field => Object.hasOwn(inputs, field.name)).map(field => [field.name, inputs[field.name]!])),
              originSessionId: origin?.originSessionId, resolveSessionTarget }));
          } catch (error) {
            if (error instanceof WorkflowInputErrorV1) throw new WorkflowMaterializationFailureV1(invalidInput(leaf.id, error.issues).error);
            throw error;
          }
        }
        const previous = sourceInputs.get(leaf.workflowRef) ?? [];
        const isDistinct = !previous.some(candidate => sameStrictJsonValue(candidate, inputs));
        if (isDistinct) sourceInputs.set(leaf.workflowRef, [...previous, inputs]);
        if (isDistinct || frame.path) inputFrames.push({ sourceKey: leaf.workflowRef, inputs,
          path: frame.path ? [...frame.path, leaf.id] : undefined });
      }
    }
  }
  return sourceInputs;
}

function readBoundWorkflowPlacementRefusalV1(definitions: ReadonlyMap<string, WorkflowDefinitionV1>,
  placement: WorkflowSessionContentPlacementV1 | undefined, sourceInputs: ReadonlyMap<string, WorkflowResolvedInputsV1[]>,
  context: Pick<WorkflowMaterializationContextV1, 'machineId' | 'origin'>, purpose: 'run' | 'definition') {
  const inputsByDefinition = new Map([...definitions].map(([key, definition]) => [definition, sourceInputs.get(key) ?? []] as const));
  return readWorkflowSessionContentPlacementRefusalV1(definitions.values(), placement, {
    machineId: context.machineId,
    readActionMachineIds: (definition, leaf) => {
      const machineId = leaf.input.machineId;
      if (!machineId) return [];
      return (inputsByDefinition.get(definition) ?? []).flatMap(inputs =>
        bindWorkflowLeafInputsV1(definition, { id: leaf.id, input: { machineId } },
          { inputs, origin: context.origin }, purpose).map(bound => bound.machineId));
    },
  });
}

/** Check the exact Workflow and known inputs that a shared computer's scheduled start would hold. */
export async function readHeldScheduleWorkflowPlacementRefusalV1(input: Readonly<{
  root: WorkflowDefinitionV1; children: ArmedWorkflowCopyV1['children']; inputs?: WorkflowResolvedInputsV1;
  machineId: string; originSessionId?: string;
}>): Promise<WorkflowSessionContentPlacementRefusalV1 | undefined> {
  const definitions = new Map<string, WorkflowDefinitionV1>([['$root', input.root]]);
  for (const [ref, child] of Object.entries(input.children)) definitions.set(ref, child.definition);
  const context = { machineId: input.machineId, inputs: { ...workflowInputDefaults(input.root), ...input.inputs },
    origin: input.originSessionId ? { kind: 'direct' as const, originSessionId: input.originSessionId } : undefined };
  const sourceInputs = await collectWorkflowSourceInputsV1(definitions, context, 'definition');
  return readBoundWorkflowPlacementRefusalV1(definitions, 'unavailable', sourceInputs, context, 'definition');
}

/** Identifies the root command binding for the Start owner's Machine admission. */
export function readSuppliedWorkflowShellCommandV1(definition: WorkflowDefinitionV1, inputs: WorkflowResolvedInputsV1): string | undefined {
  return leavesOf(definition).find(leaf => {
    if (leaf.kind !== 'action') return false;
    const name = readWorkflowShellCommandInputV1(leaf.actionId, 'command', leaf.input.command);
    const command = name === undefined ? undefined : inputs[name];
    return typeof command === 'string' && command.length > 0;
  })?.id;
}

/** A detached Agent uses the same source-qualified model as a direct Execution Run. */
function projectDetachedWorkflowTeamModel(
  selection: WorkflowResolvedStepSelectionV1,
  target: WorkflowRunExecutionTargetV1,
): WorkflowResolvedStepSelectionV1 {
  const { teamCredentialBindings, ...choices } = selection;
  if (target.kind !== 'detached_run' || teamCredentialBindings?.length !== 1
    || !findAssignedProviderModelCredentialBinding(teamCredentialBindings)) return selection;
  const modelSelection = readAuthoredSessionModelSelection(selection);
  if (modelSelection?.v !== 2 || modelSelection.ref.source !== 'team_resource' || needsOwnStartTeamKeyV1(modelSelection.ref)) {
    return selection;
  }
  return { ...choices, modelSelection };
}

/** The one pre-effect pass for direct, saved, inline and trigger admission. */
export async function materializeWorkflowAcceptedSnapshotV1(input: MaterializeWorkflowAcceptedSnapshotV1Input): Promise<MaterializeWorkflowAcceptedSnapshotV1Result> {
  return materializeWorkflowV1(input, 'run');
}

/** Definition authority resolves the same leaves, without binding future Run inputs. */
export async function materializeWorkflowDefinitionAuthorityV1(
  input: Omit<MaterializeWorkflowAcceptedSnapshotV1Input, 'admission'>,
): Promise<MaterializeWorkflowDefinitionAuthorityV1Result> {
  return materializeWorkflowV1({ ...input, admission: { kind: 'user' } }, 'definition');
}

function readProtectedProposalActionInputV1(
  value: unknown, path: readonly string[], local: ReturnType<typeof readActionInputLocalKinds> | undefined,
  protectedPaths: readonly (readonly string[])[],
): readonly (readonly [readonly string[], unknown])[] {
  const kind = path.length ? local?.read(path) : undefined;
  if (kind === 'connection' || kind === 'credential'
    || protectedPaths.some(pattern => matchesConfidentialInputPath(pattern, path))) {
    return [[path, value]];
  }
  return value !== null && typeof value === 'object'
    ? Object.entries(value).flatMap(([key, child]) => readProtectedProposalActionInputV1(child, [...path, key], local, protectedPaths))
    : [];
}

function readProtectedProposalInputV1(field: WorkflowDefinitionV1['inputs'][number]): boolean {
  const type = field.inputType && 'hostType' in field.inputType ? field.inputType.hostType : undefined;
  return type === 'savedSecretReference' || type === 'hostedWorkerSecret';
}

function materializeWorkflowV1(input: MaterializeWorkflowAcceptedSnapshotV1Input, purpose: 'run'): Promise<MaterializeWorkflowAcceptedSnapshotV1Result>;
function materializeWorkflowV1(input: MaterializeWorkflowAcceptedSnapshotV1Input, purpose: 'definition'): Promise<MaterializeWorkflowDefinitionAuthorityV1Result>;
async function materializeWorkflowV1(input: MaterializeWorkflowAcceptedSnapshotV1Input, purpose: 'run' | 'definition'): Promise<MaterializeWorkflowAcceptedSnapshotV1Result | MaterializeWorkflowDefinitionAuthorityV1Result> {
  const replay = input.replay;
  if (replay) {
    if (purpose !== 'run') return invalidInput();
    const override = replay.agentOverride && WorkflowReplayAgentOverrideV1Schema.safeParse(replay.agentOverride);
    if (override && !override.success) return invalidInput();
    if (replay.agentOverride && !replay.snapshot.materializedLeaves.some(leaf => leaf.kind === 'step'
      && leaf.sourceKey === replay.agentOverride!.sourceKey && leaf.blockId === replay.agentOverride!.blockId)) return invalidInput();
    input = { ...input, definition: replay.snapshot.authoredDefinition, definitionValidation: undefined, roleOverrides: replay.snapshot.roleOverrides,
      context: { ...input.context, machineId: replay.snapshot.machineId,
        workspaceTarget: replay.snapshot.workspaceTarget, executionTarget: replay.snapshot.executionTarget,
        origin: replay.snapshot.origin } };
  }
  const overrides = WorkflowRoleOverridesV1Schema.safeParse(input.roleOverrides ?? []);
  if (!overrides.success) return invalidInput(undefined, overrides.error.issues.map((issue) => ({
    code: 'invalid_input', path: `/roleOverrides/${issue.path.map(String).join('/')}`, message: issue.message, severity: 'error',
  })));
  const normalized = input.definitionValidation ?? validateWorkflowDefinition(input.definition, {
    context: input.ingressContext,
    allowOutsideServiceRecording: purpose === 'run' && !replay
      && input.context.source.kind === 'inline' && input.context.source.sourceArtifactId !== undefined,
  });
  if (!normalized.valid || !normalized.normalizedDefinition) return invalidDefinition(normalized.issues);
  let root = purpose === 'run' ? omitWorkflowSavedFromV1(normalized.normalizedDefinition) : normalized.normalizedDefinition;
  const reportOnly = input.admission.kind === 'trigger' && input.admission.reportOnly === true;
  const selectedSessionId = input.admission.kind === 'trigger' ? input.admission.selectedSessionId : undefined;
  const originIsReportAddress = reportOnly || selectedSessionId !== undefined;
  const keepGoingOriginSessionId = originIsReportAddress ? undefined : input.context.origin?.originSessionId;
  const source = input.context.source;
  if (purpose === 'run' && !replay && !input.insertion && !input.testStepPath && !input.context.testSelection && keepGoingOriginSessionId
    && source.kind === 'catalog' && isKeepGoingTriggerTargetV1({ kind: 'workflow', ref: source.ref })) {
    const goal = await input.effects.readOriginGoal?.(keepGoingOriginSessionId);
    if (goal) {
      const { bindKeepGoingGoalSourcesV1 } = await import('./builtins/keepGoing.js');
      const bound = bindKeepGoingGoalSourcesV1(root, goal);
      if (bound !== root) {
        const checked = validateWorkflowDefinition(bound, { context: input.ingressContext });
        if (!checked.valid || !checked.normalizedDefinition) return invalidDefinition(checked.issues);
        root = checked.normalizedDefinition;
      }
    }
  }
  const locatorRepairStep = purpose === 'run' && !replay ? readWorkflowLocatorRepairSearchStepV1(root)?.step : undefined;
  // One finite admission observes each consumed source once; a later operation
  // opens it afresh. Unchanged frozen replay never opens the mutable catalog.
  const roleSelections = new Map<string | undefined, Promise<NonNullable<MaterializeWorkflowAcceptedSnapshotV1Input['roleSelection']>>>();
  const readRoleSelection = async (roleId?: string): Promise<NonNullable<MaterializeWorkflowAcceptedSnapshotV1Input['roleSelection']>> => {
    let selected = roleSelections.get(roleId);
    if (!selected) {
      selected = input.effects.readRoleSelection?.(roleId) ?? Promise.resolve({});
      roleSelections.set(roleId, selected);
    }
    return { ...await selected, ...(roleId === undefined ? {} : await readRoleSelection()), ...input.roleSelection };
  };
  const resolveSessionTargetFn = input.effects.resolveSessionTarget;
  const sessionTargetPromises = new Map<string, Promise<WorkflowResolvedSessionTargetV1 | null | undefined>>();
  const resolveSessionTarget = resolveSessionTargetFn
    ? async (value: JsonValue): Promise<WorkflowResolvedSessionTargetV1 | null> => {
        const key = createCanonicalJsonSigningInput(value);
        let pending = sessionTargetPromises.get(key);
        if (!pending) {
          pending = resolveSessionTargetFn(value);
          sessionTargetPromises.set(key, pending);
        }
        return (await pending) ?? null;
      }
    : undefined;
  const sourceRef = input.context.source.kind === 'saved' ? input.context.source.definitionId
    : input.context.source.kind === 'catalog' ? input.context.source.ref
      : input.context.source.kind === 'repo' ? input.context.source.workflow
      : input.context.source.kind === 'automation' ? input.context.source.definitionId : undefined;
  const selection = input.context.testSelection;
  const testBlockIds = new Set(selection?.testBlockIds);
  const selectedIds = selection ? new Set(selection.tests.map(test => test.blockId)) : undefined;
  const insertion = input.insertion;
  const includeRootLeaf = insertion ? (leaf: WorkflowLeafV1) => insertion.blockIds.has(leaf.id)
    : selectedIds ? (leaf: WorkflowLeafV1) =>
      selectedIds.size > 0 && (!testBlockIds.has(leaf.id) || selectedIds.has(leaf.id)) : undefined;
  const captureRepositoryTests = isSavedSuiteForRepositoryMemberSources(input.context.source, root.purpose, input.context.origin?.kind);
  const forest = await readWorkflowDefinitionForest({ root, sourceRef, ingressContext: input.ingressContext, includeRootLeaf, captureRepositoryTests, executionProgram: purpose === 'run',
    readChild: replay ? async ref => {
      const child = readFrozenWorkflowChildV1(replay.snapshot, ref);
      if (!child) return null;
      const location = !captureRepositoryTests || ref.kind !== 'repo' || child.definition.purpose !== 'test' ? undefined
        : replay.reviewedStart
          ? ('frozenRepositoryTestSources' in replay.snapshot ? replay.snapshot.frozenRepositoryTestSources?.[child.sourceKey] : undefined)
          : await input.effects.readReplayRepositorySource?.(child.sourceKey);
      return { ...child, ...(location ? { acceptedSource: location } : {}) };
    } : input.effects.readWorkflowDefinition,
  });
  if (!forest.ok) return forest;
  if (purpose === 'run') {
    try {
      input = { ...input, context: { ...input.context, inputs: await resolveWorkflowContextInputsV1({ definition: root,
        inputs: input.context.inputs, originSessionId: input.context.origin?.originSessionId,
        resolveSessionTarget }) } };
    } catch (error) {
      if (error instanceof WorkflowInputErrorV1) return invalidInput(error.issues[0]?.blockId, error.issues);
      throw error;
    }
  }
  if (originIsReportAddress) {
    const destinations = deriveWorkflowDestinationsV1({ definition: root,
      children: Object.fromEntries([...forest.definitions].filter(([key]) => key !== '$root')),
      inputs: input.context.inputs, originSessionId: input.context.origin?.originSessionId,
    });
    const staysInScope = selectedSessionId === undefined ? isReportOnlyWorkflowV1(destinations)
      : isExactSelectedSessionWorkflowV1(destinations, selectedSessionId);
    if (!staysInScope) return { ok: false, error: { code: 'session_trigger_project_mismatch' } };
  }
  const runtimeRoot = replay?.reviewScope === 'new_commits'
    ? (await import('./builtins/reviewAndConverge.js')).bindReviewWorkflowPreparedScopeV1(root, input.context.inputs.reviewInput)
    : root;
  const frozenRoot = purpose === 'definition' ? structuredClone(root) : freezeWorkflowLoopLimitsV1(runtimeRoot, input.context.inputs);
  if (!frozenRoot) return invalidInput();
  let hasSuppliedShellCommand = false;
  // Validate the admitted text before materializing any effectful leaf.
  if (purpose === 'run') {
    for (const [sourceKey, definition] of forest.definitions) {
      for (const leaf of leavesOf(definition)) {
        if (leaf.kind !== 'action' || sourceKey === '$root' && includeRootLeaf && !includeRootLeaf(leaf)) continue;
        const name = readWorkflowShellCommandInputV1(leaf.actionId, 'command', leaf.input.command);
        if (!name) continue;
        if (sourceKey !== '$root' || input.admission.kind === 'trigger' || input.testStepPath || input.context.testSelection) {
          return invalidInput(leaf.id);
        }
        const command = input.context.inputs[name];
        // The outstanding repository Start reuses the reviewed graph and accepts the person's newly chosen value.
        const editsReviewedStart = replay?.reviewedStart && input.originalProposalInputs !== undefined;
        if (replay && !editsReviewedStart && !sameStrictJsonValue(command ?? null, replay.snapshot.inputs[name] ?? null)) {
          return invalidInput(leaf.id, workflowInputErrorV1(name, 'invalid_input').issues);
        }
        if (readEmptyOptionalWorkflowCommandInputV1(leaf, definition, input.context.inputs)) continue;
        if (!replay && !input.allowsSuppliedShellCommand && (input.admission.kind !== 'user' || input.context.actionCaller || insertion)) {
          return invalidInput(leaf.id);
        }
        if (!WorkflowMachineCommandInputV1Schema.shape.command.safeParse(command).success) {
          return invalidInput(leaf.id, workflowInputErrorV1(name, 'invalid_input').issues);
        }
        hasSuppliedShellCommand = true;
      }
    }
  }
  const { definitions } = forest;
  const approvalProfileWithoutEventValues = input.admission.kind === 'trigger' && !replay
    ? input.admission.approvalProfileWithoutEventValues : undefined;
  // Seal the authored operands of the entire admitted graph before choosing leaf profiles.
  const sealedTriggerEventValues = approvalProfileWithoutEventValues && input.admission.kind === 'trigger'
    ? sealWorkflowTriggerEventValuesV1(definitions.values(), input.admission.eventOccurrence) : undefined;
  const triggerOrigin = input.context.origin;
  if (approvalProfileWithoutEventValues && sealedTriggerEventValues && triggerOrigin?.actionPolicy
    && !hasWorkflowPullRequestEventInputs(source?.kind === 'repo' ? source.versionApproval : undefined, sealedTriggerEventValues)) {
    const { approvalProfileId: _outsideProfile, approvalProfileSource: _outsideSource, ...actionPolicy } = triggerOrigin.actionPolicy;
    const { profileId, from } = approvalProfileWithoutEventValues;
    input = { ...input, context: { ...input.context, origin: { ...triggerOrigin, actionPolicy: {
      ...actionPolicy,
      ...(profileId === undefined ? {} : { approvalProfileId: profileId }),
      ...(from === 'none' ? {} : { approvalProfileSource: from }),
    } } } };
  }
  const concrete = new Map<string, WorkflowDefinitionV1>();
  const proposalOccurrences: WorkflowSourceInputOccurrence[] | undefined = input.originalProposalInputs ? [] : undefined;
  let sourceInputs: Awaited<ReturnType<typeof collectWorkflowSourceInputsV1>>;
  try {
    sourceInputs = await collectWorkflowSourceInputsV1(definitions, input.context, purpose, resolveSessionTarget, includeRootLeaf, proposalOccurrences);
  } catch (error) {
    if (error instanceof WorkflowMaterializationFailureV1) return { ok: false, error: error.error };
    throw error;
  }
  if (!replay && (input.sessionContentPlacement || input.holdsOnlyRunKey)) {
    const refusal = input.holdsOnlyRunKey
      ? readBoundWorkflowPlacementRefusalV1(definitions, input.sessionContentPlacement, sourceInputs, input.context, purpose)
      : readWorkflowSessionContentPlacementRefusalV1(definitions.values(), input.sessionContentPlacement);
    if (refusal) return { ok: false, error: refusal };
  }
  // Session and originless admissions cannot substitute for a Discussion context owner.
  if (purpose === 'run' && !input.context.origin?.discussion) {
    for (const definition of definitions.values()) {
      if (readWorkflowContextConsumerV1(definition, 'discussion')) return invalidInput();
    }
  }
  // Context belongs to the Run's frozen origin even across nested Workflow frames.
  if (purpose === 'run' && !input.context.origin?.originSessionId) {
    for (const definition of definitions.values()) {
      if (readWorkflowContextConsumerV1(definition, 'session')) return invalidInput();
    }
  }

  const materializedLeaves: WorkflowMaterializedLeafV1[] = [];
  const proposalActionContracts = new Map<string, Pick<WorkflowActionAdmissionContractV1,
    'inputSchema' | 'secretInputPaths' | 'connectionInputPaths'>>();
  const fixPermissions: AgentPermissionIntentV1[] = [];
  const materializedLeafByKey = new Map<string, WorkflowMaterializedLeafV1>(
    insertion?.priorLeaves.map(leaf => [`${leaf.sourceKey}\u0000${leaf.blockId}`, leaf]),
  );
  /** Steps that write into a Session that existed before the Run, directly or through the step they continue. */
  const existingSessionStepKeys = new Set<string>();
  const frozenLeafByKey = replay
    ? new Map<string, WorkflowMaterializedLeafV1>(replay.snapshot.materializedLeaves.map((entry) => [`${entry.sourceKey}\u0000${entry.blockId}`, entry]))
    : undefined;
  const profiles = new Map<string, Promise<AiLaunchProfile | undefined>>();
  const readPreset = (profileId: string): Promise<AiLaunchProfile | undefined> => {
    let pending = profiles.get(profileId);
    if (!pending) {
      pending = Promise.resolve(input.effects.readLaunchProfile?.(profileId)).then(profile => profile ?? undefined);
      profiles.set(profileId, pending);
    }
    return pending;
  };
  let defaultSessionAgent: Promise<SessionStartRoutingV1 | undefined> | undefined;
  const readDefaultSessionAgent = () => defaultSessionAgent ??=
    Promise.resolve(input.effects.readDefaultSessionAgentTarget?.()).then(target =>
      target && { target, key: buildBackendTargetKeyV2(target) });
  const triggerCaller = input.context.actionCaller;
  const scheduledClaim = input.admission.kind === 'trigger' && triggerCaller?.kind === 'automationRun'
    && triggerCaller.cause.kind === 'trigger' && triggerCaller.cause.triggerKind === 'schedule';
  const useScheduledRoleAgentDefaults = !replay && (scheduledClaim || input.useScheduledRoleAgentDefaults === true);
  const readWorkspaceDefaults = !replay ? input.effects.readScheduledRoleManagedDefaults : undefined;
  let workspaceDefaults: Promise<ManagedSessionDefaultsContext> | undefined;
  const readManagedDefaults = () => workspaceDefaults ??=
    readWorkspaceDefaults?.(input.context.workspaceTarget.project) ?? Promise.resolve({});
  const readManagedStartDefaults = () => purpose === 'run' ? readManagedDefaults() : {};
  const resolveDefaultSessionStart = async () => {
    const managed = await readManagedDefaults();
    const start = prepareSessionStartV1({ composer: {}, account: {}, managed, deferredRouting: true, routingFor: () => undefined });
    if (!start.ok) return { completed: start };
    const inventory = start.agentTarget ? undefined : await input.effects.readScheduledRoleAgentInventory?.();
    const completed = start.complete(start.agentTarget
      ? { selectedTarget: { target: start.agentTarget, key: buildBackendTargetKeyV2(start.agentTarget) } }
      : { installedAgentTargets: inventory?.map(({ target }) => target) ?? [] });
    return { completed, installedAgents: inventory?.map(({ title }) => title) };
  };
  let scheduledRoleAgent: Promise<Readonly<{ engine?: RoleEngineV1; installedAgents?: string[] }>> | undefined;
  const readScheduledRoleAgent = () => scheduledRoleAgent ??= (async () => {
    const { completed, installedAgents } = await resolveDefaultSessionStart();
    return completed.ok ? { engine: { agentTargetKey: buildBackendTargetKeyV2(completed.fields.agentTarget),
      ...roleEngineModelFieldsV1(completed.fields.modelSelection?.ref) } } : { installedAgents };
  })();
  const readRoleStepSelection = async (roleId: string, step: Pick<RoleStepSelection, 'workflowRoles' | 'runOverrides'> = {},
    scheduledFreshStart = false, profileId?: string | null, reviewerEngine?: RoleEngineV1): Promise<RoleStepSelection> => {
    const roleSelection = { ...await readRoleSelection(roleId), ...step };
    const preset = profileId ? await readPreset(profileId) : undefined;
    const presetTarget = preset && getProfileDefaultBackendTarget(preset);
    const presetEngine = presetTarget?.kind === 'agent' ? { agentTargetKey: buildBackendTargetKeyV2(presetTarget) } : undefined;
    if (scheduledFreshStart) {
      const { defaultEngine: _origin, availableAgentTargetKeys: _originInventory, ...authored } = roleSelection;
      const role = resolveRoleSelectionV1({ ...authored, roleId });
      if (!role.ok || role.selection.engine) return roleSelection;
      const fallback = presetEngine ? { engine: presetEngine, installedAgents: undefined } : await readScheduledRoleAgent();
      if (!fallback.engine) throw new WorkflowStepSelectionErrorV1({ code: 'target_unavailable', reason: 'engine_unavailable',
        roleId, roleName: role.selection.name,
        ...(fallback.installedAgents === undefined ? {} : { installedAgents: fallback.installedAgents }) });
      return { ...authored, defaultEngine: fallback.engine };
    }
    // A Role without its own Agent uses the selected reviewer or Preset Agent before the ambient default.
    const selectedEngine = reviewerEngine ?? presetEngine;
    if (selectedEngine) return { ...roleSelection, defaultEngine: selectedEngine };
    if (roleSelection.defaultEngine) return roleSelection;
    const role = resolveRoleSelectionV1({ ...roleSelection, roleId });
    const fallback = role.ok && !role.selection.engine ? await readDefaultSessionAgent() : undefined;
    return fallback ? { ...roleSelection, defaultEngine: { agentTargetKey: fallback.key } } : roleSelection;
  };
  /** Opens a Preset and resolves the Role it supplies when no explicit Role was selected. */
  const openPreset = async (profileId: string | undefined, target: WorkflowRunExecutionTargetV1, blockId: string,
    workflowRoles: WorkflowDefinitionV1['roles'], existingRole?: ResolvedRoleV1, secretReferenceOverlay?: SecretReferenceOverlayV1,
  ): Promise<WorkflowMaterializationFailure | { ok: true; profile?: AiLaunchProfile; role?: ResolvedRoleV1;
    admittedPresetSecretBindingsV1?: AdmittedPresetSecretBindingsV1 }> => {
    const profile = profileId === undefined ? undefined : await readPreset(profileId);
    if (profileId !== undefined && !profile) return unavailable(blockId, { code: 'target_unavailable', reason: 'profile_unavailable' });
    const captured = profile && target.kind === 'session' ? capturePresetSecretBindingsV1({
      requirements: profile.envVarRequirements, bindings: profile.secretBindings, overlay: secretReferenceOverlay,
      savedStorage: profile.defaultPersistenceModeByTargetKey,
    }) : undefined;
    if (captured?.ok === false) return invalidInput(blockId);
    let role = existingRole;
    const startsAs = profile && projectSessionStartPresetV1(profile).startsAs;
    // A fixed Workflow leaf can select one agent. An explicit Role pin still wins.
    if (!role && startsAs?.kind === 'crew') return unavailable(blockId, { code: 'target_unavailable', reason: 'profile_unavailable' });
    if (!role && startsAs?.kind === 'role') {
      const roleId = startsAs.roleId;
      const result = resolveRoleSelectionV1({
        ...await readRoleSelection(roleId), roleId, workflowRoles, runOverrides: overrides.data,
      });
      if (!result.ok) return { ok: false, error: { ...result.refusal, blockId } };
      role = result.selection;
    }
    return { ok: true, profile, role, admittedPresetSecretBindingsV1: captured?.admitted };
  };
  /** Admits the resolved Role at the chosen launch target, whether or not a Preset supplied it. */
  const admitLaunchSelection = async (profileId: string | undefined, target: WorkflowRunExecutionTargetV1, blockId: string,
    workflowRoles: WorkflowDefinitionV1['roles'], role: ResolvedRoleV1 | undefined,
    options: { admitRoleStart: boolean; secretReferenceOverlay?: SecretReferenceOverlayV1 },
  ) => {
    const opened = await openPreset(profileId, target, blockId, workflowRoles, role, options.secretReferenceOverlay);
    if (!opened.ok) return opened;
    if (options.admitRoleStart && opened.role) {
      const refusal = readRoleStartKindRefusalV1(opened.role, target.kind === 'session' ? 'session' : 'background_run');
      if (refusal) return { ok: false as const, error: { ...refusal, blockId } };
    }
    if (opened.profile && !profileAllowsWorkflowExecutionTarget(opened.profile, target)) return unavailable(blockId);
    return opened;
  };
  /** Completes a Session start Action with the Preset its own input names, as a direct start does. */
  const completeActionPreset = async (actionInput: Record<string, unknown>, blockId: string,
    workflowRoles: WorkflowDefinitionV1['roles'], selectedRole?: ResolvedRoleV1,
    fallback?: Readonly<{ actionId: string; fields: readonly string[] }>,
  ): Promise<WorkflowMaterializationFailure | { ok: true; input: Record<string, unknown>; modelSelection?: SessionSpawnNewSelectionV2['modelSelection'];
    admittedPresetSecretBindingsV1?: AdmittedPresetSecretBindingsV1;
    profileRevision?: WorkflowResolvedStepSelectionV1['profileRevision'] }> => {
    // What an earlier step decides stays open, and the Preset completes the rest around it.
    const deferred = Object.fromEntries(Object.entries(actionInput).filter(([, value]) => hasUnresolvedValue(value)));
    const known = SessionSpawnNewMachineActionInputV2Schema.safeParse(
      Object.fromEntries(Object.entries(actionInput).filter(([field]) => !Object.hasOwn(deferred, field))));
    if (!known.success) return invalidInput(blockId);
    let start = known.data;
    let role = selectedRole;
    if (!role && start.roleId) {
      const result = resolveRoleSelectionV1({ ...await readRoleSelection(start.roleId), roleId: start.roleId, workflowRoles,
        runOverrides: overrides.data,
        ...(start.agentTarget && !fallback ? { availableAgentTargetKeys: undefined, defaultEngine: { agentTargetKey: buildBackendTargetKeyV2(start.agentTarget) } } : {}) });
      if (!result.ok) return { ok: false, error: { ...result.refusal, blockId } };
      role = result.selection;
    }
    const opened = await admitLaunchSelection(start.profileId ?? undefined, { kind: 'session' }, blockId, workflowRoles, role,
      { admitRoleStart: true, secretReferenceOverlay: start.secretReferenceOverlay });
    if (!opened.ok) return opened;
    const documents = { preset: opened.profile, role: opened.role };
    start = resolveWorkflowAgentDefaultV1(start, fallback, documents);
    const managed: ManagedSessionDefaultsContext = await readManagedStartDefaults();
    const permissionDefaults = purpose === 'run' ? input.effects.sessionActionPermissionDefaults : undefined;
    const prepared = prepareSessionSpawnStartV1(start, { documents, routingFor: readWorkflowStartRouting,
      managed: permissionDefaults ? { ...managed, memberDefaults: { ...managed.memberDefaults,
        permissionModeByAgentTargetKey: permissionDefaults } } : managed,
    });
    if (!prepared.ok) return { ok: false, error: { ...prepared.refusal, blockId } };
    const choices = readSessionStartSetupConnectedAccountsV1(start, documents);
    if (choices !== undefined && (!prepared.agentTarget || !input.effects.readSetupConnectedServiceFacts)) return unavailable(blockId);
    const completed = prepared.complete({ setupConnectedServiceFacts: choices === undefined || !prepared.agentTarget ? undefined
      : await input.effects.readSetupConnectedServiceFacts!(choices, prepared.agentTarget, start) });
    if (!completed.ok) return { ok: false, error: sessionStartRefusal(completed.refusal, blockId) };
    return { ok: true, admittedPresetSecretBindingsV1: opened.admittedPresetSecretBindingsV1, modelSelection: completed.input.modelSelection,
      profileRevision: purpose === 'run' && opened.profile ? readOpenedLaunchProfileRevisionV1(opened.profile) : undefined,
      input: { ...completed.input, ...(start.modelSelection === null ? { modelSelection: null } : {}), ...deferred } };
  };
  const resolveProfileSelection = async (profileId: string | undefined, selection: WorkflowResolvedStepSelectionV1,
    target: WorkflowRunExecutionTargetV1, blockId: string, workflowRoles: WorkflowDefinitionV1['roles'],
    existingRole?: ResolvedRoleV1, options?: {
      roleSuppliedEngine?: boolean; completeParticipant?: boolean; agentStep?: boolean; suppressInheritedAutomations?: boolean;
      admitRoleStart?: boolean;
      secretReferenceOverlay?: SecretReferenceOverlayV1;
      presetEngineFallback?: AuthoredAgentParticipantSelectionV1['presetEngineFallback'];
      birthSettings?: Readonly<{ scope: WorkflowBirthSettingsScope; nearer: readonly LeveledSettingNearerLayerV1[];
        workStartDecisions: WorkStartSettingDecisionsV1 }>;
    },
  ): Promise<WorkflowMaterializationFailure | { ok: true; selection: WorkflowResolvedStepSelectionV1; role?: ResolvedRoleV1;
    configuration?: SessionSpawnNewSelectionV2['configuration'];
    admittedPresetSecretBindingsV1?: AdmittedPresetSecretBindingsV1; initialTriggers?: WorkflowMaterializedLeafV1['initialTriggers'] }> => {
    const opened = await admitLaunchSelection(profileId, target, blockId, workflowRoles, existingRole,
      { admitRoleStart: options?.admitRoleStart ?? true, secretReferenceOverlay: options?.secretReferenceOverlay });
    if (!opened.ok) return opened;
    const { role, admittedPresetSecretBindingsV1 } = opened;
    const profileRevision = purpose === 'run' && opened.profile
      && (options?.agentStep || options?.completeParticipant) ? readOpenedLaunchProfileRevisionV1(opened.profile) : undefined;
    const revision = profileRevision ? { profileRevision } : {};
    const preset = opened.profile && projectSessionStartPresetV1(opened.profile);
    const routing = selection.agentTarget ? readWorkflowStartRouting(buildBackendTargetKeyV2(selection.agentTarget)) : undefined;
    const authoredModel = options?.roleSuppliedEngine ? undefined : readAuthoredSessionModelSelection(selection);
    const needsSessionDefault = options?.completeParticipant && !routing
      && !(preset && getProfileDefaultBackendTarget(preset)) && !role?.engine;
    const fallback = options?.presetEngineFallback;
    const fallbackEngine = fallback ?? (needsSessionDefault ? (await readRoleSelection()).defaultEngine : undefined);
    const fallbackTarget = fallbackEngine && readWorkflowStartRouting(fallbackEngine.agentTargetKey);
    if (fallback && !fallbackTarget) return unavailable(blockId);
    const fallbackConfiguration = fallback?.configuration;
    const unset = { value: null, updatedAtMs: fallbackConfiguration?.mode.updatedAtMs ?? 0 };
    const parent = fallbackTarget ? {
      target: fallbackTarget,
      modelSelection: fallback?.modelSelection,
      configuration: fallbackConfiguration && { ...fallbackConfiguration, model: unset, permissionIntent: unset },
    } : undefined;
    const choices = readSessionStartConnectedAccountLayersV1(preset?.connectedAccounts, undefined, selection);
    const start = prepareSessionStartV1({
      composer: {
        target: options?.roleSuppliedEngine ? undefined : routing,
        modelSelection: authoredModel,
        approvalProfileId: selection.approvalProfileId,
        permissionMode: parseAgentPermissionIntentV1Alias(selection.permissionMode ?? '') ?? undefined,
        capabilitySelection: selection.capabilitySelection,
        transcriptStorage: selection.transcriptStorage ?? undefined,
      },
      preset,
      role: role && { ok: true, selection: role },
      // Workflow steps use the Workspace. Chosen participants and detached Runs carry their own launch authority.
      managed: target.kind === 'session' && !options?.completeParticipant ? await readManagedStartDefaults() : {},
      nearerSettings: options?.birthSettings?.nearer,
      account: needsSessionDefault && !parent?.target ? { target: await readDefaultSessionAgent() } : {},
      parent,
      routingFor: readWorkflowStartRouting,
      connectedServiceOverrides: selection,
      setupConnectedAccounts: choices,
      suppressInheritedAutomations: options?.suppressInheritedAutomations,
    });
    if (!start.ok) return { ok: false, error: { ...start.refusal, blockId } };
    const workspaceLimit = start.workspaceWrites && options?.agentStep ? { workspaceWrites: start.workspaceWrites } : {};
    if (preset && !options?.completeParticipant && !routing && !getProfileDefaultBackendTarget(preset) && !role?.engine) {
      return { ok: true, selection: { ...selection, ...workspaceLimit, ...revision }, role, admittedPresetSecretBindingsV1,
        initialTriggers: mergeSessionStartAutomationsV1(undefined, preset.automations, role?.automations) };
    }
    if (choices !== undefined && (!start.agentTarget || !input.effects.readSetupConnectedServiceFacts)) return unavailable(blockId);
    const facts = choices === undefined || !start.agentTarget ? undefined
      : await input.effects.readSetupConnectedServiceFacts!(choices, start.agentTarget, selection);
    const decision = start.complete({
      setupConnectedServiceFacts: facts,
      birthSettingsDefaults: options?.birthSettings ? input.keptBirthSettingsDefaults : undefined,
      workStartDecisions: options?.birthSettings?.workStartDecisions,
      admittedQuietReport: selection.helperQuietReport && ('status' in selection.helperQuietReport
        ? selection.helperQuietReport : { status: 'available', ...selection.helperQuietReport }),
      admittedSessionMessageCollect: selection.sessionMessageCollect,
      admittedStartSettingsApplied: selection.startSettingsApplied,
    });
    if (!decision.ok) return { ok: false, error: sessionStartRefusal(decision.refusal, blockId) };
    const birth = options?.birthSettings && projectWorkflowBirthSettings(blockId, options.birthSettings.scope, decision.managed, true, selection.startSettingsApplied);
    if (birth && !birth.ok) return birth;
    const fields = decision.fields;
    const targetKey = buildBackendTargetKeyV2(fields.agentTarget);
    const roleEffort = role?.engine && readWorkflowStartRouting(role.engine.agentTargetKey)?.key === targetKey
      ? roleEffortToSessionConfigOptionOverridesV1(role.engine.effort) : null;
    const { modelSelection: authoredModelField, sessionConfigOptionOverrides: config, ...remaining } = selection;
    const model = fields.modelSelection === authoredModel && authoredModel !== authoredModelField
      ? authoredModelField : fields.modelSelection;
    const stepConfig = options?.roleSuppliedEngine && !roleEffort && config
      ? { ...config, overrides: (({ [PROVIDER_REASONING_EFFORT_OPTION_ID]: _roleEffort, ...other }) => other)(config.overrides) }
      : config;
    // A participant's launch carries the Preset's configuration whole; a step takes from it what it leaves open.
    const setUp = options?.completeParticipant ? undefined : fields.configuration;
    const presetConfig = setUp && options?.agentStep ? buildSessionConfigOptionOverridesFromServerStart(setUp) : null;
    const selectedConfig = presetConfig ? { ...presetConfig, ...stepConfig,
      overrides: { ...presetConfig.overrides, ...stepConfig?.overrides } } : stepConfig;
    const permissionMode = fields.permissionMode ?? setUp?.permissionIntent.value ?? undefined;
    const namesTools = selection.allowedTools !== undefined || selection.unlistedTools !== undefined;
    return { ok: true, role, admittedPresetSecretBindingsV1, initialTriggers: fields.initialTriggers,
      configuration: fields.configuration ?? undefined, selection: {
      ...remaining,
      ...workspaceLimit,
      ...revision,
      ...birth?.selection,
      ...(decision.connected.bindings ? { connectedServices: decision.connected.bindings } : {}),
      ...(decision.connected.intents.length ? { teamCredentialBindings: mergeSessionTeamCredentialBindingIntents({
        explicit: selection.teamCredentialBindings, admitted: decision.connected.intents,
      }) } : {}),
      agentTarget: fields.agentTarget,
      ...(model !== undefined ? { modelSelection: model } : {}),
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      ...(!namesTools && setUp?.allowedTools ? { allowedTools: setUp.allowedTools } : {}),
      ...(!namesTools && setUp?.unlistedTools ? { unlistedTools: setUp.unlistedTools } : {}),
      ...(options?.agentStep && target.kind === 'session' && selection.acpSessionModeId === undefined && setUp?.mode.value
        ? { acpSessionModeId: setUp.mode.value } : {}),
      // Keep choices from a named Preset. For a fresh step the native Session start
      // owns defaults for the selected Project, which may differ from the Run workspace.
      ...((target.kind !== 'session' || !options?.agentStep || decision.managed.approvalProfileId.source === 'preset')
        && fields.approvalProfileId !== undefined && !decision.managed.approvalProfileId.teamOrGroupDerived
        ? { approvalProfileId: fields.approvalProfileId } : {}),
      ...(fields.capabilitySelection != null ? { capabilitySelection: fields.capabilitySelection } : {}),
      ...(target.kind === 'session' ? {
        ...(fields.transcriptStorage ? { transcriptStorage: fields.transcriptStorage } : {}),
        ...(fields.initialToolCalls !== undefined ? { initialToolCalls: fields.initialToolCalls } : {}),
      } : {}),
      codingPromptBehaviorOverrides: fields.codingPromptBehaviorOverrides ?? {},
      ...(roleEffort && !readProviderReasoningEffortSelection(selectedConfig?.overrides) ? { sessionConfigOptionOverrides: {
        ...roleEffort, updatedAt: selectedConfig?.updatedAt ?? roleEffort.updatedAt,
        overrides: { ...roleEffort.overrides, ...selectedConfig?.overrides },
      } } : selectedConfig !== undefined ? { sessionConfigOptionOverrides: selectedConfig } : {}),
    } };
  };
  for (const [sourceKey, authored] of definitions) {
    // Child inputs are bound at the inline frame's admission, not the parent's.
    let definition = sourceKey === '$root' ? frozenRoot : structuredClone(authored);
    // A nested frame's ordinary binder consumes literal defaults, so retain the
    // source Session as an exact admitted default in its executable definition.
    if (purpose === 'run' && sourceKey !== '$root' && input.context.origin?.originSessionId
      && definition.inputs.some(field => field.defaultFrom === 'origin_session')) {
      const defaults = await resolveWorkflowContextInputsV1({ definition: { inputs: definition.inputs.filter(field => field.defaultFrom === 'origin_session') }, inputs: {},
        originSessionId: input.context.origin.originSessionId, resolveSessionTarget });
      definition = { ...definition, inputs: definition.inputs.map(field => {
        if (field.defaultFrom !== 'origin_session') return field;
        const { defaultFrom: _defaultFrom, ...declared } = field;
        return { ...declared, required: false, default: defaults[field.name]! };
      }) };
    }
    const authoredLeaves = leavesOf(definition);
    const leaves = sourceKey === '$root' && includeRootLeaf ? authoredLeaves.filter(includeRootLeaf) : authoredLeaves;
    const preparedFindings = new Set(authoredLeaves.flatMap(leaf => {
      if (leaf.kind !== 'action' || leaf.actionId !== REVIEW_APPLY_ACTION_ID_V1) return [];
      const destination = leaf.input.destination;
      return destination?.kind === 'literal' && (destination.value === 'prompt' || destination.value === 'improve') ? [leaf.id] : [];
    }));
    const authorityBindings: Array<{ inputName: string; targets: NonNullable<WorkflowMaterializedLeafV1['sessionAuthorityBindings']>[number]['targets'] }> = [];
    if (purpose === 'run' || input.effects.admitSessionAuthority) {
      for (const field of authored.inputs.filter(field => field.valueType === 'json' && field.inputType
        && 'hostType' in field.inputType && field.inputType.hostType === 'session')) {
        const targets: NonNullable<WorkflowMaterializedLeafV1['sessionAuthorityBindings']>[number]['targets'] = [];
        for (const inputs of sourceInputs.get(sourceKey) ?? []) {
          const value = Object.hasOwn(inputs, field.name) ? inputs[field.name] : field.default;
          // Birth-trigger authoring admits explicit targets, while a future
          // Session's context defaults and deferred values stay unresolved.
          if (purpose === 'definition' && (value === undefined || hasUnresolvedValue(value))) continue;
          if (value === undefined && !field.required) continue;
          const addresses = isWorkflowSessionListInputV1(field)
            ? readWorkflowInputSessionListV1(value, field) : value === undefined ? null : [value];
          if (!addresses) return invalidInput(leaves[0]?.id, workflowInputErrorV1(field.name, 'invalid_input').issues);
          for (const address of addresses) {
            const target = await resolveSessionTarget?.(address);
            if (!target || !sameStrictJsonValue(target.address, address) || !target.machineId.trim()) {
              return invalidInput(leaves[0]?.id, workflowInputErrorV1(field.name, 'invalid_input').issues);
            }
            // Validate each concrete frame target before recording Session authority.
            if (input.effects.admitSessionAuthority) {
              if (!await input.effects.admitSessionAuthority(target)) return { ok: false, error: { code: 'subtree_denied', blockId: leaves[0]?.id } };
            } else if (!mayAdmitSessionWithoutDedicatedAuthority(input)) {
              return { ok: false, error: { code: 'target_unavailable', reason: 'run_admission_unavailable', blockId: leaves[0]?.id } };
            }
            if (!targets.some(accepted => sameStrictJsonValue(accepted, target))) targets.push(structuredClone(target));
          }
        }
        if (targets.length > 0) authorityBindings.push({ inputName: field.name, targets });
      }
    }
    const editableReplaySessions = new Set(replay && !replay.anotherRound
      ? leaves.map(leaf => frozenLeafByKey?.get(`${sourceKey}\u0000${leaf.id}`)?.sessionBindings?.inputName)
      : []);
    const targetById = new Map<string, WorkflowRunExecutionTargetV1>();
    let conditionalStepIds: ReadonlySet<string> | undefined;
    const retainLeaf = (sidecar: WorkflowMaterializedLeafV1) => {
      targetById.set(sidecar.blockId, sidecar.executionTarget);
      materializedLeaves.push(sidecar);
      materializedLeafByKey.set(`${sourceKey}\u0000${sidecar.blockId}`, sidecar);
    };
    // Semantic validation already proves lexical visibility. A step can continue a later step of the
    // previous round, so that one is resolved first; leaves keep their authored order in the snapshot.
    const firstLeafIndex = materializedLeaves.length;
    const ordered = orderByConversationProducer(leaves, definition.defaults.conversation);
    for (const leaf of ordered) {
      const leafKey = `${sourceKey}\u0000${leaf.id}`;
      const writesIntoExistingSession = ({ conversation }: WorkflowMaterializedLeafV1['selection']) => leaf.kind === 'step'
        && workflowStepWritesIntoExistingSessionV1(conversation, (producer) => existingSessionStepKeys.has(`${sourceKey}\u0000${producer}`));
      const frozen = frozenLeafByKey?.get(leafKey);
      if (replay && (!frozen || frozen.kind !== leaf.kind)) return invalidInput(leaf.id);
      if (leaf.kind === 'step' && frozen?.unavailableEngine) {
        const { profileRevision: _profileRevision, ...execution } = frozen.selection;
        leaf.execution = structuredClone(execution);
        retainLeaf(structuredClone(frozen));
        continue;
      }
      if (leaf.kind === 'finish') {
        const executionTarget = frozen?.executionTarget ?? input.context.executionTarget;
        const sidecar: WorkflowMaterializedLeafV1 = {
          sourceKey,
          blockId: leaf.id,
          kind: 'finish',
          selection: frozen ? structuredClone(frozen.selection) : {},
          executionTarget,
          authoredWorkspace: frozen?.authoredWorkspace ?? { kind: 'inherit' },
        };
        retainLeaf(sidecar);
        continue;
      }
      if (!replay && (leaf.kind === 'step' || leaf.kind === 'code') && workflowRetryNeedsConsentV1(leaf.retry, false)) {
        return invalidInput(leaf.id);
      }
      const readNearerSettings = async (workflow = definition.defaults.settings): Promise<readonly LeveledSettingNearerLayerV1[]> => [
        { source: 'request', settings: input.requestSettings },
        { source: 'step', settings: leaf.execution?.settings },
        { source: 'workflow', settings: workflow },
        { source: 'automation', settings: input.automationSettings },
        { source: 'bot', settings: input.context.actionCaller?.kind === 'session'
          ? (await readRoleSelection()).botSettings : undefined },
      ];
      const readBirthDefaults = async () => input.keptBirthSettingsDefaults ?? await readManagedDefaults();
      // Big work and Save as tasks belong to the whole job: the Preset it runs with counts, a step's own Preset doesn't.
      const readWorkStart = async () => {
        const presetId = root.defaults.profileId;
        const preset = presetId ? await readPreset(presetId) : undefined;
        return resolveWorkStartSettingDecisionsV1(await readBirthDefaults(), [
          ...await readNearerSettings({ ...root.defaults.settings, ...definition.defaults.settings }),
          { source: 'preset', settings: preset ? projectSessionStartPresetV1(preset).settings
            : presetId ? input.effects.jobPresetWorkSettings : undefined },
        ]);
      };
      const pendingBirthSettings = (choice: WorkflowResolvedStepSelectionV1, target: WorkflowRunExecutionTargetV1): WorkflowBirthSettingsScope => {
        const fresh = !frozen && purpose === 'run' && leaf.kind === 'step'
          && (!choice.conversation || choice.conversation.kind === 'fresh');
        return {
          quietReport: fresh && !input.deferQuietReport && !input.holdsOnlyRunKey && !choice.helperQuietReport,
          sessionMessageCollect: fresh && !input.deferQuietReport && target.kind === 'session' && !choice.sessionMessageCollect,
          workCapacity: fresh && !input.deferQuietReport && target.kind === 'session'
            && (!input.holdsOnlyRunKey || input.keptBirthSettingsDefaults !== undefined)
            && choice.startSettingsApplied === undefined && choice.workCapacityHold === undefined && !input.context.origin?.originSessionId && !input.context.origin?.discussion,
        };
      };
      const readRoutedBirthSettings = async (choice: WorkflowResolvedStepSelectionV1, target: WorkflowRunExecutionTargetV1) => {
        if (target.kind !== 'session') return undefined;
        const scope = pendingBirthSettings(choice, target);
        if (scope.quietReport || scope.sessionMessageCollect || scope.workCapacity) {
          return { scope, nearer: await readNearerSettings(), workStartDecisions: await readWorkStart() };
        }
      };
      const chooseBirthSettingsForLaunch = async (choice: WorkflowResolvedStepSelectionV1, target: WorkflowRunExecutionTargetV1,
        presetId: string | null | undefined = choice.profileId) => {
        const scope = pendingBirthSettings(choice, target);
        const startsSessionInput = !frozen && purpose === 'run' && leaf.kind === 'step'
          && leaf.inputMode !== 'none' && target.kind === 'session';
        const startsRun = !frozen && purpose === 'run' && leaf.kind === 'step' && target.kind === 'detached_run';
        const hasBirthSettings = scope.quietReport || scope.sessionMessageCollect || scope.workCapacity;
        if (!hasBirthSettings && !startsSessionInput && !startsRun) return { ok: true as const, selection: choice };
        // A detached Run, a chosen participant or a launch without routing may
        // skip Session setup. It uses the same workspace and setting chooser.
        // An existing Session already applied its launch Preset. Job settings use the root Preset below.
        const preset = presetId && !writesIntoExistingSession(choice) ? await readPreset(presetId) : undefined;
        const context = await readBirthDefaults();
        const nearer = [...await readNearerSettings(), { source: 'preset' as const, settings: preset && projectSessionStartPresetV1(preset)?.settings }];
        let settings: WorkflowBirthSettings;
        try {
          settings = resolveSessionBirthSettingsV1({ ...context, nearer }, {
            quietReport: choice.helperQuietReport && ('status' in choice.helperQuietReport
              ? choice.helperQuietReport : { status: 'available', ...choice.helperQuietReport }),
            sessionMessageCollect: choice.sessionMessageCollect,
          }, { record: { admitted: choice.startSettingsApplied }, readWorkStart: startsSessionInput,
            workStartDecisions: startsSessionInput ? await readWorkStart() : undefined });
        } catch (error) {
          if (!(error instanceof Error) || !('settingSource' in error) || !('errorCode' in error)
            || typeof error.errorCode !== 'string') throw error;
          const source = LeveledSettingDecisionSourceV1Schema.parse(error.settingSource);
          return unavailable(leaf.id, { code: 'target_unavailable', reason: 'selection_unavailable',
            settingSource: source, ...('settingId' in error && typeof error.settingId === 'string' ? { settingId: error.settingId } : {}),
            errorCode: error.errorCode });
        }
        const birth = hasBirthSettings ? projectWorkflowBirthSettings(leaf.id, scope, settings, target.kind === 'session', choice.startSettingsApplied) : undefined;
        if (birth && !birth.ok) return birth;
        const usageId = USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID;
        const usage = settings.startSettingsApplied?.[usageId];
        const startSettingsApplied = birth?.selection.startSettingsApplied ?? choice.startSettingsApplied
          ?? (usage ? { [usageId]: usage } : {});
        const { workStartPreferencesV1 } = settings;
        return { ok: true as const, selection: { ...choice, ...birth?.selection, startSettingsApplied,
          ...(workStartPreferencesV1 ? { workStartPreferencesV1 } : {}),
        } };
      };
      const agentOverride = replay?.agentOverride?.sourceKey === sourceKey && replay.agentOverride.blockId === leaf.id
        ? replay.agentOverride : undefined;
      let resolved: ReturnType<typeof resolveWorkflowStepSelectionV1>;
      let boundEngines: WorkflowMaterializedLeafV1['engineBindings'];
      let boundSessions: WorkflowMaterializedLeafV1['sessionBindings'];
      let boundParticipants: WorkflowMaterializedLeafV1['participantBindings'];
      let continuingEngineChoices: Set<number> | undefined;
      try {
        const participantBinding = leaf.execution?.participant ?? definition.defaults.participant ?? frozen?.participantBindings?.reference;
        const roleSelection = !participantBinding && leaf.kind === 'step' && (!frozen || agentOverride)
          ? await readRoleSelection() : input.roleSelection;
        const conversation = leaf.execution?.conversation ?? definition.defaults.conversation;
        const engine = readWorkflowEngineChoiceV1(definition.defaults, leaf.execution);
        const producer = conversation?.kind === 'from_step'
          ? materializedLeafByKey.get(`${sourceKey}\u0000${conversation.producer.blockId}`)
          : undefined;
        const ownBinding = engine && 'kind' in engine ? engine : undefined;
        const binding = participantBinding ? undefined : ownBinding ?? producer?.engineBindings?.reference;
        const previousLoopId = conversation?.kind === 'from_step' && conversation.producer.scope.kind === 'previous_iteration'
          ? conversation.producer.scope.loopBlockId : undefined;
        const frameInputs = sourceInputs.get(sourceKey) ?? [];
        if (participantBinding && purpose === 'run') {
          const participantTarget = leaf.execution?.executionTarget?.kind === 'detached_run'
            ? { kind: 'detached_run' as const } : { kind: 'session' as const };
          const detachedParticipant = participantTarget.kind === 'detached_run';
          // A chosen participant owns its existing Session setup or complete fresh launch;
          // ambient Workflow defaults are fallback choices, not launch overrides.
          if (leaf.kind !== 'step'
            || frozen && (!frozen.participantBindings
              || !sameStrictJsonValue(frozen.participantBindings.reference, participantBinding))
            || !frozen && (leaf.execution?.permissionMode !== undefined && leaf.execution.permissionMode !== 'read-only'
              || Object.keys(leaf.execution ?? {}).some(key => key !== 'participant' && key !== 'permissionMode' && key !== 'approvalProfileId'
              && key !== 'workspace'
              && key !== 'settings'
              && key !== 'executionTarget'))) return invalidInput(leaf.id);
          boundParticipants = { reference: participantBinding, selections: [] };
          const reviewSession = leaf.input?.some(binding =>
            binding.kind === 'literal' && ReviewSessionInputV1Schema.safeParse(binding.value).success);
          for (const inputs of frameInputs) {
            const items = participantBinding.kind === 'item'
              ? participantBinding.roster !== undefined
                ? Array.isArray(inputs[participantBinding.roster])
                  ? (inputs[participantBinding.roster] as JsonValue[]).map((value, index, roster) => ({ value, index, position: index + 1, count: roster.length }))
                  : null
                : actionItemContexts(authored, leaf.id, { inputs, origin: input.context.origin }) : [undefined];
            if (items === null || participantBinding.kind === 'item' && items.some(item => item === undefined)) return invalidInput(leaf.id);
            for (const item of items) {
              const raw = participantBinding.kind === 'item' ? item!.value : inputs[participantBinding.name];
              if (raw === undefined && participantBinding.kind === 'input'
                && authored.inputs.some(field => field.name === participantBinding.name && !field.required)) continue;
              const selectedValue = raw === undefined ? undefined : readWorkflowValuePathV1(raw, participantBinding.path ?? []);
              const value = normalizeAuthoredExecutableParticipantSelectionV1(selectedValue);
              if (!value) return invalidInput(leaf.id);
              const accepted = frozen?.participantBindings?.selections.find(choice => sameStrictJsonValue(choice.value, value));
              if (frozen && !accepted) return invalidInput(leaf.id);
              if (boundParticipants.selections.some(choice => sameStrictJsonValue(choice.value, value))) continue;
              if (value.kind === 'session') {
                // Existing Sessions retain their authenticated cwd; fresh models
                // can instead be placed in the step's explicitly chosen workspace.
                if (!workflowStepAcceptsExistingSessionV1(leaf.execution)) return invalidInput(leaf.id);
                const target = await resolveSessionTarget?.(value.session);
                if (!target || !sameStrictJsonValue(target.address, value.session) || !target.machineId.trim()) return invalidInput(leaf.id);
                if (accepted && (accepted.participant.kind !== 'session' || accepted.participant.machineId !== target.machineId)) return invalidInput(leaf.id);
                if (input.effects.admitSessionAuthority && !await input.effects.admitSessionAuthority(target)) {
                  return { ok: false, error: { code: 'subtree_denied', blockId: leaf.id } };
                }
                if (!input.effects.admitSessionAuthority && !mayAdmitSessionWithoutDedicatedAuthority(input)) {
                  return { ok: false, error: { code: 'target_unavailable', reason: 'run_admission_unavailable', blockId: leaf.id } };
                }
                boundParticipants.selections.push({ value, participant: { kind: 'session', session: target.address, machineId: target.machineId },
                  selection: { conversation: { kind: 'existing_session', sessionId: target.address.sessionId, machineId: target.machineId } },
                  executionTarget: { kind: 'session' } });
              } else {
                // A saved choice without a folder of its own works in the step's workspace.
                const placement = value.kind !== 'agent' ? value.launch : value.placement.directory.kind === 'path' ? value.placement
                  : { ...value.placement, directory: { kind: 'path' as const, path: input.context.workspaceTarget.project.directory } };
                if ((detachedParticipant && placement.executionTarget.machineId !== input.context.machineId) || placement.directory.kind !== 'path'
                  || value.kind === 'model' && value.launch.checkoutCreationDraft != null) return unavailable(leaf.id);
                const chosenLaunch = value.kind === 'model' ? structuredClone(value.launch) : undefined;
                const authoredModel = chosenLaunch ? readAuthoredSessionModelSelection(chosenLaunch) : undefined;
                let role = accepted?.role;
                let admittedPresetSecretBindingsV1 = accepted?.admittedPresetSecretBindingsV1;
                let initialTriggers = accepted?.initialTriggers;
                let profileRevision = accepted?.selection.profileRevision;
                if (accepted && chosenLaunch?.roleId && role?.roleId !== chosenLaunch.roleId) return invalidInput(leaf.id);
                if (!accepted && chosenLaunch?.roleId) {
                  const roleResult = resolveRoleSelectionV1({ ...await readRoleSelection(chosenLaunch.roleId), workflowRoles: definition.roles,
                    runOverrides: overrides.data, roleId: chosenLaunch.roleId,
                    defaultEngine: { agentTargetKey: buildBackendTargetKeyV2(chosenLaunch.agentTarget),
                      ...roleEngineModelFieldsV1(authoredModel?.ref) } });
                  if (!roleResult.ok) return { ok: false, error: { ...roleResult.refusal, blockId: leaf.id } };
                  role = roleResult.selection;
                  const authoredEffort = chosenLaunch.configuration?.options[PROVIDER_REASONING_EFFORT_OPTION_ID]?.value;
                  if (role.engine?.agentTargetKey !== buildBackendTargetKeyV2(chosenLaunch.agentTarget)
                    || authoredModel && role.engine.modelId !== authoredModel.ref.modelId
                    || chosenLaunch.configuration?.model.value && role.engine.modelId !== chosenLaunch.configuration.model.value
                    || authoredEffort && role.engine.effort !== authoredEffort) return unavailable(leaf.id);
                }
                let projected: unknown;
                if (accepted) {
                  if (accepted.participant.kind !== 'model') return invalidInput(leaf.id);
                  // A replay selects the host-opened effective launch, never a changed Profile catalog.
                  projected = accepted.participant.launch;
                } else if (value.kind === 'agent') {
                  const { choice } = value;
                  const profileId = choice.kind === 'preset' ? choice.presetId : undefined;
                  if (choice.kind === 'role') {
                    const roleResult = resolveRoleSelectionV1({ ...await readRoleSelection(choice.roleId), workflowRoles: definition.roles,
                      runOverrides: overrides.data, roleId: choice.roleId });
                    if (!roleResult.ok) return { ok: false, error: { ...roleResult.refusal, blockId: leaf.id } };
                    role = roleResult.selection;
                  }
                  const admitted = await resolveProfileSelection(profileId, {
                    ...(reviewSession || detachedParticipant ? { permissionMode: 'read-only' as const } : {}),
                  }, participantTarget, leaf.id, definition.roles, role, {
                    completeParticipant: true, suppressInheritedAutomations: reviewSession || detachedParticipant,
                    presetEngineFallback: value.presetEngineFallback,
                  });
                  if (!admitted.ok) return admitted;
                  role = admitted.role;
                  profileRevision = admitted.selection.profileRevision;
                  initialTriggers = admitted.initialTriggers;
                  admittedPresetSecretBindingsV1 = admitted.admittedPresetSecretBindingsV1;
                  const { agentTarget, modelSelection, teamCredentialBindings, connectedServices, approvalProfileId, permissionMode,
                    transcriptStorage, capabilitySelection, initialToolCalls, codingPromptBehaviorOverrides } = admitted.selection;
                  const effective = { ...placement, agentTarget, teamCredentialBindings, connectedServices, approvalProfileId,
                    permissionMode, transcriptStorage, capabilitySelection, initialToolCalls, codingPromptBehaviorOverrides,
                    configuration: admitted.configuration,
                    ...(modelSelection ? { modelSelection } : {}),
                    ...(profileId ? { profileId } : {}), ...(role ? { roleId: role.roleId } : {}) };
                  const effort = readProviderReasoningEffortSelection(admitted.selection.sessionConfigOptionOverrides?.overrides);
                  projected = effort && agentTarget ? projectAgentStartSelectionV1(effective, {
                    engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget), ...roleEngineModelFieldsV1(modelSelection?.ref), effort },
                  }, 'spawn_new', { machineId: placement.executionTarget.machineId, directory: placement.directory.path }, modelSelection)
                    : effective;
                } else if (chosenLaunch) {
                  projected = role ? projectAgentStartSelectionV1(chosenLaunch, { engine: role.engine! }, 'spawn_new',
                    { machineId: input.context.machineId, directory: input.context.workspaceTarget.project.directory },
                    authoredModel ?? undefined) : chosenLaunch;
                  const roleLaunch = SessionSpawnNewSelectionV2Schema.safeParse(projected);
                  if (!roleLaunch.success) return invalidInput(leaf.id);
                  const current = roleLaunch.data;
                  if (current.profileId) {
                    const portable = await resolveProfileSelection(current.profileId, { agentTarget: current.agentTarget,
                      modelSelection: current.modelSelection, teamCredentialBindings: current.teamCredentialBindings,
                      connectedServices: current.connectedServices, approvalProfileId: current.approvalProfileId,
                      permissionMode: parseAgentPermissionIntentV1Alias(current.permissionMode ?? current.configuration?.permissionIntent.value ?? '') ?? undefined,
                      transcriptStorage: current.transcriptStorage, capabilitySelection: current.capabilitySelection },
                    participantTarget, leaf.id, definition.roles, role, { completeParticipant: true,
                      suppressInheritedAutomations: detachedParticipant, secretReferenceOverlay: current.secretReferenceOverlay });
                    if (!portable.ok) return portable;
                    role = portable.role;
                    admittedPresetSecretBindingsV1 = portable.admittedPresetSecretBindingsV1;
                    initialTriggers = portable.initialTriggers;
                    const effective = portable.selection;
                    profileRevision = effective.profileRevision;
                    // A launch that brings no configuration of its own takes the Preset's, before what its Role adds.
                    const setUp = chosenLaunch.configuration ? undefined : portable.configuration;
                    const workspaceWrites = resolveWorkspaceWritesV1(current.configuration?.workspaceWrites, portable.configuration?.workspaceWrites);
                    projected = { ...current,
                      ...(setUp ? { configuration: { ...current.configuration, ...setUp,
                        options: { ...current.configuration?.options, ...setUp.options } } }
                        : current.configuration && workspaceWrites !== undefined
                          ? { configuration: { ...current.configuration, workspaceWrites } } : {}),
                      permissionMode: effective.permissionMode ?? 'default',
                      ...(effective.approvalProfileId !== undefined ? { approvalProfileId: effective.approvalProfileId } : {}),
                      ...(effective.connectedServices != null ? { connectedServices: effective.connectedServices } : {}),
                      ...(effective.teamCredentialBindings ? { teamCredentialBindings: effective.teamCredentialBindings } : {}),
                      ...(effective.initialToolCalls !== undefined ? { initialToolCalls: effective.initialToolCalls } : {}),
                      ...(effective.codingPromptBehaviorOverrides !== undefined
                        ? { codingPromptBehaviorOverrides: effective.codingPromptBehaviorOverrides } : {}),
                      ...(role ? { roleId: role.roleId } : {}),
                      ...(current.modelSelection === undefined && !current.configuration?.model.value && effective.modelSelection
                        ? { modelSelection: effective.modelSelection } : {}),
                      ...(current.transcriptStorage === undefined && effective.transcriptStorage
                        ? { transcriptStorage: effective.transcriptStorage } : {}),
                      ...(effective.capabilitySelection != null ? { capabilitySelection: effective.capabilitySelection } : {}) };
                  } else {
                    if (role) {
                      const admitted = await admitLaunchSelection(undefined, participantTarget, leaf.id, definition.roles, role, { admitRoleStart: true });
                      if (!admitted.ok) return admitted;
                    }
                    initialTriggers = mergeSessionStartAutomationsV1(undefined, undefined, role?.automations);
                  }
                }
                // A plaintext Account stores the snapshot as it is, so an unset choice leaves no undefined member.
                const effectiveLaunch = SessionSpawnNewSelectionV2Schema.safeParse(projectNativeJsonValueForTransport(projected));
                if (!effectiveLaunch.success) return invalidInput(leaf.id);
                const participant = { kind: 'model' as const, launch: effectiveLaunch.data };
                if (accepted && !sameStrictJsonValue(accepted.participant, participant)) return invalidInput(leaf.id);
                if (reviewSession) {
                  // The Review contract sets a workspace ceiling on a fresh Session. Its permission
                  // intent and any existing Session reviewer's runtime policy remain independent.
                  const configuration = participant.launch.configuration;
                  participant.launch = { ...participant.launch, configuration: {
                    mode: { value: null, updatedAtMs: 0 },
                    model: { value: null, updatedAtMs: 0 },
                    permissionIntent: { value: 'read-only', updatedAtMs: 0 },
                    options: {},
                    ...configuration,
                    ...(value.kind === 'agent' ? { permissionIntent: { value: 'read-only', updatedAtMs: 0 } } : {}),
                    workspaceWrites: 'deny',
                  } };
                }
                const launch = effectiveLaunch.data;
                const detachedModel = detachedParticipant ? readAuthoredSessionModelSelection(launch) : undefined;
                const modelSelection = detachedModel ?? launch.modelSelection;
                const detachedConfig = detachedParticipant && launch.configuration
                  ? buildSessionConfigOptionOverridesFromServerStart(launch.configuration) : null;
                if (detachedParticipant && launch.initialToolCalls?.length) return unavailable(leaf.id);
                const launchSelection: WorkflowResolvedStepSelectionV1 = { agentTarget: effectiveLaunch.data.agentTarget,
                    ...(effectiveLaunch.data.approvalProfileId === undefined ? {} : { approvalProfileId: effectiveLaunch.data.approvalProfileId }),
                    ...(modelSelection ? { modelSelection } : {}),
                    ...(detachedParticipant ? { workspaceWrites: 'deny' as const } : {}),
                    ...(profileRevision && launch.profileId ? { profileId: launch.profileId, profileRevision } : {}),
                    ...(detachedConfig ? { sessionConfigOptionOverrides: detachedConfig } : {}),
                    ...(effectiveLaunch.data.teamCredentialBindings ? { teamCredentialBindings: effectiveLaunch.data.teamCredentialBindings } : {}),
                    ...(effectiveLaunch.data.permissionMode ? { permissionMode: effectiveLaunch.data.permissionMode } : {}),
                    ...(effectiveLaunch.data.connectedServices ? { connectedServices: effectiveLaunch.data.connectedServices } : {}),
                    ...(effectiveLaunch.data.capabilitySelection ? { capabilitySelection: effectiveLaunch.data.capabilitySelection } : {}),
                    ...(!detachedParticipant && launch.initialToolCalls !== undefined ? { initialToolCalls: launch.initialToolCalls } : {}),
                    ...(effectiveLaunch.data.codingPromptBehaviorOverrides !== undefined
                      ? { codingPromptBehaviorOverrides: effectiveLaunch.data.codingPromptBehaviorOverrides } : {}),
                    conversation: { kind: 'fresh' },
                    ...(accepted?.selection.helperQuietReport ? { helperQuietReport: accepted.selection.helperQuietReport } : {}),
                    ...(accepted?.selection.sessionMessageCollect ? { sessionMessageCollect: accepted.selection.sessionMessageCollect } : {}),
                    ...(accepted?.selection.workCapacityHold ? { workCapacityHold: accepted.selection.workCapacityHold } : {}),
                    ...(accepted?.selection.startSettingsApplied ? { startSettingsApplied: accepted.selection.startSettingsApplied } : {}),
                    ...(accepted?.selection.workStartPreferencesV1 ? { workStartPreferencesV1: accepted.selection.workStartPreferencesV1 } : {}) };
                const admittedBirth = await chooseBirthSettingsForLaunch(launchSelection, participantTarget,
                  value.kind === 'agent' && value.choice.kind === 'preset' ? value.choice.presetId : launch.profileId);
                if (!admittedBirth.ok) return admittedBirth;
                boundParticipants.selections.push({ value, participant, selection: admittedBirth.selection, executionTarget: participantTarget,
                  ...(role ? { role } : {}),
                  ...(!detachedParticipant && initialTriggers?.length && !input.context.origin?.discussion ? { initialTriggers } : {}),
                  ...(admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1 } : {}) });
              }
            }
          }
          if (leaf.execution?.permissionMode === 'read-only') {
            boundParticipants.selections = boundParticipants.selections.map(choice => ({ ...choice,
              selection: { ...choice.selection, permissionMode: 'read-only' } }));
          }
        }
        const sessionInputName = frozen?.sessionBindings?.inputName
          ?? (!participantBinding && conversation?.kind === 'input' ? conversation.name : undefined);
        if (purpose === 'run' && sessionInputName !== undefined) {
          const declaration = authored.inputs.find(field => field.name === sessionInputName);
          if (!declaration?.inputType || !('hostType' in declaration.inputType) || declaration.inputType.hostType !== 'session') {
            throw workflowInputErrorV1(sessionInputName, 'invalid_input');
          }
          const targets = authorityBindings.find(binding => binding.inputName === sessionInputName)?.targets ?? [];
          if (frameInputs.some(inputs => !targets.some(target => sameStrictJsonValue(target.address, inputs[sessionInputName])))) {
            throw workflowInputErrorV1(sessionInputName, 'invalid_input');
          }
          boundSessions = { inputName: sessionInputName, targets,
            ...(declaration.defaultFrom === 'origin_session' ? { defaultFrom: declaration.defaultFrom } : {}) };
        }
        const sessionTargets = boundSessions;
        const readProducerItem = (item: WorkflowBoundItem | undefined) => {
          const loopItem = previousLoopId === undefined ? undefined : readWorkflowBoundLoopItem(item, previousLoopId);
          return loopItem?.previousItem ?? loopItem ?? item;
        };
        const readProducerTarget = (producer: WorkflowMaterializedLeafV1, item: WorkflowBoundItem | undefined,
          inputs: WorkflowResolvedInputsV1) => {
          // A producer may itself continue an earlier round. Follow only the frozen
          // earlier items until the target is selected by that occurrence.
          let selected = producer;
          let selectedItem = item;
          while (true) {
            const inherited = selected.selection.conversation;
            if (inherited?.kind !== 'from_step' || inherited.producer.scope.kind !== 'previous_iteration') break;
            const earlierItem = readWorkflowBoundLoopItem(selectedItem, inherited.producer.scope.loopBlockId)?.previousItem;
            if (!earlierItem) break;
            const earlierProducer = materializedLeafByKey.get(`${sourceKey}\u0000${inherited.producer.blockId}`);
            if (!earlierProducer) break;
            selected = earlierProducer;
            selectedItem = earlierItem;
          }
          return resolveWorkflowAcceptedStepSelectionV1(selected, selectedItem?.value, inputs).executionTarget;
        };
        const resolveSelection = async (item?: WorkflowBoundItem, inputs = frameInputs[0] ?? {}) => {
          const itemValue = item?.value;
          const selectionInput: ResolveWorkflowStepSelectionV1Input = {
            defaults: definition.defaults, step: sessionTargets ? { ...leaf.execution, conversation: (() => {
              const target = sessionTargets.targets.find(target => sameStrictJsonValue(target.address, inputs[sessionTargets.inputName]));
              if (!target) throw workflowInputErrorV1(sessionTargets.inputName, 'invalid_input');
              return { kind: 'existing_session' as const, sessionId: target.address.sessionId, machineId: target.machineId };
            })() } : leaf.execution,
            inputs,
            ...(itemValue === undefined ? {} : { itemValue }),
            runExecutionTarget: input.context.executionTarget,
            ...(conversation?.kind === 'from_step' ? { producerExecutionTarget: producer
              ? readProducerTarget(producer, readProducerItem(item), inputs)
              : targetById.get(conversation.producer.blockId)
                // Two steps that continue each other across rounds share the kind the first one starts with.
                ?? (conversation.producer.scope.kind === 'previous_iteration'
                  ? leaf.execution?.executionTarget ?? definition.defaults.executionTarget ?? input.context.executionTarget
                  : undefined) } : {}),
            roleSelection: { ...roleSelection, workflowRoles: definition.roles, runOverrides: overrides.data },
          };
          const engine = resolveWorkflowEngineSelectionV1(selectionInput);
          if (!engine || !('role' in engine)) return resolveWorkflowStepSelectionV1(selectionInput);
          const startsAgent = leaf.kind === 'step'
            && !writesIntoExistingSession({ conversation: selectionInput.step?.conversation ?? definition.defaults.conversation });
          const profileId = startsAgent
            ? resolveWorkflowStepSelectionV1({ ...selectionInput, purpose: 'authoring' }).selection.profileId : undefined;
          const reviewers = leaf.kind === 'action' && leaf.actionId === REVIEW_START_ACTION_ID_V1
            && leaf.input.reviewers?.kind === 'literal' ? leaf.input.reviewers.value : undefined;
          const reviewer = Array.isArray(reviewers) && reviewers.length === 1
            ? ReviewEngineReviewerSelectionV1Schema.safeParse(reviewers[0]).data : undefined;
          const reviewerTargetKey = reviewer && reviewer.roleId === engine.role
            ? tryNormalizeExecutionBackendOptionValue(reviewer.engineId) : undefined;
          return resolveWorkflowStepSelectionV1({ ...selectionInput, roleSelection: await readRoleStepSelection(engine.role,
            { workflowRoles: definition.roles, runOverrides: overrides.data }, useScheduledRoleAgentDefaults && startsAgent, profileId,
            reviewerTargetKey ? { agentTargetKey: reviewerTargetKey } : undefined) });
        };
        if (frozen?.engineBindings && !agentOverride) boundEngines = structuredClone(frozen.engineBindings);
        else if (!frozen && binding && (binding.kind === 'item' || sourceKey !== '$root'
          || (previousLoopId !== undefined && producer?.engineBindings?.reference.kind === 'item'))) {
          boundEngines = { reference: binding, selections: [] };
          for (const inputs of frameInputs) {
            const bindItems = binding.kind === 'item' || (previousLoopId !== undefined && producer?.engineBindings?.reference.kind === 'item');
            const items = bindItems ? actionItemContexts(authored, leaf.id, { inputs, origin: input.context.origin }) : [undefined];
            if (items === null || binding.kind === 'item' && items.some(item => item === undefined)) return invalidInput(leaf.id);
            for (const item of items) {
              const bindingItem = ownBinding ? item : readProducerItem(item);
              const raw = binding.kind === 'item' ? bindingItem!.value : inputs[binding.name];
              const value = parseWorkflowLiteralEngineSelectionV1(raw === undefined ? undefined : readWorkflowValuePathV1(raw, binding.path ?? []));
              if (!value.success) return invalidInput(leaf.id);
              const selected = await resolveSelection(item, inputs);
              if (previousLoopId !== undefined && (readWorkflowBoundLoopItem(item, previousLoopId)?.index ?? 0) > 0) {
                (continuingEngineChoices ??= new Set()).add(boundEngines.selections.length);
              }
              boundEngines.selections.push({ value: value.data, selection: selected.selection,
                executionTarget: selected.executionTarget ?? input.context.executionTarget,
                ...(selected.role ? { role: selected.role } : {}) });
            }
          }
        }
        resolved = boundParticipants ? { selection: boundParticipants.selections[0]?.selection ?? {},
          executionTarget: boundParticipants.selections[0]?.executionTarget ?? { kind: 'session' }, role: boundParticipants.selections[0]?.role } : frozen ? { selection: agentOverride
          ? { ...resolveWorkflowStepSelectionV1({ defaults: frozen.selection, step: (({ sourceKey: _sourceKey, blockId: _blockId, ...choice }) => choice)(agentOverride),
            roleSelection: agentOverride.roleId !== undefined ? await readRoleStepSelection(agentOverride.roleId) : roleSelection,
            ...(frozen.selection.conversation?.kind === 'from_step'
              ? { producerExecutionTarget: frozen.executionTarget } : {}) }).selection,
            ...(frozen.selection.helperQuietReport ? { helperQuietReport: frozen.selection.helperQuietReport } : {}),
            ...(frozen.selection.profileRevision ? { profileRevision: frozen.selection.profileRevision } : {}),
            ...(frozen.selection.sessionMessageCollect ? { sessionMessageCollect: frozen.selection.sessionMessageCollect } : {}),
            ...(frozen.selection.workCapacityHold ? { workCapacityHold: frozen.selection.workCapacityHold } : {}),
            ...(frozen.selection.startSettingsApplied ? { startSettingsApplied: frozen.selection.startSettingsApplied } : {}),
            ...(frozen.selection.workStartPreferencesV1 ? { workStartPreferencesV1: frozen.selection.workStartPreferencesV1 } : {}) }
          : structuredClone(frozen.selection), executionTarget: frozen.executionTarget, role: frozen.role }
          : boundEngines ? boundEngines.selections[0] ?? resolveWorkflowStepSelectionV1({ defaults: definition.defaults,
            step: leaf.execution, purpose: 'authoring' }) : await resolveSelection();
        const firstSession = boundSessions?.targets[0];
        if (frozen && firstSession) {
          resolved = { ...resolved, selection: { ...resolved.selection, conversation: {
            kind: 'existing_session', sessionId: firstSession.address.sessionId, machineId: firstSession.machineId,
          } } };
        }
      } catch (error) {
        if (error instanceof WorkflowInputErrorV1) return invalidInput(leaf.id, error.issues);
        if (error instanceof WorkflowStepSelectionErrorV1) {
          const engine = readWorkflowEngineChoiceV1(definition.defaults, leaf.execution);
          const refusal = error.refusal;
          if ((purpose === 'run' || useScheduledRoleAgentDefaults) && !frozen && leaf.kind === 'step' && engine && 'roleId' in engine
            && refusal.code === 'target_unavailable' && 'reason' in refusal && refusal.reason === 'engine_unavailable'
            && (conditionalStepIds ??= collectConditionalStepIds(definition)).has(leaf.id)) {
            retainLeaf({ sourceKey, blockId: leaf.id, kind: 'step', selection: {},
              executionTarget: input.context.executionTarget,
              authoredWorkspace: leaf.execution?.workspace ?? { kind: 'inherit' },
              unavailableEngine: { ...refusal, code: refusal.code, reason: refusal.reason },
            });
            leaf.execution = {};
            continue;
          }
          return error.code === 'invalid_input' && engine && 'kind' in engine
            ? invalidInput(leaf.id, [{ code: 'invalid_input', blockId: leaf.id, path: `/blocks/${leaf.id}/execution/engine`,
              severity: 'error', message: 'The selection binding must resolve to a declared engine choice.' }])
            : { ok: false, error: { ...error.refusal, blockId: leaf.id } };
        }
        throw error;
      }
      const approvalPolicy = input.context.origin?.actionPolicy;
      const isNewSessionWork = (selection: WorkflowMaterializedLeafV1['selection'], target: WorkflowRunExecutionTargetV1) =>
        leaf.kind === 'step' && target.kind === 'session' && !writesIntoExistingSession(selection);
      const approvalFor = (selection: WorkflowMaterializedLeafV1['selection'], target: WorkflowRunExecutionTargetV1) => {
        if (frozen) return undefined;
        const existing = writesIntoExistingSession(selection);
        const chosen = resolveWorkflowApprovalProfileSelectionV1({
          step: leaf.execution?.approvalProfileId,
          workflow: definition.defaults.approvalProfileId,
          admitted: { profileId: approvalPolicy?.approvalProfileId, from: approvalPolicy?.approvalProfileSource ?? 'none' },
          writesIntoExistingSession: existing,
        });
        if (chosen.from === 'none' && isNewSessionWork(selection, target)) return undefined;
        return workflowApprovalProfileReachesStepV1(chosen.from, existing) ? chosen : undefined;
      };
      const boundChoices = [...boundEngines?.selections ?? [], ...boundParticipants?.selections ?? []];
      if ([resolved, ...boundChoices].some(choice => writesIntoExistingSession(choice.selection))) {
        existingSessionStepKeys.add(`${sourceKey}\u0000${leaf.id}`);
      }
      const executionTarget = resolved.executionTarget ?? input.context.executionTarget;
      const choices = [{ ...resolved, executionTarget }, ...boundChoices];
      const approvalSelection = choices.map(choice => approvalFor(choice.selection, choice.executionTarget))
        .find(chosen => chosen !== undefined);
      const withSessionChoices = (selection: WorkflowMaterializedLeafV1['selection'], target: WorkflowRunExecutionTargetV1) => {
        const approvalProfileId = approvalFor(selection, target)?.profileId;
        const memoryEnabled = !frozen && selection.memoryEnabled === undefined && isNewSessionWork(selection, target)
          ? input.roleSelection?.defaultMemoryEnabled : undefined;
        const conversation = selection.conversation;
        const selectedConversation = conversation?.kind === 'existing_session' && conversation.sessionId === selectedSessionId
          && conversation.machineId !== input.context.machineId ? { ...conversation, machineId: input.context.machineId } : undefined;
        if (approvalProfileId === undefined && memoryEnabled === undefined && selectedConversation === undefined) return selection;
        return { ...selection, ...(selectedConversation === undefined ? {} : { conversation: selectedConversation }),
          ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
          ...(memoryEnabled === undefined ? {} : { memoryEnabled }) };
      };
      resolved = { ...resolved, selection: withSessionChoices(resolved.selection, executionTarget) };
      for (const choice of boundChoices) choice.selection = withSessionChoices(choice.selection, choice.executionTarget);
      if (leaf.kind === 'step' && leaf.imageInputs?.length
        && (boundEngines?.selections ?? [{ executionTarget }]).some(
          (choice: Readonly<{ executionTarget: WorkflowRunExecutionTargetV1 }>) => choice.executionTarget.kind !== 'detached_run',
        )) {
        return invalidInput(leaf.id, [{ code: 'invalid_input', blockId: leaf.id,
          path: `/blocks/${leaf.id}/imageInputs`, message: 'Image inputs require a detached Run step', severity: 'error' }]);
      }
      let selection = resolved.selection;
      if (sourceKey === '$root' && leaf.id === locatorRepairStep?.id && !selection.agentTarget && !selection.profileId) {
        const { completed } = await resolveDefaultSessionStart();
        if (!completed.ok) return { ok: false, error: sessionStartRefusal(completed.refusal, leaf.id) };
        const { agentTarget, modelSelection } = completed.fields;
        selection = { ...selection, agentTarget, ...(modelSelection === undefined ? {} : { modelSelection }) };
      }
      let selectedRole = resolved.role;
      let admittedPresetSecretBindingsV1 = frozen?.admittedPresetSecretBindingsV1;
      let initialTriggers = frozen?.initialTriggers;
      const startsStandingSession = (selection: WorkflowResolvedStepSelectionV1, target: WorkflowRunExecutionTargetV1) =>
        leaf.kind === 'step' && target.kind === 'session' && !input.context.origin?.discussion
        && (!selection.conversation || selection.conversation.kind === 'fresh');
      if (leaf.kind !== 'step') {
        selection = { ...selection };
        for (const field of WORKFLOW_AGENT_STEP_ONLY_SELECTION_FIELD_IDS) delete selection[field];
        // The Preset an Action names in its own input replaces the Workflow's.
        const presetFields = leaf.kind !== 'action' ? [] : leaf.actionId === 'session.spawn_new' ? ['profileId']
          : isExecutionRunStartActionIdV1(leaf.actionId) ? ['launchProfileId', 'presetId'] : [];
        if (!boundEngines && leaf.kind === 'action' && presetFields.some(field => Object.hasOwn(leaf.input, field))) delete selection.profileId;
        if (leaf.kind === 'action' && isAgentStartActionV1(leaf.actionId)) {
          const model = readAuthoredSessionModelSelection(resolved.selection);
          if (model?.v === 2 && model.ref.source === 'team_resource' && resolved.selection.modelSelection?.v !== 2) {
            if (leaf.actionId === 'session.spawn_new') {
              const binding = findAssignedProviderModelCredentialBinding(resolved.selection.teamCredentialBindings);
              if (binding) selection.teamCredentialBindings = [binding];
            } else selection.modelSelection = model;
          }
        }
      }
      // Choosing a role's engine does not also choose that role's profile.
      if (frozen && agentOverride && frozen.selection.profileId === undefined) delete selection.profileId;
      if (purpose === 'run' && selection.conversation?.kind === 'origin_session' && !input.context.origin?.originSessionId) return invalidInput(leaf.id);
      const prepareChoice = async (choice: WorkflowResolvedStepSelectionV1, target: WorkflowRunExecutionTargetV1,
        role: ResolvedRoleV1 | undefined, firstIteration = true) => {
        const admitRoleStart = leaf.kind !== 'step' || purpose === 'run'
          && workflowConversationStartsAgent(choice.conversation, firstIteration);
        // An existing Session already applied its launch Profile at startup.
        const completesStart = !writesIntoExistingSession(choice) && (choice.profileId != null
          || (purpose === 'run' && readWorkspaceDefaults !== undefined && leaf.kind === 'step'
            && target.kind === 'session' && choice.agentTarget !== undefined));
        if (completesStart) {
          return resolveProfileSelection(choice.profileId ?? undefined, choice, target, leaf.id, definition.roles, role, {
            roleSuppliedEngine: role !== undefined, agentStep: leaf.kind === 'step', admitRoleStart,
            birthSettings: await readRoutedBirthSettings(choice, target),
          });
        }
        if (admitRoleStart && role) {
          const admitted = await admitLaunchSelection(undefined, target, leaf.id, definition.roles, role, { admitRoleStart });
          if (!admitted.ok) return admitted;
        }
        return { ok: true as const, selection: choice, role, admittedPresetSecretBindingsV1: undefined,
          initialTriggers: mergeSessionStartAutomationsV1(undefined, undefined, role?.automations) };
      };
      if (boundEngines) {
        for (const [index, bound] of boundEngines.selections.entries()) {
          if (!frozen) {
            // The first iteration starts its own conversation when there is no previous iteration.
            const portable = await prepareChoice(bound.selection, bound.executionTarget, bound.role, !continuingEngineChoices?.has(index));
            if (!portable.ok) return portable;
            bound.selection = portable.selection;
            if (portable.role) bound.role = portable.role;
            if (portable.admittedPresetSecretBindingsV1) bound.admittedPresetSecretBindingsV1 = portable.admittedPresetSecretBindingsV1;
            if (startsStandingSession(bound.selection, bound.executionTarget) && portable.initialTriggers?.length) {
              bound.initialTriggers = portable.initialTriggers;
            }
          }
          const admittedBirth = await chooseBirthSettingsForLaunch(bound.selection, bound.executionTarget);
          if (!admittedBirth.ok) return admittedBirth;
          const parsed = WorkflowAcceptedStepExecutionSelectionV1Schema.safeParse(projectDetachedWorkflowTeamModel(admittedBirth.selection, bound.executionTarget));
          if (!parsed.success) return invalidInput(leaf.id);
          bound.selection = parsed.data;
          if (findWorkflowUnsupportedSelectionFieldV1(bound.selection, bound.executionTarget) !== null) return unavailable(leaf.id);
        }
        selection = boundEngines.selections[0]?.selection ?? selection;
        selectedRole = boundEngines.selections[0]?.role ?? selectedRole;
        admittedPresetSecretBindingsV1 = boundEngines.selections[0]?.admittedPresetSecretBindingsV1;
        initialTriggers = boundEngines.selections[0]?.initialTriggers;
      } else if (!boundParticipants && !frozen) {
        const portable = await prepareChoice(selection, executionTarget, selectedRole);
        if (!portable.ok) return portable;
        selection = portable.selection;
        selectedRole = portable.role;
        admittedPresetSecretBindingsV1 = portable.admittedPresetSecretBindingsV1;
        if (startsStandingSession(selection, executionTarget)) initialTriggers = portable.initialTriggers;
      }
      if (boundParticipants) {
        admittedPresetSecretBindingsV1 = boundParticipants.selections[0]?.admittedPresetSecretBindingsV1;
        initialTriggers = boundParticipants.selections[0]?.initialTriggers;
      }
      const admittedBirth = boundEngines || boundParticipants ? { ok: true as const, selection } : await chooseBirthSettingsForLaunch(selection, executionTarget);
      if (!admittedBirth.ok) return admittedBirth;
      const parsedSelection = WorkflowAcceptedStepExecutionSelectionV1Schema.safeParse(leaf.kind === 'step'
        ? projectDetachedWorkflowTeamModel(admittedBirth.selection, executionTarget) : admittedBirth.selection);
      if (!parsedSelection.success) return invalidInput(leaf.id);
      selection = parsedSelection.data;
      if (leaf.kind === 'step' && !boundEngines?.selections.length
        && findWorkflowUnsupportedSelectionFieldV1(selection, executionTarget) !== null) return unavailable(leaf.id);
      const approvalProfileSource = frozen?.approvalProfileSource
        ?? (approvalSelection?.from === 'none' ? undefined : approvalSelection?.from);
      const authoredLocatorLeafFingerprint = sourceKey !== '$root' && leaf.kind === 'action'
        ? replay ? frozen?.authoredLocatorLeafFingerprint : fingerprintWorkflowLocatorRepairLeafV1(leaf)
        : undefined;
      const sidecar: WorkflowMaterializedLeafV1 = { sourceKey, blockId: leaf.id, kind: leaf.kind, selection, executionTarget,
        ...(authoredLocatorLeafFingerprint === undefined ? {} : { authoredLocatorLeafFingerprint }),
        ...(approvalProfileSource === undefined ? {} : { approvalProfileSource }),
        ...(boundParticipants?.selections[0] ? { participant: boundParticipants.selections[0].participant } : frozen?.participant
          ? { participant: frozen.participant } : {}),
        authoredWorkspace: frozen?.authoredWorkspace ?? leaf.execution?.workspace ?? { kind: 'inherit' },
        ...(selectedRole === undefined ? {} : { role: structuredClone(selectedRole) }),
        ...(frozen?.inputRoles ? { inputRoles: structuredClone(frozen.inputRoles) } : {}),
        ...(admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1 } : {}),
        ...(initialTriggers?.length ? { initialTriggers } : {}),
        ...(leaf.kind === 'workflow' ? { childRef: frozen?.childRef ?? leaf.workflowRef } : {}),
      };
      if (authorityBindings.length > 0) {
        for (const binding of authorityBindings) {
          const previous = frozen?.sessionAuthorityBindings?.find(accepted => accepted.inputName === binding.inputName);
          if (replay && binding.targets.some(target => {
            const accepted = previous?.targets.find(candidate => sameStrictJsonValue(candidate.address, target.address));
            // A new input can carry today's admitted address. An unchanged address keeps its frozen Machine binding.
            return accepted ? !sameStrictJsonValue(accepted, target) : !previous || !editableReplaySessions.has(binding.inputName);
          })) {
            return invalidInput(leaf.id, workflowInputErrorV1(binding.inputName, 'invalid_input').issues);
          }
        }
        sidecar.sessionAuthorityBindings = structuredClone(authorityBindings);
      }
      if (boundSessions) sidecar.sessionBindings = boundSessions;
      if (boundParticipants) sidecar.participantBindings = boundParticipants;
      if (boundEngines) sidecar.engineBindings = boundEngines;
      const inputsByFrame = sourceInputs.get(sourceKey) ?? [];
      if (mayFixReviewFindings(authored, leaf, preparedFindings, inputsByFrame, input.context.origin, purpose)) {
        const choices = listWorkflowAcceptedLeafSelectionsV1(sidecar);
        const reAdmitFix = purpose === 'run' && (!replay || replay.anotherRound || agentOverride);
        const originSessionId = input.context.origin?.originSessionId;
        if (reAdmitFix) {
          for (const choice of choices) {
            const refused = readReviewFixWorkspaceWriteRefusalV1(resolveWorkspaceWritesV1(choice.selection.workspaceWrites, choice.role?.workspaceWrites))
              ?? (choice.participant?.kind === 'model'
                ? readReviewFixWorkspaceWriteRefusalV1(choice.participant.launch.configuration?.workspaceWrites) : null);
            if (refused) return { ok: false, error: { code: refused.code, blockId: leaf.id } };
          }
        }
        const readSessionWorkspaceWrites = input.effects.readSessionWorkspaceWrites;
        if (purpose === 'run' && readSessionWorkspaceWrites && (reAdmitFix || boundSessions)) {
          const fixingSessions = new Map<string, WorkflowResolvedSessionTargetV1 | undefined>();
          if (leaf.kind === 'step') {
            if (boundSessions) {
              for (const target of boundSessions.targets) {
                if (reAdmitFix || !frozen?.sessionBindings?.targets.some(previous => sameStrictJsonValue(previous.address, target.address))) {
                  fixingSessions.set(target.address.sessionId, undefined);
                }
              }
            } else {
              for (const choice of choices) {
                const conversation = choice.selection.conversation;
                if (conversation?.kind === 'existing_session') fixingSessions.set(conversation.sessionId, undefined);
                if (conversation?.kind === 'origin_session' && originSessionId) fixingSessions.set(originSessionId, undefined);
              }
            }
          } else if (leaf.kind === 'action' && leaf.actionId === REVIEW_APPLY_ACTION_ID_V1 && leaf.input.sessionId) {
            for (const inputs of inputsByFrame) {
              for (const bound of bindWorkflowLeafInputsV1(authored, { id: leaf.id, input: { sessionId: leaf.input.sessionId } },
                { inputs, origin: input.context.origin }, purpose)) {
                let target: ReturnType<typeof normalizeSessionTargetV1>;
                try { target = normalizeSessionTargetV1(bound.sessionId); } catch { continue; }
                if (typeof target === 'string') {
                  if (!fixingSessions.has(target)) fixingSessions.set(target, undefined);
                  continue;
                }
                if (target.selector !== 'sessions' || target.addresses.length !== 1) continue;
                const address = target.addresses[0]!;
                // Resolve the qualified address before reusing authority admitted for a Session id.
                const resolved = await resolveSessionTarget?.(address);
                if (!resolved || resolved.address.sessionId !== address.sessionId) {
                  return { ok: false, error: { code: 'subtree_denied', blockId: leaf.id } };
                }
                fixingSessions.set(address.sessionId, resolved);
              }
            }
          }
          for (const [sessionId, resolved] of fixingSessions) {
            const admitted = sessionId === originSessionId
              || authorityBindings.some(binding => binding.targets.some(target => target.address.sessionId === sessionId))
              || choices.some(choice => choice.participant?.kind === 'session' && choice.participant.session.sessionId === sessionId);
            if (!admitted) {
              if (input.effects.admitSessionAuthority) {
                const target = resolved ?? await resolveSessionTarget?.(sessionId);
                if (!target || target.address.sessionId !== sessionId || !await input.effects.admitSessionAuthority(target)) {
                  return { ok: false, error: { code: 'subtree_denied', blockId: leaf.id } };
                }
              } else if (!mayAdmitSessionWithoutDedicatedAuthority(input)) {
                return unavailable(leaf.id, { code: 'target_unavailable', reason: 'run_admission_unavailable' });
              }
            }
            const refused = readReviewFixWorkspaceWriteRefusalV1(await readSessionWorkspaceWrites(sessionId));
            if (refused) return { ok: false, error: { code: refused.code, blockId: leaf.id } };
          }
        }
        // The Session that fixes has to edit. The reviewers beside it can still run read-only.
        if (leaf.kind === 'action' && selection.permissionMode === undefined) fixPermissions.push('default');
      }
      if (leaf.kind === 'action') {
        if (purpose === 'run' && leaf.actionId === WORKSPACE_FILES_EXEC_ACTION_ID_V1) {
          return unavailable(leaf.id, { code: 'target_unavailable', reason: 'workspace_unavailable', errorCode: 'workspace_target_unavailable' });
        }
        // Today's code prepares another round, so it returns today's round, not what the first round's version returned.
        const preparesAnotherRound = replay?.anotherRound === true && leaf.actionId === REVIEW_PREPARE_ROUND_ACTION_ID_V1;
        const admissionContract: WorkflowActionAdmissionContractV1 | undefined | null = frozen && !preparesAnotherRound
          ? frozen.actionContract : await input.effects.readActionContract?.(leaf.actionId);
        if (!admissionContract) return unavailable(leaf.id);
        const { retrySafe, connectionInputPaths, ...contract } = admissionContract;
        if (input.originalProposalInputs) {
          const paths = frozen ? (await input.effects.readActionContract?.(leaf.actionId))?.connectionInputPaths : connectionInputPaths;
          proposalActionContracts.set(`${sourceKey}\u0000${leaf.id}`, { inputSchema: contract.inputSchema,
            secretInputPaths: contract.secretInputPaths, connectionInputPaths: paths });
        }
        if (!replay && workflowRetryNeedsConsentV1(leaf.retry, retrySafe === true)) {
          return invalidInput(leaf.id);
        }
        sidecar.actionId = leaf.actionId;
        const reuseFrozenStrictJson = <T>(value: T): T =>
          value !== null && typeof value === 'object' && isNormalizedStrictPluginJsonObject(value)
            ? value
            : structuredClone(value);
        sidecar.actionContract = {
          ...contract,
          inputSchema: reuseFrozenStrictJson(contract.inputSchema),
          ...(contract.outputSchema !== undefined ? { outputSchema: reuseFrozenStrictJson(contract.outputSchema) } : {}),
          ...(contract.completion !== undefined ? { completion: reuseFrozenStrictJson(contract.completion) } : {}),
          ...(contract.secretInputPaths !== undefined ? { secretInputPaths: [...contract.secretInputPaths] } : {}),
        };
        const bindingContext = sourceKey === '$root' ? input.context : { ...input.context, inputs: {} };
        const hasDeferredBinding = readWorkflowBrowserDefaultFieldsV1(leaf.actionId, leaf.input).length > 0
          || Object.values(leaf.input).some((binding) => binding.kind === 'text'
          || listWorkflowActionFieldReferencesV1(binding).some((reference) =>
            reference.kind === 'origin_session_id'
              ? purpose === 'definition' && !bindingContext.origin?.originSessionId
              : reference.kind !== 'literal'
                && (reference.kind !== 'input' || !Object.hasOwn(bindingContext.inputs, reference.name))));
        try {
          // Child frame inputs bind at invocation. Keep its already-projected
          // Action engine rather than rebuilding it from the concrete carrier.
          sidecar.actionInput = frozen && sourceKey !== '$root' ? structuredClone(frozen.actionInput)
            : projectWorkflowReadingReportInputV1(leaf, bindWorkflowActionInputV1(leaf.input, bindingContext, leaf.id, purpose));
          if (frozen?.actionInput && sourceKey === '$root' && leaf.actionId === 'session.spawn_new' && Object.hasOwn(leaf.input, 'profileId')) {
            // A replay keeps the input its Preset completed and only takes over what an edited Run input changed.
            const accepted = bindWorkflowActionInputV1(leaf.input, { ...bindingContext, inputs: replay!.snapshot.inputs }, leaf.id, purpose);
            const edited = Object.fromEntries(Object.entries(sidecar.actionInput ?? {}).filter(([field, value]) => !sameStrictJsonValue(accepted[field], value)));
            if (Object.hasOwn(edited, 'profileId')) return invalidInput(leaf.id);
            const { modelSelection, ...kept } = structuredClone(frozen.actionInput);
            // The accepted model came from the name the person now edited.
            sidecar.actionInput = { ...kept, ...(modelSelection === undefined || Object.hasOwn(edited, 'modelSelectionInput') ? {} : { modelSelection }), ...edited };
          }
          if (frozen?.actionInput && sidecar.actionInput && sourceKey === '$root') {
            const prior = frozen.actionInput;
            const current = sidecar.actionInput;
            const presetField = leaf.actionId === EXECUTION_RUN_START_ACTION_ID_V1 ? 'presetId'
              : leaf.actionId === SUBAGENTS_DELEGATE_START_ACTION_ID_V1 ? 'launchProfileId' : undefined;
            const samePreset = presetField
              ? typeof prior[presetField] === 'string' && prior[presetField] === current[presetField]
              : leaf.actionId === REVIEW_START_ACTION_ID_V1 && !requiresReviewWorkflowCompositionV1(prior)
                && prior.launchProfileId === current.launchProfileId && sameStrictJsonValue(prior.reviewers, current.reviewers);
            if (samePreset && prior.roleId !== undefined && current.roleId === undefined) current.roleId = prior.roleId;
          }
          const workflow = input.context.source.kind === 'automation'
            ? input.context.source.definitionId : input.context.triggerWorkflowRef;
          if (sidecar.actionInput !== undefined && workflow !== undefined && sourceKey === '$root'
            && leaf.actionId === WORKFLOW_TRIGGER_ADD_ACTION_ID
            && !Object.hasOwn(leaf.input, 'workflow') && !Object.hasOwn(leaf.input, 'target')) {
            sidecar.actionInput.workflow = workflow;
          }
        } catch (error) {
          if (error instanceof WorkflowMaterializationFailureV1) return { ok: false, error: error.error };
          throw error;
        }
        let pendingInput: WorkflowMaterializedLeafV1['actionInput'];
        let withoutDefault: WorkflowMaterializedLeafV1['selection'] | undefined;
        if (sidecar.actionInput && !selectedRole && !agentOverride && !workflowActionSelectionOverridesEngineV1({}, leaf.execution)
          && workflowActionAwaitsAgentV1(leaf.actionId, sidecar.actionInput, selection)) {
          withoutDefault = { ...selection };
          for (const field of ['agentTarget', 'modelSelection', 'teamCredentialBindings', 'acpSessionModeId', 'connectedServices', 'sessionConfigOptionOverrides'] as const) {
            if (leaf.execution?.[field] === undefined) delete withoutDefault[field];
          }
          pendingInput = WorkflowMaterializedLeafV1Schema.shape.actionInput.parse(
            projectActionWorkflowSelectionInputV1(leaf.actionId, sidecar.actionInput, withoutDefault));
        }
        try {
          // A Role, an engine binding or the step's own Agent replaces the Action's authored target;
          // a workflow default Agent only fills a target the Action leaves open.
          const overrideEngine = workflowActionSelectionOverridesEngineV1((sourceKey === '$root' ? root : authored).defaults,
            leaf.execution, frozen?.role !== undefined);
          if (!frozen && !boundEngines && leaf.actionId === 'session.spawn_new' && typeof sidecar.actionInput?.profileId === 'string'
            && !hasUnresolvedValue(sidecar.actionInput.roleId)
            && (!pendingInput || input.effects.readLaunchProfile !== undefined)) {
            // Without an Agent from the Action or the Workflow, the Preset or its Role names it.
            const chosen = sidecar.actionInput.agentTarget === undefined && !selection.agentTarget
              ? projectActionWorkflowSelectionInputV1(leaf.actionId, sidecar.actionInput, selection)
              : projectActionStart(input.context, sidecar, overrideEngine, true).effectiveInput ?? sidecar.actionInput;
            const fallback = pendingInput && { actionId: leaf.actionId, fields: Object.keys(chosen).filter(key => !Object.hasOwn(pendingInput!, key)) };
            const completed = await completeActionPreset(chosen, leaf.id, definition.roles, selectedRole, fallback);
            if (!completed.ok) return completed;
            const completedInput = WorkflowMaterializedLeafV1Schema.shape.actionInput.safeParse(projectNativeJsonValueForTransport(completed.input));
            if (!completedInput.success) return invalidInput(leaf.id);
            sidecar.actionInput = completedInput.data;
            if (withoutDefault) {
              sidecar.selection = selection = withoutDefault;
              pendingInput = undefined;
            }
            if (completed.profileRevision) {
              sidecar.selection = selection = { ...selection, profileRevision: completed.profileRevision };
            }
            // The approval profile chosen for this step comes before the Preset's.
            if (chosen.approvalProfileId === undefined && selection.approvalProfileId !== undefined) completedInput.data!.approvalProfileId = selection.approvalProfileId;
            sidecar.admittedPresetSecretBindingsV1 = completed.admittedPresetSecretBindingsV1;
            // The step's own Agent decides the start again at dispatch, so it carries the model its Preset gave it.
            if (overrideEngine && completed.modelSelection) {
              selection = { ...selection, modelSelection: completed.modelSelection };
              sidecar.selection = selection;
            }
          }
          const projected = projectActionStart(input.context, sidecar, overrideEngine, hasDeferredBinding,
            !replay && purpose === 'run' ? input.effects.sessionActionPermissionDefaults : undefined,
            workflowActionInheritsRunPermissionModeV1(leaf));
          if (projected.effectiveInput) sidecar.actionInput = projected.effectiveInput;
        } catch (error) {
          if (error instanceof WorkflowMaterializationFailureV1) return { ok: false, error: error.error };
          throw error;
        }
        if (!isJsonObject(contract.inputSchema)) return invalidInput(leaf.id);
        const validate = compileActionInputJsonSchema(contract.inputSchema);
        if (!hasDeferredBinding && !readEmptyOptionalWorkflowCommandInputV1(leaf, authored, bindingContext.inputs)) {
          if (sidecar.actionInput !== undefined) {
            sidecar.actionInput = completeActionSchemaConditionalInput(contract.inputSchema, sidecar.actionInput);
          }
          if (!validate(sidecar.actionInput)) return invalidInput(leaf.id,
            describePluginJsonSchemaValueIssues(validate, { focusInputSchema: contract.inputSchema }).map((issue) => ({
              code: issue.keyword === 'additionalProperties' ? 'unknown_field' : 'invalid_input', blockId: leaf.id,
              path: `/blocks/${leaf.id}/input${issue.pointer}`, message: issue.message, severity: 'error' })));
        }
        // The native schema checks the default too, but the start has not chosen it.
        if (pendingInput) sidecar.actionInput = pendingInput;
      }
      if (leaf.kind === 'action' && leaf.actionId === 'review.start' && (purpose === 'run' || input.effects.admitSessionAuthority)) {
        const targets: NonNullable<WorkflowMaterializedLeafV1['sessionAuthorityBindings']>[number]['targets'] = [];
        for (const inputs of sourceInputs.get(sourceKey) ?? []) {
          for (const bound of bindWorkflowLeafInputsV1(authored, leaf, { ...input.context, inputs }, purpose, sidecar.actionContract?.inputSchema)) {
            const fields = projectActionWorkflowSelectionInputV1(leaf.actionId, bound, undefined);
            // An unselected optional branch or deferred roster confers no authority.
            if (hasUnresolvedValue(fields.reviewers) || hasUnresolvedValue(fields.steps) || hasUnresolvedValue(fields.habitTryIt)
              || hasUnresolvedValue(fields.sourceSession)) continue;
            const addresses = readReviewSessionScopeAddressesV1(fields);
            if (!addresses) return invalidInput(leaf.id);
            for (const address of addresses) {
              const target = await resolveSessionTarget?.(address);
              if (!target || !sameStrictJsonValue(target.address, address) || !target.machineId.trim()) return invalidInput(leaf.id);
              const previous = frozen?.sessionAuthorityBindings?.find(binding => binding.inputName === undefined);
              const admittedInput = authorityBindings.some(binding => binding.targets.some(accepted => sameStrictJsonValue(accepted, target)));
              // A new embedded address on replay must come from an admitted named input.
              if (replay && !admittedInput && !previous?.targets.some(accepted => sameStrictJsonValue(accepted, target))) return invalidInput(leaf.id);
              if (!admittedInput && !targets.some(accepted => sameStrictJsonValue(accepted, target))) {
                if (input.effects.admitSessionAuthority) {
                  if (!await input.effects.admitSessionAuthority(target)) return { ok: false, error: { code: 'subtree_denied', blockId: leaf.id } };
                } else if (!mayAdmitSessionWithoutDedicatedAuthority(input)) {
                  return { ok: false, error: { code: 'target_unavailable', reason: 'run_admission_unavailable', blockId: leaf.id } };
                }
              }
              if (!targets.some(accepted => sameStrictJsonValue(accepted, target))) targets.push(structuredClone(target));
            }
          }
        }
        if (targets.length) sidecar.sessionAuthorityBindings = [...sidecar.sessionAuthorityBindings ?? [], { targets }];
      }
      // Every executable leaf carries concrete authoring fields. Mutable roles
      // and profile catalogs cannot influence dispatch or recovery after this pass.
      const { workspaceWrites: _workspaceWrites, helperQuietReport: _helperQuietReport,
        sessionMessageCollect: _sessionMessageCollect, profileRevision: _profileRevision, startSettingsApplied: _startSettingsApplied,
        workCapacityHold: _workCapacityHold, workStartPreferencesV1: _workStartPreferencesV1, ...execution } = selection;
      if (leaf.kind === 'action') {
        const { teamCredentialBindings: _bindings, ...actionSelection } = execution;
        if (sourceKey !== '$root' && (leaf.actionId === REVIEW_START_ACTION_ID_V1 || leaf.actionId === SUBAGENTS_DELEGATE_START_ACTION_ID_V1)
          && selectedRole?.runsAs.kind === 'session' && (frozen || !resolved.role || boundEngines)
          && leaf.execution?.profileId === undefined && actionSelection.profileId === definition.defaults.profileId) {
          // A called Workflow uses this definition as its authored leaf. The inherited Preset stays in the admitted selection.
          delete actionSelection.profileId;
        }
        leaf.execution = actionSelection;
      } else leaf.execution = execution;
      retainLeaf(sidecar);
    }
    if (ordered !== leaves) {
      materializedLeaves.splice(firstLeafIndex, leaves.length, ...leaves.map(leaf => materializedLeafByKey.get(`${sourceKey}\u0000${leaf.id}`)!));
    }
    const { engine: _engine, roleId: _roleId, participant: _participant, executionTarget: _target, settings: _settings,
      ...defaults } = definition.defaults;
    concrete.set(sourceKey, { ...definition, defaults });
  }
  let agentStartLeaves: MaterializedWorkflowLeafV1[];
  const frozenChildren = Object.fromEntries([...concrete].filter(([key]) => key !== '$root'));
  try { agentStartLeaves = [...await readWorkflowAcceptedAgentStartLeavesV1({
    machineId: input.context.machineId, workspaceTarget: input.context.workspaceTarget, materializedLeaves,
    authoredDefinition: root, frozenChildren, inputs: input.context.inputs, origin: input.context.origin,
  })]; }
  catch (error) { if (error instanceof WorkflowMaterializationFailureV1) return { ok: false, error: error.error }; throw error; }
  // No step can start an Agent with a key its computer has to ask the provider for: say so before a computer is made.
  // One that continues a Session keeps that Session's own model.
  if (!replay) for (const { sourceKey, blockId, facts: { modelSelection } } of agentStartLeaves) {
    const step = materializedLeafByKey.get(`${sourceKey}\u0000${blockId}`);
    if (step && workflowStepStartsAgentV1(step) && modelSelection && 'v' in modelSelection && modelSelection.v === 2
      && modelSelection.ref.source === 'team_resource' && needsOwnStartTeamKeyV1(modelSelection.ref)) {
      return unavailable(blockId, { code: 'target_unavailable', reason: 'team_key_own_start_only' });
    }
  }
  // Freeze the Role chosen by the Action input or its Run Preset for dispatch and approval replay.
  const freezeActionRole = async (owner: WorkflowMaterializedLeafV1, roleId: string,
    startKind: ResolvedRoleV1['runsAs']['kind'], engine?: RoleEngineV1): Promise<WorkflowMaterializationErrorV1 | undefined> => {
    // The step's own Role is the Workflow's default start, not one this Action named.
    if (owner.role?.roleId === roleId || owner.inputRoles?.[roleId]) return undefined;
    const requiredIntent = owner.actionId === REVIEW_START_ACTION_ID_V1 ? 'review' : undefined;
    // The Action can name its own Agent, so the Role's engine need not be available.
    const resolved = resolveRoleSelectionV1({ ...await readRoleSelection(roleId), roleId,
      workflowRoles: concrete.get(owner.sourceKey)?.roles, runOverrides: overrides.data,
      availableAgentTargetKeys: undefined, ...(engine ? { defaultEngine: engine } : {}) });
    if (!resolved.ok) return { ...resolved.refusal, blockId: owner.blockId };
    const refusal = readRoleStartKindRefusalV1(resolved.selection, startKind, requiredIntent);
    if (refusal) return { ...refusal, blockId: owner.blockId };
    owner.inputRoles = { ...owner.inputRoles, [roleId]: structuredClone(resolved.selection) };
  };
  if (!replay) for (const [index, start] of agentStartLeaves.entries()) {
    const owner = start.kind === 'action' ? materializedLeafByKey.get(`${start.sourceKey}\u0000${start.blockId}`) : undefined;
    if (!owner || start.sourceKey === undefined) continue;
    let roleId = start.roleId;
    if (roleId === undefined && start.runsAs.kind === 'background_run' && typeof start.facts.profileId === 'string') {
      const startsAs = (await readPreset(start.facts.profileId))?.startsAs;
      if (startsAs?.kind === 'role') roleId = startsAs.roleId;
    }
    if (roleId === undefined) continue;
    if (roleId !== start.roleId) {
      agentStartLeaves[index] = { ...start, roleId };
      const fields = owner.actionInput;
      if (fields && (owner.actionId === EXECUTION_RUN_START_ACTION_ID_V1 && fields.presetId === start.facts.profileId
        || owner.actionId === SUBAGENTS_DELEGATE_START_ACTION_ID_V1 && fields.launchProfileId === start.facts.profileId
        || owner.actionId === REVIEW_START_ACTION_ID_V1 && !hasUnresolvedValue(fields.reviewers))) fields.roleId = roleId;
    }
    const error = await freezeActionRole(owner, roleId, start.runsAs.kind, start.engine);
    if (error) return { ok: false, error };
  }
  if (!replay) for (const owner of materializedLeaves) {
    if (owner.actionId !== REVIEW_START_ACTION_ID_V1 || !owner.actionInput
      || !requiresReviewWorkflowCompositionV1(owner.actionInput)) continue;
    const review = ReviewStartInputSchema.safeParse(owner.actionInput).data;
    if (!review) continue;
    // Review preparation opens these Presets before their child Workflow is admitted.
    for (const reviewers of readReviewReviewerListsV1(review)) for (const reviewer of reviewers) {
      if (reviewer.kind !== 'engine') continue;
      const engine = reviewer.runnerAgentTarget ?? readBackendTargetKeyV2(reviewer.engineId);
      const agent = typeof engine === 'string' ? parseBackendTargetKeyV2(engine) : engine;
      const id = readReviewEnginePresetIdV1(review, reviewer);
      if (id === undefined || reviewer.launchProfileId === undefined && agent?.kind !== 'agent') continue;
      const startsAs = (await readPreset(id))?.startsAs;
      const roleId = reviewer.roleId ?? review.roleId ?? (startsAs?.kind === 'role' ? startsAs.roleId : undefined);
      if (roleId === undefined) continue;
      const error = await freezeActionRole(owner, roleId, 'background_run', agent?.kind === 'agent'
        ? { agentTargetKey: buildBackendTargetKeyV2(agent) } : undefined);
      if (error) return { ok: false, error };
    }
  }
  if (purpose === 'run' && input.context.workspaceTarget.sessionPlacement?.kind === 'in_place') {
    const detached = agentStartLeaves.find(leaf => leaf.runsAs.kind === 'background_run');
    if (detached) return unavailable(detached.blockId, {
      code: 'target_unavailable', reason: 'detached_execution_unavailable', errorCode: 'workflow_in_place_not_available',
    });
  }
  const permissionCeiling = deriveWorkflowAcceptedPermissionCeilingV1(concrete.get('$root')!,
    [...concrete].filter(([key]) => key !== '$root').map(([, definition]) => definition),
    [...agentStartLeaves.flatMap((leaf) => {
      const intent = typeof leaf.facts.permissionMode === 'string' ? parseAgentPermissionIntentV1Alias(leaf.facts.permissionMode) : null;
      return intent === null ? [] : [intent];
    }), ...fixPermissions]);
  if (insertion && resolvePermissionPrivilegeOrdinal(permissionCeiling)! > resolvePermissionPrivilegeOrdinal(insertion.permissionCeiling)!) {
    return { ok: false, error: { code: 'permission_exceeds_ceiling' } };
  }
  const frozenChildrenSavedBy = Object.fromEntries(forest.childSavedBy);
  let workDepth = input.admission.kind === 'trigger' ? input.admission.workDepth : 0;
  let workCapacityShareV1 = input.admission.kind === 'trigger' ? undefined : input.admission.admittedWorkCapacityShareV1;
  let machineDriveReach = input.context.authorization.machineDriveReach;
  let machineDriveReachCallerMachineId = input.context.authorization.machineDriveReachCallerMachineId;
  let callerLimits = input.context.authorization.callerLimits;
  if (input.admission.kind === 'agent' && (agentStartLeaves.length === 0 || input.admission.needsRunWorkCapacityAdmission)) {
    const admitted = await input.admission.admitRun?.({ permissionCeiling, frozenChildrenSavedBy });
    if (!admitted) return { ok: false, error: { code: 'target_unavailable', reason: 'run_admission_unavailable' } };
    if (!admitted.ok) return { ok: false, error: admitted.refusal };
    workDepth = admitted.stamped.workDepth;
    workCapacityShareV1 ??= admitted.stamped.workCapacityShareV1;
    callerLimits = admitted.stamped.callerLimits;
    if (admitted.stamped.machineDriveReach) {
      machineDriveReach = admitted.stamped.machineDriveReach;
      machineDriveReachCallerMachineId = admitted.stamped.machineDriveReachCallerMachineId;
    }
  }
  if (input.admission.kind !== 'user') {
    for (const leaf of agentStartLeaves) {
      const owner = materializedLeafByKey.get(`${leaf.sourceKey}\u0000${leaf.blockId}`);
      const role = (owner ? listWorkflowAcceptedLeafSelectionsV1(owner) : []).find(selected => selected.role?.roleId === leaf.roleId)?.role
        ?? (leaf.roleId === undefined ? undefined : owner?.inputRoles?.[leaf.roleId]);
      const admitted = await input.admission.admitLeaf(leaf, { permissionCeiling, frozenChildrenSavedBy, ...(role ? { role } : {}) });
      // Known forbidden selections reject the definition too, including when
      // another leaf defers its engine choice. Keep the policy's cause intact.
      if (!admitted.ok) return { ok: false, error: admitted.refusal.code !== 'target_unavailable'
        && (input.admission.kind === 'agent'
          && (admitted.refusal.code === 'policy_denied_field' || admitted.refusal.code === 'permission_exceeds_ceiling')
          || leaf.kind === 'action' && hasUnresolvedValue(leaf.facts))
        ? { code: 'definition_exceeds_authority', blockId: leaf.blockId, cause: admitted.refusal }
        : { ...admitted.refusal, blockId: admitted.refusal.blockId ?? leaf.blockId } };
      if (input.admission.kind === 'agent') {
        workDepth = admitted.stamped.workDepth;
        callerLimits = admitted.stamped.callerLimits;
        if (admitted.stamped.machineDriveReach) {
          machineDriveReach = admitted.stamped.machineDriveReach;
          machineDriveReachCallerMachineId = admitted.stamped.machineDriveReachCallerMachineId;
        }
      }
    }
  }
  const originSessionId = purpose === 'run' ? input.context.origin?.originSessionId : undefined;
  const caller = input.context.actionCaller;
  const cause = input.admission.kind === 'trigger' && caller?.kind === 'automationRun' ? caller.cause : undefined;
  // The held Run keeps the requesting Session as provenance. Only a leaf
  // that uses that Session requires its content placement on this Machine.
  // Trigger preparation likewise already authorized its lifecycle source.
  const implicitOriginSessionId = originIsReportAddress || input.holdsOnlyRunKey
    || (cause?.kind === 'trigger' && cause.triggerKind === 'sessionLifecycle'
      && cause.evidence.sourceSessionId === originSessionId) ? undefined : originSessionId;
  const selectedTest = input.testStepPath && resolveWorkflowExecutionSeedTargetV1(
    createWorkflowAuthoredOccurrenceLocatorV1(root, frozenChildren), input.testStepPath, 'test_step',
  );
  if (input.testStepPath && !selectedTest) return invalidInput();
  const leafAvailabilityChecks: Array<Readonly<{
    blockId: string;
    selected: WorkflowMaterializedLeafV1;
    sessionIds: readonly string[];
  }>> = [];
  for (const leaf of materializedLeaves) {
    for (const selected of listWorkflowAcceptedLeafSelectionsV1(leaf)) {
      const sessionIds = readWorkflowLeafTargetSessionIdsV1(selected.selection,
        selected.selection.conversation?.kind === 'origin_session' ? originSessionId : implicitOriginSessionId);
      if (leaf.kind === 'step' || leaf.kind === 'action' || sessionIds.length > 0) {
        leafAvailabilityChecks.push({ blockId: leaf.blockId, selected, sessionIds });
      }
    }
  }
  if (leafAvailabilityChecks.length > 0) {
    const leafAvailabilities = await Promise.all(leafAvailabilityChecks.map(async ({ selected, sessionIds }) => {
      const override = replay?.agentOverride;
      const selectionAlreadyAdmitted = replay && !(override?.sourceKey === selected.sourceKey && override.blockId === selected.blockId);
      const profileId = selected.kind === 'step' && sessionIds.length === 0
        ? readLaunchValuesPresetIdV1({ admittedPreset: selected.admittedPresetSecretBindingsV1, profileId: selected.participant?.kind === 'model'
          ? selected.participant.launch.profileId : selected.selection.profileId })
        : undefined;
      const launchProfile = profileId && !selectionAlreadyAdmitted ? await readPreset(profileId) : undefined;
      return input.effects.resolveTargetAvailability(selected, { sessionIds, launchProfile,
        ...(input.context.workspaceTarget.newSessionPlacement?.kind === 'pool' ? { freshSessionPool: true as const } : {}),
        ...(profileId && selectionAlreadyAdmitted ? { presetAlreadyAdmitted: true } : {}),
        ...(selectionAlreadyAdmitted ? { selectionAlreadyAdmitted: true } : {}) });
    }));
    for (let index = 0; index < leafAvailabilityChecks.length; index += 1) {
      const availability = leafAvailabilities[index]!;
      if (availability === true) continue;
      const { blockId, selected } = leafAvailabilityChecks[index]!;
      const selectedForTest = selectedTest?.block.id === blockId
        && selectedTest.definition === (selected.sourceKey === '$root' ? root : frozenChildren[selected.sourceKey]);
      if (availability !== false && availability.code === 'role_policy_unenforceable' && !selectedForTest
        && isStepSwitchedOffByInput(definitions.get(selected.sourceKey), blockId, sourceInputs.get(selected.sourceKey) ?? [])) continue;
      const binding = selected.participantBindings?.reference ?? selected.engineBindings?.reference;
      return unavailable(blockId, availability === false ? undefined : availability,
        selected.sourceKey === '$root' && binding?.kind === 'input' ? binding.name : undefined);
    }
  }
  const actionStartAvailabilityChecks: Array<Readonly<{
    blockId: string;
    selected: Parameters<WorkflowMaterializationEffectsV1['resolveTargetAvailability']>[0];
    profileId?: string;
  }>> = [];
  for (const leaf of agentStartLeaves) {
    if (leaf.kind !== 'action' || !leaf.facts.agentTarget || leaf.facts.agentTarget.kind === 'unresolved') continue;
    if (leaf.facts.agentTarget.kind !== 'agent') return unavailable(leaf.blockId);
    const selected = materializedLeafByKey.get(`${leaf.sourceKey}\u0000${leaf.blockId}`);
    if (!selected || selected.kind !== 'action') return unavailable(leaf.blockId);
    actionStartAvailabilityChecks.push({
      blockId: leaf.blockId,
      profileId: readLaunchValuesPresetIdV1({ admittedPreset: selected.admittedPresetSecretBindingsV1,
        profileId: typeof leaf.facts.profileId === 'string' ? leaf.facts.profileId : undefined }),
      selected: {
        blockId: leaf.blockId,
        selection: { ...selected.selection, agentTarget: leaf.facts.agentTarget },
        executionTarget: leaf.runsAs.kind === 'session' ? { kind: 'session' } : { kind: 'detached_run' },
      },
    });
  }
  if (actionStartAvailabilityChecks.length > 0) {
    const actionStartAvailabilities = await Promise.all(
      actionStartAvailabilityChecks.map(async check => input.effects.resolveTargetAvailability(check.selected, {
        sessionIds: [], launchProfile: check.profileId && !replay ? await readPreset(check.profileId) : undefined,
        ...(check.profileId && replay ? { presetAlreadyAdmitted: true } : {}),
      })),
    );
    for (let index = 0; index < actionStartAvailabilityChecks.length; index += 1) {
      const availability = actionStartAvailabilities[index]!;
      if (availability !== true) return unavailable(actionStartAvailabilityChecks[index]!.blockId, availability === false ? undefined : availability);
    }
  }
  if (purpose === 'definition') return { ok: true, agentStartLeaves, materializedLeaves, permissionCeiling };
  // A new Run accepts the program again; a prior parent's person approval is
  // not context metadata. Only freshly approved parent preparation can add it.
  const { origin, resultDelivery, actionCaller, approvedOperation: _priorApproval, ...sharedContext } = {
    ...input.context, approvedOperation: undefined,
  };
  const startSettingsApplied = replay ? replay.snapshot.startSettingsApplied : input.keptBirthSettingsDefaults && resolveSessionBirthSettingsV1({
    ...input.keptBirthSettingsDefaults,
    nearer: [
      { source: 'workflow', settings: root.defaults.settings },
      { source: 'automation', settings: input.automationSettings },
    ],
  }, {}, { record: {} }).startSettingsApplied;
  const snapshot = WorkflowAcceptedSnapshotV1Schema.safeParse({
    ...sharedContext, ...(startSettingsApplied ? { startSettingsApplied } : {}), ...(origin ? { origin } : input.context.source.kind === 'automation' ? {} : { origin: { kind: 'direct' } }),
    ...(resultDelivery ? { resultDelivery } : {}),
    triggerEventValues: replay ? replay.snapshot.triggerEventValues : input.admission.kind === 'trigger'
      ? sealedTriggerEventValues ?? sealWorkflowTriggerEventValuesV1(concrete.values(), input.admission.eventOccurrence)
      : projectRecordedWorkflowTriggerEventValuesV1(concrete.values(), input.recordedTriggerEventValues),
    definition: concrete.get('$root'), authoredDefinition: root, materializedLeaves, frozenChildren, workDepth,
    ...(workCapacityShareV1 === undefined ? {} : { workCapacityShareV1 }),
    ...(forest.childSavedBy.size > 0 ? { frozenChildrenSavedBy } : {}),
    ...(forest.repositoryTestSources.size > 0 ? { frozenRepositoryTestSources: Object.fromEntries(forest.repositoryTestSources) } : {}),
    requiresMachineStartCapacity: workflowRequiresMachineStartCapacityV1(materializedLeaves, input.context, cause),
    targetSessionIds: deriveWorkflowDestinationsV1({ definition: concrete.get('$root')!, materializedLeaves,
      originSessionId: input.context.origin?.originSessionId }).targetSessionIds,
    startedBy: actionCaller ? resolveWorkflowRunStartedByForActionCallerV1(actionCaller) : input.admission.kind,
    metadata: sharedContext.metadata ?? null,
    roleOverrides: overrides.data,
    authorization: { ...input.context.authorization, admittedPermissionCeiling: permissionCeiling,
      ...(machineDriveReach ? { machineDriveReach } : {}),
      ...(machineDriveReachCallerMachineId ? { machineDriveReachCallerMachineId } : {}),
      ...(callerLimits ? { callerLimits } : {}) },
  });
  if (!snapshot.success) return invalidInput();
  if (input.originalProposalInputs && proposalOccurrences) {
    const originalContext = { ...input.context, inputs: await resolveWorkflowContextInputsV1({ definition: root,
      inputs: input.originalProposalInputs, originSessionId: input.context.origin?.originSessionId, resolveSessionTarget }) };
    const originalOccurrences: WorkflowSourceInputOccurrence[] = [];
    await collectWorkflowSourceInputsV1(definitions, originalContext, 'run', resolveSessionTarget, includeRootLeaf, originalOccurrences);
    const protectedValuesByPlace = (occurrences: readonly WorkflowSourceInputOccurrence[]) => {
      const values = new Set<string>();
      for (const { sourceKey, path, inputs } of occurrences) {
        const definition = definitions.get(sourceKey)!;
        for (const field of definition.inputs) {
          if (readProtectedProposalInputV1(field) && Object.hasOwn(inputs, field.name)) {
            values.add(createCanonicalJsonSigningInput([path, 'input', field.name, inputs[field.name]]));
          }
        }
        const context = { ...input.context, inputs };
        for (const leaf of leavesOf(definition)) {
          if (leaf.kind !== 'action') continue;
          const contract = proposalActionContracts.get(`${sourceKey}\u0000${leaf.id}`);
          if (!contract) continue;
          const spec = findActionSpec(leaf.actionId);
          const local = spec && readActionInputLocalKinds(spec);
          const paths = [...(contract.secretInputPaths ?? []), ...(contract.connectionInputPaths ?? [])].map(path => path.split('.'));
          for (const item of actionItemContexts(definition, leaf.id, context) ?? [undefined]) {
            const bound = bindWorkflowActionInputV1(leaf.input, context, leaf.id, 'run', item, contract.inputSchema);
            for (const [fieldPath, value] of readProtectedProposalActionInputV1(bound, [], local, paths)) {
              values.add(createCanonicalJsonSigningInput([path, 'action', leaf.id, fieldPath, value]));
            }
          }
        }
      }
      return values;
    };
    // Loop items may be removed or reordered. A protected value still needs review at its authored place.
    const reviewed = protectedValuesByPlace(originalOccurrences);
    for (const valueAtPlace of protectedValuesByPlace(proposalOccurrences)) {
      if (!reviewed.has(valueAtPlace)) throw new WorkflowInputErrorV1('inputs', 'invalid_input');
    }
  }
  return { ok: true, snapshot: snapshot.data, agentStartLeaves, ...(hasSuppliedShellCommand ? { hasSuppliedShellCommand: true } : {}) };
}
