import { readRestrictedReviewTurnBindingV1 } from '../../actions/externalActionBindingAuthority.js';
import { WorkflowJobPresetWorkSettingsV1Schema } from '../workStartPreferencesV1.js';
import { SessionWorkCapacityLimitV1Schema } from '../work/workCapacityV1.js';
import { assertVerifiedInstallationRecipientScopeV1, type VerifiedInstallationRecipientV1 } from './sessionCreationAuthorizationV1.js';
export { readManagedFiniteWakeControllerOwnerAccountIdV1 } from './sessionCreationAuthorizationV1.js';
import { RunBrowserSecretFillRequestV1Schema } from '../../browser/automation/v1.js';
import { BrokerRunCredentialRefreshV1Schema } from '../../broker/brokerMachineCredentialV1.js';
import { ReviewDocumentEditionV1Schema } from '../../reviews/reviewKindsV1.js';
import { resolveWorkspaceWritesV1 } from '../../prompts/roles/roleWorkspaceWritesV1.js';
import { readWorkflowStartRunIdV1, requiresWorkflowRunBirthV1 } from '../../workflows/workflowInvocationIdentityV1.js';
import { TELEMETRY_COLLECTOR_OWNER_OPEN_REQUIRED_V1 } from '../../deployments/deploymentTelemetryV1.js';
import { isWorkflowMachineVitalsReadActionIdV1 } from '../../actions/specs/machineVitalsActionIdsV1.js';
import { installationKeyRefusedMessage, type INSTALLATION_KEY_REFUSAL_CODES_V1 } from './sessionMachineEncryptionAdmission.js';
import { SessionIdSchema } from '../idsV1.js';
import { WorkflowRunIdV1Schema } from '../../workflows/workflowIdsV1.js';
import { AdmittedPresetSecretBindingsV1Schema } from '../../profiles/secretReferenceOverlayV1.js';
import { splitExternalActionInvocationContentV1, type ExternalActionEncryptionMaterialV2, type ExternalActionInvocationMaterialV2 } from '../../actions/externalActionEncryption.js';
import { PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1 } from '../../providers/providerActionIdsV1.js';
import type { ProviderConnectionsCatalogV1 } from '../../providers/connections/catalogSchemasV1.js';
import { ProviderDescribeProjectionV1Schema, projectProviderDescribeV1 } from '../../providers/connections/describeProjectionV1.js';
import { DaemonProviderConnectionsDescribeRequestV1Schema } from '../../rpc/providers.js';
import { ActionExecuteFailureSchema, createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import { computeMachineInstallationKeyFingerprintsV1, MachineInstallationPublicIdentityV1Schema,
  MachineInstallationXWingPublicKeySchema } from '../../machines/identity/installationKeySchemas.js';
import { isMachineSetupNativeCodecActionIdV1 } from '../../machines/managed/actionIdsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { resolveExecutionRunImplicitRoleIdV1 } from '../../prompts/roles/builtInRolesV1.js';
import { listRequesterRoleIdsV1 } from '../../prompts/roles/requesterRolesV1.js';
import { RoleArtifactV1Schema } from '../../prompts/roles/roleArtifactV1.js';
import { SessionRolesV1Schema } from '../../prompts/roles/sessionRolesSnapshot.js';
import { CodingPromptBehaviorV1Schema } from '../../prompts/codingPromptBehaviorV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { RequestPluginDataV1Schema, type RequestPluginDataV1 } from '../../plugins/data/requestPluginDataV1.js';
import { isDeploymentDatabaseStatementWriteAdmissionV1, isDeploymentReadCarrierAdmissionV1, readAdmittedDeploymentDatabaseAccessFailureV1, type DeploymentReadAdmissionV1 } from '../../deployments/deploymentReadAdmissionV1.js';
import type { DeploymentArtifactContentReferenceV1 } from '../../deployments/deploymentArtifactContentReferenceV1.js';
import type { DeploymentSavedHealthWatcherPinV1, DeploymentTelemetryCollectorPinV1, DeploymentTelemetryInstallationPinV1 } from '../../deployments/deploymentTelemetryV1.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../../json/storedReadSchema.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { readSessionStopChildTargetV1 } from '../../actions/sessionFolderArchive.js';
import { SessionSpawnNewInputV2Schema } from './sessionSpawnNewInputV2.js';
import { isSessionProjectFilesSourceOpenChildRecipientOperandV1, projectManagedWorkflowGuestProjectV1,
  readManagedWorkflowProjectFilesPlacementV1, readStartCopySourceV1, SessionStartCopySourceV1Schema, type SessionStartCopySourceV1 } from './sessionProjectFilesOpenV1.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { sealOwnResourceDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { deriveAccountXWingDraft11PublicKey } from '../../crypto/xWingDraft11.js';
import { ContentPublicKeyFingerprintSchema } from '../../machines/identity/contentPublicKeyFingerprint.js';
import type { AccountEncryptionCurrentnessResponse } from '../../account/encryptionMode.js';
import { requireAccountSealCurrentnessProofV1, requireOwnAccountSealRecipientV1 } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { createRequesterAccountKeyProofV1, createScopedWorkProofsV1, RequesterAccountKeyProofV1Schema, ScopedWorkProofsV1Schema, type AccountProofKeysV1, type RequesterAccountKeyProofV1 } from '../../crypto/accountKeyProofV1.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '../../crypto/accountMlDsa65WireSizes.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { SessionHandoffPrepareTargetPrivateRequestV1Schema, SessionHandoffExistingStateCheckRequestV3Schema } from '../control/handoff/handoffSchemas.js';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionManagedContinuationV1Schema, ExternalActionRequestEnvelopeSchema, ExternalActionTargetV1Schema,
  isExternalActionRequestVersionAllowedForAccountModeV1, externalActionTargetsEqualV1, isForeignProviderDescribeBindingV1, isRestrictedWorkflowStartBindingV1, isScopedDetachedRunBindingV1, startsEncryptedForeignRunV1,
  type ExternalActionExecutionAuthorizationV1, type ExternalActionManagedAdmissionV1, type ReviewedActionChildHttpProofV1,
  type ExternalActionRequestEnvelope, type ExternalActionRequestEnvelopeV2 } from '../../actions/externalActionApi.js';
import { deriveWorkspaceSyncRelationshipId, readSessionCopyAdmissionV1 } from '../../workspaces/workspaceSyncAdmissionV1.js';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '../../workspaces/workspaceSyncTopology.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from '../../actions/externalActionExecutionAuthorization.js';
import { isOriginalSessionInputAccountActionCustody, readSessionTargetForInstalledControllerCodecV1, readExternalActionBindingAuthority } from '../../actions/externalActionBindingAuthority.js';
import { MANAGED_MACHINE_CREATION_CHILD_ACTION_IDS_V1 } from '../../machines/managed/enrollmentIdentityV1.js';
import { ManagedAcquireInputV1Schema, ManagedEnrollmentInstallationV1Schema } from '../../machines/managed/actionsV1.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { ManagedWakeTargetV1Schema, type ManagedWakeTargetV1 } from '../../machines/managed/managedIntentV1.js';
import type { AccessibleMachineAccessV1 } from '../../machines/machineAccessV1.js';
import { SessionOwnerMetadataEnvelopeV1Schema } from '../metadata/sessionMetadataSchemasV1.js';
import { projectNativeJsonValueForTransport } from '../../json/strictJsonValue.js';
import { RequesterBootstrapPublicKeyV1Schema, SessionRequesterBootstrapCredentialsV1Schema, SessionRequesterInstallationSealedBootstrapV1Schema } from './sessionRequesterBootstrapSchemasV1.js';
import { ExternalActionPrivateRequesterCallerV1Schema, ExternalActionRequesterInvocationBaseV1Schema } from './externalActionRequesterInvocationBaseV1.js';
import { PrivateMountedSelectedActionInputV1Schema } from '../../plugins/ui/selectedActionInput.js';
import { isSessionPresetMadeByHomeV1 } from '../../auth/apiTokenGrantSchemaV1.js';
import { isDelegatedPresetStartV1, isPlainRestrictedBackgroundStartBindingV1, isRestrictedProjectScriptBindingV1, isScopedReviewEngineDiscoveryBindingV1, readRestrictedRequesterAccountRefusalV1 } from '../../auth/restrictedMachineCredentialScope.js';
import { SelectedProviderConnectionV1Schema } from '../../providers/connections/selectedConnectionV1.js';
import { CallerInputConstraintsV1Schema } from '../../auth/callerInputConstraintsV1.js';
import { AgentPermissionIntentV1Schema, parseAgentPermissionIntentV1Alias } from '../../runtime/permissionIntentV1.js';
import { openXWingBoxV1, sealXWingBoxV1, type XWingDraft11Kem, type XWingDraft11Recipient } from '../../crypto/xWingBoxV1.js';
import { RestrictedSessionStartValuesV1Schema, RestrictedStartLaunchProfileV1Schema, type RestrictedSessionStartValuesV1 } from './restrictedSessionStartValuesV1.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { WorkspaceSyncPrepareBetweenRequestV1Schema, SessionHandoffWorkspaceCaptureRequestV3Schema, type WorkspaceSyncPrepareBetweenRequestV1 } from '../control/handoff/workspaceSyncSchemas.js';
import { doesWorkspaceSyncCopyRetirementRequestMatchV1, WorkspaceSyncCommittedCopyTargetV1Schema, type WorkspaceSyncCommittedCopyTargetV1 } from '../control/handoff/workspaceSyncCommittedCopyV1.js';
import { WorkspaceSyncSourceWriterTargetRoutingV1Schema, type WorkspaceSyncSourceWriterTargetRoutingV1 } from '../../rpc/socket.js';
import { ProjectAccountOrganizationKeyV1Schema, ProjectAccountOrganizationV1Schema,
  ProjectRequestRowsV1Schema, type ProjectRequestRowsV1 } from '../../projects/projectAccountRowsV1.js';
import { ProjectSetupContentV1Schema } from '../../projects/projectSetupV1.js';
import { QualifiedProjectTrustProjectV1Schema } from '../../workspaces/projectSetup/projectTrustRowV1.js';
import { isProjectWorkspaceSyncOpenActionV1, isProjectWorkspaceSyncPreparationActionV1 } from '../../actions/projectActionIdsV1.js';
import { DeploymentChildRpcV1Schema, readDeploymentChildRpcV1 } from '../../deployments/deploymentChildRpcV1.js';
import { deploymentChildEffectActionIdForRootV1 } from '../../deployments/deploymentActionIdsV1.js';
import { MachineSetupPlanInputV1Schema, MachineSetupRequesterPresetV1Schema, type MachineSetupRequesterPresetV1 } from '../../machines/managed/actionsV1.js';
import { isBackupReceiverSetupChildOperandV1, isSessionWorkspaceReturnCaptureChildOperandV1, readReviewedMachineRpcChildFamilyV1 } from '../../machines/peer/mediation/rpc/reviewedChildFamilyV1.js';
import { HostReviewedParentV1Schema, type HostReviewedParentV1 } from '../../actions/approvedOperationV1.js';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_PLAN_ACTION_ID_V1, MANAGED_EXEC_ACTION_ID_V1, isManagedControlAdmissionActionIdV1, isManagedCreationContinuationRootV1, isManagedCreationMutationActionIdV1 } from '../../machines/managed/actionIdsV1.js';
import { ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, ActionIdSchema, WORKFLOW_RUN_UPDATE_ACTION_ID_V1, EXECUTION_RUN_ENSURE_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from '../../actions/actionIds.js';
import { SessionCreationTagV1Schema, type SessionCreationTagV1 } from './sessionCreationIdentityV1.js';
import { getActionSpec } from '../../actions/actionSpecs.js';
import { DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { MACHINE_SERVICE_FRONTDOOR_ACTION_IDS } from '../../local/services/actionIdsV1.js';
import { isAppApprovedAgentSessionInputInvocationV1, isPresentUserHostInvocation, isPluginActionInvokeConfirmationV1, readApprovalReplayAskingSessionV1, readSessionActionInputAuthorSurfaceV1 } from '../../actions/invocationAuthority.js';
import { ActionRequestAttributionV1Schema, materializeActionRequestAttributionV1, type ActionRequestAttributionV1 } from '../../actions/actionRequestAttributionV1.js';
import type { ActionExecutorContext } from '../../actions/executor/types.js';
import { resolveActionSurfaceAvailability } from '../../actions/actionSurfaceAvailability.js';
import { readReviewAnswerRunUpdateV1, resolveActionApprovalRouting } from '../../actions/actionApprovalPolicy.js';
import { SessionApprovalProfilePolicyV1Schema } from '../../actions/approvalProfileActionRowV1.js';
import { ApprovalProfileIdV1Schema, ApprovalProfileResolutionV1Schema, ApprovalProfileV1Schema, resolveProfiledActionsSettingsV1 } from '../../actions/approvalProfiles.js';
import { SessionApprovalConsentRowV1Schema } from '../../actions/sessionApprovalConsentsV1.js';
import { ActionsSettingsV1Schema, type ActionsSettingsV1 } from '../../actions/actionSettings.js';
import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import { readHostReviewedParentV1, readHostReviewedChildPresentUserApprovalV1 } from '../../actions/executor/deploymentRoleChild.js';
import { HelperQuietReportDecisionV1Schema, ManagedSessionDefaultsContextV1Schema, SessionMessageCollectDecisionV1Schema } from '../../teams/managedDefaults.js';
import { SessionSpawnPlacementV1Schema } from './sessionPlacementSelectionV1.js';
import { ManagedControllerAccessV1Schema } from '../../machines/managed/managedMachineV1.js';
import { WorkflowMaterializationLaunchFactsSchema } from '../../automations/automationArmedWorkflowMaterialV1.js';
import { BackendTargetKeyV2Schema } from '../../backends/targets/backendTargetRefV2.js';
import { ConnectedServiceBindingsV2Schema, type ConnectedServiceBindingsV2 } from '../../connect/connectedServiceBindings.js';
import { RoleEngineV1Schema, type RoleEngineV1 } from '../../prompts/roles/roleArtifactV1.js';
import { SessionRoleIdV1Schema } from '../../prompts/roles/sessionRolesSnapshot.js';
import { RequesterRolesV1Schema, type RequesterRolesV1 } from '../../prompts/roles/requesterRolesV1.js';
import { OpenedActionTriggerV1Schema } from '../../automations/automationActionTriggerV1.js';
import { WorkflowRunSignInsV1Schema, type WorkflowRunSignInsV1 } from '../../workflows/workflowRunSignInsV1.js';
import { WorkflowRunSavedSourceV1Schema, type WorkflowRunSavedSourceV1 } from '../../workflows/workflowRunSourcesV1.js';
import { readWorkspaceSyncProjectOpenV1, readsWorkspaceSyncRequestRowsV1, WorkspaceSyncRequestRowsV1Schema, type WorkspaceSyncRequestRowsV1 } from '../../workspaces/workspaceSyncRequestRowsV1.js';
import { OpenProjectInputV1Schema, type OpenProjectInputV1 } from '../../projects/openProjectV1.js';
export { SessionRequesterBootstrapCredentialsV1Schema, SessionRequesterInstallationSealedBootstrapV1Schema } from './sessionRequesterBootstrapSchemasV1.js';

/** A request in the person's own name, and its Account key proof. */
export type ProvenRequesterRequestV1 = Readonly<{ request: unknown; proof?: RequesterAccountKeyProofV1 }>;

/** A person's saved Off and Ask choices, for another person's Machine that starts something for them without their sign-in. */
export const RequesterActionChoicesV1Schema = lazyZodSchema(() => z.strictObject({
  settings: ActionsSettingsV1Schema,
  settingsVersion: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
}));
export type RequesterActionChoicesV1 = Readonly<z.infer<typeof RequesterActionChoicesV1Schema>>;

/** The profiles of the person's computers stay with them; their own start already carries the one it uses. */
export function projectRequesterActionChoicesV1({ machineApprovalProfiles: _profiles, ...settings }: ActionsSettingsV1, settingsVersion: number): RequesterActionChoicesV1 {
  return { settings, settingsVersion };
}

/** Private Machine transport only. Never an Action input, output, or persisted metadata. */
export const SessionRequesterCreationContextV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  disposition: z.literal('ordinary_requester'),
  credentials: SessionRequesterBootstrapCredentialsV1Schema,
  /** Required by the person's own Machine; see `proveSessionRequesterRequestV1`. */
  accountKeyProof: z.optional(RequesterAccountKeyProofV1Schema),
}));
export type SessionRequesterCreationContextV1 = Readonly<z.infer<typeof SessionRequesterCreationContextV1Schema>>;

/** Safe projection of the selected D3 disposition, never credential material or a second decision. */
export function projectRequesterSessionCredentialDisclosure(input: Readonly<{
  disposition: SessionRequesterCreationContextV1['disposition'];
  accountId: string;
  machineId: string;
  custodian?: AccessibleMachineAccessV1['custodian'];
  effectiveAccessClass?: AccessibleMachineAccessV1['effectiveAccessClass'];
}>) {
  return { disposition: input.disposition, accountId: input.accountId, machineId: input.machineId,
    ...(input.custodian ? { custodian: input.custodian } : {}),
    // Restricted access always places a sign-in limited to the work it starts.
    fullSignIn: input.effectiveAccessClass !== 'restricted', selectedPurposeRuntimeAuth: true, hostCanInspectLocalProcess: true } as const;
}

export const SessionRequesterBootstrapV1Schema = lazyZodSchema(() => z.union([
  SessionRequesterCreationContextV1Schema,
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionRequesterCreationContextV1Schema, {
    sessionId: z.string().check(z.trim(), z.minLength(1)),
    sessionCreationDisposition: z.enum(['created', 'rejoined']),
  })),
]));
export type SessionRequesterBootstrapV1 = Readonly<z.infer<typeof SessionRequesterBootstrapV1Schema>>;

/** Private invocation scope, independent of Session birth or custody. Every boundary is closed. */
export type ExternalActionRequesterAccountContextPurposeV1 = Readonly<
  { kind: 'external_action' } | { kind: 'machine_rpc'; method: string; params: unknown;
    /** Private ingress proof; the signed RPC packet carries it, not the sealed purpose. */
    reviewedChild?: ReviewedActionChildHttpProofV1;
    recipient?: Readonly<{ machineId: string; installationId: string }> }
  | { kind: 'managed_finite_wake'; target: ManagedWakeTargetV1 }
  | { kind: 'workspace_sync_prepare'; controller: Readonly<{ machineId: string; installationId: string }>;
    request: WorkspaceSyncPrepareBetweenRequestV1 | OpenProjectInputV1 }
>;
const RequesterAccountContextPurposeV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('external_action') }),
  z.strictObject({ kind: z.literal('machine_rpc'), method: z.string().check(z.trim(), z.minLength(1)),
    recipient: z.optional(z.strictObject({ machineId: z.string().check(z.trim(), z.minLength(1)),
      installationId: z.string().check(z.trim(), z.minLength(1)) })),
    paramsPresent: z.boolean(),
    requestDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)) }),
  z.strictObject({ kind: z.literal('managed_finite_wake'), target: ManagedWakeTargetV1Schema }).check(z.refine(value => value.target.origin.kind === 'finite-command')),
  z.strictObject({ kind: z.literal('workspace_sync_prepare'), controller: z.strictObject({
    machineId: z.string().check(z.trim(), z.minLength(1)), installationId: z.string().check(z.trim(), z.minLength(1)),
  }), request: z.union([WorkspaceSyncPrepareBetweenRequestV1Schema, OpenProjectInputV1Schema]) }),
]));
// Name the extension's member schemas so declaration emit can reference them.
import { AdmittedAgentAccountSettingsV1Schema, AdmittedSessionBirthSettingsV1Schema, SessionStartProvenanceV1Schema, SessionStartSettingsV1Schema } from './sessionStartProvenanceV1.js';
import { LeveledSettingNearerLayerV1Schema } from '../../teams/managedDefaults.js';
import { MultiProviderPoolV1Schema } from '../../connect/multiProviderPoolV1.js';

type ExternalActionRequesterInvocationV1Shape = {
  caller: typeof ExternalActionPrivateRequesterCallerV1Schema;
  selectedActionInput: z.ZodMiniOptional<typeof PrivateMountedSelectedActionInputV1Schema>;
  presentUserSessionSend: z.ZodMiniOptional<z.ZodMiniString>;
  mountedHostedUiAction: z.ZodMiniOptional<z.ZodMiniLiteral<true>>;
  refuseOnApprovalRequired: z.ZodMiniOptional<z.ZodMiniLiteral<true>>;
  sessionListAccess: z.ZodMiniOptional<z.ZodMiniEnum<{
    [Access in Exclude<ActionExecutorContext['sessionListAccess'], 'mounted_ui' | undefined>]: Access;
  }>>;
  actionRequestAttributionV1: z.ZodMiniOptional<typeof ActionRequestAttributionV1Schema>;
  callerPermissionMode: z.ZodMiniOptional<z.ZodMiniNullable<z.ZodMiniType<
    ReturnType<typeof AgentPermissionIntentV1Schema.parse>,
    Parameters<typeof AgentPermissionIntentV1Schema.parse>[0]
  >>>;
  callerInputConstraints: z.ZodMiniOptional<typeof CallerInputConstraintsV1Schema>;
  workspaceWrites: z.ZodMiniOptional<typeof RoleArtifactV1Schema.shape.workspaceWrites>;
  defaultSessionId: z.ZodMiniOptional<z.ZodMiniString>;
  admittedPresetSecretBindingsV1: z.ZodMiniOptional<typeof AdmittedPresetSecretBindingsV1Schema>;
  admittedSessionRolesV1: z.ZodMiniOptional<typeof SessionRolesV1Schema>;
  approvalProfileId: z.ZodMiniOptional<typeof ApprovalProfileIdV1Schema>;
  approvalProfileTeamOrGroupDerived: z.ZodMiniOptional<z.ZodMiniBoolean>;
  admittedSessionBirthSettings: z.ZodMiniOptional<typeof AdmittedSessionBirthSettingsV1Schema>;
  sessionCreationDefaults: z.ZodMiniOptional<z.ZodMiniObject<{
    context: typeof ManagedSessionDefaultsContextV1Schema;
    quietReport: z.ZodMiniOptional<typeof HelperQuietReportDecisionV1Schema>;
    sessionMessageCollect: z.ZodMiniOptional<z.ZodMiniNullable<typeof SessionMessageCollectDecisionV1Schema>>;
    agentAccountSettingsByAgentTargetKey: z.ZodMiniOptional<z.ZodMiniRecord<z.ZodMiniString<string>, typeof AdmittedAgentAccountSettingsV1Schema>>;
    nearerSettings: z.ZodMiniOptional<z.ZodMiniArray<typeof LeveledSettingNearerLayerV1Schema>>;
    defaultPermissionMode: typeof SessionSpawnNewInputV2Schema.shape.permissionMode;
    startProvenance: z.ZodMiniOptional<typeof SessionStartProvenanceV1Schema>;
    startSettingsApplied: z.ZodMiniOptional<typeof SessionStartSettingsV1Schema>;
    multiProviderPool: z.ZodMiniOptional<z.ZodMiniNullable<typeof MultiProviderPoolV1Schema>>;
    unavailableDefaults: z.ZodMiniOptional<z.ZodMiniArray<typeof ActionExecuteFailureSchema>>;
    managedPresetAcquisition: z.ZodMiniOptional<typeof ManagedAcquireInputV1Schema>;
    managedPresetControllerAccess: z.ZodMiniOptional<typeof ManagedControllerAccessV1Schema>;
    authoredChoices: z.ZodMiniObject<{
      executionTarget: z.ZodMiniOptional<typeof SessionSpawnNewInputV2Schema.shape.executionTarget>;
      agentTarget: z.ZodMiniOptional<typeof SessionSpawnNewInputV2Schema.shape.agentTarget>;
      sessionPlacement: z.ZodMiniOptional<typeof SessionSpawnPlacementV1Schema>;
    }, z.core.$strict>;
  }, z.core.$strict>>;
  requesterPolicy: z.ZodMiniOptional<z.ZodMiniObject<{
    actionId: typeof ActionIdSchema;
    requestId: z.ZodMiniString;
    approvalRequired: z.ZodMiniBoolean;
    actionChoices: z.ZodMiniOptional<typeof RequesterActionChoicesV1Schema>;
    projectRows: z.ZodMiniOptional<typeof ProjectRequestRowsV1Schema>;
    pluginData: z.ZodMiniOptional<z.ZodMiniArray<typeof RequestPluginDataV1Schema>>;
    sessionApproval: z.ZodMiniOptional<typeof RequesterSessionApprovalV1Schema>;
    approvedAsk: z.ZodMiniOptional<z.ZodMiniObject<{
      artifactId: z.ZodMiniString;
      actionId: typeof ActionIdSchema;
      workflowRunWorkCapacityShareV1: z.ZodMiniOptional<typeof SessionWorkCapacityLimitV1Schema>;
    }, z.core.$strict>>;
    providerDescribe: z.ZodMiniOptional<typeof ProviderDescribeProjectionV1Schema>;
  }, z.core.$strict>>;
  selectedProviderConnection: z.ZodMiniOptional<typeof SelectedProviderConnectionV1Schema>;
  reviewedParent: z.ZodMiniOptional<typeof HostReviewedParentV1Schema>;
  presentUserConfirmation: z.ZodMiniOptional<z.ZodMiniObject<{
    actionId: typeof ActionIdSchema;
    inputDigest: z.ZodMiniString;
    reviewDigest: z.ZodMiniOptional<z.ZodMiniString>;
    reviewedDeploymentInput: z.ZodMiniOptional<typeof StrictJsonValueSchema>;
    requestId: z.ZodMiniString;
    accountId: z.ZodMiniString;
    serverId: z.ZodMiniString;
    target: z.ZodMiniNullable<typeof ExternalActionTargetV1Schema>;
  }, z.core.$strict>>;
};

/** The calling Session's own approval facts, read where that Session runs and its Account keys are held. */
const RequesterSessionApprovalV1Schema = lazyZodSchema(() => z.strictObject({
  approvalProfileId: z.nullable(ApprovalProfileIdV1Schema),
  approvalProfileTeamOrGroupDerived: z.boolean(),
  approvalProfile: z.nullable(z.strictObject({
    profile: z.nullable(ApprovalProfileV1Schema), resolution: ApprovalProfileResolutionV1Schema })),
  sessionApprovalConsents: z.strictObject({
    sessionId: z.string().check(z.minLength(1)), rows: z.array(SessionApprovalConsentRowV1Schema) }),
}));

/** Host-stamped facts inside the existing private box, never a public Action field. */
export const ExternalActionRequesterInvocationV1Schema: ReturnType<typeof z.extend<
  typeof ExternalActionRequesterInvocationBaseV1Schema,
  ExternalActionRequesterInvocationV1Shape
>> = lazyZodSchema(() => z.extend(ExternalActionRequesterInvocationBaseV1Schema, {
  caller: ExternalActionPrivateRequesterCallerV1Schema,
  /** Transient mounted selection. The receiver verifies its signed commitment before use. */
  selectedActionInput: z.optional(PrivateMountedSelectedActionInputV1Schema),
  mountedHostedUiAction: z.optional(z.literal(true)),
  refuseOnApprovalRequired: z.optional(z.literal(true)),
  presentUserSessionSend: z.optional(z.string().check(z.trim(), z.minLength(1))),
  sessionListAccess: z.optional(z.enum(['current_session', 'led_subtree', 'unavailable'])),
  actionRequestAttributionV1: z.optional(ActionRequestAttributionV1Schema),
  callerPermissionMode: z.optional(z.nullable(asProtocolZod(AgentPermissionIntentV1Schema))),
  callerInputConstraints: z.optional(CallerInputConstraintsV1Schema),
  workspaceWrites: z.optional(RoleArtifactV1Schema.shape.workspaceWrites),
  defaultSessionId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  admittedPresetSecretBindingsV1: z.optional(AdmittedPresetSecretBindingsV1Schema),
  admittedSessionRolesV1: z.optional(SessionRolesV1Schema),
  /** The lead's rules and where they come from, for a Crew member a person starts. */
  approvalProfileId: z.optional(ApprovalProfileIdV1Schema),
  approvalProfileTeamOrGroupDerived: z.optional(z.boolean()),
  admittedSessionBirthSettings: z.optional(AdmittedSessionBirthSettingsV1Schema),
  /** Creation-owner selection bound to this request by the existing private admission box. */
  sessionCreationDefaults: z.optional(z.strictObject({
    context: ManagedSessionDefaultsContextV1Schema,
    quietReport: z.optional(HelperQuietReportDecisionV1Schema),
    sessionMessageCollect: z.optional(z.nullable(SessionMessageCollectDecisionV1Schema)),
    agentAccountSettingsByAgentTargetKey: z.optional(z.record(z.string().check(z.trim(), z.minLength(1)), AdmittedAgentAccountSettingsV1Schema)),
    nearerSettings: z.optional(z.array(LeveledSettingNearerLayerV1Schema)),
    defaultPermissionMode: SessionSpawnNewInputV2Schema.shape.permissionMode,
    startProvenance: z.optional(SessionStartProvenanceV1Schema),
    startSettingsApplied: z.optional(SessionStartSettingsV1Schema),
    multiProviderPool: z.optional(z.nullable(MultiProviderPoolV1Schema)),
    unavailableDefaults: z.optional(z.array(ActionExecuteFailureSchema)),
    managedPresetAcquisition: z.optional(ManagedAcquireInputV1Schema),
    managedPresetControllerAccess: z.optional(ManagedControllerAccessV1Schema),
    authoredChoices: z.strictObject({
      executionTarget: z.optional(SessionSpawnNewInputV2Schema.shape.executionTarget),
      agentTarget: z.optional(SessionSpawnNewInputV2Schema.shape.agentTarget),
      sessionPlacement: z.optional(SessionSpawnPlacementV1Schema),
    }),
  })),
  /** Only the requester Account's decision for this signed root travels. */
  requesterPolicy: z.optional(z.strictObject({
    actionId: ActionIdSchema,
    requestId: z.string().check(z.minLength(1)),
    approvalRequired: z.boolean(),
    providerDescribe: z.optional(ProviderDescribeProjectionV1Schema),
    /** The saved choices behind this decision. The person's Sessions on that Machine follow them from here on. */
    actionChoices: z.optional(RequesterActionChoicesV1Schema),
    /** The person's folders on that computer, which can't open their Project rows itself. */
    projectRows: z.optional(ProjectRequestRowsV1Schema),
    /** What plugins saved in the person's Account and need for this one request there. */
    pluginData: z.optional(z.array(RequestPluginDataV1Schema)),
    /** Present only when a Session made the call and its host read every fact. */
    sessionApproval: z.optional(RequesterSessionApprovalV1Schema),
    /** The Ask the requester approved, with the places the asking Session lent to a Workflow. */
    approvedAsk: z.optional(z.strictObject({
      artifactId: z.string().check(z.minLength(1)), actionId: ActionIdSchema,
      workflowRunWorkCapacityShareV1: z.optional(SessionWorkCapacityLimitV1Schema),
    })),
  })),
  /** One requester-owned Provider connection, sealed to the addressed installation. */
  selectedProviderConnection: z.optional(SelectedProviderConnectionV1Schema),
  /** Admitted host operation facts; the receiving issuer still matches the declared child plan. */
  reviewedParent: z.optional(HostReviewedParentV1Schema),
  /** The designed host confirmation, bound before dispatch; the common review owner admits it once. */
  presentUserConfirmation: z.optional(z.strictObject({
    actionId: ActionIdSchema,
    inputDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)),
    /** The receiving executor's reviewed consequences the person confirmed (computeActionReviewDigestV1). */
    reviewDigest: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u))),
    reviewedDeploymentInput: z.optional(StrictJsonValueSchema),
    requestId: z.string().check(z.minLength(1)),
    accountId: z.string().check(z.minLength(1)),
    serverId: z.string().check(z.minLength(1)),
    target: z.nullable(ExternalActionTargetV1Schema),
  })),
}).check(z.refine(value => value.caller.kind === 'host' || value.authority === 'account_automation', {
  message: 'An Agent Session or Plugin invocation cannot carry present-user authority.',
}), z.refine(value => value.presentUserSessionSend === undefined || value.caller.kind === 'plugin' && value.surface === 'plugin', {
  message: 'A relayed Session Send press belongs to a Plugin host dispatch.',
}), z.refine(value => !value.mountedHostedUiAction || value.caller.kind === 'plugin' && value.surface === 'ui', {
  message: 'Hosted UI confirmation scope belongs to a UI plugin invocation.',
}), z.refine(value => !value.reviewedParent || value.caller.kind === 'host', {
  message: 'A reviewed parent belongs to a host invocation.',
}), z.refine(value => !value.presentUserConfirmation
  || value.caller.kind === 'host' && isPresentUserHostInvocation({ surface: value.surface,
    authority: value.authority, actionCaller: { kind: 'host' } })
  || isAppApprovedAgentSessionInputInvocationV1(value.presentUserConfirmation.actionId, value)
  || isPluginActionInvokeConfirmationV1({ surface: value.surface, authority: value.authority,
    actionCaller: value.caller, presentUserConfirmation: value.presentUserConfirmation }), {
  message: 'An in-flow confirmation belongs to a present-person host or Plugin action.invoke.',
})));
export type ExternalActionRequesterInvocationV1 = z.infer<typeof ExternalActionRequesterInvocationV1Schema>;

/** Project process-local descriptors onto the incumbent private caller contract. */
export function projectExternalActionRequesterCallerV1(caller: ActionExecutorContext['actionCaller']): unknown {
  const projected = z.union(ExternalActionRequesterInvocationV1Schema.shape.caller.def.options.map(option =>
    z.object(option.shape))).safeParse(caller);
  return projected.success ? projected.data : caller;
}

/** Project process-local context without inventing a Session or admitting a review. */
export function projectExternalActionRequesterInvocationContextV1(
  context: ActionExecutorContext,
  retained: Readonly<Pick<ExternalActionRequesterInvocationV1, 'actionRequestAttributionV1' | 'reviewedParent' | 'presentUserSessionSend' | 'mountedHostedUiAction' | 'sessionListAccess'>
    & Pick<ActionExecutorContext, 'presentUserConfirmation'>> = {},
): ExternalActionRequesterInvocationV1 | null {
  const workspaceWrites = resolveWorkspaceWritesV1(context.workspaceWrites, context.agentStartWorkspaceWrites);
  const parsed = ExternalActionRequesterInvocationV1Schema.safeParse({
    caller: projectExternalActionRequesterCallerV1(context.actionCaller), surface: context.surface, authority: context.authority,
    ...(context.callerPermissionMode !== undefined ? { callerPermissionMode: typeof context.callerPermissionMode === 'string'
      ? parseAgentPermissionIntentV1Alias(context.callerPermissionMode) ?? context.callerPermissionMode : context.callerPermissionMode } : {}),
    ...(context.callerInputConstraints !== undefined ? { callerInputConstraints: context.callerInputConstraints } : {}),
    ...(workspaceWrites !== undefined ? { workspaceWrites } : {}),
    ...(context.defaultSessionId != null ? { defaultSessionId: context.defaultSessionId } : {}),
    ...(context.admittedSessionBirthSettings ? { admittedSessionBirthSettings: context.admittedSessionBirthSettings } : {}),
    ...(context.actionCaller?.kind === 'host' && context.admittedSessionRolesV1?.startedCrewRow && context.approvalProfileId
      ? { approvalProfileId: context.approvalProfileId, approvalProfileTeamOrGroupDerived: context.approvalProfileTeamOrGroupDerived } : {}),
    ...(context.sessionCreationDefaults ? { sessionCreationDefaults: context.sessionCreationDefaults } : {}),
    ...(context.admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1: context.admittedPresetSecretBindingsV1 } : {}),
    ...(context.admittedSessionRolesV1 ? { admittedSessionRolesV1: context.admittedSessionRolesV1 } : {}),
    ...retained,
  });
  return parsed.success ? parsed.data : null;
}

type RequesterInvocationProjection = Readonly<{
  actionId: string;
  context: ActionExecutorContext;
  account: Readonly<{ accountId: string; serverId: string; serverIdentityId?: string }>;
  target: NonNullable<ActionExecutorContext['externalActionTarget']>;
  authentication?: Readonly<{ kind: 'account' | 'terminal' }>;
}>;
type RequesterPolicyProjection = Readonly<{
  requestId: string;
  input: unknown;
  settings: ActionsSettingsV1;
  /** Home version that `settings` was read at. */
  settingsVersion?: number;
  /** The receiver can't open these Settings, so the choices travel with the decision. */
  settingsWithheld?: boolean;
  projectRows?: ProjectRequestRowsV1;
  pluginData?: readonly RequestPluginDataV1[];
  invocation?: ExternalActionRequesterInvocationV1;
  /** The Ask a decide call approves, and the surface its Action was asked from. */
  approvedAsk?: NonNullable<NonNullable<ExternalActionRequesterInvocationV1['requesterPolicy']>['approvedAsk']>
    & Readonly<{ surface: NonNullable<ActionExecutorContext['surface']> }>;
}>;

/** The saved connection a Describe names, or every one when it names none. Drafts, Account reads and probes have no saved operand here. */
export function savedProviderDescribeTargetV1(args: Pick<RequesterInvocationProjection, 'actionId' | 'target'> & { input: unknown }) {
  if (args.actionId !== PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1 || args.target.kind !== 'machine') return;
  const parsed = DaemonProviderConnectionsDescribeRequestV1Schema.safeParse(args.input);
  if (!parsed.success || parsed.data.authoringPreview || parsed.data.machineId !== args.target.machineId) return;
  const { connectionId, machineId } = parsed.data;
  return { machineId, ...(connectionId ? { connectionId } : {}) };
}

// Only the admitted requester reads its catalog, after Home selected a Full installation.
export function attachSavedProviderDescribeV1(
  invocation: ExternalActionRequesterInvocationV1,
  catalog: ProviderConnectionsCatalogV1,
  target: NonNullable<ReturnType<typeof savedProviderDescribeTargetV1>>,
): ExternalActionRequesterInvocationV1 {
  const policy = invocation.requesterPolicy;
  if (policy?.actionId !== PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_material_unavailable',
      error: 'requester_account_material_unavailable', effectAttempted: false });
  }
  return { ...invocation, requesterPolicy: { ...policy, providerDescribe: projectProviderDescribeV1(catalog, target) } };
}

/** The Session's facts travel complete or not at all: the receiver refuses a call without them. */
function projectRequesterSessionApprovalV1(context: ActionExecutorContext) {
  const { actionCaller, approvalProfileId, approvalProfile, sessionApprovalConsents } = context;
  if (actionCaller?.kind !== 'session' || approvalProfileId === undefined || approvalProfileId !== null && !approvalProfile
    || sessionApprovalConsents?.sessionId !== actionCaller.sessionId) return undefined;
  return { approvalProfileId, approvalProfileTeamOrGroupDerived: context.approvalProfileTeamOrGroupDerived === true,
    approvalProfile: approvalProfileId === null ? null : approvalProfile!,
    sessionApprovalConsents: { sessionId: sessionApprovalConsents.sessionId, rows: [...sessionApprovalConsents.rows] } };
}

/** Preserve the host's admitted caller and exact review across Account transport. */
export function projectExternalActionRequesterInvocationV1(args: RequesterInvocationProjection):
  ExternalActionRequesterInvocationV1 | null;
export function projectExternalActionRequesterInvocationV1(args: RequesterInvocationProjection & {
  requesterPolicy: RequesterPolicyProjection;
}): ExternalActionRequesterInvocationV1 | ActionExecuteFailure | null;
export function projectExternalActionRequesterInvocationV1(args: RequesterInvocationProjection & {
  requesterPolicy?: RequesterPolicyProjection;
}): ExternalActionRequesterInvocationV1 | ActionExecuteFailure | null {
  const projection = projectRequesterInvocation(args.requesterPolicy && args.context.actionCaller?.kind === 'workflowRun'
    ? { ...args, context: { ...args.context, actionCaller: { kind: 'host' } } }
    : args);
  if (!projection || !args.requesterPolicy) return projection;
  const { requestId, input, settings, settingsVersion, settingsWithheld, projectRows, pluginData, invocation = projection, approvedAsk } = args.requesterPolicy;
  const actionId = ActionIdSchema.safeParse(args.actionId);
  if (!actionId.success) return null;
  const spec = getActionSpec(actionId.data);
  const surface = isAppApprovedAgentSessionInputInvocationV1(actionId.data, invocation) ? 'ui' : invocation.surface;
  const context = { ...args.context, surface, authority: invocation.authority,
    actionCaller: args.context.actionCaller ?? invocation.caller, presentUserConfirmation: invocation.presentUserConfirmation };
  const readAvailability = (id: ActionId) => resolveActionSurfaceAvailability({ actionId: id, definition: getActionSpec(id),
    surface: context.surface, callerSurface: context.callerSurface, placement: context.placement,
    settings: resolveProfiledActionsSettingsV1(settings, context.approvalProfileId, {
      actionId: id, boundProfile: context.approvalProfile,
      approvalProfileTeamOrGroupDerived: context.approvalProfileTeamOrGroupDerived, context,
    }).settings });
  const own = readAvailability(actionId.data);
  const availability = own.available && readReviewAnswerRunUpdateV1(actionId.data, input)
    ? readAvailability(WORKFLOW_RUN_UPDATE_ACTION_ID_V1) : own;
  if (!availability.available) return {
    ok: false, errorCode: 'action_disabled', error: 'action_disabled', details: availability, effectAttempted: false,
  };
  // The receiver cannot read these Settings, so an Action switched off since the Ask is refused here.
  const asked = approvedAsk && resolveActionSurfaceAvailability({ actionId: approvedAsk.actionId, surface: approvedAsk.surface, settings });
  if (asked?.reason === 'disabled_by_settings') return {
    ok: false, errorCode: 'action_disabled', error: 'action_disabled', details: asked, effectAttempted: false,
  };
  const approval = resolveActionApprovalRouting({ actionId: actionId.data, spec, input, context, settings });
  const sessionApproval = projectRequesterSessionApprovalV1(context);
  const carriedAsk = approvedAsk ? { artifactId: approvedAsk.artifactId, actionId: approvedAsk.actionId }
    : invocation.requesterPolicy?.approvedAsk;
  return { ...invocation, requesterPolicy: { actionId: actionId.data, requestId,
    ...(sessionApproval ? { sessionApproval } : {}),
    ...(carriedAsk ? { approvedAsk: carriedAsk } : {}),
    approvalRequired: approval.required || approval.uiConfirmationRequired === true,
    ...(settingsWithheld && settingsVersion !== undefined ? { actionChoices: projectRequesterActionChoicesV1(settings, settingsVersion) } : {}),
    ...(projectRows ? { projectRows } : {}), ...(pluginData?.length ? { pluginData: [...pluginData] } : {}) } };
}

function projectRequesterInvocation(args: RequesterInvocationProjection): ExternalActionRequesterInvocationV1 | null {
  const childReview = readHostReviewedChildPresentUserApprovalV1(args.context, args.actionId);
  const review = childReview ?? args.context.presentUserApproval;
  if (review?.actionId === args.actionId && review.decidingAccountId !== undefined
    && review.decidingAccountId !== args.account.accountId) return null;
  // A plugin child keeps its caller identity. The host's local parent review has no meaning in that requester envelope.
  const reviewedParent = args.context.actionCaller?.kind === 'host' ? readHostReviewedParentV1(args.context) : null;
  const confirmation = !childReview && args.context.presentUserConfirmation?.inputDigest !== undefined
    ? args.context.presentUserConfirmation
    : review?.actionId === args.actionId ? {
      actionId: review.actionId, inputDigest: review.inputDigest, requestId: review.requestId,
      ...(review.reviewDigest ? { reviewDigest: review.reviewDigest } : {}),
      accountId: args.account.accountId, serverId: args.context.serverIdentityId ?? args.account.serverId,
      target: args.target,
    } : undefined;
  const surface = readSessionActionInputAuthorSurfaceV1(args.actionId, args.context);
  const provenance = !args.context.externalActionCredential
    ? projectExternalActionRequesterInvocationContextV1({ ...args.context, surface }, {
      ...(args.context.actionRequestAttributionV1 ? { actionRequestAttributionV1: args.context.actionRequestAttributionV1 } : {}),
      ...(confirmation ? { presentUserConfirmation: confirmation } : {}),
      ...(reviewedParent ? { reviewedParent } : {}),
      ...(args.actionId === SESSION_MESSAGE_SEND_ACTION_ID_V1 && args.context.presentUserSessionSend
        ? { presentUserSessionSend: args.context.presentUserSessionSend } : {}),
      ...(args.actionId === ACTION_INVOKE_ACTION_ID_V1 && args.context.mountedHostedUiAction
        && (args.authentication?.kind ?? 'account') === 'account' ? { mountedHostedUiAction: true } : {}),
      ...(args.actionId === ACTION_INVOKE_ACTION_ID_V1 && args.context.sessionListAccess && args.context.sessionListAccess !== 'mounted_ui'
        ? { sessionListAccess: args.context.sessionListAccess } : {}),
    }) : null;
  if (!provenance) return null;
  const attribution = admitExternalActionRequesterInvocationAttributionV1(provenance, {
    accountId: args.account.accountId, serverIdentityId: args.account.serverIdentityId ?? args.account.serverId,
    authentication: args.authentication ?? { kind: 'account' },
  });
  if (!attribution.ok) return null;
  const { actionRequestId, approvedActionReplay } = args.context;
  if (args.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 && (args.authentication?.kind ?? 'account') === 'account'
    && provenance.authority === 'present_user' && provenance.caller.kind === 'host'
    && actionRequestId && approvedActionReplay?.artifactId && readApprovalReplayAskingSessionV1(args.context, provenance.defaultSessionId)) {
    const { workflowRunWorkCapacityShareV1 } = approvedActionReplay;
    return { ...provenance, requesterPolicy: {
      actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId: actionRequestId, approvalRequired: false,
      approvedAsk: {
        artifactId: approvedActionReplay.artifactId, actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
        ...(workflowRunWorkCapacityShareV1 === undefined ? {} : { workflowRunWorkCapacityShareV1 }),
      },
    } };
  }
  return provenance;
}

/** An Account's private host invocation can retain its own cause, never name another person. */
export function admitExternalActionRequesterInvocationAttributionV1(
  invocation: ExternalActionRequesterInvocationV1 | undefined,
  principal: Readonly<{ accountId: string; serverIdentityId: string; authentication?: Readonly<{ kind: 'account' | 'terminal' }>;
    sessionActionOrigin?: unknown; workflowActionOrigin?: unknown }> | undefined,
  caller: Readonly<{ kind: string }> | undefined = invocation?.caller,
): Readonly<{ ok: true; actionRequestAttributionV1?: ActionRequestAttributionV1 }> | Readonly<{ ok: false }> {
  const cause = invocation?.actionRequestAttributionV1;
  if (!cause) return { ok: true };
  if (!principal || readExternalActionBindingAuthority(principal) !== 'present_user'
    || caller?.kind !== 'host' || cause.requester && (cause.requester.accountId !== principal.accountId
      || cause.requester.serverId !== principal.serverIdentityId)) return { ok: false };
  return { ok: true, actionRequestAttributionV1: materializeActionRequestAttributionV1(cause) };
}
const installationContextRootShape = () => ({
  v: z.literal(1), authorization: z.pipe(ExternalActionExecutionAuthorizationV1Schema, z.transform(value => ({
    v: value.v, token: value.token, binding: value.binding,
  }))),
});
export type WorkflowRunOriginSelectionV1 = Pick<RoleEngineV1, 'agentTargetKey' | 'modelId' | 'providerConnectionId'> & {
  profileId?: string;
  connectedServices?: ConnectedServiceBindingsV2;
  roleIds: string[];
  memoryEnabled?: boolean;
};

/** Choices only. The Run carries the corresponding Roles, Presets and sign-ins separately. */
const WorkflowRunOriginSelectionV1Schema: z.ZodMiniType<WorkflowRunOriginSelectionV1> = lazyZodSchema(() => z.strictObject({
  agentTargetKey: BackendTargetKeyV2Schema.check(z.startsWith('agent:')),
  ...z.pick(RoleEngineV1Schema, { modelId: true, providerConnectionId: true }).shape,
  profileId: z.optional(z.string().check(z.minLength(1))),
  connectedServices: z.optional(ConnectedServiceBindingsV2Schema.check(z.refine(({ bindingsByServiceId }) =>
    Object.values(bindingsByServiceId).every(binding => binding.source === 'connected'
      && (binding.selection === 'profile' || binding.profileId === undefined && binding.appliedProfileId === undefined))))),
  roleIds: z.array(SessionRoleIdV1Schema),
  memoryEnabled: z.optional(z.boolean()),
}));

export const WorkflowRunBirthV1Schema = lazyZodSchema(() => z.strictObject({
  /** Before/After's App identifies the Run these keys were prepared for. Ordinary Workflow starts already declare it. */
  runId: z.optional(WorkflowRunIdV1Schema),
  /** The Run key sealed to the guest's own Account; the Home stores it with the Run. */
  dataEncryptionKey: z.string().check(z.refine(value => readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG)),
  runDataKey: z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32)),
  /** Carried into already sealed workflow custody after opening the guest's start. */
  guestWorkKey: z.optional(z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32))),
  originSelection: z.optional(WorkflowRunOriginSelectionV1Schema),
  /** The guest's start limits, read on their own device; the other computer can't open their Settings. */
  launchFacts: WorkflowMaterializationLaunchFactsSchema,
  codingPromptBehaviorV1: z.optional(CodingPromptBehaviorV1Schema),
  brokerRefresh: z.optional(BrokerRunCredentialRefreshV1Schema),
  signIns: z.optional(WorkflowRunSignInsV1Schema.check(z.refine(signIns =>
    signIns.teamConnectedAccount === undefined && signIns.teamModel === undefined
    && (signIns.startEnvironments === undefined || typeof signIns.startEnvironments === 'string')))),
  /** Presets selected by this start's steps, opened on the requester's device. */
  launchProfiles: z.optional(z.array(RestrictedStartLaunchProfileV1Schema)),
  jobPresetWorkSettings: z.optional(WorkflowJobPresetWorkSettingsV1Schema),
  /** Custom Action policies chosen for this Run and opened on the requester's device. */
  approvalProfiles: z.optional(z.array(SessionApprovalProfilePolicyV1Schema)),
  /** Only the existing Discussion this composed Review uses. */
  reviewKey: z.optional(WorkflowRunReviewKeyV1Schema),
  startChoicesReceipt: z.optional(z.string().check(z.base64())),
  /** The Roles its steps name; the other computer can't open this Account. */
  roles: z.optional(RequesterRolesV1Schema),
  /** The guest's own rules before and after a Session starts. Their conditions are sealed for the guest's devices only. */
  sessionStartRules: z.optional(z.array(OpenedActionTriggerV1Schema)),
  /** Keys of the guest's own Sessions that this start names and that run on this same computer. */
  namedSessions: z.optional(z.array(z.strictObject({ sessionId: z.string().check(z.minLength(1)),
    dataKey: z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32)) }))),
  /** What this Run's questions to the guest are sealed with. The Run's Team never gets it, and it opens no other Run's questions. */
  questionKey: z.optional(z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32))),
}));
export type WorkflowRunBirthV1 = Readonly<z.infer<typeof WorkflowRunBirthV1Schema>>;

export function readWorkflowRunLaunchProfileV1(birth: Pick<WorkflowRunBirthV1, 'launchProfiles'> | undefined, profileId: string) {
  return birth?.launchProfiles?.find(profile => profile.id === profileId) ?? null;
}

const WorkflowReplaySourceKeyV1Schema = lazyZodSchema(() => z.strictObject({
  runId: WorkflowRunIdV1Schema,
  runDataKey: z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32)),
}));
export type WorkflowReplaySourceKeyV1 = Readonly<z.infer<typeof WorkflowReplaySourceKeyV1Schema>>;

const RestrictedWorkflowBirthV1Schema = lazyZodSchema(() => z.strictObject({
  birth: z.extend(WorkflowRunBirthV1Schema, { reviewKey: z.optional(ReviewRunKeyV1Schema) }),
  accountXWingPublicKey: RequesterBootstrapPublicKeyV1Schema,
  accountXWingPublicKeyFingerprint: ContentPublicKeyFingerprintSchema,
  stepApprovalAccountMlDsa65Pk: z.optional(z.string()),
  sources: z.optional(z.array(WorkflowRunSavedSourceV1Schema)),
  replaySourceKey: z.optional(WorkflowReplaySourceKeyV1Schema),
}).check(z.refine(({ birth: { signIns } }) => signIns?.reviewChoicesReceipt === undefined)));
export type RestrictedWorkflowBirthV1 = Readonly<z.infer<typeof RestrictedWorkflowBirthV1Schema>>;

const reviewDataKeyShape = () => ({
  dataEncryptionKey: z.string().check(z.refine(value => readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG)),
  reviewDataKey: z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32)),
});
const RestrictedReviewBirthV1Schema = lazyZodSchema(() => z.strictObject({
  ...reviewDataKeyShape(), recipientFingerprint: ContentPublicKeyFingerprintSchema,
  codingPromptBehaviorV1: z.optional(CodingPromptBehaviorV1Schema),
  documentEdition: z.optional(ReviewDocumentEditionV1Schema),
}));
/** One Discussion's key for the Review that runs on the other computer; it counts for this Discussion only. */
export const ReviewRunKeyV1Schema = lazyZodSchema(() => z.strictObject({
  discussionId: z.string().check(z.minLength(1)), ...reviewDataKeyShape(),
}));
export type ReviewRunKeyV1 = Readonly<z.infer<typeof ReviewRunKeyV1Schema>>;

/** A comparison may carry the Review owner's copy for the guest in its signed Workflow start. */
export const WorkflowRunReviewKeyV1Schema = lazyZodSchema(() => z.extend(ReviewRunKeyV1Schema, {
  dataEncryptionKey: z.string().check(z.refine(value => {
    const tag = readEncryptedDataKeyEnvelopeV1Base64Tag(value);
    return tag === ENCRYPTED_DATA_KEY_SELF_TAG || tag === ENCRYPTED_DATA_KEY_OTHER_TAG;
  })),
}));

/** The value a person sends for one requested secret. It names no request: the signed decision it travels with does. */
const RequestedSecretAnswerV1Schema = lazyZodSchema(() => {
  const value = z.string().check(z.minLength(1));
  return z.union([
    z.strictObject({ value }),
    z.strictObject({ kind: z.literal('browser_fill'), value,
      artifactId: z.string().check(z.minLength(1)), requestId: z.string().check(z.minLength(1)),
      request: RunBrowserSecretFillRequestV1Schema }),
  ]);
});
export type RequestedSecretAnswerV1 = z.infer<typeof RequestedSecretAnswerV1Schema>;

function admitsMachineSetupRequesterPresetV1({ authorization: { binding }, machineSetupPreset }: Readonly<{
  authorization: Pick<ExternalActionExecutionAuthorizationV1, 'binding'>; machineSetupPreset?: MachineSetupRequesterPresetV1 | undefined;
}>): boolean {
  return !machineSetupPreset || binding.accountEncryptionMode === 'e2ee' && binding.accountId !== binding.custodianAccountId
    && binding.target.kind === 'machine' && !binding.restrictedTarget
    && (binding.actionId === MACHINE_SETUP_PLAN_ACTION_ID_V1 || binding.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1);
}

/** One Sync link's rows travel only for an encrypted person whose link runs on another person's computer. */
function admitsWorkspaceSyncRowsV1({ authorization: { binding }, workspaceSyncRows }: Readonly<{
  authorization: Pick<ExternalActionExecutionAuthorizationV1, 'binding'>; workspaceSyncRows?: WorkspaceSyncRequestRowsV1 | undefined;
}>): boolean {
  return !workspaceSyncRows || binding.accountEncryptionMode === 'e2ee'
    && (readsWorkspaceSyncRequestRowsV1(binding.actionId) && binding.accountId !== binding.custodianAccountId
      || isProjectWorkspaceSyncOpenActionV1(binding.actionId) && binding.workspaceSyncAdmission !== undefined);
}
function admitsScopedReviewRunnerV1(binding: ExternalActionExecutionAuthorizationV1['binding'], roles: RequesterRolesV1): boolean {
  return (binding.target.kind === 'machine' || readRestrictedReviewTurnBindingV1(binding) !== undefined)
    && binding.accountEncryptionMode === 'e2ee'
    && (binding.accountId !== binding.custodianAccountId || binding.restrictedTarget === true && binding.restrictedReviewStartCodec === true)
    && !binding.sessionActionOrigin && !binding.sessionActionSource && !binding.workflowActionOrigin
    && listRequesterRoleIdsV1(roles).every(id => id === resolveExecutionRunImplicitRoleIdV1('review'));
}

/** An opened shared model travels only with the signed start that names exactly it, and only for that start's person. */
function carriesRequesterRunTeamModelV1(binding: ExternalActionExecutionAuthorizationV1['binding'],
  runSignIns: WorkflowRunSignInsV1 | undefined, startsRun: boolean): boolean {
  const signed = startsRun ? binding.requesterRunTeamModel : undefined;
  const sent = runSignIns?.teamModel;
  if (!signed || !sent) return !signed && !sent;
  return sameStrictJsonValue(sent.selection, signed.selection)
    && sent.payload.recipientAccountId === binding.accountId && sent.payload.homeServerIdentityId === binding.serverIdentityId;
}

/** The opened Direct models of a Workflow's steps are exactly those its signed start names, opened for that requester. */
function carriesWorkflowTeamModelsV1(binding: ExternalActionExecutionAuthorizationV1['binding'],
  signIns: WorkflowRunSignInsV1 | undefined): boolean {
  const signed = binding.workflowRequesterConfirmation?.lentTeamModels?.filter(model => model.deliveryMode === 'direct') ?? [];
  const sent = signIns?.teamModels ?? [];
  return sent.length === signed.length && signed.every(model => sent.some(({ selection, payload }) => sameStrictJsonValue(selection, model)
    && payload.recipientAccountId === binding.accountId && payload.homeServerIdentityId === binding.serverIdentityId));
}

const RequesterAccountContextPlaintextV1Schema = lazyZodSchema(() => z.strictObject({
  ...installationContextRootShape(),
  purpose: RequesterAccountContextPurposeV1Schema, credentials: SessionRequesterBootstrapCredentialsV1Schema,
  invocation: z.optional(ExternalActionRequesterInvocationV1Schema),
  accountKeyProof: z.optional(RequesterAccountKeyProofV1Schema),
  guestWorkKey: z.optional(z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32))),
  guestWorkProofs: z.optional(ScopedWorkProofsV1Schema),
  workflowRunBirth: z.optional(WorkflowRunBirthV1Schema),
  /** The owner's device opens this one source Run for the signed rerun. Custody keeps only the new Run's birth. */
  workflowReplaySourceKey: z.optional(WorkflowReplaySourceKeyV1Schema),
  /** Only this start reads them; the accepted Run then holds its own copy. */
  workflowRunSources: z.optional(z.array(WorkflowRunSavedSourceV1Schema)),
  /** The accounts an encrypted guest's device lends one background Run, and their default for its Agent. */
  runSignIns: z.optional(WorkflowRunSignInsV1Schema),
  reviewRunKey: z.optional(ReviewRunKeyV1Schema),
  reviewRoles: z.optional(RequesterRolesV1Schema),
  machineSetupPreset: z.optional(MachineSetupRequesterPresetV1Schema),
  /** The one Sync link this Action is about, opened by an encrypted guest's own device. */
  workspaceSyncRows: z.optional(WorkspaceSyncRequestRowsV1Schema),
  workspaceSyncOpenInput: z.optional(OpenProjectInputV1Schema),
  /** Never an Action input: whoever records or answers with the decision doesn't have it. */
  secretAnswer: z.optional(RequestedSecretAnswerV1Schema),
}).check(z.refine(({ authorization }) => !readRestrictedRequesterAccountRefusalV1(authorization.binding, 'account_credentials'),
  { message: 'This Action binding cannot carry requester Account credentials' }),
z.refine(({ authorization, purpose, workflowRunBirth }) =>
  carriesWorkflowRunBirthV1(authorization.binding, purpose.kind) === (workflowRunBirth !== undefined)),
z.refine(({ authorization: { binding }, workflowRunBirth }) => !workflowRunBirth
  || (binding.actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1
    ? workflowRunBirth.runId === readWorkflowStartRunIdV1(binding)
    : workflowRunBirth.runId === undefined), { message: 'A comparison birth binds the Run of its signed request' }),
z.refine(({ authorization: { binding }, workflowRunBirth }) =>
  workflowRunBirth?.reviewKey === undefined || binding.actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1
    || ReviewRunKeyV1Schema.safeParse(workflowRunBirth.reviewKey).success),
z.refine(({ workflowRunSources, workflowRunBirth }) => !workflowRunSources || workflowRunBirth !== undefined),
z.refine(({ authorization: { binding }, workflowReplaySourceKey, workflowRunBirth }) => !workflowReplaySourceKey
  || workflowRunBirth !== undefined && binding.workflowRequesterConfirmation !== undefined
    && binding.accountId !== binding.custodianAccountId
    && workflowReplaySourceKey.runId !== binding.workflowRequesterConfirmation.runId),
z.refine(({ authorization: { binding }, purpose, runSignIns, workflowRunBirth, reviewRunKey, reviewRoles }) => {
  const selected = runSignIns?.teamConnectedAccount;
  const allowsGuestSignIns = purpose.kind === 'external_action' && startsEncryptedForeignRunV1(binding);
  const allowsReviewContinuationKey = purpose.kind === 'external_action' && binding.actionId === 'execution.run.action'
    && binding.target.kind === 'machine' && binding.accountEncryptionMode === 'e2ee' && binding.accountId !== binding.custodianAccountId
    && !binding.restrictedTarget;
  if (reviewRunKey && !allowsGuestSignIns && !allowsReviewContinuationKey) return false;
  if (reviewRoles && (!allowsGuestSignIns || !reviewRunKey || !runSignIns || binding.restrictedTarget
    || binding.actionId !== REVIEW_NEW_ROUND_ACTION_ID_V1 || !admitsScopedReviewRunnerV1(binding, reviewRoles))) return false;
  if (!carriesRequesterRunTeamModelV1(binding, runSignIns, purpose.kind === 'external_action')) return false;
  if (!carriesWorkflowTeamModelsV1(binding, runSignIns ?? workflowRunBirth?.signIns)) return false;
  if (purpose.kind === 'external_action' && binding.requesterRunTeamCredential) {
    return selected !== undefined && sameStrictJsonValue(selected.selection, binding.requesterRunTeamCredential.selection)
      && selected.payload.recipientAccountId === binding.accountId && selected.payload.homeServerIdentityId === binding.serverIdentityId
      && runSignIns?.accounts.length === 0 && Object.keys(runSignIns.defaultsByAgentTargetKey).length === 0
      && !runSignIns.pools?.length;
  }
  return !selected && (!runSignIns || allowsGuestSignIns);
}),
z.refine(plaintext => !plaintext.machineSetupPreset
  || plaintext.purpose.kind === 'external_action' && admitsMachineSetupRequesterPresetV1(plaintext)),
z.refine(admitsWorkspaceSyncRowsV1),
z.refine(({ authorization: { binding }, purpose, secretAnswer }) => !secretAnswer || purpose.kind === 'external_action'
  && binding.actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1
  && ('kind' in secretAnswer || binding.accountId !== binding.custodianAccountId)),
z.refine(({ credentials, workflowRunBirth }) => !workflowRunBirth || credentials.accountXWingPublicKey !== undefined)));
const invocationTransportBindingShape = () => ({
  serverIdentityId: z.string(), accountId: z.string(), machineId: z.string(), installationId: z.string(),
  requestId: z.string(), requestEnvelopeDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)),
});
const ExternalActionInvocationTransportKeyV1Schema = lazyZodSchema(() => {
  const key = z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32));
  return z.discriminatedUnion('kind', [
    z.strictObject({
      v: z.literal(1), kind: z.literal('external_action_invocation_key'),
      binding: z.strictObject({ ...invocationTransportBindingShape(), workflowRunId: z.optional(z.string()) }),
      transportKey: key,
    }),
    z.strictObject({
      v: z.literal(1), kind: z.literal('external_action_token_session_invocation_key'),
      binding: z.strictObject({ ...invocationTransportBindingShape(),
        credentialId: z.string(), actionId: z.string(), sessionId: z.string(),
      }),
      transportKey: key, sessionDataKey: z.optional(key),
    }),
  ]);
});
const RestrictedSessionBirthV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: asProtocolZod<string, string>(SessionIdSchema),
  ownerMetadata: SessionOwnerMetadataEnvelopeV1Schema.check(z.refine(value => value.t === 'encrypted')),
  dataEncryptionKey: z.string().check(z.refine(value => readEncryptedDataKeyEnvelopeV1Base64Tag(value) === ENCRYPTED_DATA_KEY_SELF_TAG)),
  sessionDataKey: z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32)),
  /** The person's sign-in for a computer with Full access. It opens nothing: no Account key ever travels here. */
  credentials: z.optional(SessionRequesterBootstrapCredentialsV1Schema),
}));
export type RestrictedSessionBirthV1 = Readonly<z.infer<typeof RestrictedSessionBirthV1Schema>>;

export type RestrictedReviewBirthV1 = Readonly<z.infer<typeof RestrictedReviewBirthV1Schema>>;

/** Bind the self-sealed Review key to the Home's current proof for the same local Account root. */
export async function sealRestrictedReviewBirthV1(input: Readonly<{
  accountId: string;
  homeId: string;
  contentRoot: Uint8Array;
  dataKey: Uint8Array;
  currentness: Pick<AccountEncryptionCurrentnessResponse, 'mode' | 'recipientEnvelopeReadiness' | 'signedXWingRecipient'>;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<RestrictedReviewBirthV1> {
  const { accountId, homeId, contentRoot, dataKey, currentness, randomBytes } = input;
  const signedXWingRecipient = requireAccountSealCurrentnessProofV1(currentness);
  const xWingPublicKey = await deriveAccountXWingDraft11PublicKey(contentRoot);
  const { recipient } = await requireOwnAccountSealRecipientV1({ signedXWingRecipient, homeId, own: { accountId, xWingPublicKey } });
  return {
    reviewDataKey: encodeBase64(dataKey),
    dataEncryptionKey: encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'review', contentRoot, dataKey, randomBytes })),
    recipientFingerprint: recipient.bindingFingerprint,
  };
}

const ManagedControllerCodecPlaintextV1Schema = lazyZodSchema(() => z.strictObject({
  ...installationContextRootShape(), purpose: z.strictObject({ kind: z.literal('managed_controller_codec') }),
  codec: z.strictObject({ machineKey: z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32)) }),
  accountKeyProof: z.optional(RequesterAccountKeyProofV1Schema),
  guestWorkProofs: z.optional(ScopedWorkProofsV1Schema),
  guestWorkKey: z.optional(z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32))),
  invocation: z.optional(ExternalActionRequesterInvocationV1Schema),
  machineSetupAppBlockIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
  telemetryEnvironmentContentKey: z.optional(z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32))),
  restrictedSessionBirth: z.optional(RestrictedSessionBirthV1Schema),
  restrictedReviewBirth: z.optional(RestrictedReviewBirthV1Schema),
  reviewRunKey: z.optional(ReviewRunKeyV1Schema),
  restrictedWorkflowBirth: z.optional(RestrictedWorkflowBirthV1Schema),
  backgroundStartMode: z.optional(z.literal('plain')),
  runSignIns: z.optional(WorkflowRunSignInsV1Schema),
  reviewRoles: z.optional(RequesterRolesV1Schema),
  startValues: z.optional(RestrictedSessionStartValuesV1Schema),
  workspaceSyncRows: z.optional(WorkspaceSyncRequestRowsV1Schema),
}).check(z.refine(admitsWorkspaceSyncRowsV1), z.refine(({ authorization: { binding }, restrictedWorkflowBirth }) =>
  (isRestrictedWorkflowStartBindingV1(binding) && binding.accountEncryptionMode === 'e2ee') === (restrictedWorkflowBirth !== undefined)),
z.refine(({ authorization: { binding }, restrictedReviewBirth, reviewRunKey }) => {
  if ((binding.restrictedReviewStartCodec === true && binding.actionId === REVIEW_START_ACTION_ID_V1)
    !== (restrictedReviewBirth !== undefined)) return false;
  const turn = readRestrictedReviewTurnBindingV1(binding);
  if (turn ? reviewRunKey?.discussionId !== turn.reviewId : reviewRunKey !== undefined) return false;
  if (!restrictedReviewBirth) return true;
  const { documentEdition } = restrictedReviewBirth;
  const { reviewDocumentSubject } = binding;
  return reviewDocumentSubject
    ? documentEdition?.ref.artifactId === reviewDocumentSubject.artifactId
      && documentEdition.ref.serverId === binding.serverIdentityId
      && documentEdition.revision.bodyVersion === reviewDocumentSubject.bodyVersion
    : documentEdition === undefined;
}),
z.refine(({ authorization: { binding }, backgroundStartMode, accountKeyProof, guestWorkProofs, guestWorkKey, runSignIns }) =>
  (backgroundStartMode === 'plain') === isPlainRestrictedBackgroundStartBindingV1(binding)
    && (backgroundStartMode !== 'plain' || (runSignIns !== undefined
      && accountKeyProof === undefined && guestWorkProofs === undefined && guestWorkKey === undefined))),
z.refine(({ authorization: { binding }, runSignIns }) => carriesRequesterRunTeamModelV1(binding, runSignIns, true)),
z.refine(({ authorization: { binding }, runSignIns, restrictedWorkflowBirth }) =>
  carriesWorkflowTeamModelsV1(binding, runSignIns ?? restrictedWorkflowBirth?.birth.signIns)),
z.refine(({ authorization: { binding }, restrictedReviewBirth, runSignIns, reviewRoles, backgroundStartMode }) =>
  readRestrictedReviewTurnBindingV1(binding)
    ? runSignIns !== undefined && runSignIns.workflowRoles === undefined && reviewRoles !== undefined && admitsScopedReviewRunnerV1(binding, reviewRoles)
  : runSignIns === undefined && reviewRoles === undefined
  || backgroundStartMode === 'plain' && reviewRoles === undefined
    && (runSignIns?.workflowRoles === undefined || isRestrictedWorkflowStartBindingV1(binding))
  || reviewRoles === undefined && runSignIns?.workflowRoles === undefined
    && (binding.actionId === EXECUTION_RUN_START_ACTION_ID_V1
      || binding.actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1 && binding.restrictedRunResume === true)
    && binding.accountEncryptionMode === 'e2ee' && isScopedDetachedRunBindingV1(binding)
  || runSignIns !== undefined && runSignIns.workflowRoles === undefined && reviewRoles !== undefined && restrictedReviewBirth !== undefined
    && binding.actionId === REVIEW_START_ACTION_ID_V1 && admitsScopedReviewRunnerV1(binding, reviewRoles)),
z.refine(({ authorization, restrictedSessionBirth }) =>
  (authorization.binding.restrictedSessionSpawnCodec === true) === (restrictedSessionBirth !== undefined)),
z.refine(({ authorization, restrictedSessionBirth }) => !restrictedSessionBirth
  || (authorization.binding.sealsRequesterSignIn === true) === (restrictedSessionBirth.credentials !== undefined)),
z.refine(({ restrictedSessionBirth, startValues }) => startValues === undefined || restrictedSessionBirth !== undefined
  && (!startValues.bringsCrewStarts || restrictedSessionBirth.credentials !== undefined)
  && (startValues.roles === undefined || restrictedSessionBirth.credentials !== undefined
    // Without that person's sign-in, at most the one Role the Session starts with.
    || listRequesterRoleIdsV1(startValues.roles).length <= 1)),
z.refine(({ authorization, telemetryEnvironmentContentKey }) => telemetryEnvironmentContentKey === undefined
  || isTelemetryCollectorKeyPinRequiredV1(authorization.binding) && readTelemetryEnvironmentContentV1(authorization.binding) !== undefined),
z.refine(plaintext => plaintext.machineSetupAppBlockIds === undefined
  || (plaintext.authorization.binding.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1
    && plaintext.authorization.binding.workflowActionOrigin !== undefined))));
const ManagedCreationCodecPlaintextV1Schema = lazyZodSchema(() => z.strictObject({
  ...installationContextRootShape(),
  invocation: z.optional(ExternalActionRequesterInvocationV1Schema),
  /** Existing parent facts; meaningful only after the source-signed domain continuation is admitted. */
  reviewedParent: z.optional(HostReviewedParentV1Schema),
  sessionCreationTag: z.optional(SessionCreationTagV1Schema),
  purpose: z.strictObject({ kind: z.literal('managed_creation_codec'),
    actionId: z.enum(MANAGED_MACHINE_CREATION_CHILD_ACTION_IDS_V1),
    continuation: ExternalActionManagedContinuationV1Schema,
    recipient: z.strictObject({ machineId: z.string().check(z.minLength(1)), installationId: z.string().check(z.minLength(1)) }),
    requestEnvelopeDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)),
  }),
  codec: z.optional(z.strictObject({ machineKey: z.string().check(z.base64(), z.refine(value => decodeBase64(value).length === 32)) })),
}));
const RetainedCheckoutTeardownDataV1Schema = lazyZodSchema(() => z.strictObject({
  project: QualifiedProjectTrustProjectV1Schema,
  organization: z.nullable(z.strictObject({ key: ProjectAccountOrganizationKeyV1Schema, value: ProjectAccountOrganizationV1Schema })),
  acceptedSetup: z.strictObject({ ...ProjectSetupContentV1Schema.shape, kind: z.literal('ready') }),
  trust: z.nullable(z.strictObject({ reviewedEffectDigest: z.string().check(z.minLength(1)) })),
  selectedEnvironment: z.record(z.string(), z.string()),
}));
export type RetainedCheckoutTeardownDataV1 = z.infer<typeof RetainedCheckoutTeardownDataV1Schema>;

const RetainedCheckoutTeardownPlaintextV1Schema = lazyZodSchema(() => z.strictObject({
  ...installationContextRootShape(),
  purpose: z.strictObject({ kind: z.literal('retained_checkout_teardown'),
    recipient: z.strictObject({ machineId: z.string().check(z.minLength(1)), installationId: z.string().check(z.minLength(1)) }),
    requestDigest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)),
  }),
  data: z.nullable(RetainedCheckoutTeardownDataV1Schema),
}));
const RestrictedCopyReceiverInstallationV1Schema = lazyZodSchema(() => z.strictObject({
  ...MachineInstallationPublicIdentityV1Schema.shape,
  installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
}));
export type RestrictedCopyReceiverInstallationV1 = z.infer<typeof RestrictedCopyReceiverInstallationV1Schema>;

const RestrictedCopyRowsV1Schema = lazyZodSchema(() => WorkspaceSyncRequestRowsV1Schema.check(z.refine(rows => rows.relationship === undefined)));
type RestrictedCopyPlaintextRoot = Readonly<{
  v: 1;
  authorization: Pick<ExternalActionExecutionAuthorizationV1, 'v' | 'token' | 'binding'>;
}>;
type RestrictedCopyReceiverPlaintext = RestrictedCopyPlaintextRoot & Readonly<{
  purpose: { kind: 'external_action' };
  restrictedCopy: { rows: WorkspaceSyncRequestRowsV1; source: z.infer<typeof SessionRequesterInstallationSealedBootstrapV1Schema> };
}>;
type RestrictedCopySourcePlaintext = RestrictedCopyPlaintextRoot & Readonly<{
  purpose: z.infer<typeof RequesterAccountContextPurposeV1Schema>;
  restrictedCopySource: { rows: WorkspaceSyncRequestRowsV1; receivingInstallation: RestrictedCopyReceiverInstallationV1; accountKeyProof?: RequesterAccountKeyProofV1 };
}>;
const RestrictedCopyReceiverPlaintextV1Schema: z.ZodMiniType<RestrictedCopyReceiverPlaintext> = lazyZodSchema(() => z.strictObject({
  ...installationContextRootShape(),
  purpose: z.strictObject({ kind: z.literal('external_action') }),
  restrictedCopy: z.strictObject({ rows: RestrictedCopyRowsV1Schema, source: SessionRequesterInstallationSealedBootstrapV1Schema }),
}));
const RestrictedCopySourcePlaintextV1Schema: z.ZodMiniType<RestrictedCopySourcePlaintext> = lazyZodSchema(() => z.strictObject({
  ...installationContextRootShape(),
  purpose: RequesterAccountContextPurposeV1Schema,
  restrictedCopySource: z.strictObject({
    rows: RestrictedCopyRowsV1Schema, receivingInstallation: RestrictedCopyReceiverInstallationV1Schema,
    accountKeyProof: z.optional(RequesterAccountKeyProofV1Schema),
  }),
}));
const SessionStartCopySourcePlaintextV1Schema = lazyZodSchema(() => z.strictObject({
  ...installationContextRootShape(),
  purpose: z.strictObject({ kind: z.literal('session_start_copy_source') }),
  scope: SessionStartCopySourceV1Schema,
  receivingInstallation: RestrictedCopyReceiverInstallationV1Schema,
  accountKeyProof: z.optional(RequesterAccountKeyProofV1Schema),
}));

const InstallationContextPlaintextV1Schema = lazyZodSchema(() => z.union([
  RequesterAccountContextPlaintextV1Schema, ManagedControllerCodecPlaintextV1Schema, ManagedCreationCodecPlaintextV1Schema,
  RetainedCheckoutTeardownPlaintextV1Schema, RestrictedCopyReceiverPlaintextV1Schema, RestrictedCopySourcePlaintextV1Schema,
  SessionStartCopySourcePlaintextV1Schema,
]));

/** The recipient's keys are for the sender alone; the receiver gets the authorization without them. */
function parseSentAuthorization(value: ExternalActionExecutionAuthorizationV1): ExternalActionExecutionAuthorizationV1 {
  const { installationRecipient: _recipient, ...authorization } = ExternalActionExecutionAuthorizationV1Schema.parse(value);
  return authorization;
}

type RetainedCheckoutTeardownRoute = Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  routing: WorkspaceSyncSourceWriterTargetRoutingV1;
  request: WorkspaceSyncCommittedCopyTargetV1;
  machineId: string;
  installationId: string;
}>;

function retainedCheckoutTeardownPurpose(input: RetainedCheckoutTeardownRoute) {
  const routing = WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse(input.routing);
  const request = WorkspaceSyncCommittedCopyTargetV1Schema.parse(input.request);
  if (routing.target.phase !== 'remove' || routing.target.targetMachineId !== input.machineId
    || !doesWorkspaceSyncCopyRetirementRequestMatchV1(input.authorization, routing, request)) return null;
  return { kind: 'retained_checkout_teardown' as const, recipient: { machineId: input.machineId, installationId: input.installationId },
    requestDigest: computeCanonicalDomainSeparatedDigest('happier-retained-checkout-teardown-v1', [
      createCanonicalJsonSigningInput(routing), createCanonicalJsonSigningInput(request),
    ]) };
}

/** The signed SOURCE RPC authenticates the exact operation; this box grants only its selected Project data. */
export function sealRetainedCheckoutTeardownV1(input: RetainedCheckoutTeardownRoute & InstallationRecipientV1 & Readonly<{
  data: RetainedCheckoutTeardownDataV1 | null;
  executorKeyPin?: InstallationKeyPinV1 | null;
  randomBytes(length: number): Uint8Array;
}>): ExternalActionExecutionAuthorizationV1 {
  const authorization = parseSentAuthorization(input.authorization);
  const purpose = retainedCheckoutTeardownPurpose({ ...input, authorization });
  if (!purpose) throw new Error('retained_checkout_teardown_root_mismatch');
  const plaintext = RetainedCheckoutTeardownPlaintextV1Schema.parse({ v: 1,
    authorization: { v: authorization.v, token: authorization.token, binding: authorization.binding },
    purpose, data: input.data });
  return { ...authorization, requesterAccountContext: sealInstallationContext({ ...input, plaintext,
    context: authorizationBoxContextV1(authorization), accountEncryptionMode: authorization.binding.accountEncryptionMode }) };
}

/** Call only after admitting the SOURCE signature and exact writer target route. */
export function openRetainedCheckoutTeardownV1(input: RetainedCheckoutTeardownRoute & Readonly<{
  installationXWing: InstallationXWingOpenerV1;
}>): Readonly<{ data: RetainedCheckoutTeardownDataV1 | null }> | null {
  try {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(input.authorization);
    const sealed = authorization.requesterAccountContext;
    const purpose = retainedCheckoutTeardownPurpose({ ...input, authorization });
    if (!sealed || sealed.installationId !== input.installationId || !purpose) return null;
    const plaintext = openInstallationSealedContext(sealed, authorizationBoxContextV1(authorization), input.installationXWing);
    if (!plaintext || !('data' in plaintext)
      || createCanonicalJsonSigningInput(plaintext.authorization) !== createCanonicalJsonSigningInput({
        v: authorization.v, token: authorization.token, binding: authorization.binding,
      }) || createCanonicalJsonSigningInput(plaintext.purpose) !== createCanonicalJsonSigningInput(purpose)) return null;
    const { data } = plaintext;
    if (data && (data.project.serverId !== authorization.binding.serverIdentityId
      || data.organization && (data.organization.key.serverId !== data.project.serverId
        || data.organization.key.projectKey !== data.project.projectId))) return null;
    return { data };
  } catch { return null; }
}

/** Nested purpose discriminants select an already parsed closed context arm. */
function hasManagedCodecPurpose<Kind extends 'managed_creation_codec' | 'managed_controller_codec'>(
  value: z.infer<typeof InstallationContextPlaintextV1Schema>, kind: Kind,
): value is Extract<z.infer<typeof InstallationContextPlaintextV1Schema>, { purpose: { kind: Kind } }> {
  return value.purpose.kind === kind;
}

type SealManagedCreationActionCodecInput = Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  actionId: typeof MANAGED_MACHINE_CREATION_CHILD_ACTION_IDS_V1[number];
  invocation?: ExternalActionRequesterInvocationV1;
  reviewedParent?: HostReviewedParentV1;
  sessionCreationTag?: SessionCreationTagV1;
  continuation: Pick<z.infer<typeof ExternalActionManagedContinuationV1Schema>, 'managedId' | 'creationRequestId' | 'expectedIntentRevision'>;
  envelope: ExternalActionRequestEnvelope;
  recipient: z.infer<typeof ManagedEnrollmentInstallationV1Schema>;
  kem: XWingDraft11Kem;
  material?: Readonly<{ type: 'dataKey'; machineKey: Uint8Array }>;
  executorKeyPin?: InstallationKeyPinV1 | null;
  randomBytes(length: number): Uint8Array;
}>;

/** Who manages the new computer: the one that signed its creation, or nobody when the Home makes a preset's computer itself. */
export function readManagedCreationControllerV1(root: ExternalActionExecutionAuthorizationV1['binding']) {
  return isSessionPresetMadeByHomeV1(root.sessionPresetAcquisition) ? undefined
    : { machineId: root.machineId, installationId: root.installationId };
}

/** One value for the sender, the Home and the new computer. */
export function projectManagedCreationContinuationV1(root: ExternalActionExecutionAuthorizationV1['binding'],
  continuation: SealManagedCreationActionCodecInput['continuation']): z.infer<typeof ExternalActionManagedContinuationV1Schema> {
  const controller = readManagedCreationControllerV1(root);
  return { managedId: continuation.managedId, creationRequestId: continuation.creationRequestId,
    expectedIntentRevision: continuation.expectedIntentRevision, ...(controller ? { controller } : {}),
    acquireRequestEnvelopeDigest: root.requestEnvelopeDigest };
}

/** The existing source signature, not recipient encryption, authenticates this continuation. */
export function sealManagedCreationActionCodecV1(input: SealManagedCreationActionCodecInput & Readonly<{ envelope: ExternalActionRequestEnvelopeV2 }>): ExternalActionRequestEnvelopeV2;
export function sealManagedCreationActionCodecV1(input: SealManagedCreationActionCodecInput): ExternalActionRequestEnvelope;
export function sealManagedCreationActionCodecV1(input: SealManagedCreationActionCodecInput): ExternalActionRequestEnvelope {
  const authorization = parseSentAuthorization(input.authorization);
  const root = authorization.binding;
  const recipient = ManagedEnrollmentInstallationV1Schema.parse(input.recipient);
  const envelope = ExternalActionRequestEnvelopeSchema.parse(input.envelope);
  const needsCodecMaterial = root.accountEncryptionMode === 'e2ee' && root.accountId !== root.custodianAccountId;
  const continuesSession = root.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && input.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
  if (!isManagedCreationCodecParent(root, input.actionId) || envelope.managedCreationCodec
    || envelope.target?.kind !== 'machine' || envelope.target.machineId !== recipient.machineId
    || envelope.requestId !== root.requestId
    || (root.actionId === 'machines.managed.acquire' || root.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1)
      && input.continuation.creationRequestId !== root.requestId
    || continuesSession !== (input.sessionCreationTag !== undefined)
    || !root.accountEncryptionMode || !isExternalActionRequestVersionAllowedForAccountModeV1({ accountEncryptionMode: root.accountEncryptionMode, envelopeVersion: envelope.v })
    || needsCodecMaterial && !input.material)
    throw new Error('managed_creation_codec_root_mismatch');
  const plaintext = ManagedCreationCodecPlaintextV1Schema.parse({ v: 1, authorization,
    ...(input.invocation ? { invocation: input.invocation } : {}),
    ...(input.reviewedParent ? { reviewedParent: input.reviewedParent } : {}),
    ...(input.sessionCreationTag ? { sessionCreationTag: input.sessionCreationTag } : {}),
    purpose: { kind: 'managed_creation_codec', actionId: input.actionId,
      continuation: projectManagedCreationContinuationV1(root, input.continuation),
      recipient: { machineId: recipient.machineId, installationId: recipient.installationId },
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
    ...(needsCodecMaterial ? { codec: { machineKey: encodeBase64(input.material!.machineKey) } } : {}) });
  return { ...envelope, managedCreationCodec: sealInstallationContext({ plaintext, installationId: recipient.installationId,
    context: managedCreationBoxContextV1(plaintext.purpose),
    installationMlDsa65PublicKey: decodeBase64(recipient.installationMlDsa65PublicKey, 'base64url'),
    installationXWing: { publicKey: decodeBase64(recipient.installationXWingPublicKey, 'base64url'), kem: input.kem },
    randomBytes: input.randomBytes,
    machineId: recipient.machineId, accountEncryptionMode: root.accountEncryptionMode, executorKeyPin: input.executorKeyPin }) };
}

function isManagedCreationCodecParent(root: ExternalActionExecutionAuthorizationV1['binding'], actionId: string) {
  return 'authentication' in root && (root.accountEncryptionMode === 'plain' || root.accountEncryptionMode === 'e2ee')
    && root.target.kind === 'machine' && root.target.machineId === root.machineId
    && (root.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || root.sessionPresetAcquisition?.admission !== undefined)
    && isManagedCreationContinuationRootV1(root.actionId, actionId);
}

/** Called only after Home verifies the child root; no Account credentials are recovered. */
type OpenManagedCreationActionCodecInput = Readonly<{
  authorization: unknown; envelope: ExternalActionRequestEnvelope;
  machineId: string; installationId: string; serverIdentityId: string; installationXWing: InstallationXWingOpenerV1;
}>;
export function openManagedCreationActionCodecV1(input: OpenManagedCreationActionCodecInput & Readonly<{ includeInvocation: true }>):
  Readonly<{ material: ManagedControllerCodecMaterial | null; invocation?: ExternalActionRequesterInvocationV1;
    reviewedParent?: HostReviewedParentV1; sessionCreationTag?: SessionCreationTagV1 }> | null;
export function openManagedCreationActionCodecV1(input: OpenManagedCreationActionCodecInput): ManagedControllerCodecMaterial | null;
export function openManagedCreationActionCodecV1(input: OpenManagedCreationActionCodecInput & Readonly<{ includeInvocation?: boolean }>) {
  try {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(input.authorization);
    const root = authorization.binding;
    const envelope = ExternalActionRequestEnvelopeSchema.parse(input.envelope);
    const sealed = envelope.managedCreationCodec;
    if (!sealed || !root.managedContinuation || !('authentication' in root) || root.accountId !== root.custodianAccountId
      || !root.accountEncryptionMode || !isExternalActionRequestVersionAllowedForAccountModeV1({ accountEncryptionMode: root.accountEncryptionMode, envelopeVersion: envelope.v })
      || root.serverIdentityId !== input.serverIdentityId
      || root.machineId !== input.machineId || root.installationId !== input.installationId
      || root.target.kind !== 'machine' || root.target.machineId !== input.machineId
      || envelope.target?.kind !== 'machine' || envelope.target.machineId !== input.machineId
      || envelope.requestId !== root.requestId || sealed.installationId !== input.installationId
      || root.requestEnvelopeDigest !== computeExternalActionRequestEnvelopeDigestV1(envelope)) return null;
    // The final Home-signed digest includes the box. Its internal base digest
    // commits all other envelope bytes, avoiding a circular digest definition.
    const { managedCreationCodec: _codec, ...baseEnvelope } = envelope;
    const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(baseEnvelope);
    const plaintext = openInstallationSealedContext(sealed, managedCreationBoxContextV1({ requestEnvelopeDigest,
      recipient: { machineId: input.machineId, installationId: input.installationId } }), input.installationXWing);
    if (!plaintext || !hasManagedCodecPurpose(plaintext, 'managed_creation_codec')) return null;
    const parent = plaintext.authorization.binding;
    const continuesSession = parent.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && root.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1;
    if (!isManagedCreationCodecParent(parent, root.actionId) || parent.serverIdentityId !== root.serverIdentityId
      || parent.accountId !== root.accountId || !('authentication' in parent)
      || createCanonicalJsonSigningInput(parent.authentication) !== createCanonicalJsonSigningInput(root.authentication)
      || parent.requestId !== root.requestId || plaintext.purpose.actionId !== root.actionId
      || plaintext.purpose.recipient.machineId !== input.machineId || plaintext.purpose.recipient.installationId !== input.installationId
      || createCanonicalJsonSigningInput(plaintext.purpose.continuation)
        !== createCanonicalJsonSigningInput(projectManagedCreationContinuationV1(parent, root.managedContinuation))
      || createCanonicalJsonSigningInput(plaintext.purpose.continuation) !== createCanonicalJsonSigningInput(root.managedContinuation)
      || plaintext.reviewedParent && plaintext.reviewedParent.actionId !== parent.actionId
      || continuesSession !== (plaintext.sessionCreationTag !== undefined)
      || continuesSession && root.managedContinuation.creationRequestId !== parent.requestId
      || plaintext.purpose.requestEnvelopeDigest !== requestEnvelopeDigest) return null;
    if (parent.actionId === WORKFLOW_RUN_START_ACTION_ID_V1) {
      if (parent.target.kind !== 'machine' || !parent.target.project) return null;
      // Setup and enrollment children are Machine-scoped; the canonical
      // continuation declaration above already admitted their exact Action.
      // The continued Run alone retains the original signed Project binding.
      if (root.actionId === WORKFLOW_RUN_START_ACTION_ID_V1) {
        const { workspaceRefId: _previousWorkspace, ...project } = parent.target.project;
        if (!externalActionTargetsEqualV1(root.target, envelope.target)) return null;
        if (readManagedWorkflowProjectFilesPlacementV1(root)) {
          // Home already matched the captured source to the retained request. Unless
          // it was captured after signing, the original binding states it too.
          const guestPlacement = root.target.kind === 'machine' ? root.target.project?.sessionPlacement : undefined;
          if (project.sessionPlacement?.kind === 'preset' && (project.sessionPlacement.projectFilesSource
            || guestPlacement?.kind === 'preset' && !guestPlacement.projectFilesSource)
            && !sameStrictJsonValue(root.target.project, projectManagedWorkflowGuestProjectV1(project,
              root.serverIdentityId, input.machineId))) return null;
        } else if (!externalActionTargetsEqualV1({ kind: 'machine', machineId: input.machineId,
          project: { ...project, machineId: input.machineId } }, root.target)) return null;
      }
    }
    const needsCodecMaterial = parent.accountEncryptionMode === 'e2ee' && parent.accountId !== parent.custodianAccountId;
    if (parent.accountEncryptionMode !== root.accountEncryptionMode || needsCodecMaterial !== Boolean(plaintext.codec)) return null;
    const material: ManagedControllerCodecMaterial | null = plaintext.codec
      ? { type: 'dataKey', machineKey: decodeBase64(plaintext.codec.machineKey) } : null;
    return input.includeInvocation ? { material,
      ...('reviewedParent' in plaintext && plaintext.reviewedParent ? { reviewedParent: plaintext.reviewedParent } : {}),
      ...(plaintext.sessionCreationTag ? { sessionCreationTag: plaintext.sessionCreationTag } : {}),
      ...('invocation' in plaintext && plaintext.invocation ? { invocation: plaintext.invocation } : {}) } : material;
  } catch { return null; }
}

function openInstallationSealedContext(sealed: z.infer<typeof SessionRequesterInstallationSealedBootstrapV1Schema>, context: Uint8Array,
  installationXWing: InstallationXWingOpenerV1) {
  const plaintext = InstallationContextPlaintextV1Schema.safeParse(openInstallationSealedValue(sealed, context, installationXWing));
  return plaintext.success ? plaintext.data : null;
}

const installationBoxTextEncoder = new TextEncoder();
const installationBoxTextDecoder = new TextDecoder();

export function openInstallationSealedValue(sealed: Pick<z.infer<typeof SessionRequesterInstallationSealedBootstrapV1Schema>, 'ciphertext'>, context: Uint8Array,
  installationXWing: InstallationXWingOpenerV1): unknown {
  const bytes = openXWingBoxV1({ envelope: decodeBase64(sealed.ciphertext, 'base64url'), ...installationXWing,
    purpose: 'requester-bootstrap', context });
  if (!bytes) return null;
  try { return JSON.parse(installationBoxTextDecoder.decode(bytes)); } finally { bytes.fill(0); }
}

/** A Home-admitted finite Setup leaf needs only its existing invocation codec. */
export function isReviewedMachineSetupCodecV1(binding: Readonly<{
  actionId: string; workflowActionOrigin?: ExternalActionExecutionAuthorizationV1['binding']['workflowActionOrigin'];
}>): boolean {
  return isMachineSetupNativeCodecActionIdV1(binding.actionId)
    && binding.workflowActionOrigin !== undefined;
}

/** The Home signed this Setup Apply as a step of the Run its starter holds on this computer; it carries no sign-in. */
export function isPressedMachineSetupStepV1(binding: Pick<ExternalActionExecutionAuthorizationV1['binding'], 'actionId' | 'enrolledWorkflowRunStep'>): boolean {
  return binding.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1 && binding.enrolledWorkflowRunStep?.pressed === true;
}

export { requiresWorkflowRunBirthV1 };

/** Only the start itself carries the Run key. A wake or RPC under it never does. */
function carriesWorkflowRunBirthV1(binding: ExternalActionExecutionAuthorizationV1['binding'], purposeKind: string): boolean {
  return purposeKind === 'external_action' && requiresWorkflowRunBirthV1(binding);
}

/** The exact signed start a box is bound to. */
function authorizationBoxContextV1(authorization: ExternalActionExecutionAuthorizationV1): Uint8Array {
  return new TextEncoder().encode(createCanonicalJsonSigningInput({
    v: authorization.v, token: authorization.token, binding: authorization.binding,
  }));
}

/** A new computer's box travels inside its request, so it is bound to the rest of that request. */
function managedCreationBoxContextV1({ recipient, requestEnvelopeDigest }: Readonly<{
  recipient: Readonly<{ machineId: string; installationId: string }>; requestEnvelopeDigest: string;
}>): Uint8Array {
  return new TextEncoder().encode(createCanonicalJsonSigningInput({ kind: 'managed_creation_codec', recipient, requestEnvelopeDigest }));
}

export function isManagedControllerCodecActionV1(binding: Readonly<{
  actionId: string;
  managedAdmission?: ExternalActionManagedAdmissionV1;
  workflowActionOrigin?: ExternalActionExecutionAuthorizationV1['binding']['workflowActionOrigin'];
}>): boolean {
  const actionId = ActionIdSchema.safeParse(binding.actionId);
  const spec = actionId.success ? getActionSpec(actionId.data) : undefined;
  return isReviewedMachineSetupCodecV1(binding)
    || binding.workflowActionOrigin !== undefined && isWorkflowMachineVitalsReadActionIdV1(binding.actionId)
    || spec?.originalExecution?.requesterCredentials === 'none'
    || spec?.sideEffectClass === 'read' && MACHINE_SERVICE_FRONTDOOR_ACTION_IDS.some(id => id === binding.actionId)
    || binding.actionId === 'machines.managed.acquire' || binding.actionId === 'machines.managed.inspect'
    || binding.actionId === 'machines.managed.bootstrap.retry'
    || binding.actionId === MANAGED_EXEC_ACTION_ID_V1 && binding.managedAdmission?.actionId === binding.actionId
    || isManagedCreationMutationActionIdV1(binding.actionId)
    || isManagedControlAdmissionActionIdV1(binding.actionId) && binding.managedAdmission?.actionId === binding.actionId
    || binding.actionId === 'machines.managed.credentials.install'
      && binding.managedAdmission?.actionId === binding.actionId
    || (binding.actionId === 'action.operations.list' || binding.actionId === 'action.operations.get')
      && binding.managedAdmission?.actionId === binding.actionId;
}

/** The unsigned carrier is only a candidate for preparing an invocation envelope. */
export function isDeploymentReadOnlyCarrierAdmissionV1(admission: DeploymentReadAdmissionV1 | undefined): boolean {
  return isDeploymentReadCarrierAdmissionV1(admission) && (!('access' in admission) || admission.access === 'read');
}

function isRestrictedDeploymentGuestV1(binding: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  return 'authentication' in binding && binding.restrictedTarget === true && binding.accountId !== binding.custodianAccountId;
}

export function readRestrictedDeploymentTeamPickerV1(binding: Pick<
  ExternalActionExecutionAuthorizationV1['binding'], 'restrictedTarget' | 'deploymentReadAdmission' | 'accountId' | 'custodianAccountId'
> & Readonly<{ authentication?: Readonly<{ kind: 'account' | 'terminal' }> }>) {
  const scope = binding.deploymentReadAdmission;
  return binding.restrictedTarget === true && binding.authentication?.kind === 'account'
    && binding.accountId !== binding.custodianAccountId && scope && 'teamPicker' in scope
    ? scope.teamPicker : undefined;
}

export function isRestrictedDeploymentReadCodecV1(binding: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  return 'authentication' in binding && binding.restrictedTarget === true
    && (isDeploymentReadOnlyCarrierAdmissionV1(binding.deploymentReadAdmission)
      || readRestrictedDeploymentTeamPickerV1(binding) !== undefined
      || binding.actionId === DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 && binding.deploymentBackupHistoryAudience === 'reader');
}

export function isRestrictedDeploymentDatabaseWriteCodecV1(binding: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  return isRestrictedDeploymentGuestV1(binding) && isDeploymentDatabaseStatementWriteAdmissionV1(binding.deploymentReadAdmission)
    && binding.deploymentDatabaseAccess?.summary.canWrite === true && binding.deploymentDatabaseAccess.summary.canRead;
}

/** Use the installation codec for a signed Restricted read or a guest's exact admitted Console write. */
export function isRestrictedDeploymentCarrierCodecV1(binding: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  return isRestrictedDeploymentReadCodecV1(binding) || isRestrictedDeploymentDatabaseWriteCodecV1(binding);
}

export function readRestrictedDeploymentDatabaseWriteRefusalV1(binding: ExternalActionExecutionAuthorizationV1['binding']) {
  const { deploymentReadAdmission, deploymentDatabaseAccess } = binding;
  if (!isRestrictedDeploymentGuestV1(binding) || !deploymentReadAdmission || !('databaseTarget' in deploymentReadAdmission)
    || deploymentReadAdmission.access !== 'write' || !deploymentDatabaseAccess) return null;
  return readAdmittedDeploymentDatabaseAccessFailureV1(deploymentReadAdmission, deploymentDatabaseAccess.summary);
}

/** Account roots and reviewed Setup leaves carry this codec; ordinary PAT roots use their own transport. */
export function isManagedControllerCodecRootV1(binding: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  return isPlainRestrictedBackgroundStartBindingV1(binding) || binding.restrictedSessionSpawnCodec === true || binding.restrictedReviewStartCodec === true || binding.telemetryCollectorCodec === true
    || (isRestrictedWorkflowStartBindingV1(binding) || isScopedDetachedRunBindingV1(binding)) && binding.accountEncryptionMode === 'e2ee'
    || binding.requesterOperationRead === true || isDelegatedPresetStartV1(binding) || isRestrictedDeploymentCarrierCodecV1(binding)
    || readSessionTargetForInstalledControllerCodecV1(binding) !== undefined || isScopedReviewEngineDiscoveryBindingV1(binding)
    || isRestrictedProjectScriptBindingV1(binding)
    || isManagedControllerCodecActionV1(binding)
    && ('authentication' in binding || isReviewedMachineSetupCodecV1(binding));
}

export { isPlainRestrictedBackgroundStartBindingV1 };

/** The authenticated routing facts that select an invocation codec at the Action receiver. */
export function usesManagedControllerExternalActionCodecV1(binding: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  if (isPlainRestrictedBackgroundStartBindingV1(binding)) return false;
  // Plain scoped Runs use the same direct transport as plain Session starts.
  if (isScopedDetachedRunBindingV1(binding)) return binding.accountEncryptionMode === 'e2ee';
  return (binding.accountId !== binding.custodianAccountId
    // A Restricted computer opens its own person's start with this codec too. A step it starts itself was never sealed.
    || binding.restrictedSessionSpawnCodec === true && !binding.enrolledWorkflowRunStep
    || binding.restrictedReviewStartCodec === true
    || isRestrictedWorkflowStartBindingV1(binding)
    || isRestrictedDeploymentReadCodecV1(binding)
    || binding.requesterOperationRead === true
    || binding.telemetryCollectorCodec === true
    || isReviewedMachineSetupCodecV1(binding)
    || binding.workflowActionOrigin !== undefined && isWorkflowMachineVitalsReadActionIdV1(binding.actionId))
    && isManagedControllerCodecRootV1(binding);
}

/** The fingerprints of both keys of a Machine installation, read from E2EE content that Home cannot forge. */
export type InstallationKeyPinV1 = Readonly<{ machineId: string; installationKeyFingerprint: string; installationXWingKeyFingerprint: string }>;

/** The installation that opens a box, by both its public keys. */
export type InstallationRecipientV1 = Readonly<{
  installationMlDsa65PublicKey: Uint8Array;
  installationXWing: Readonly<{ publicKey: Uint8Array; kem: XWingDraft11Kem }>;
}>;
/** Opens a box with the X-Wing key this installation holds. */
export type InstallationXWingOpenerV1 = Readonly<{ recipient: XWingDraft11Recipient; kem: XWingDraft11Kem }>;

/** One admitted Environment's private collector pin, read from its content by the reader. */
export function refuseRuntimeLinkCollectorKeyV1(environmentId: string): never {
  const code = TELEMETRY_COLLECTOR_OWNER_OPEN_REQUIRED_V1;
  throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, effectAttempted: false,
    details: { environmentIds: [environmentId], recovery: 'owner_open_environment' } });
}

export type TelemetryCollectorKeyPinV1 = Readonly<{
  environmentId: string;
  collector?: DeploymentTelemetryCollectorPinV1;
  /** The exact shared Link either pins its installation or opens as Home-managed content. */
  runtimeLinkPin?: DeploymentTelemetryInstallationPinV1 | 'plain';
  environmentContent?: Readonly<{ reference: DeploymentArtifactContentReferenceV1; contentKey: Uint8Array | null }>;
}>;
export type SavedHealthWatcherKeyPinV1 = Readonly<{ environmentId: string; watcher: DeploymentSavedHealthWatcherPinV1 }>;

/** Funnel and product comparisons are single-Environment collector reads. */
export function readTelemetryEnvironmentContentV1(binding: ExternalActionExecutionAuthorizationV1['binding']) {
  return binding.telemetryCollectorCodec === true
    ? binding.deploymentTelemetryRead?.find(fact => fact.environmentContent !== undefined) : undefined;
}

/**
 * An E2EE reader opens pin evidence before sealing. An opened plain Runtime Link
 * can use the Home-vouched key, while an encrypted Link must name its installation.
 */
export function isTelemetryCollectorKeyPinRequiredV1(binding: Pick<ExternalActionExecutionAuthorizationV1['binding'],
  'telemetryCollectorCodec' | 'accountEncryptionMode'>): boolean {
  return binding.telemetryCollectorCodec === true && binding.accountEncryptionMode === 'e2ee';
}

/**
 * The executor pin a reader derives from a Machine whose content it opened: undefined unless that
 * content is E2EE (plain content is server-readable, so the delivered keys stay Home-vouched), null
 * when the content doesn't publish both keys.
 */
export function readExecutorKeyPinFromMachineContentV1(machine: Readonly<{ machineId: string;
  contentMode: 'plain' | 'e2ee'; installationKeyFingerprint: string | null | undefined;
  installationXWingKeyFingerprint: string | null | undefined }>): InstallationKeyPinV1 | null | undefined {
  if (machine.contentMode !== 'e2ee') return undefined;
  if (!machine.installationKeyFingerprint || !machine.installationXWingKeyFingerprint) return null;
  return { machineId: machine.machineId, installationKeyFingerprint: machine.installationKeyFingerprint,
    installationXWingKeyFingerprint: machine.installationXWingKeyFingerprint };
}

function refuseInstallationKey(code: typeof INSTALLATION_KEY_REFUSAL_CODES_V1[number],
  details: Readonly<Record<string, unknown>>, message?: string): never {
  const error = message ?? (details.recovery === 'restart_daemon' ? installationKeyRefusedMessage('that computer') : code);
  throw createActionExecuteFailureError({ ok: false, errorCode: code, error, effectAttempted: false, details: { ...details } });
}

/** The box opens with the X-Wing key, so a pin has to name that one as well as the key the computer signs with. */
export function isInstallationKeyPinnedV1(pin: DeploymentTelemetryCollectorPinV1, machineId: string, recipient: InstallationRecipientV1): boolean {
  const keys = computeMachineInstallationKeyFingerprintsV1({ installationMlDsa65PublicKey: recipient.installationMlDsa65PublicKey,
    installationXWingPublicKey: recipient.installationXWing.publicKey });
  return pin.machineId === machineId && pin.installationKeyFingerprint === keys.installationKeyFingerprint
    && pin.installationXWingKeyFingerprint === keys.installationXWingKeyFingerprint;
}

function assertEnvironmentKeyPinnedV1(binding: ExternalActionExecutionAuthorizationV1['binding'], input: InstallationRecipientV1
  & Readonly<{ collectorKeyPins?: readonly TelemetryCollectorKeyPinV1[]; savedHealthWatcherPin?: SavedHealthWatcherKeyPinV1 }>): void {
  if (!isTelemetryCollectorKeyPinRequiredV1(binding)) return;
  const admission = binding.deploymentReadAdmission;
  if (admission && 'savedHealthWatcher' in admission) {
    const { environmentId } = admission.savedHealthWatcher;
    const pin = input.savedHealthWatcherPin;
    const details = { environmentIds: [environmentId], recovery: 'retry' };
    if (!pin?.watcher.installationXWingKeyFingerprint || pin.environmentId !== environmentId) refuseInstallationKey('installation_key_unbound', details);
    if (pin.watcher.installationId !== binding.installationId || !isInstallationKeyPinnedV1(pin.watcher, binding.machineId, input))
      refuseInstallationKey('installation_key_mismatch', details);
    return;
  }
  const environmentIds = admission && 'telemetryCollector' in admission ? admission.telemetryCollector.environmentIds : [];
  const byEnvironment = new Map(input.collectorKeyPins?.map(pin => [pin.environmentId, pin]));
  const unbound: string[] = [];
  const mismatched: string[] = [];
  for (const environmentId of environmentIds) {
    const { runtimeLinkPin, collector } = byEnvironment.get(environmentId) ?? {};
    if (runtimeLinkPin === 'plain') continue;
    if (runtimeLinkPin) {
      if (runtimeLinkPin.installationId !== binding.installationId || !isInstallationKeyPinnedV1(runtimeLinkPin, binding.machineId, input))
        refuseRuntimeLinkCollectorKeyV1(environmentId);
    } else if (!collector?.installationXWingKeyFingerprint) {
      unbound.push(environmentId);
    } else if (!isInstallationKeyPinnedV1(collector, binding.machineId, input)) {
      mismatched.push(environmentId);
    }
  }
  if (!environmentIds.length || unbound.length)
    refuseInstallationKey('installation_key_unbound', { environmentIds: unbound, recovery: 'telemetry_setup' });
  if (mismatched.length) refuseInstallationKey('installation_key_mismatch', { environmentIds: mismatched, recovery: 'telemetry_setup' });
}

export function sealManagedControllerActionCodecV1(input: InstallationRecipientV1 & Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  material: Readonly<{ type: 'dataKey'; machineKey: Uint8Array }>;
  invocation?: ExternalActionRequesterInvocationV1;
  machineSetupAppBlockIds?: readonly string[];
  restrictedSessionBirth?: RestrictedSessionBirthV1;
  restrictedReviewBirth?: RestrictedReviewBirthV1;
  reviewRunKey?: ReviewRunKeyV1;
  restrictedWorkflowBirth?: RestrictedWorkflowBirthV1;
  backgroundStartMode?: 'plain';
  runSignIns?: WorkflowRunSignInsV1;
  reviewRoles?: RequesterRolesV1;
  startValues?: RestrictedSessionStartValuesV1;
  workspaceSyncRows?: WorkspaceSyncRequestRowsV1;
  /** Required for an E2EE Environment collector read; see isTelemetryCollectorKeyPinRequiredV1. */
  collectorKeyPins?: readonly TelemetryCollectorKeyPinV1[];
  savedHealthWatcherPin?: SavedHealthWatcherKeyPinV1;
  executorKeyPin?: InstallationKeyPinV1 | null;
  accountProofKeys?: AccountProofKeysV1;
  guestWorkProofKeys?: readonly Uint8Array[];
  guestWorkKey?: Uint8Array;
  randomBytes(length: number): Uint8Array;
}>): ExternalActionExecutionAuthorizationV1 {
  const authorization = parseSentAuthorization(input.authorization);
  const scopedWork = authorization.binding.accountEncryptionMode === 'e2ee'
    && authorization.binding.accountId !== authorization.binding.custodianAccountId;
  const providerDescribeCodec = isForeignProviderDescribeBindingV1(authorization.binding);
  if (authorization.binding.actionId === PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1) {
    const refusal = readRestrictedRequesterAccountRefusalV1(authorization.binding, 'account_credentials');
    if (refusal) throw createActionExecuteFailureError(refusal);
    if (!input.invocation?.requesterPolicy?.providerDescribe) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_material_unavailable',
        error: 'requester_account_material_unavailable', effectAttempted: false });
    }
  }
  const sessionTarget = readSessionTargetForInstalledControllerCodecV1(authorization.binding);
  if (!(providerDescribeCodec || isManagedControllerCodecRootV1(authorization.binding))
    || (!sessionTarget
      && (authorization.binding.target.kind !== 'machine' || authorization.binding.target.machineId !== authorization.binding.machineId)))
    throw new Error('managed_controller_codec_root_mismatch');
  assertEnvironmentKeyPinnedV1(authorization.binding, input);
  const environment = isTelemetryCollectorKeyPinRequiredV1(authorization.binding)
    ? readTelemetryEnvironmentContentV1(authorization.binding) : undefined;
  const scoped = input.collectorKeyPins?.find(pin => pin.environmentId === environment?.environmentId)?.environmentContent;
  if (environment && (!scoped || !sameStrictJsonValue(environment.environmentContent, scoped.reference)))
    throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_content_unavailable',
      error: 'deployment_content_unavailable', effectAttempted: false });
  const plaintext = ManagedControllerCodecPlaintextV1Schema.parse({ v: 1,
    authorization: { v: authorization.v, token: authorization.token, binding: authorization.binding },
    purpose: { kind: 'managed_controller_codec' }, codec: { machineKey: encodeBase64(input.material.machineKey) },
    ...(scoped?.contentKey ? { telemetryEnvironmentContentKey: encodeBase64(scoped.contentKey) } : {}),
    ...(input.machineSetupAppBlockIds ? { machineSetupAppBlockIds: input.machineSetupAppBlockIds } : {}),
    ...(input.restrictedSessionBirth ? { restrictedSessionBirth: input.restrictedSessionBirth } : {}),
    ...(input.restrictedReviewBirth ? { restrictedReviewBirth: input.restrictedReviewBirth } : {}),
    ...(input.reviewRunKey ? { reviewRunKey: input.reviewRunKey } : {}),
    ...(input.restrictedWorkflowBirth ? { restrictedWorkflowBirth: input.restrictedWorkflowBirth } : {}),
    ...(input.backgroundStartMode ? { backgroundStartMode: input.backgroundStartMode } : {}),
    ...(input.runSignIns ? { runSignIns: input.runSignIns } : {}),
    ...(input.reviewRoles ? { reviewRoles: input.reviewRoles } : {}),
    ...(input.startValues ? { startValues: input.startValues } : {}),
    ...(input.workspaceSyncRows ? { workspaceSyncRows: input.workspaceSyncRows } : {}),
    ...(scopedWork && input.guestWorkKey ? { guestWorkKey: encodeBase64(input.guestWorkKey) } : {}),
    ...(input.invocation ? { invocation: input.invocation } : {}) });
  const guestWorkProofs = scopedWork && input.guestWorkProofKeys?.length
    ? createScopedWorkProofsV1(plaintext, input.guestWorkProofKeys) : undefined;
  const accountKeyProof = authorization.binding.accountEncryptionMode === 'e2ee'
    && authorization.binding.accountId === authorization.binding.custodianAccountId && input.accountProofKeys
    ? createRequesterAccountKeyProofV1(plaintext, input.accountProofKeys) : undefined;
  return { ...authorization, ...(providerDescribeCodec ? { providerDescribeCodec: true as const } : {}),
    requesterAccountContext: sealInstallationContext({ ...input, context: authorizationBoxContextV1(authorization),
    ...(isRestrictedProjectScriptBindingV1(authorization.binding) && authorization.binding.accountEncryptionMode === 'e2ee'
      ? { executorKeyPin: input.executorKeyPin ?? null } : {}),
    plaintext: { ...plaintext, ...(accountKeyProof ? { accountKeyProof } : {}), ...(guestWorkProofs ? { guestWorkProofs } : {}) },
    installationId: authorization.binding.installationId, machineId: authorization.binding.machineId,
    accountEncryptionMode: authorization.binding.accountEncryptionMode }) };
}

/**
 * Refuses a Home-delivered key that differs from the executor pin the sealer read from that Machine's own
 * E2EE content (null: the content publishes no key). An undefined pin means the sealer cannot open that
 * content, so the delivered key stays Home-vouched.
 */
function assertExecutorKeyPinnedV1(input: InstallationSealerInput): void {
  if (input.executorKeyPin === undefined) return;
  const details = { machineId: input.machineId, recovery: 'restart_daemon' };
  if (input.executorKeyPin === null) refuseInstallationKey('installation_key_unbound', details);
  if (!isInstallationKeyPinnedV1(input.executorKeyPin, input.machineId, input)) refuseInstallationKey('installation_key_mismatch', details);
}

/** The one installation sealer for an Action. Plain Accounts are server-readable by contract, so their key is not pinned. */
function sealInstallationContext(input: InstallationRecipientV1 & Readonly<{
  plaintext: z.infer<typeof InstallationContextPlaintextV1Schema> | z.infer<typeof ExternalActionInvocationTransportKeyV1Schema>;
  /** What the opener knows by itself; a box moved anywhere else stays closed. */
  context: Uint8Array;
  installationId: string; randomBytes(length: number): Uint8Array;
  machineId: string; accountEncryptionMode: 'plain' | 'e2ee' | undefined; executorKeyPin?: InstallationKeyPinV1 | null | undefined;
}>) {
  const seal = prepareInstallationSealer(input.accountEncryptionMode === 'e2ee' ? input
    : { ...input, executorKeyPin: undefined });
  return seal(input.plaintext, input.context);
}

type InstallationSealerInput = InstallationRecipientV1 & Readonly<{
  machineId: string; installationId: string; randomBytes(length: number): Uint8Array;
  executorKeyPin?: InstallationKeyPinV1 | null | undefined;
}>;

/** Check the installation once, before preparing any work for it. */
export function prepareInstallationSealer(input: InstallationSealerInput) {
  if (input.installationMlDsa65PublicKey.length !== ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) throw new Error('invalid_installation_public_key');
  assertExecutorKeyPinnedV1(input);
  return (plaintext: unknown, context: Uint8Array) => {
    const ciphertext = sealXWingBoxV1({ plaintext: installationBoxTextEncoder.encode(JSON.stringify(plaintext)),
      recipientPublicKey: input.installationXWing.publicKey, purpose: 'requester-bootstrap', context,
      kem: input.installationXWing.kem, randomBytes: input.randomBytes });
    return { kind: 'installation_sealed_v1' as const, installationId: input.installationId,
      ciphertext: encodeBase64(ciphertext, 'base64url') };
  };
}

type SessionModelTransitionProviderScope = Readonly<{
  homeId: string; accountId: string; sessionId: string; machineId: string; installationId: string;
}>;

function sessionModelTransitionProviderContext({ homeId, accountId, sessionId, machineId, installationId }:
  SessionModelTransitionProviderScope): Uint8Array {
  return installationBoxTextEncoder.encode(createCanonicalJsonSigningInput({
    kind: 'session_model_transition_provider', homeId, accountId, sessionId, machineId, installationId,
  }));
}

/** The Session owner sends just the chosen Provider and its keys to this installation. */
export function sealSessionModelTransitionProviderV1(input: InstallationSealerInput & VerifiedInstallationRecipientV1 & SessionModelTransitionProviderScope & Readonly<{
  selectedProviderConnection: z.infer<typeof SelectedProviderConnectionV1Schema>;
}>) {
  assertVerifiedInstallationRecipientScopeV1(input, input);
  const selected = SelectedProviderConnectionV1Schema.parse(input.selectedProviderConnection);
  if (selected.machineId !== input.machineId) throw new Error('requester_provider_machine_mismatch');
  return prepareInstallationSealer(input)(selected, sessionModelTransitionProviderContext(input));
}

/** Open for the owner-admitted transition on the Session and installation it addresses. */
export function openSessionModelTransitionProviderV1(input: SessionModelTransitionProviderScope & Readonly<{
  sealed: z.infer<typeof SessionRequesterInstallationSealedBootstrapV1Schema>;
  installationXWing: InstallationXWingOpenerV1;
}>) {
  if (input.sealed.installationId !== input.installationId) return null;
  const selected = SelectedProviderConnectionV1Schema.safeParse(openInstallationSealedValue(
    input.sealed, sessionModelTransitionProviderContext(input), input.installationXWing,
  ));
  return selected.success && selected.data.machineId === input.machineId ? selected.data : null;
}

type SessionRunStartWorkKeyHandoffV1 = Readonly<{
  requestId: string;
  sealed: z.infer<typeof SessionRequesterInstallationSealedBootstrapV1Schema>;
}>;

/** Optional opaque start input carried through the encrypted Session RPC. */
export const SessionRunStartWorkKeyHandoffV1Schema: z.ZodMiniType<SessionRunStartWorkKeyHandoffV1> = lazyZodSchema(() => z.strictObject({
  requestId: z.string().check(z.uuid()),
  sealed: SessionRequesterInstallationSealedBootstrapV1Schema,
}));
type SessionRunStartWorkKeyScope = SessionModelTransitionProviderScope & Readonly<{
  request: unknown;
  requestId: string;
}>;

function sessionRunStartWorkKeyContext({ homeId, accountId, sessionId, machineId, installationId, request, requestId }:
  SessionRunStartWorkKeyScope): Uint8Array {
  return installationBoxTextEncoder.encode(createCanonicalJsonSigningInput({
    kind: 'session_run_start_work_key', homeId, accountId, sessionId, machineId, installationId, requestId,
    startDigest: computeCanonicalDomainSeparatedDigest('happier-session-run-start-v1', [
      createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(request)),
    ]),
  }));
}

type SessionRunStartWorkKeyRequest = Pick<SessionRunStartWorkKeyScope, 'request' | 'requestId'> & Readonly<{
  guestWorkKey: Uint8Array;
}>;

/** Check the published pin before resuming the Session. Bind the box to the final request once it is ready. */
export function prepareSessionRunStartWorkKeySealerV1(input: InstallationSealerInput & VerifiedInstallationRecipientV1 &
  Omit<SessionRunStartWorkKeyScope, 'request' | 'requestId'>) {
  assertVerifiedInstallationRecipientScopeV1(input, input);
  const seal = prepareInstallationSealer(input);
  return (request: SessionRunStartWorkKeyRequest): SessionRunStartWorkKeyHandoffV1 => {
    const guestWorkKey = ManagedControllerCodecPlaintextV1Schema.shape.guestWorkKey.parse(encodeBase64(request.guestWorkKey));
    return { requestId: request.requestId, sealed: seal(guestWorkKey, sessionRunStartWorkKeyContext({ ...input, ...request })) };
  };
}

export function sealSessionRunStartWorkKeyV1(input: InstallationSealerInput & VerifiedInstallationRecipientV1 &
  SessionRunStartWorkKeyScope & SessionRunStartWorkKeyRequest): SessionRunStartWorkKeyHandoffV1 {
  return prepareSessionRunStartWorkKeySealerV1(input)(input);
}

export function openSessionRunStartWorkKeyV1(input: Omit<SessionRunStartWorkKeyScope, 'requestId'> & Readonly<{
  handoff: SessionRunStartWorkKeyHandoffV1;
  installationXWing: InstallationXWingOpenerV1;
}>): Uint8Array | null {
  const { requestId, sealed } = input.handoff;
  if (sealed.installationId !== input.installationId) return null;
  const context = sessionRunStartWorkKeyContext({ ...input, requestId });
  let value: unknown;
  try {
    value = openInstallationSealedValue(sealed, context, input.installationXWing);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const opened = ManagedControllerCodecPlaintextV1Schema.shape.guestWorkKey.safeParse(value);
  return opened.success && opened.data ? decodeBase64(opened.data) : null;
}

function projectRequesterAccountContextPurpose(input: ExternalActionRequesterAccountContextPurposeV1, machineId: string) {
  // Socket routing scopes methods with the Machine id already bound by the
  // signed root. Seal and open commit one unscoped method identity, never try
  // alternative signed purposes if opening fails.
  const prefix = `${machineId}:`;
  return RequesterAccountContextPurposeV1Schema.parse(input.kind !== 'machine_rpc' ? input : {
    kind: input.kind, method: input.method.startsWith(prefix) ? input.method.slice(prefix.length) : input.method,
    ...(input.recipient ? { recipient: input.recipient } : {}),
    paramsPresent: input.params !== undefined,
    requestDigest: computeCanonicalDomainSeparatedDigest('happier-external-action-rpc-payload-v1', [
      createCanonicalJsonSigningInput(input.params === undefined ? null : input.params),
    ]),
  });
}

/** The signed binding proves ownership only for its own installation. */
export function readRequesterAccountContextTargetOwnerAccountIdV1(
  authorization: ExternalActionExecutionAuthorizationV1,
  purpose: ExternalActionRequesterAccountContextPurposeV1,
): string | undefined {
  const { binding } = authorization;
  const alternate = purpose.kind === 'machine_rpc' ? purpose.recipient
    : purpose.kind === 'workspace_sync_prepare' ? purpose.controller
      : purpose.kind === 'managed_finite_wake' ? authorization.managedFiniteWake?.target.controller : undefined;
  if (purpose.kind === 'managed_finite_wake'
    && (!alternate || authorization.managedFiniteWake?.requesterCredentialDisclosure)) return undefined;
  if (alternate && (alternate.machineId !== binding.machineId || alternate.installationId !== binding.installationId)) {
    return undefined;
  }
  return binding.custodianAccountId;
}

/** The computer that wakes the target never uses the requester's Provider, so its box carries neither the connection nor its key. */
function withoutSelectedProviderConnection({ selectedProviderConnection: _selected, ...invocation }: ExternalActionRequesterInvocationV1): ExternalActionRequesterInvocationV1 {
  return invocation;
}

/** Reuses the installed-key box and credential codec on the existing Home authorization carrier. */
type CredentialRequesterAccountContextInput = Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  credentials: z.infer<typeof SessionRequesterBootstrapCredentialsV1Schema>;
  invocation?: ExternalActionRequesterInvocationV1;
  /** Required exactly when `requiresWorkflowRunBirthV1` holds for the signed start. */
  workflowRunBirth?: WorkflowRunBirthV1;
  workflowReplaySourceKey?: WorkflowReplaySourceKeyV1;
  workflowRunSources?: readonly WorkflowRunSavedSourceV1[];
  machineSetupPreset?: MachineSetupRequesterPresetV1;
  workspaceSyncRows?: WorkspaceSyncRequestRowsV1;
  workspaceSyncOpenInput?: unknown;
  forwardedWorkspaceSyncOpenProof?: RequesterAccountKeyProofV1;
  runSignIns?: WorkflowRunSignInsV1;
  reviewRunKey?: ReviewRunKeyV1;
  reviewRoles?: RequesterRolesV1;
  secretAnswer?: RequestedSecretAnswerV1;
  transportMaterial?: ExternalActionInvocationMaterialV2;
  purpose: ExternalActionRequesterAccountContextPurposeV1;
  /** The sender's own Account keys. They stay here; an own encrypted request carries only a proof made with them.
   * A Plain Account passes the keys it kept only to continue an older encrypted Session. */
  accountProofKeys?: AccountProofKeysV1;
  guestWorkKey?: Uint8Array;
  guestWorkProofKeys?: readonly Uint8Array[];
  /** The recipient Machine's key pin from content this Account opened. */
  executorKeyPin?: InstallationKeyPinV1 | null;
  randomBytes(length: number): Uint8Array;
}>;
type RestrictedCopySealInput = Pick<CredentialRequesterAccountContextInput,
    'authorization' | 'transportMaterial' | 'accountProofKeys' | 'executorKeyPin' | 'randomBytes'> & Readonly<{
  purpose: { kind: 'external_action' };
  restrictedProjectCopy: {
    request: unknown;
    rows: WorkspaceSyncRequestRowsV1;
    receivingInstallation: RestrictedCopyReceiverInstallationV1;
    source: InstallationRecipientV1 & { machineId: string; installationId: string; executorKeyPin?: InstallationKeyPinV1 | null };
  };
}>;

/** True for the Home's restricted Project Open admission with the guest's own source. */
export function hasRestrictedProjectCopySourceV1(binding: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  const admission = binding.workspaceSyncAdmission;
  return binding.restrictedTarget === true && binding.accountId !== binding.custodianAccountId
    && isProjectWorkspaceSyncOpenActionV1(binding.actionId) && readExternalActionBindingAuthority(binding) === 'present_user'
    && admission !== undefined && !admission.child && admission.source.role === 'manage'
    && admission.source.actorAccountId === binding.accountId && admission.source.custodianAccountId === binding.accountId;
}

function matchesSessionStartCopyScope(binding: ExternalActionExecutionAuthorizationV1['binding'],
  scope: SessionStartCopySourceV1, receiver: RestrictedCopyReceiverInstallationV1) {
  const admission = readSessionCopyAdmissionV1(binding);
  return admission && admission.relationshipId === deriveWorkspaceSyncRelationshipId(binding.requestId)
    && admission.source.machineId === resolveWorkspaceSyncExecutionMachineIdV1(scope.source)
    && admission.sourceWorkspaceRefId === scope.source.workspaceId && scope.source.serverId === binding.serverIdentityId
    && (scope.source.kind !== 'managed' || scope.source.controller.installationId === admission.source.installationId)
    && scope.target.serverId === binding.serverIdentityId && scope.target.machineId === binding.machineId
    && receiver.machineId === binding.machineId && receiver.installationId === binding.installationId ? admission.source : undefined;
}

function sessionStartCopyProofRequest(binding: ExternalActionExecutionAuthorizationV1['binding'],
  scope: SessionStartCopySourceV1, receivingInstallation: RestrictedCopyReceiverInstallationV1) {
  return { kind: 'session_start_copy_source', binding, scope, receivingInstallation } as const;
}

export function sealSessionStartCopySourceV1(input: Pick<CredentialRequesterAccountContextInput,
    'authorization' | 'accountProofKeys' | 'randomBytes'> & Readonly<{
  scope: SessionStartCopySourceV1;
  receivingInstallation: RestrictedCopyReceiverInstallationV1;
  receiver: InstallationRecipientV1 & { executorKeyPin?: InstallationKeyPinV1 | null };
  source: RestrictedCopySealInput['restrictedProjectCopy']['source'];
}>): z.infer<typeof SessionRequesterInstallationSealedBootstrapV1Schema> {
  const authorization = parseSentAuthorization(input.authorization);
  const { binding } = authorization;
  const { source, scope, receivingInstallation, receiver } = input;
  const admitted = matchesSessionStartCopyScope(binding, scope, receivingInstallation);
  if (!admitted || admitted.machineId !== source.machineId || admitted.installationId !== source.installationId
    || receivingInstallation.installationMlDsa65PublicKey !== encodeBase64(receiver.installationMlDsa65PublicKey, 'base64url')
    || receivingInstallation.installationXWingPublicKey !== encodeBase64(receiver.installationXWing.publicKey, 'base64url')) {
    throw new Error('requester_account_prepare_root_mismatch');
  }
  const encrypted = binding.accountEncryptionMode === 'e2ee';
  if (encrypted && (!input.accountProofKeys || !receiver.executorKeyPin || !source.executorKeyPin)) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_material_unavailable',
      error: 'requester_account_material_unavailable', effectAttempted: false });
  }
  if (encrypted) assertExecutorKeyPinnedV1({ ...receiver, machineId: binding.machineId,
    installationId: binding.installationId, randomBytes: input.randomBytes });
  const accountKeyProof = encrypted && input.accountProofKeys
    ? createRequesterAccountKeyProofV1(sessionStartCopyProofRequest(binding, scope, receivingInstallation), input.accountProofKeys) : undefined;
  const plaintext = SessionStartCopySourcePlaintextV1Schema.parse({ v: 1,
    authorization: { v: authorization.v, token: authorization.token, binding },
    purpose: { kind: 'session_start_copy_source' }, scope, receivingInstallation, ...(accountKeyProof ? { accountKeyProof } : {}) });
  return sealInstallationContext({ ...source, randomBytes: input.randomBytes, plaintext,
    context: authorizationBoxContextV1(authorization), accountEncryptionMode: binding.accountEncryptionMode });
}

export function openSessionStartCopySourceV1(input: Omit<OpenManagedControllerActionCodecInput, 'authorization'> & Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  seal: z.infer<typeof SessionRequesterInstallationSealedBootstrapV1Schema>;
  /** Current recipient identity obtained through authenticated Home admission. */
  receivingInstallation: RestrictedCopyReceiverInstallationV1;
  originalEnvelope?: ExternalActionRequestEnvelope;
}>): Readonly<{
  accountId: string; requestId: string; scope: SessionStartCopySourceV1;
  receivingInstallation: RestrictedCopyReceiverInstallationV1;
  provenRequest: Readonly<{ request: ReturnType<typeof sessionStartCopyProofRequest>; proof?: RequesterAccountKeyProofV1 }>;
}> | null {
  try {
    const { authorization } = input;
    if (input.seal.installationId !== input.installationId || authorization.binding.serverIdentityId !== input.serverIdentityId) return null;
    const opened = openInstallationSealedContext(input.seal, authorizationBoxContextV1(authorization), input.installationXWing);
    if (!opened || !('scope' in opened) || opened.purpose.kind !== 'session_start_copy_source'
      || !sameStrictJsonValue(opened.authorization, { v: authorization.v, token: authorization.token, binding: authorization.binding })) return null;
    const { binding } = opened.authorization;
    const { scope, receivingInstallation, accountKeyProof } = opened;
    const admitted = matchesSessionStartCopyScope(binding, scope, receivingInstallation);
    if (!admitted || admitted.machineId !== input.machineId || admitted.installationId !== input.installationId
      || !sameStrictJsonValue(receivingInstallation, input.receivingInstallation)) return null;
    if (binding.accountEncryptionMode === 'plain') {
      const envelope = input.originalEnvelope;
      if (accountKeyProof || envelope?.v !== 1 || computeExternalActionRequestEnvelopeDigestV1(envelope) !== binding.requestEnvelopeDigest
        || !sameStrictJsonValue(scope, readStartCopySourceV1(binding.actionId, envelope.input, binding.requestId, envelope.target))) return null;
    } else if (binding.accountEncryptionMode !== 'e2ee' || !accountKeyProof) return null;
    return { accountId: binding.accountId, requestId: binding.requestId, scope, receivingInstallation,
      provenRequest: { request: sessionStartCopyProofRequest(binding, scope, receivingInstallation),
        ...(accountKeyProof ? { proof: accountKeyProof } : {}) } };
  } catch {
    return null;
  }
}

function sealRestrictedProjectCopy(input: InstallationRecipientV1 & RestrictedCopySealInput, authorization: ExternalActionExecutionAuthorizationV1) {
  const { binding } = authorization;
  const { request, rows, receivingInstallation, source } = input.restrictedProjectCopy;
  if (!hasRestrictedProjectCopySourceV1(binding) || !isWorkspaceSyncPreparationRoot(authorization, request, source)
    || receivingInstallation.machineId !== binding.machineId || receivingInstallation.installationId !== binding.installationId
    || receivingInstallation.installationMlDsa65PublicKey !== encodeBase64(input.installationMlDsa65PublicKey, 'base64url')
    || receivingInstallation.installationXWingPublicKey !== encodeBase64(input.installationXWing.publicKey, 'base64url')) {
    throw new Error('requester_account_prepare_root_mismatch');
  }
  const accountKeyProof = binding.accountEncryptionMode === 'e2ee' && input.accountProofKeys
    ? createRequesterAccountKeyProofV1(workspaceSyncOpenProofRequest(binding, request, rows, receivingInstallation), input.accountProofKeys)
    : undefined;
  if (binding.accountEncryptionMode === 'e2ee' && (!accountKeyProof || !input.transportMaterial)) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_material_unavailable',
      error: 'requester_account_material_unavailable', effectAttempted: false });
  }
  const context = authorizationBoxContextV1(authorization);
  const sourcePlaintext = RestrictedCopySourcePlaintextV1Schema.parse({ v: 1, authorization,
    purpose: { kind: 'workspace_sync_prepare', controller: { machineId: source.machineId, installationId: source.installationId }, request },
    restrictedCopySource: { rows, receivingInstallation, ...(accountKeyProof ? { accountKeyProof } : {}) },
  });
  const sourceSeal = sealInstallationContext({ ...source, randomBytes: input.randomBytes,
    context, plaintext: sourcePlaintext, accountEncryptionMode: binding.accountEncryptionMode });
  const plaintext = RestrictedCopyReceiverPlaintextV1Schema.parse({ v: 1, authorization, purpose: input.purpose,
    restrictedCopy: { rows, source: sourceSeal },
  });
  const requesterAccountContext = sealInstallationContext({ ...input, context, plaintext,
    machineId: binding.machineId, installationId: binding.installationId, accountEncryptionMode: binding.accountEncryptionMode });
  const transportBinding = input.transportMaterial ? readInvocationTransportKeyBinding(authorization) : null;
  if (input.transportMaterial && transportBinding?.kind !== 'external_action_invocation_key') throw new Error('invocation_transport_scope_mismatch');
  return { ...authorization, requesterAccountContext,
    ...(input.transportMaterial && transportBinding ? { invocationTransportKey: sealInvocationTransportKey({ ...input, transportBinding, invocationSecret: input.transportMaterial.machineKey }) } : {}),
  };
}

type VerifiedActionDeliveryInput = VerifiedInstallationRecipientV1 & (RestrictedCopySealInput |
  (CredentialRequesterAccountContextInput & Readonly<{
    purpose: Extract<ExternalActionRequesterAccountContextPurposeV1, { kind: 'external_action' | 'managed_finite_wake' }>;
  }>));

/** Deliver fresh credentials or work keys only to the installation verified for this carrier. */
export function sealVerifiedActionDeliveryV1(input: VerifiedActionDeliveryInput): ExternalActionExecutionAuthorizationV1 {
  const { binding, managedFiniteWake } = input.authorization;
  const target = input.purpose.kind === 'managed_finite_wake' ? managedFiniteWake?.target.controller : binding;
  if (!target) throw new Error('requester_account_controller_mismatch');
  assertVerifiedInstallationRecipientScopeV1(input, { ...target, homeId: binding.serverIdentityId });
  return 'restrictedProjectCopy' in input ? sealExternalActionRequesterAccountContextV1(input)
    : sealExternalActionRequesterAccountContextV1(input);
}

export function sealExternalActionRequesterAccountContextV1(input: InstallationRecipientV1 & RestrictedCopySealInput): ExternalActionExecutionAuthorizationV1;
export function sealExternalActionRequesterAccountContextV1(input: InstallationRecipientV1 & CredentialRequesterAccountContextInput): ExternalActionExecutionAuthorizationV1;
export function sealExternalActionRequesterAccountContextV1(input: InstallationRecipientV1 &
  (CredentialRequesterAccountContextInput | RestrictedCopySealInput)): ExternalActionExecutionAuthorizationV1 {
  const authorization = parseSentAuthorization(input.authorization);
  if ('restrictedProjectCopy' in input) return sealRestrictedProjectCopy(input, authorization);
  const refusal = readRestrictedRequesterAccountRefusalV1(authorization.binding, 'account_credentials');
  if (refusal) throw createActionExecuteFailureError(refusal);
  if (input.purpose.kind === 'external_action' && isManagedControllerCodecActionV1(authorization.binding)
    && authorization.binding.accountId !== authorization.binding.custodianAccountId)
    throw new Error('managed_controller_credentials_forbidden');
  const preparation = input.purpose.kind === 'workspace_sync_prepare' ? input.purpose : undefined;
  const moveRecipient = input.purpose.kind === 'machine_rpc' ? input.purpose.recipient : undefined;
  if (moveRecipient && !isReviewedChildRecipientPurposeV1(authorization, input.purpose)) throw new Error('requester_account_move_root_mismatch');
  if (preparation && !isWorkspaceSyncPreparationRoot(authorization, preparation.request, preparation.controller)) throw new Error('requester_account_prepare_root_mismatch');
  const wake = input.purpose.kind === 'managed_finite_wake' ? authorization.managedFiniteWake : undefined;
  if (input.purpose.kind === 'managed_finite_wake' && (!wake?.target.controller
    || createCanonicalJsonSigningInput(wake.target) !== createCanonicalJsonSigningInput(input.purpose.target)
    || wake.installationMlDsa65PublicKey !== encodeBase64(input.installationMlDsa65PublicKey, 'base64url')
    || wake.installationXWingPublicKey !== encodeBase64(input.installationXWing.publicKey, 'base64url'))) {
    throw new Error('requester_account_controller_mismatch');
  }
  const destinationOwnerAccountId = readRequesterAccountContextTargetOwnerAccountIdV1(authorization, input.purpose);
  const ownDestination = destinationOwnerAccountId === authorization.binding.accountId;
  const projectSyncPreparation = preparation !== undefined && isProjectWorkspaceSyncOpenActionV1(authorization.binding.actionId);
  const ownProjectSyncPair = projectSyncPreparation && isOwnWorkspaceSyncProjectOpenV1(authorization.binding);
  if (projectSyncPreparation && !ownProjectSyncPair && !input.workspaceSyncRows) throw createActionExecuteFailureError({
    ok: false, errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable', effectAttempted: false,
  });
  const ownRequest = authorization.binding.accountEncryptionMode === 'e2ee' && ownDestination && !projectSyncPreparation;
  const syncOpenInput = input.workspaceSyncRows && (input.purpose.kind === 'external_action' || input.purpose.kind === 'machine_rpc')
    && authorization.binding.workspaceSyncAdmission?.source.custodianAccountId === authorization.binding.accountId
    && isWorkspaceSyncPreparationRoot(authorization, input.workspaceSyncOpenInput)
    ? OpenProjectInputV1Schema.parse(input.workspaceSyncOpenInput) : undefined;
  const carried = wake && input.invocation ? withoutSelectedProviderConnection(input.invocation) : input.invocation;
  // The content of an own encrypted call travels with its input, under the Account key.
  const invocation = carried && ownRequest ? splitExternalActionInvocationContentV1(carried).invocation : carried;
  const plaintext = RequesterAccountContextPlaintextV1Schema.parse({ v: 1,
    authorization: { v: authorization.v, token: authorization.token, binding: authorization.binding },
    purpose: projectRequesterAccountContextPurpose(input.purpose, authorization.binding.machineId),
    credentials: input.credentials,
    ...(input.workflowRunBirth ? { workflowRunBirth: input.workflowRunBirth } : {}),
    ...(input.workflowReplaySourceKey ? { workflowReplaySourceKey: input.workflowReplaySourceKey } : {}),
    ...(input.workflowRunSources?.length ? { workflowRunSources: input.workflowRunSources } : {}),
    ...(input.runSignIns ? { runSignIns: input.runSignIns } : {}),
    ...(input.reviewRunKey ? { reviewRunKey: input.reviewRunKey } : {}),
    ...(input.reviewRoles ? { reviewRoles: input.reviewRoles } : {}),
    ...(input.machineSetupPreset ? { machineSetupPreset: input.machineSetupPreset } : {}),
    ...(input.workspaceSyncRows ? { workspaceSyncRows: input.workspaceSyncRows } : {}),
    ...(syncOpenInput ? { workspaceSyncOpenInput: syncOpenInput } : {}),
    ...(input.secretAnswer ? { secretAnswer: input.secretAnswer } : {}),
    ...(invocation ? { invocation } : {}) });
  const mode = authorization.binding.accountEncryptionMode;
  if (mode === undefined) throw new Error('requester_account_mode_mismatch');
  // Another person's installation opens an encrypted Action only with its one-request key; a stored request brings its own.
  if (mode === 'e2ee' && input.purpose.kind === 'external_action' && !input.transportMaterial && !authorization.invocationTransportKey
    && destinationOwnerAccountId !== authorization.binding.accountId) {
    throw createActionExecuteFailureError({
      ok: false, errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable', effectAttempted: false,
    });
  }
  // A forwarded native request can name an exact recipient without an Account id on the sender.
  // Its receiving admission determines whether that installation can use the proof.
  const forwardedRequest = mode === 'e2ee' && destinationOwnerAccountId === undefined
    && (moveRecipient !== undefined || preparation !== undefined);
  const accountKeyProof = projectSyncPreparation
    ? input.forwardedWorkspaceSyncOpenProof ?? (ownProjectSyncPair && input.accountProofKeys
      ? createRequesterAccountKeyProofV1(workspaceSyncOpenProofRequest(authorization.binding, preparation.request, plaintext.workspaceSyncRows),
        input.accountProofKeys)
      : undefined)
    : input.accountProofKeys && syncOpenInput && plaintext.workspaceSyncRows
      ? createRequesterAccountKeyProofV1(workspaceSyncOpenProofRequest(authorization.binding, syncOpenInput, plaintext.workspaceSyncRows), input.accountProofKeys)
      : (ownDestination || forwardedRequest) && input.accountProofKeys
        ? createRequesterAccountKeyProofV1(plaintext, input.accountProofKeys) : undefined;
  if (ownRequest && !accountKeyProof) throw createActionExecuteFailureError({
    ok: false, errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable', effectAttempted: false,
  });
  const invocationTransportKey = input.transportMaterial ? (() => {
    const binding = readInvocationTransportKeyBinding(authorization);
    if (binding?.kind !== 'external_action_invocation_key' || input.purpose.kind !== 'external_action') {
      throw new Error('invocation_transport_scope_mismatch');
    }
    return sealInvocationTransportKey({ ...input, transportBinding: binding, invocationSecret: input.transportMaterial.machineKey });
  })() : undefined;
  const responseKey = invocationTransportKey ?? authorization.invocationTransportKey;
  const scopedWork = mode === 'e2ee' && input.purpose.kind === 'external_action' && responseKey
    && authorization.binding.accountId !== authorization.binding.custodianAccountId;
  const guestWorkKey = scopedWork && input.guestWorkKey ? encodeBase64(input.guestWorkKey) : undefined;
  const guestWorkProofs = scopedWork && input.guestWorkProofKeys?.length
    ? createScopedWorkProofsV1({ ...plaintext, ...(guestWorkKey ? { guestWorkKey } : {}), responseKey }, input.guestWorkProofKeys)
    : undefined;
  const sealed = sealInstallationContext({ ...input, context: authorizationBoxContextV1(authorization),
    plaintext: { ...plaintext, ...(accountKeyProof ? { accountKeyProof } : {}),
      ...(guestWorkKey ? { guestWorkKey } : {}), ...(guestWorkProofs ? { guestWorkProofs } : {}) },
    installationId: moveRecipient?.installationId ?? preparation?.controller.installationId ?? wake?.target.controller?.installationId ?? authorization.binding.installationId,
    machineId: moveRecipient?.machineId ?? preparation?.controller.machineId ?? wake?.target.controller?.machineId ?? authorization.binding.machineId,
    accountEncryptionMode: mode,
  });
  if (wake) {
    // The certificate is for the sender. The receiver opens the context under the admitted controller target.
    const { target, installationMlDsa65PublicKey, installationXWingPublicKey, requesterCredentialDisclosure } = wake;
    return { ...authorization, managedFiniteWake: { target, installationMlDsa65PublicKey, installationXWingPublicKey,
      ...(requesterCredentialDisclosure ? { requesterCredentialDisclosure } : {}), requesterAccountContext: sealed } };
  }
  return { ...authorization, requesterAccountContext: sealed, ...(invocationTransportKey ? { invocationTransportKey } : {}) };
}

/** Authority is verified by ingress first; opening can only recover this exact root's private custody. */
type OpenRequesterAccountContextInput = Readonly<{
  authorization: unknown;
  purpose: ExternalActionRequesterAccountContextPurposeV1;
  machineId: string;
  installationId: string;
  serverIdentityId: string;
  installationXWing: InstallationXWingOpenerV1;
}>;
type OpenManagedControllerActionCodecInput = Omit<OpenRequesterAccountContextInput, 'purpose'>;

export function openRestrictedProjectCopyReceiverV1(input: OpenManagedControllerActionCodecInput): Readonly<{
  rows: WorkspaceSyncRequestRowsV1;
  source: z.infer<typeof SessionRequesterInstallationSealedBootstrapV1Schema>;
}> | null {
  const plaintext = openInstallationContext({ ...input, purpose: { kind: 'external_action' } });
  if (!plaintext || !('restrictedCopy' in plaintext) || !hasRestrictedProjectCopySourceV1(plaintext.authorization.binding)) return null;
  if (plaintext.restrictedCopy.source.installationId !== plaintext.authorization.binding.workspaceSyncAdmission?.source.installationId) return null;
  return plaintext.restrictedCopy;
}

export function openRestrictedProjectCopySourceV1(input: OpenManagedControllerActionCodecInput & Readonly<{ request: OpenProjectInputV1 }>): Readonly<{
  rows: WorkspaceSyncRequestRowsV1;
  receivingInstallation: RestrictedCopyReceiverInstallationV1;
  provenRequest: Readonly<{ request: ReturnType<typeof workspaceSyncOpenProofRequest>; proof?: RequesterAccountKeyProofV1 }>;
}> | null {
  const plaintext = openInstallationContext({ ...input, purpose: { kind: 'workspace_sync_prepare',
    controller: { machineId: input.machineId, installationId: input.installationId }, request: input.request } });
  if (!plaintext || !('restrictedCopySource' in plaintext)) return null;
  const { binding } = plaintext.authorization;
  const { rows, receivingInstallation, accountKeyProof } = plaintext.restrictedCopySource;
  if (!hasRestrictedProjectCopySourceV1(binding) || receivingInstallation.machineId !== binding.machineId
    || receivingInstallation.installationId !== binding.installationId) return null;
  return { rows, receivingInstallation, provenRequest: {
    request: workspaceSyncOpenProofRequest(binding, input.request, rows, receivingInstallation),
    ...(accountKeyProof ? { proof: accountKeyProof } : {}),
  } };
}

export function openExternalActionRequesterAccountContextV1(input: OpenRequesterAccountContextInput & Readonly<{ includeInvocation: true }>):
  Readonly<{ credentials: z.infer<typeof SessionRequesterBootstrapCredentialsV1Schema>; invocation?: ExternalActionRequesterInvocationV1;
    provenRequest: ProvenRequesterRequestV1; workflowRunBirth?: WorkflowRunBirthV1; workflowReplaySourceKey?: WorkflowReplaySourceKeyV1;
    workflowRunSources?: readonly WorkflowRunSavedSourceV1[];
    runSignIns?: WorkflowRunSignInsV1; reviewRunKey?: ReviewRunKeyV1; reviewRoles?: RequesterRolesV1;
    machineSetupPreset?: MachineSetupRequesterPresetV1;
    workspaceSyncRows?: WorkspaceSyncRequestRowsV1; secretAnswer?: RequestedSecretAnswerV1;
    guestWorkKey?: string; guestWorkProof?: ManagedControllerOpenedActionCodec['guestWorkProof'];
  }> | null;
export function openExternalActionRequesterAccountContextV1(input: OpenRequesterAccountContextInput): z.infer<typeof SessionRequesterBootstrapCredentialsV1Schema> | null;
export function openExternalActionRequesterAccountContextV1(input: OpenRequesterAccountContextInput & Readonly<{ includeInvocation?: boolean }>):
  z.infer<typeof SessionRequesterBootstrapCredentialsV1Schema> | Readonly<{ credentials: z.infer<typeof SessionRequesterBootstrapCredentialsV1Schema>;
    invocation?: ExternalActionRequesterInvocationV1; provenRequest: ProvenRequesterRequestV1; workflowRunBirth?: WorkflowRunBirthV1;
    workflowReplaySourceKey?: WorkflowReplaySourceKeyV1;
    machineSetupPreset?: MachineSetupRequesterPresetV1;
    workflowRunSources?: readonly WorkflowRunSavedSourceV1[]; runSignIns?: WorkflowRunSignInsV1; workspaceSyncRows?: WorkspaceSyncRequestRowsV1;
    reviewRunKey?: ReviewRunKeyV1; reviewRoles?: RequesterRolesV1; secretAnswer?: RequestedSecretAnswerV1;
    guestWorkKey?: string; guestWorkProof?: ManagedControllerOpenedActionCodec['guestWorkProof'] }> | null {
  const plaintext = openInstallationContext(input);
  if (!plaintext || !('credentials' in plaintext)) return null;
  const syncOpen = input.purpose.kind === 'workspace_sync_prepare'
    && isProjectWorkspaceSyncOpenActionV1(plaintext.authorization.binding.actionId) ? input.purpose : undefined;
  if (syncOpen && ((!plaintext.workspaceSyncRows && !isOwnWorkspaceSyncProjectOpenV1(plaintext.authorization.binding))
    || plaintext.invocation || plaintext.workspaceSyncOpenInput)) return null;
  const originalOpen = plaintext.workspaceSyncOpenInput;
  if (originalOpen && (input.purpose.kind !== 'external_action' && input.purpose.kind !== 'machine_rpc' || !plaintext.workspaceSyncRows
    || plaintext.authorization.binding.workspaceSyncAdmission?.source.custodianAccountId !== plaintext.authorization.binding.accountId
    || !isWorkspaceSyncPreparationRoot(plaintext.authorization, originalOpen))) return null;
  if (!input.includeInvocation) return plaintext.credentials;
  const { accountKeyProof, guestWorkKey, guestWorkProofs, ...context } = plaintext;
  const scopedWork = input.purpose.kind === 'external_action' && plaintext.authorization.binding.accountEncryptionMode === 'e2ee'
    && plaintext.authorization.binding.accountId !== plaintext.authorization.binding.custodianAccountId;
  const responseKey = scopedWork ? ExternalActionExecutionAuthorizationV1Schema.parse(input.authorization).invocationTransportKey : undefined;
  const openInput = syncOpen?.request ?? originalOpen;
  const request = openInput
    ? workspaceSyncOpenProofRequest(plaintext.authorization.binding, openInput, plaintext.workspaceSyncRows) : context;
  return { credentials: plaintext.credentials, provenRequest: { request, ...(accountKeyProof ? { proof: accountKeyProof } : {}) },
    ...(responseKey && guestWorkKey ? { guestWorkKey } : {}),
    ...(responseKey && guestWorkProofs
      ? { guestWorkProof: { request: { ...context, ...(guestWorkKey ? { guestWorkKey } : {}), responseKey }, proofs: guestWorkProofs } } : {}),
    ...(plaintext.workflowRunBirth ? { workflowRunBirth: plaintext.workflowRunBirth } : {}),
    ...(plaintext.workflowReplaySourceKey ? { workflowReplaySourceKey: plaintext.workflowReplaySourceKey } : {}),
    ...(plaintext.workflowRunSources ? { workflowRunSources: plaintext.workflowRunSources } : {}),
    ...(plaintext.runSignIns ? { runSignIns: plaintext.runSignIns } : {}),
    ...(plaintext.reviewRunKey ? { reviewRunKey: plaintext.reviewRunKey } : {}),
    ...(plaintext.reviewRoles ? { reviewRoles: plaintext.reviewRoles } : {}),
    ...(plaintext.machineSetupPreset ? { machineSetupPreset: plaintext.machineSetupPreset } : {}),
    ...(plaintext.workspaceSyncRows ? { workspaceSyncRows: plaintext.workspaceSyncRows } : {}),
    ...(plaintext.secretAnswer ? { secretAnswer: plaintext.secretAnswer } : {}),
    ...(plaintext.invocation ? { invocation: plaintext.invocation } : {}) };
}

/** Plain deployment invocations can use the installation's one-use key. */
export function isPlainDeploymentReadInvocationTransportV1(binding: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  return 'authentication' in binding && binding.accountEncryptionMode === 'plain'
    && (isDeploymentReadOnlyCarrierAdmissionV1(binding.deploymentReadAdmission)
      || isRestrictedDeploymentReadCodecV1(binding)
      || binding.deploymentBackupHistoryAudience !== undefined
      || binding.accountId !== binding.custodianAccountId && isDeploymentDatabaseStatementWriteAdmissionV1(binding.deploymentReadAdmission));
}

function readInvocationTransportKeyBinding(authorization: ExternalActionExecutionAuthorizationV1) {
  const { binding } = authorization;
  if (!isPlainDeploymentReadInvocationTransportV1(binding) && (binding.accountEncryptionMode !== 'e2ee'
    || !binding.custodianAccountId || binding.accountId === binding.custodianAccountId)) return null;
  const { serverIdentityId, accountId, machineId, installationId, requestId, requestEnvelopeDigest } = binding;
  const placement = { serverIdentityId, accountId, machineId, installationId, requestId, requestEnvelopeDigest };
  if ('authentication' in binding) return { kind: 'external_action_invocation_key' as const, mode: binding.accountEncryptionMode ?? 'e2ee',
    binding: { ...placement, ...(binding.workflowActionOrigin ? { workflowRunId: binding.workflowActionOrigin.runId } : {}) } };
  if (authorization.requesterAccountContext || !isOriginalSessionInputAccountActionCustody(binding)
    || binding.target.kind !== 'session') return null;
  return { kind: 'external_action_token_session_invocation_key' as const, mode: 'e2ee' as const,
    binding: { ...placement, credentialId: binding.credentialId, actionId: binding.actionId, sessionId: binding.target.sessionId } };
}

type SealInvocationKeyInputV1 = InstallationRecipientV1 & Readonly<{
  executorKeyPin?: InstallationKeyPinV1 | null;
  invocationSecret: Uint8Array;
  sessionDataKey?: Uint8Array;
  randomBytes(length: number): Uint8Array;
}>;
/** The key is bound to the one request it opens, not to the sign-in beside it. */
function invocationKeyBoxContextV1(transportBinding: NonNullable<ReturnType<typeof readInvocationTransportKeyBinding>>): Uint8Array {
  return new TextEncoder().encode(createCanonicalJsonSigningInput(transportBinding));
}

function sealInvocationTransportKey(input: SealInvocationKeyInputV1 & Readonly<{
  transportBinding: NonNullable<ReturnType<typeof readInvocationTransportKeyBinding>>;
}>) {
  const { kind, binding } = input.transportBinding;
  const plaintext = ExternalActionInvocationTransportKeyV1Schema.parse({
    v: 1, kind, binding, transportKey: encodeBase64(input.invocationSecret),
    ...(input.sessionDataKey ? { sessionDataKey: encodeBase64(input.sessionDataKey) } : {}),
  });
  return sealInstallationContext({ ...input, plaintext, context: invocationKeyBoxContextV1(input.transportBinding),
    installationId: binding.installationId, machineId: binding.machineId,
    accountEncryptionMode: input.transportBinding.mode,
    ...(kind === 'external_action_token_session_invocation_key' ? { executorKeyPin: input.executorKeyPin ?? null } : {}),
  });
}

/** Seal only the invocation secret and this token invocation's exact Session key. */
export function sealExternalActionApiTokenInvocationV1(input: SealInvocationKeyInputV1 & Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1; executorKeyPin: InstallationKeyPinV1 | null;
}>): ExternalActionExecutionAuthorizationV1 {
  const authorization = parseSentAuthorization(input.authorization);
  const transportBinding = readInvocationTransportKeyBinding(authorization);
  if (transportBinding?.kind !== 'external_action_token_session_invocation_key') {
    throw new Error('invocation_transport_scope_mismatch');
  }
  return { ...authorization, invocationTransportKey: sealInvocationTransportKey({ ...input, transportBinding }) };
}

/** Seal the invocation key when the installation already has the requester's sign-in. */
export function sealExternalActionOwnInstallationInvocationV1(input: Omit<SealInvocationKeyInputV1, 'sessionDataKey' | 'executorKeyPin'> & Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
}>): ExternalActionExecutionAuthorizationV1 {
  const authorization = parseSentAuthorization(input.authorization);
  const transportBinding = readInvocationTransportKeyBinding(authorization);
  if (transportBinding?.kind !== 'external_action_invocation_key') throw new Error('invocation_transport_scope_mismatch');
  return { ...authorization, invocationTransportKey: sealInvocationTransportKey({ ...input, transportBinding }) };
}

type OpenInvocationTransportKeyInputV1 = Omit<OpenRequesterAccountContextInput, 'purpose' | 'authorization'> & Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
}>;
type OpenedInvocationTransportV1 = Readonly<{
  material: ExternalActionEncryptionMaterialV2;
  sessionDataKey?: Uint8Array;
}>;

/** Called by the daemon's reviewed-envelope reader after it verifies the exact signed root. */
export function openExternalActionInvocationTransportKeyV1(input: OpenInvocationTransportKeyInputV1): ExternalActionInvocationMaterialV2 | null;
export function openExternalActionInvocationTransportKeyV1(
  input: OpenInvocationTransportKeyInputV1 & Readonly<{ includeSessionMaterial: true }>,
): OpenedInvocationTransportV1 | null;
export function openExternalActionInvocationTransportKeyV1(
  input: OpenInvocationTransportKeyInputV1 & Readonly<{ includeSessionMaterial?: true }>,
): ExternalActionInvocationMaterialV2 | OpenedInvocationTransportV1 | null {
  const transportBinding = readInvocationTransportKeyBinding(input.authorization);
  if (!transportBinding) return null;
  const { kind, binding } = transportBinding;
  const sealed = input.authorization.invocationTransportKey;
  if (!sealed || sealed.installationId !== input.installationId || binding.installationId !== input.installationId
    || binding.machineId !== input.machineId || binding.serverIdentityId !== input.serverIdentityId) return null;
  try {
    const opened = ExternalActionInvocationTransportKeyV1Schema.safeParse(openInstallationSealedValue(sealed,
      invocationKeyBoxContextV1(transportBinding), input.installationXWing));
    if (!opened.success || opened.data.kind !== kind
      || createCanonicalJsonSigningInput(opened.data.binding) !== createCanonicalJsonSigningInput(binding)) return null;
    if (opened.data.kind === 'external_action_token_session_invocation_key') {
      return input.includeSessionMaterial ? {
        material: { type: 'contentRoot', contentRoot: decodeBase64(opened.data.transportKey) },
        ...(opened.data.sessionDataKey ? { sessionDataKey: decodeBase64(opened.data.sessionDataKey) } : {}),
      } : null;
    }
    const material = { type: 'dataKey' as const, machineKey: decodeBase64(opened.data.transportKey) };
    return input.includeSessionMaterial ? { material } : material;
  } catch { return null; }
}

/** The collector can recover its exact Environment Artifact key, with no Account credentials. */
type ManagedControllerCodecMaterial = Readonly<{ type: 'dataKey'; machineKey: Uint8Array }>;
export type ManagedControllerOpenedActionCodec = Readonly<{
  material: ManagedControllerCodecMaterial;
  provenRequest?: ProvenRequesterRequestV1;
  guestWorkProof?: Readonly<{ request: Readonly<Record<string, unknown>>; proofs: readonly string[] }>;
  guestWorkKey?: Uint8Array;
  invocation?: ExternalActionRequesterInvocationV1;
  machineSetupAppBlockIds?: string[];
  telemetryEnvironmentContentKey?: Uint8Array;
  restrictedSessionBirth?: RestrictedSessionBirthV1;
  restrictedReviewBirth?: RestrictedReviewBirthV1;
  reviewRunKey?: ReviewRunKeyV1;
  restrictedWorkflowBirth?: RestrictedWorkflowBirthV1;
  backgroundStartMode?: 'plain';
  runSignIns?: WorkflowRunSignInsV1;
  reviewRoles?: RequesterRolesV1;
  startValues?: RestrictedSessionStartValuesV1;
  workspaceSyncRows?: WorkspaceSyncRequestRowsV1;
}>;
export function openManagedControllerActionCodecV1(input: OpenManagedControllerActionCodecInput & Readonly<{ includeInvocation: true }>): ManagedControllerOpenedActionCodec | null;
export function openManagedControllerActionCodecV1(input: OpenManagedControllerActionCodecInput): ManagedControllerCodecMaterial | null;
export function openManagedControllerActionCodecV1(input: OpenManagedControllerActionCodecInput & Readonly<{ includeInvocation?: boolean }>): ManagedControllerOpenedActionCodec | ManagedControllerCodecMaterial | null {
  const parsed = ExternalActionExecutionAuthorizationV1Schema.safeParse(input.authorization);
  if (!parsed.success || !(parsed.data.providerDescribeCodec || isManagedControllerCodecRootV1(parsed.data.binding))
    || (!readSessionTargetForInstalledControllerCodecV1(parsed.data.binding)
      && (parsed.data.binding.target.kind !== 'machine' || parsed.data.binding.target.machineId !== input.machineId))) return null;
  const plaintext = openInstallationContext({ ...input, purpose: { kind: 'managed_controller_codec' } });
  if (!plaintext || !hasManagedCodecPurpose(plaintext, 'managed_controller_codec')) return null;
  const material: ManagedControllerCodecMaterial = { type: 'dataKey', machineKey: decodeBase64(plaintext.codec.machineKey) };
  const { accountKeyProof, guestWorkProofs, ...request } = plaintext;
  const scopedWork = plaintext.authorization.binding.accountEncryptionMode === 'e2ee'
    && plaintext.authorization.binding.accountId !== plaintext.authorization.binding.custodianAccountId;
  return input.includeInvocation ? { material,
    ...(accountKeyProof ? { provenRequest: { request, proof: accountKeyProof } } : {}),
    ...(scopedWork && guestWorkProofs ? { guestWorkProof: { request, proofs: guestWorkProofs } } : {}),
    ...(scopedWork && plaintext.guestWorkKey ? { guestWorkKey: decodeBase64(plaintext.guestWorkKey) } : {}),
    ...(plaintext.telemetryEnvironmentContentKey ? { telemetryEnvironmentContentKey: decodeBase64(plaintext.telemetryEnvironmentContentKey) } : {}),
    ...(plaintext.machineSetupAppBlockIds ? { machineSetupAppBlockIds: plaintext.machineSetupAppBlockIds } : {}),
    ...(plaintext.restrictedSessionBirth ? { restrictedSessionBirth: plaintext.restrictedSessionBirth } : {}),
    ...(plaintext.restrictedReviewBirth ? { restrictedReviewBirth: plaintext.restrictedReviewBirth } : {}),
    ...(plaintext.reviewRunKey ? { reviewRunKey: plaintext.reviewRunKey } : {}),
    ...(plaintext.restrictedWorkflowBirth ? { restrictedWorkflowBirth: plaintext.restrictedWorkflowBirth } : {}),
    ...(plaintext.backgroundStartMode ? { backgroundStartMode: plaintext.backgroundStartMode } : {}),
    ...(plaintext.runSignIns ? { runSignIns: plaintext.runSignIns } : {}),
    ...(plaintext.reviewRoles ? { reviewRoles: plaintext.reviewRoles } : {}),
    ...(plaintext.startValues ? { startValues: plaintext.startValues } : {}),
    ...(plaintext.workspaceSyncRows ? { workspaceSyncRows: plaintext.workspaceSyncRows } : {}),
    ...('invocation' in plaintext && plaintext.invocation ? { invocation: plaintext.invocation } : {}) } : material;
}

function openInstallationContext(input: OpenManagedControllerActionCodecInput & Readonly<{
  purpose: ExternalActionRequesterAccountContextPurposeV1 | Readonly<{ kind: 'managed_controller_codec' }>;
}>) {
  try {
    const parsed = ExternalActionExecutionAuthorizationV1Schema.safeParse(input.authorization);
    if (!parsed.success) return null;
    const authorization = parsed.data;
    const preparation = input.purpose.kind === 'workspace_sync_prepare' ? input.purpose : undefined;
    const moveRecipient = input.purpose.kind === 'machine_rpc' ? input.purpose.recipient : undefined;
    if (input.purpose.kind === 'machine_rpc' && moveRecipient && !isReviewedChildRecipientPurposeV1(authorization, input.purpose)) return null;
    if (preparation && !isWorkspaceSyncPreparationRoot(authorization, preparation.request, preparation.controller)) return null;
    const wake = input.purpose.kind === 'managed_finite_wake' ? authorization.managedFiniteWake : undefined;
    if (input.purpose.kind === 'managed_finite_wake' && (!wake
      || createCanonicalJsonSigningInput(wake.target) !== createCanonicalJsonSigningInput(input.purpose.target))) return null;
    const recipient = moveRecipient ?? preparation?.controller ?? wake?.target.controller ?? { machineId: authorization.binding.machineId,
      installationId: authorization.binding.installationId };
    const sealed = wake ? wake.requesterAccountContext : authorization.requesterAccountContext;
    if (!sealed || sealed.installationId !== input.installationId
      || recipient.machineId !== input.machineId || recipient.installationId !== input.installationId
      || authorization.binding.serverIdentityId !== input.serverIdentityId) return null;
    const plaintext = openInstallationSealedContext(sealed, authorizationBoxContextV1(authorization), input.installationXWing);
    if (!plaintext
      || createCanonicalJsonSigningInput(plaintext.authorization) !== createCanonicalJsonSigningInput({
        v: authorization.v, token: authorization.token, binding: authorization.binding,
      })
      || createCanonicalJsonSigningInput(plaintext.purpose) !== createCanonicalJsonSigningInput(input.purpose.kind === 'managed_controller_codec'
        ? input.purpose : projectRequesterAccountContextPurpose(input.purpose, authorization.binding.machineId))) return null;
    return plaintext;
  } catch { return null; }
}

/** Whether this purpose may seal requester custody to a recipient other than the root's own installation. */
export function isReviewedChildRecipientPurposeV1(authorization: ExternalActionExecutionAuthorizationV1,
  purpose: ExternalActionRequesterAccountContextPurposeV1): boolean {
  if (purpose.kind !== 'machine_rpc' || !purpose.recipient) return false;
  const { binding } = authorization;
  const recipient = purpose.recipient;
  // Custody leaves the root's own installation only for a child the one cross-Machine owner names.
  switch (readReviewedMachineRpcChildFamilyV1({ binding, method: purpose.method, target: recipient,
    reviewedChild: purpose.reviewedChild })) {
    case 'setup_plan': {
      const input = MachineSetupPlanInputV1Schema.safeParse(purpose.params);
      return input.success && input.data.homeId === binding.serverIdentityId && recipient.machineId === input.data.machineId;
    }
    case 'backup_receiver_setup':
      return isBackupReceiverSetupChildOperandV1({ binding, reviewedChild: purpose.reviewedChild,
        machineId: recipient.machineId, params: purpose.params });
    case 'deployment': {
      const requested = DeploymentChildRpcV1Schema.safeParse(purpose.params);
      const child = readDeploymentChildRpcV1({ deploymentChildRoot: binding.deploymentChildRoot, rootActionId: binding.actionId,
        rootPreparationAdmission: binding.deploymentPreparationAdmission, effectActionId: deploymentChildEffectActionIdForRootV1(binding.actionId,
          binding.deploymentPreparationAdmission, requested.success ? requested.data.actionId : undefined) ?? '',
        ...(purpose.reviewedChild ? { reviewedChild: purpose.reviewedChild } : {}), method: purpose.method, params: purpose.params });
      return child !== null && recipient.machineId === child.machineId && recipient.installationId === child.installationId;
    }
    case 'stop': return readSessionStopChildTargetV1(purpose.params) !== null;
    case 'session_project_files_source':
      return isSessionProjectFilesSourceOpenChildRecipientOperandV1({
        reviewedChild: purpose.reviewedChild, machineId: recipient.machineId, params: purpose.params,
      });
    case 'session_workspace_return_capture':
      return isSessionWorkspaceReturnCaptureChildOperandV1({ reviewedChild: purpose.reviewedChild,
        machineId: recipient.machineId, params: purpose.params });
    case 'service_move': case 'creation': case 'project_setup_set': case 'registry_agent_install': return true;
    // Readiness and Fleet Vitals stay on the root's own installation; no recipient is sealed for them.
    case 'readiness': case 'fleet_vitals': case null: return false;
  }
}

function workspaceSyncOpenProofRequest(binding: ExternalActionExecutionAuthorizationV1['binding'], input: unknown,
  rows?: WorkspaceSyncRequestRowsV1, receivingInstallation?: RestrictedCopyReceiverInstallationV1) {
  return { kind: 'workspace_sync_project_open', binding, input: OpenProjectInputV1Schema.parse(input), ...(rows ? { rows } : {}),
    ...(receivingInstallation ? { receivingInstallation } : {}) };
}

export function isOwnWorkspaceSyncProjectOpenV1(binding: ExternalActionExecutionAuthorizationV1['binding']): boolean {
  return binding.accountId === binding.custodianAccountId
    && binding.workspaceSyncAdmission?.source.custodianAccountId === binding.accountId;
}

export function isWorkspaceSyncPreparationRoot(authorization: ExternalActionExecutionAuthorizationV1, request: unknown,
  controller?: Readonly<{ machineId: string; installationId: string }>): boolean {
  const binding = authorization.binding;
  if (binding.target.kind !== 'machine' || binding.target.machineId !== binding.machineId) return false;
  if (isProjectWorkspaceSyncPreparationActionV1(binding.actionId)) return WorkspaceSyncPrepareBetweenRequestV1Schema.safeParse(request).success;
  const sessionCopy = readSessionCopyAdmissionV1(binding);
  if (sessionCopy) {
    const action = readWorkspaceSyncProjectOpenV1(request);
    return authorization.sessionProjectFilesSource !== undefined && action?.kind === 'copy_once'
      && !action.targetManaged && action.targetMachineId === binding.machineId
      && action.sourceWorkspaceRefId === sessionCopy.sourceWorkspaceRefId
      && (!controller || sessionCopy.source.machineId === controller.machineId
        && sessionCopy.source.installationId === controller.installationId);
  }
  const action = isProjectWorkspaceSyncOpenActionV1(binding.actionId) ? readWorkspaceSyncProjectOpenV1(request) : null;
  const source = binding.workspaceSyncAdmission;
  const restrictedCopy = hasRestrictedProjectCopySourceV1(binding);
  return action !== null && source !== undefined && (restrictedCopy
    ? action.kind === 'copy_once' && !action.targetManaged && action.checkout.kind !== 'managed'
      && OpenProjectInputV1Schema.parse(request).source.kind === 'workspace'
    : binding.accountEncryptionMode === 'e2ee')
    && action.targetMachineId === binding.machineId && action.sourceWorkspaceRefId === source.sourceWorkspaceRefId
    && (!controller || source.source.machineId === controller.machineId && source.source.installationId === controller.installationId);
}
const SessionRequesterSessionBootstrapRpcRequestV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('requester_session_bootstrap_v1'),
  scope: z.optional(z.literal('session')),
  input: SessionSpawnNewInputV2Schema,
  requesterBootstrap: z.union([SessionRequesterBootstrapV1Schema, SessionRequesterInstallationSealedBootstrapV1Schema]),
}));
const SessionRequesterWorkflowBootstrapRpcRequestV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('requester_session_bootstrap_v1'),
  scope: z.literal('workflow_trigger'),
  input: z.strictObject({
    executionTarget: z.strictObject({ serverId: z.string().check(z.minLength(1)), machineId: z.string().check(z.minLength(1)) }),
    scopeId: z.string().check(z.minLength(1)),
    automationId: z.optional(z.string().check(z.minLength(1))),
    operation: z.enum(['retain', 'retire']),
  }),
  requesterBootstrap: z.union([SessionRequesterCreationContextV1Schema, SessionRequesterInstallationSealedBootstrapV1Schema]),
}));
/** Existing private delivery, with an explicit finite/trigger custody scope instead of Session birth. */
export const SessionRequesterBootstrapRpcRequestV1Schema = lazyZodSchema(() => z.union([
  SessionRequesterSessionBootstrapRpcRequestV1Schema, SessionRequesterWorkflowBootstrapRpcRequestV1Schema,
]));
export type SessionRequesterBootstrapRpcRequestV1 = Readonly<z.infer<typeof SessionRequesterBootstrapRpcRequestV1Schema>>;

const SessionRequesterSessionBootstrapOpenedRequestV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionRequesterSessionBootstrapRpcRequestV1Schema, {
  requesterBootstrap: SessionRequesterBootstrapV1Schema,
})));
const SessionRequesterWorkflowBootstrapOpenedRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...SessionRequesterWorkflowBootstrapRpcRequestV1Schema.shape,
  requesterBootstrap: SessionRequesterCreationContextV1Schema,
  /** An encrypted Account's schedule, sealed by `sealRetainedArmedWorkflowV1`. It travels only inside the sealed box. */
  armedWorkflow: z.optional(z.string().check(z.minLength(1))),
}));
const SessionRequesterBootstrapOpenedRequestV1Schema = lazyZodSchema(() => z.union([
  SessionRequesterSessionBootstrapOpenedRequestV1Schema, SessionRequesterWorkflowBootstrapOpenedRequestV1Schema,
]));
type OpenedRequest = Readonly<z.infer<typeof SessionRequesterBootstrapOpenedRequestV1Schema>>;
export const SessionRequesterHandoffBootstrapRpcRequestV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('requester_session_handoff_bootstrap_v1'),
  input: SessionHandoffPrepareTargetPrivateRequestV1Schema,
  requesterBootstrap: z.union([SessionRequesterCreationContextV1Schema, SessionRequesterInstallationSealedBootstrapV1Schema]),
}));
export type SessionRequesterHandoffBootstrapRpcRequestV1 = Readonly<z.infer<typeof SessionRequesterHandoffBootstrapRpcRequestV1Schema>>;
const SessionRequesterHandoffBootstrapOpenedRequestV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionRequesterHandoffBootstrapRpcRequestV1Schema, {
  requesterBootstrap: SessionRequesterCreationContextV1Schema,
})));
type OpenedHandoffRequest = Readonly<z.infer<typeof SessionRequesterHandoffBootstrapOpenedRequestV1Schema>>;
/** Read-only existing-state inspection shares the same private installed-key carrier. */
export const SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('requester_session_handoff_preflight_bootstrap_v1'),
  input: SessionHandoffExistingStateCheckRequestV3Schema,
  requesterBootstrap: z.union([SessionRequesterCreationContextV1Schema, SessionRequesterInstallationSealedBootstrapV1Schema]),
}));
const SessionRequesterHandoffPreflightBootstrapOpenedRequestV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema, {
  requesterBootstrap: SessionRequesterCreationContextV1Schema,
})));
type OpenedHandoffPreflightRequest = Readonly<z.infer<typeof SessionRequesterHandoffPreflightBootstrapOpenedRequestV1Schema>>;
/** Pre-start TARGET workspace capture keeps the requester custody for the handoff's workspace lifetime. */
export const SessionRequesterHandoffWorkspaceCaptureRpcRequestV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('requester_session_handoff_workspace_capture_v1'),
  input: SessionHandoffWorkspaceCaptureRequestV3Schema,
  requesterBootstrap: z.union([SessionRequesterCreationContextV1Schema, SessionRequesterInstallationSealedBootstrapV1Schema]),
}));
const SessionRequesterHandoffWorkspaceCaptureOpenedRequestV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionRequesterHandoffWorkspaceCaptureRpcRequestV1Schema, {
  requesterBootstrap: SessionRequesterCreationContextV1Schema,
})));
type OpenedHandoffWorkspaceCaptureRequest = Readonly<z.infer<typeof SessionRequesterHandoffWorkspaceCaptureOpenedRequestV1Schema>>;
type InstalledRequest = OpenedRequest | OpenedHandoffRequest | OpenedHandoffPreflightRequest | OpenedHandoffWorkspaceCaptureRequest;
const InstallationPlaintextV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), machineId: z.string().check(z.minLength(1)), installationId: z.string().check(z.minLength(1)),
  request: z.union([SessionRequesterBootstrapOpenedRequestV1Schema, SessionRequesterHandoffBootstrapOpenedRequestV1Schema,
    SessionRequesterHandoffPreflightBootstrapOpenedRequestV1Schema, SessionRequesterHandoffWorkspaceCaptureOpenedRequestV1Schema]),
}));

function readInstalledRequestMachineId(request: InstalledRequest): string {
  return request.kind === 'requester_session_bootstrap_v1' ? request.input.executionTarget.machineId : request.input.targetMachineId;
}

/** Pending stores only the box. Its opener knows the installation and reads the Session binding inside. */
function installedRequestBoxContextV1({ machineId, installationId }: Readonly<{ machineId: string; installationId: string }>): Uint8Array {
  return new TextEncoder().encode(createCanonicalJsonSigningInput({ kind: 'installed_request', machineId, installationId }));
}

type SealInstalledRequestInput<T extends InstalledRequest> =
  Omit<InstallationSealerInput, 'machineId'> & Readonly<{ request: T }>;

/** A checked recipient and its bound sealer, usable before the request's contents are prepared. */
export function prepareInstalledRequestSealerV1(input: InstallationSealerInput) {
  const seal = prepareInstallationSealer(input);
  const context = installedRequestBoxContextV1(input);
  return <T extends InstalledRequest>(request: T) => {
    const plaintext = InstallationPlaintextV1Schema.parse({ v: 1, machineId: input.machineId,
      installationId: input.installationId, request });
    if (readInstalledRequestMachineId(plaintext.request) !== input.machineId) throw new Error('private_target_mismatch');
    const { requesterBootstrap: _requesterBootstrap, armedWorkflow: _armedWorkflow, ...routing } = { armedWorkflow: undefined, ...request };
    return { ...routing, requesterBootstrap: seal(plaintext, context) };
  };
}

function sealInstalledRequest<T extends InstalledRequest>(input: SealInstalledRequestInput<T>) {
  return prepareInstalledRequestSealerV1({ ...input, machineId: readInstalledRequestMachineId(input.request) })(input.request);
}

function withoutAccountKeyProof<T extends Readonly<{ requesterBootstrap: object }>>(request: T) {
  const { accountKeyProof: _proof, ...requesterBootstrap } = request.requesterBootstrap as Readonly<Record<string, unknown>>;
  return { ...request, requesterBootstrap };
}

/** Adds the sender's proof to a Session start, Workflow custody or Handoff request for the person's own Machine. */
export function proveSessionRequesterRequestV1<T extends InstalledRequest>(request: T, keys: AccountProofKeysV1): T {
  const plaintext = InstallationPlaintextV1Schema.shape.request.parse(request);
  const accountKeyProof = createRequesterAccountKeyProofV1(withoutAccountKeyProof(plaintext), keys);
  if (!accountKeyProof) throw createActionExecuteFailureError({
    ok: false, errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable', effectAttempted: false,
  });
  return { ...request, requesterBootstrap: { ...request.requesterBootstrap, accountKeyProof } };
}

/** The opened request and its proof, for the one check on the person's own Machine. */
export function readProvenSessionRequesterRequestV1(request: InstalledRequest): ProvenRequesterRequestV1 {
  const { accountKeyProof } = request.requesterBootstrap;
  return { request: withoutAccountKeyProof(request), ...(accountKeyProof ? { proof: accountKeyProof } : {}) };
}

/** Confidentiality is independent of Machine content storage mode. */
export function sealSessionRequesterBootstrapRpcRequestV1(input: SealInstalledRequestInput<OpenedRequest>) {
  const request = SessionRequesterBootstrapOpenedRequestV1Schema.parse(input.request);
  return sealInstalledRequest({ ...input, request });
}

export function sealSessionRequesterHandoffBootstrapRpcRequestV1(input: SealInstalledRequestInput<OpenedHandoffRequest>) {
  return sealInstalledRequest({ ...input, request: SessionRequesterHandoffBootstrapOpenedRequestV1Schema.parse(input.request) });
}

export function sealSessionRequesterHandoffPreflightBootstrapRpcRequestV1(input: SealInstalledRequestInput<OpenedHandoffPreflightRequest>) {
  return sealInstalledRequest({ ...input, request: SessionRequesterHandoffPreflightBootstrapOpenedRequestV1Schema.parse(input.request) });
}

export function sealSessionRequesterHandoffWorkspaceCaptureRpcRequestV1(input: SealInstalledRequestInput<OpenedHandoffWorkspaceCaptureRequest>) {
  return sealInstalledRequest({ ...input, request: SessionRequesterHandoffWorkspaceCaptureOpenedRequestV1Schema.parse(input.request) });
}

export type OpenInstalledRequestInput = Readonly<{
  request: unknown; machineId: string; installationId: string; installationXWing: InstallationXWingOpenerV1;
}>;

/** The host supplies its current local installation, never a caller-selected key. */
export function openSessionRequesterBootstrapRpcRequestV1(input: OpenInstalledRequestInput): OpenedRequest | null {
  const request = openInstalledRequest(input, true);
  return request?.kind === 'requester_session_bootstrap_v1' ? request : null;
}

export function openSessionRequesterHandoffBootstrapRpcRequestV1(input: OpenInstalledRequestInput): OpenedHandoffRequest | null {
  const request = openInstalledRequest(input);
  return request?.kind === 'requester_session_handoff_bootstrap_v1' ? request : null;
}

export function openSessionRequesterHandoffPreflightBootstrapRpcRequestV1(input: OpenInstalledRequestInput): OpenedHandoffPreflightRequest | null {
  const request = openInstalledRequest(input);
  return request?.kind === 'requester_session_handoff_preflight_bootstrap_v1' ? request : null;
}

export function openSessionRequesterHandoffWorkspaceCaptureRpcRequestV1(input: OpenInstalledRequestInput): OpenedHandoffWorkspaceCaptureRequest | null {
  const request = openInstalledRequest(input);
  return request?.kind === 'requester_session_handoff_workspace_capture_v1' ? request : null;
}

function openInstalledRequest(input: OpenInstalledRequestInput, allowSealedSessionBirth = false): InstalledRequest | null {
  try {
    const parsed = z.union([SessionRequesterBootstrapRpcRequestV1Schema, SessionRequesterHandoffBootstrapRpcRequestV1Schema,
      SessionRequesterHandoffPreflightBootstrapRpcRequestV1Schema, SessionRequesterHandoffWorkspaceCaptureRpcRequestV1Schema]).safeParse(input.request);
    const sealedBirth = allowSealedSessionBirth ? SessionRequesterInstallationSealedBootstrapV1Schema.safeParse(input.request) : null;
    const sealed = sealedBirth?.success ? sealedBirth.data
      : parsed.success && 'kind' in parsed.data.requesterBootstrap ? parsed.data.requesterBootstrap : null;
    if (!sealed || sealed.installationId !== input.installationId
      || parsed.success && (parsed.data.kind === 'requester_session_bootstrap_v1' ? parsed.data.input.executionTarget.machineId
        : parsed.data.input.targetMachineId) !== input.machineId) return null;
    const plaintext = InstallationPlaintextV1Schema.safeParse(
      openInstallationSealedValue(sealed, installedRequestBoxContextV1(input), input.installationXWing));
    if (!plaintext.success || plaintext.data.machineId !== input.machineId
      || plaintext.data.installationId !== input.installationId
      || readInstalledRequestMachineId(plaintext.data.request) !== input.machineId) return null;
    if (!parsed.success) {
      // Pending retains the existing box only. It must contain an already
      // committed Session, never an unbound birth or Workflow credential.
      return sealedBirth?.success && plaintext.data.request.kind === 'requester_session_bootstrap_v1'
        && plaintext.data.request.scope !== 'workflow_trigger' && 'sessionId' in plaintext.data.request.requesterBootstrap
        ? plaintext.data.request : null;
    }
    if (plaintext.data.request.kind !== parsed.data.kind
      || (plaintext.data.request.kind === 'requester_session_bootstrap_v1' && parsed.data.kind === 'requester_session_bootstrap_v1'
        && plaintext.data.request.scope !== parsed.data.scope)
      || createCanonicalJsonSigningInput(plaintext.data.request.input) !== createCanonicalJsonSigningInput(parsed.data.input)) return null;
    return plaintext.data.request;
  } catch { return null; }
}
