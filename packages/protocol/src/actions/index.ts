export { projectSessionActionOriginContextV1, resolveSessionMessageSendAdmission } from './executor/callerContext.js';
export * from './invocationAuthority.js';
export * from './browserExtensionActions.js';
export { BILLING_CHECKOUT_OPEN_ACTION_ID_V1, BILLING_MANAGE_OPEN_ACTION_ID_V1, BILLING_PLAN_CANCEL_ACTION_ID_V1, BILLING_PLAN_CHANGE_ACTION_ID_V1,
  BILLING_RESTORE_ACTION_ID_V1, BILLING_REFRESH_ACTION_ID_V1, SUPPORTER_CODE_APPLY_ACTION_ID_V1 } from './actionIds.js';
export { LOCAL_SERVICE_START_ACTION_ID_V1 } from './actionIds.js';
export { SUPPORTER_GITHUB_LINK_ACTION_ID_V1, SUPPORTER_RING_SET_ACTION_ID_V1, WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1 } from './actionIds.js';
export { requiredMachineRoleForBrowserAction } from './browserMachineRole.js';
export { BROWSER_EXTENSION_ACTION_IDS, BROWSER_EXTENSION_MUTATION_ACTION_IDS, isBrowserExtensionActionIdV1,
  isBrowserExtensionMutationActionIdV1, type BrowserExtensionActionIdV1 } from './actionIds.js';
export * from '../automations/occurrenceActions.js';
export { FILESYSTEM_WRITE_GUARD_ERROR_CODES, isFilesystemWriteGuardErrorCode, type FilesystemWriteGuardErrorCode } from './filesystemActionFamily.js';
export * from './actionRequestAttributionV1.js';
export { readGoalConditionOwnerSourceChangeV1 } from './specs/accountChangingInput.js';
export * from './specs/machineResources.js';
export * from './specs/machineReachability.js';
export * from './specs/storage.js';
export * from './clientDispatchV1.js';
export type { AccountHomeContinuationInputV1, AccountHomeContinuationOperationV1 } from './accountHomeContinuationV1.js';
export { isSessionStateFieldActionId } from './sessionStateFieldActions.js';
export * from './anchoredListOrderV1.js';
export * from './internalTaskActions.js';
export * from './mediaAnnotationAction.js';
export { ComposerTransactionApplyInputV1Schema, ComposerAttachmentsPickInputV1Schema, ComposerAttachmentsPickResultV1Schema,
  RepositoryUploadPickInputV1Schema, RepositoryUploadPickResultV1Schema,
  type ComposerTransactionApplyInputV1, type ComposerAttachmentsPickInputV1,
  type RepositoryUploadPickInputV1, type RepositoryUploadPickResultV1 } from './composerIngressAction.js';
export { WorkflowConversationBindInputV1Schema, WorkflowConversationBindResultV1Schema,
  WorkflowDraftAddressV1Schema, WorkflowDraftGetInputV1Schema, WorkflowDraftEditInputV1Schema,
  WorkflowReviewDraftSetInputV1Schema, WorkflowDraftMutationResultV1Schema, WorkflowMountedDraftV1Schema,
  WorkflowDraftGetResultV1Schema, type WorkflowDraftEditInputV1, type WorkflowReviewDraftSetInputV1,
  type WorkflowDraftMutationResultV1, type WorkflowMountedDraftV1, type WorkflowDraftGetResultV1,
  type WorkflowConversationBindInputV1, type WorkflowConversationBindResultV1 } from './workflowAuthoringAction.js';
export { SessionOrganizationMoveInputSchema, SessionOrganizationMoveOutputSchema, SessionOrganizationPinSetInputSchema,
  type SessionOrganizationMoveInput, type SessionOrganizationMoveOutput, type SessionOrganizationPinSetInput } from './sessionOrganizationMoveAction.js';
export { UiFindInputSchema } from './findActionSpecs.js';
export { WORKSPACE_ACTION_IDS, WORKSPACE_ACTION_INPUT_SCHEMAS, WORKSPACE_ACTION_OUTPUT_SCHEMAS, isWorkspaceActionId, type WorkspaceActionId, type WorkspaceTabsListOutput, type WorkspaceClosedTabsListOutput } from './workspaceActionFamily.js';
export { WorkspaceTabAddressSchema, WorkspaceOwnedTabAddressSchema, PaneTabAddressSchema,
  type WorkspaceTabAddress, type PaneTabAddress } from './workspaceActionFamily.js';
export * from './scopeActionFamily.js';
export * from './diagnosticsActionFamily.js';
export * from './specs/homeHub.js';
export * from './specs/projectWorkers.js';
export * from './projectDefinitionActionFamily.js';
export * from './specs/projectServicePlacement.js';
export * from './specs/actionOperations.js';
export * from './executor/actionOperationActions.js';
export * from '../connect/configurationActionsV1.js';
export * from '../connect/executeConfigurationActionV1.js';
export * from './settingsDeclarationActionFamily.js';
export * from './settings/settingsOwnerActions.js';
export * from './settings/settingMutationReversal.js';
export * from './settings/homeSettingsDeclarationAction.js';
export * from './settings/teamSettingsDeclarationAction.js';
export * from './settings/sessionAutoFollowSettingsAction.js';
export * from './accountSettingDeclarations.js';
export * from './settings/settingsDeclarations.js';
export * from './voiceConversationActionFamily.js';
export * from './appShellActionFamily.js';
export * from './notificationConfigurationActionFamily.js';
export * from './appUpdateActionFamily.js';
export * from './themeActionFamily.js';
export * from './executor/artifactPublicLinkActions.js';
export { executeCanvasEditDecisionV1, isCanvasEditDecisionPerson } from './executor/canvasEditDecision.js';
export * from './decisionAuthority.js';
export { createWorkflowDefinitionActions, type WorkflowDefinitionArtifactOperations, type WorkflowDefinitionArtifactHeaderRow } from './executor/workflowDefinitions.js';
export { AppIconListOutputSchema } from './specs/plans.js';
export {
  ActionCompletionContractV1Schema, ActionCompletionStateV1Schema,
  freezeActionCompletionContractV1, prepareActionCompletionV1, resumeActionCompletionV1,
  readActionCompletionRunObservationV1, isActionCompletionRunObservationPendingV1,
  projectCommandActionCompletionV1, createProjectCommandActionCompletionV1, ProjectCommandActionOutputV1Schema,
  type ActionCompletionDeclaration, type ActionCompletionContractV1, type ActionCompletionStateV1,
  type ActionCompletionRun, type ActionCompletionLaunchFailure, type ActionCompletionResult,
  type ActionCompletionOperation, type ActionCompletionWorkflow, type ActionCompletionContextV1, type ExecutionRunCompletionDeclaration,
  type ExecutionRunTerminalObservation, type ReviewRunMaterialization,
} from './actionCompletion.js';
export { createWorkflowActionExecutor, normalizeWorkflowActionThrownError, type WorkflowRunActionOwner } from './executor/workflowAccountActions.js';
export { automationOccurrenceRequest } from '../automations/occurrenceActions.js';
export { bindMachineAccessActionHttpRequestV1, machineAccessHttpAnswerReaderV1 } from './machineAccessActionFamily.js';
export { createDeploymentLinkContentArtifactIdV1 } from './externalActionApi.js';
export { MACHINE_ACCESS_ACTION_IDS, MachineAccessActionIdSchema, machineAccessTrustedOsDisclosure, type MachineAccessActionId } from './specs/machine/access.js';
export { createWorkflowTriggerActions, removeWorkflowTriggersForDefinition, type WorkflowTriggerActions, type WorkflowTriggerActionsDependencies, type WorkflowTriggerAutomationOperations } from './executor/workflowTriggerActions.js';
export { createAccountWorkflowTriggerActions, type WorkflowTriggerAccountHostParams } from './executor/workflowTriggerAccountHost.js';
export { assertControllerDominates, createWorkflowAccountRunActionOwner, type WorkflowAccountRunActionDeps, type WorkflowAccountRunEncryption } from './executor/workflowRunActions.js';
export { resolveActionAgentStartContextV1, requiresActionAgentStartDepthV1 } from './executor/agentStartAdmission.js';
export {
  computeExternalActionRequestEnvelopeDigestV1,
  isExternalActionAuthorizationBoundToEnvelope,
  computeExternalActionSocketRpcRequestDigestV1,
  signExternalActionMachineRequestV1,
  verifyExternalActionMachineRequestV1,
  signExternalActionMachineRpcRequestV1,
  verifyExternalActionMachineRpcRequestV1,
  signExternalActionApprovalInputV1,
  verifyExternalActionApprovalInputV1,
  encodeExternalActionResolvedTargetV1,
  decodeExternalActionResolvedTargetV1,
  type ExternalActionMachineRpcEventV1,
} from './externalActionExecutionAuthorization.js';
export {
  ExternalActionExecutionAuthorizationBindingV1Schema,
  isRestrictedWorkflowStartBindingV1,
  ExternalActionAccountAuthenticationV1Schema,
  ExternalActionAccountServerPrincipalV1Schema,
  ExternalActionSessionAccountServerPrincipalV1Schema,
  ExternalActionApiTokenServerPrincipalV1Schema,
  ExternalActionManagedAdmissionV1Schema,
  ExternalActionManagedAdmissionReceiptV1Schema,
  ExternalActionManagedContinuationV1Schema,
  type ExternalActionManagedContinuationV1,
  type ExternalActionManagedAdmissionReceiptV1,
  type ExternalActionManagedAdmissionV1,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionMachineRpcExecutionV1Schema,
  type ExternalActionMachineRpcExecutionV1,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HTTP_PATH_TEMPLATE_V1,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_VERIFY_HTTP_PATH_TEMPLATE_V1,
  bindExternalActionExecutionAuthorizationHttpPathV1,
  bindExternalActionExecutionAuthorizationVerifyHttpPathV1,
  ExternalActionExecutionAuthorizationRequestV1Schema,
  externalActionExecutionAuthorizationRequestSchemaForActionV1,
  ExternalActionExecutionAuthorizationVerifyRequestV1Schema,
  ExternalActionExecutionAuthorizationVerifyResponseV1Schema,
  type ExternalActionExecutionAuthorizationRequestV1,
  type ExternalActionExecutionAuthorizationBindingV1,
  type ExternalActionExecutionAuthorizationV1,
  type ExternalActionRequesterAccountProjectionV1,
  type ExternalActionRequesterHttpProjectionV1,
} from './externalActionApi.js';
export {
  ACTION_ID_FAMILIES_V1,
  LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1,
  isSessionAccessActionId,
  type SessionAccessActionId,
  ACTION_IDS,
  ActionIdSchema,
  PLUGIN_DEV_LOOP_ACTION_IDS_V1,
  RUNTIME_ACTION_IDS_V1,
  RuntimeActionIdV1Schema,
  isPluginDevLoopActionIdV1,
  isRuntimeActionIdV1,
  type ActionId,
  type ActionIdFamilyV1,
  type PluginDevLoopActionIdV1,
  type RuntimeActionIdV1,
} from './actionIds.js';
export {
  bindHomeDomainHttpRequestV1,
  classifyHomeDomainHttpMutationFailureV1,
  type HomeDomainHttpMutationFailureV1,
  type HomeDomainHttpRequestV1,
} from './homeDomainHttpBinding.js';
export {
  bindSessionAccessActionHttpRequestV1,
  isSessionAccessActionIdV1,
  sessionAccessActionInputSchemaV1,
  sessionAccessActionOutputSchemaV1,
} from './sessionAccessActionFamily.js';
export { getActionRequiredServerFeatureId } from './actionRequiredServerFeature.js';
export {
  bindDiscussionActionHttpRequestV1,
  isDiscussionActionIdV1,
  discussionActionInputSchemaV1,
  discussionActionOutputSchemaV1,
} from './discussionActionFamily.js';
export {
  HOME_DOMAIN_ACTION_IDS_V1,
  HomeDomainActionIdV1Schema,
  homeDomainActionInputSchemaV1,
  homeDomainActionHttpWireInputSchemaV1,
  bindHomeDomainActionHttpRequestV1,
  homeDomainActionOutputSchemaV1,
  homeDomainActionTransportV1,
  isHomeDomainActionIdV1,
  readHomeDomainActionErrorV1,
  type HomeDomainActionErrorCodeV1,
  type HomeDomainActionIdV1,
  type HomeDomainActionTransportV1,
} from './homeDomainActionFamily.js';
export {
  ActionApprovalRequestCreatedResultSchema,
  ActionExecuteFailureSchema,
  projectActionExecuteFailure,
  type ActionApprovalRequestCreatedResult,
  type ActionExecuteFailure,
  type ActionExecuteResult,
} from './actionExecutionResult.js';
export {
  createBlockingApprovalCoordinator,
  getSharedBlockingApprovalCoordinator,
  type BlockingApprovalCoordinator,
  type BlockingApprovalRequest,
  type BlockingApprovalWaitDecision,
} from './blockingApprovalCoordinator.js';
export { resolveLocalServiceActionKindForRuntimeActionId } from './specs/localServices.js';
export {
  EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES,
  EXTERNAL_ACTION_HTTP_BODY_LIMIT_BYTES_V2,
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES_V2,
  EXTERNAL_ACTION_RELAY_REQUEST_SOCKET_MIN_BUFFER_BYTES_V2,
  EXTERNAL_ACTION_RELAY_RESPONSE_SOCKET_MIN_BUFFER_BYTES_V2,
  ExternalActionRequestEnvelopeSchema,
  ExternalActionHttpErrorSchema,
  ExternalActionHttpErrorCodeSchema,
  ExternalActionPreOpenFailureCodeSchema,
  ExternalActionRequestEnvelopeV2Schema,
  ExternalActionResponseEnvelopeV2Schema,
  ExternalActionDaemonDispatchRequestSchema,
  createExternalActionDaemonDispatchResponse,
  parseExternalActionDaemonDispatchResult,
  isExternalActionRequestWithinLimit,
  isExternalActionRequestVersionAllowedForAccountModeV1,
  projectExternalActionHttpError,
  readExternalActionProtectedRequestId,
  type ExternalActionRequestEnvelope,
  type ExternalActionRequestEnvelopeV2,
  type ExternalActionResponseEnvelopeV2,
  type ExternalActionDaemonDispatchRequest,
  type ParsedExternalActionDaemonDispatchResult,
  type PreparedExternalActionResponseEnvelope,
  type ExternalActionHttpError,
  type ExternalActionHttpErrorCode,
  type ExternalActionPreOpenFailureCode,
  EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1,
  EXTERNAL_ACTION_ACTION_ID_MAX_LENGTH,
  EXTERNAL_ACTION_RELAY_REQUEST_SOCKET_MIN_BUFFER_BYTES,
  EXTERNAL_ACTION_RELAY_RESPONSE_SOCKET_MIN_BUFFER_BYTES,
  EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
  EXTERNAL_ACTION_REQUEST_ID_MAX_LENGTH_V1,
  EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
  ExternalActionActionIdV1Schema,
  ExternalActionDaemonDispatchResultV1Schema,
  ExternalActionHttpErrorV1Schema,
  ExternalActionDaemonDispatchRequestV1Schema,
  ExternalActionDaemonPlacementV1Schema,
  ExternalActionMachineBootstrapListV1Schema,
  ExternalActionMachineBootstrapV1Schema,
  ExternalActionRequestEnvelopeV1Schema,
  ExternalActionRequestIdV1Schema,
  ExternalActionResultTooLargeExecutionV1Schema,
  ExternalActionResponseEnvelopeV1Schema,
  ExternalActionServerPrincipalV1Schema,
  ExternalActionTargetV1Schema,
  externalActionTargetsEqualV1,
  isExternalActionResolvedTargetAllowedV1,
  type ExternalActionDaemonDispatchRequestV1,
  type ExternalActionDaemonDispatchResultV1,
  type ParsedExternalActionDaemonDispatchResultV1,
  type ExternalActionDaemonDispatchInvalidRequestCodeV1,
  type ExternalActionActionIdV1,
  type ExternalActionDaemonPlacementV1,
  type ExternalActionHttpErrorCodeV1,
  type ExternalActionHttpErrorV1,
  type ExternalActionMachineBootstrapListV1,
  type ExternalActionMachineBootstrapV1,
  type ExternalActionRequestEnvelopeV1,
  type ExternalActionResultTooLargeExecutionV1,
  type ExternalActionResponseEnvelopeV1,
  type PreparedExternalActionResponseEnvelopeV1,
  type ExternalActionServerPrincipalV1,
  type ExternalActionTargetV1,
  createExternalActionDaemonDispatchResponseV1,
  createExternalActionResultTooLargeExecutionV1,
  enforceExternalActionResponseEnvelopeLimitV1,
  measureExternalActionResponseEnvelopeUtf8BytesV1,
  measureExternalActionResultResponseEnvelopeUtf8BytesV1,
  isExternalActionResultWithinResponseEnvelopeLimitV1,
  parseExternalActionResponseEnvelopeV1,
  prepareExternalActionResponseEnvelopeV1,
  parseExternalActionDaemonDispatchResultV1,
  projectExternalActionExecutionResultV1,
  readExternalActionSessionDirectTeamModelV1,
  projectExternalActionResponseEnvelopeV1,
  projectExternalActionHttpErrorV1,
  serializeExternalActionResponseEnvelopeV1,
} from './externalActionApi.js';
export {
  sealExternalActionRequestV2, openExternalActionRequestV2,
  prepareExternalActionResponseV2, openExternalActionResponseV2,
  type ExternalActionEncryptionBindingV2,
} from './externalActionEncryption.js';
export * from './operations/index.js';
export {
  TargetedActionRpcRequestV1Schema,
  createTargetedActionRpcRequestV1,
  type TargetedActionRpcRequestV1,
} from './actionRpcTransport.js';
export { ACTION_UI_PLACEMENTS, ActionUiPlacementSchema, type ActionUiPlacement } from './actionUiPlacements.js';
export {
  ACTION_SETTINGS_OPT_IN_PLACEMENTS,
  ActionsSettingsV1Schema,
  normalizeActionsSettingsV1,
  setActionApprovalOverride,
  tryNormalizeActionsSettingsV1,
  isActionSettingsOptInPlacement,
  isActionEnabledByActionsSettings,
  type ActionSettingsActionId,
  type ActionsSettingsV1,
} from './actionSettings.js';
export {
  formatQualifiedPluginActionId,
  parseQualifiedPluginActionId,
  type QualifiedPluginActionId,
} from '../plugins/actions/qualifiedActionId.js';
export {
  isAgentInitiatedApprovalRequiredByDefault,
  isApprovalRequiredByActionsSettings,
  requiresAgentEgressRedaction,
  resolveActionApprovalRouting,
  AGENT_INITIATED_APPROVAL_REQUIRED_ACTION_IDS,
  EGRESS_SENSITIVE_AGENT_FLOOR,
  SURFACE_AUTHORITY_AGENT_FLOOR,
  type ActionApprovalRoutingDecision,
  type ResolveActionApprovalRoutingArgs,
} from './actionApprovalPolicy.js';
export {
  AgentBackendInventoryItemSchema,
  AgentsBackendsListOutputSchema,
  type AgentBackendInventoryItem,
  type AgentsBackendsListOutput,
} from './agentBackendInventory.js';
export {
  ACTION_SPECS,
  PLUGIN_ACTION_INPUT_SCHEMAS,
  PLUGIN_ACTION_OUTPUT_SCHEMAS,
  PLUGIN_INVOCABLE_ACTION_IDS,
  PUBLIC_ACTION_INPUT_SCHEMAS,
  PUBLIC_ACTION_OUTPUT_SCHEMAS,
  PUBLIC_ACTION_IDS,
  SIGNED_ROOT_ACTION_IDS,
  SIGNED_ROOT_ACTION_OUTPUT_SCHEMAS,
  PluginInvocableActionIdSchema,
  PublicActionIdSchema,
  SignedRootActionIdSchema,
  ActionApprovalFlowSchema,
  ActionApprovalResultSchema,
  ActionApprovalSchema,
  ActionSafetySchema,
  ActionSpecSchema,
  ActionServerTransportSchema,
  type ActionServerTransport,
  ActionSpecSurfaceBindingsSchema,
  ActionSurfaceSchema,
  ActionToolExposureModeSchema,
  ActionToolExposureSchema,
  ActionToolExposureSurfaceSchema,
  ActionInputFieldHintSchema,
  ActionInputHintsSchema,
  ActionInputOptionSchema,
  ActionInputOptionValueSchema,
  readActionInputOptionValue,
  ActionInputWidgetSchema,
  PluginScaffoldUiModeSchema,
  DEFAULT_PLUGIN_SCAFFOLD_UI_MODE,
  PluginScaffoldTemplateSchema,
  SESSION_TRANSCRIPT_GET_MAX_LIMIT,
  SessionEventsGetInputSchema,
  SessionTranscriptGetExternalShareableInputV1Schema,
  SessionTranscriptGetInputSchema,
  SessionTranscriptGetResultSchema,
  getActionSpec,
  isInternalActionId,
  isPluginProvenanceOnlyActionId,
  projectSessionSpawnNewApiRequest,
  getActionContextualDefaults,
  isVoicePromptHotPathSpec,
  isVoiceSdkSafeActionSpec,
  isActionSpecSurfacedOn,
  listActionSpecs,
  listActionSpecsForSurface,
  listVoiceActionBlockSpecs,
  listVoiceClientToolNames,
  listVoicePromptHotPathSpecs,
  listVoiceSdkSafeToolActionSpecs,
  listVoiceToolActionSpecs,
  resolveActionApprovalFlow,
  resolveActionExecutionPlacementForInput,
  resolveActionPermissionChangingV1,
  resolveActionSdkMethodName,
  type ActionApproval,
  type ActionApprovalFlow,
  type ActionApprovalResult,
  type ActionSafety,
  type ActionInputFieldHint,
  type ActionInputHints,
  type ActionInputOption,
  type ActionInputOptionValue,
  type ActionInputWidget,
  type ActionSpec,
  type ActionContextualDefaults,
  type ActionSpecSurfaceBindings,
  type ActionSurfaceBindingCaller,
  type ActionSurfaceBindingContext,
  type ActionSurfaceBindingTransform,
  type ActionSurfaces,
  type ActionToolExposure,
  type ActionToolExposureMode,
  type ActionToolExposureSurface,
  type CanonicalActionSpecDefinition,
  type PluginActionInputById,
  type PluginActionResultById,
  type PluginInvocableActionId,
  type PluginInvocableActionSpecDefinition,
  type PublicActionId,
  type SignedRootActionId,
  type PublicActionInputById,
  type PublicActionResultById,
  type PublicActionSpecDefinition,
  type PluginScaffoldUiMode,
  type PluginScaffoldTemplate,
  type SessionEventsGetInput,
  type SessionEventsGetItem,
  type SessionEventsGetOutput,
  type SessionTranscriptGetExternalShareableInputV1,
  type SessionTranscriptGetInput,
  type SessionTranscriptGetExternalShareableResultV1,
  type SessionTranscriptGetItem,
  type SessionTranscriptGetOutput,
  type SessionTranscriptGetResult,
  TranscriptOpenedAgentStateV1Schema,
  type TranscriptOpenedAgentStateV1,
  TranscriptOpenedSharedMetadataV1Schema,
  type TranscriptOpenedSharedMetadataV1,
  TranscriptOpenedFollowOutputV1Schema,
  TranscriptFollowChangeV1Schema,
  type TranscriptFollowChangeV1,
  type TranscriptOpenedFollowOutputV1,
  listActionCliCommandDeclarations,
  type ActionCliCommandDeclaration,
} from './actionSpecs.js';

/**
 * Converts one admitted localized Action-form descriptor into the canonical
 * string form consumed by host presentation. The caller owns text resolution;
 * this owner retains the field/options shape and validation rules.
 */
export { normalizeActionInputHintsText } from './actionInputHints.js';

export {
  ACTION_TOOL_EXPOSURE_SURFACES,
  isActionDirectToolExposedOn,
  isActionDiscoverableOnToolSurface,
  resolveActionToolExposureMode,
  type ActionToolExposureResolutionContext,
} from './actionToolExposure.js';
export {
  ACTION_SURFACE_POLICIES,
  getActionSurfacePolicy,
  getDefaultActionToolExposureMode,
  isActionToolExposureSurface,
  listActionSurfacePolicies,
  resolveActionSurfaceAvailability,
  resolveActionToolExposureModeForSurface,
  type ActionSurfaceAvailability,
  type ActionSurfaceAvailabilityReason,
  type ActionSurfacePolicy,
  type ActionSurfaceSettingsState,
} from './actionSurfaceAvailability.js';

export {
  readPullRequestDeploymentEvidenceV1,
  createDeploymentReleaseVersionEvidenceReaderV1,
  type PullRequestDeploymentEvidenceInputV1,
  type PullRequestDeploymentEvidenceV1,
} from './executor/taskLinkedEvidence.js';
export { resolveActionSessionListAccessFailure } from './executor/sessionListAccess.js';
export {
  classifyApprovalExecutionOriginCurrentness,
  createActionExecutor,
  type ActionAutomationRunCaller,
  type ActionCaller,
  type ActionExecutorContext,
  type ActionExecutorDeps,
  type ActionSessionAddress,
  type ActionSessionReferenceResolution,
  type ActionPreparedInvocation,
  type ActionPrepareResult,
  type ActionPluginCaller,
  type ScmActionExecute,
  type ScmActionId,
  type WorkflowActionExecute,
  type WorkflowActionExecuteArgs,
  type ApprovalQueueListItemV1,
  type ApprovalQueueListResultV1,
  type ApprovalQueueQueryPlanV1,
} from './actionExecutor.js';
export { readAdmittedAgentStarterV1 } from './executor/admittedAgentStarter.js';
export {
  resolveActionBackendTargetSelection,
  type ActionBackendTargetSelection,
  type ActionBackendTargetSelectionResult,
} from './resolveActionBackendTargetSelection.js';
export {
  createRuntimeActionDisabledResult,
  createUnavailableRuntimeActionExecutor,
  dispatchRuntimeAction,
  resolveRuntimeActionExecutionFamily,
} from './executor/dispatch.js';
export type {
  RuntimeActionDisabledReason,
  RuntimeActionExecute,
  RuntimeActionExecuteArgs,
  RuntimeActionExecuteArgsFor,
  RuntimeActionExecutionFamily,
  RuntimeActionInputById,
  RuntimeActionResultById,
} from './executor/types.js';

export {
  assertNonEscalatingPermissionMode,
  resolveEffectivePermissionMode,
  resolveNearestPermissionModeAtOrBelow,
  resolvePermissionPrivilegeOrdinal,
  type EffectivePermissionModeFailureReason,
  type EffectivePermissionModeResolution,
  type PermissionEscalationDecision,
  type PermissionPrivilegeOrdinal,
} from './permissionPrivilege.js';

export {
  SpawnConfigOptionValueSchema,
  buildAcpConfigOptionOverridesV1FromConfigOptions,
  findSpawnConfigOptionAliasConflicts,
  mergeSpawnConfigOptionAliases,
  type SpawnConfigOptionValue,
  type SpawnConfigOptionsAliasConflict,
} from './sessionSpawnConfigOptions.js';

export {
  resolveExplicitSessionSpawnMachineTarget,
  type ExplicitSessionSpawnMachineTargetResolution,
  type SessionSpawnMachineTargetCandidate,
} from './sessionSpawnMachineTarget.js';

export { resolveSessionSpawnCreationIdentity } from './executor/sessionSpawn.js';

export {
  readActionSecretInputPaths,
  readMissingActionSecretInputPaths,
  isMissingActionSecretInputError,
  normalizeActionInputByFieldHints,
  resolveEffectiveActionInputFields,
  type EffectiveActionInputField,
} from './actionInputHintsRuntime.js';
export {
  ActionInputPathSchema,
  ActionInputPredicateSchema,
  ActionInputPrimitiveSchema,
  readActionInputPath,
  evaluateActionInputPredicate,
  type ActionInputPath,
  type ActionInputPredicate,
  type ActionInputPrimitive,
} from './actionInputPredicates.js';
export { buildActionDraftSeedInput } from './actionDraftSeed.js';
export {
  describeActionResultFields,
  describeApprovalActionFields,
  describeApprovalRequestFields,
  readReviewedFieldTitle,
  describeWorkflowApprovalReadText,
  describeWorkflowApprovalRequestText,
  formatWorkflowTriggerApprovalSummary,
  readWorkflowTriggerApproval,
  type WorkflowTriggerApprovalInput,
  type WorkflowTriggerApprovalLabels,
  formatApprovalFieldValues,
  getApprovalFieldValues,
  projectApprovalStructuredAnswers,
  resolveApprovalRequestApproveAdmission,
  resolveApprovalPresentationInput,
  resolveApprovalVisualPreview,
  shouldHideApprovalField,
  measureApprovalPostLength,
  type ApprovalActionFieldRow,
  type ApprovalVisualPreview,
  type ApprovalActionFieldsPresentation,
  type ApprovalPostLengthUnit,
  type ApprovalPostThreadPreview,
  type ApprovalRequestApproveAdmission,
  type ApprovalStructuredAnswer,
  type ApprovalStructuredAnswersProjection,
  type ApprovalUnrepresentableReason,
} from './actionApprovalPresentation.js';
export {
  describeActionInputFieldForVoice,
  getActionInputFieldVoiceNotes,
  getActionVoiceWorkflowNotes,
} from './actionInputVoiceGuidance.js';
export type { VoiceGuidanceAvailability } from './actionInputVoiceGuidance.js';
export { describeActionForVoiceTool } from './actionVoiceToolSummary.js';
export {
  actionSpecToActionDefinitionV1,
  findActionInputFieldHint,
  filterResolvedActionOptions,
  getActionDefinitionForCatalogSurface,
  getActionSpecForCatalogSurface,
  getSerializedActionSpecForSurface,
  listActionDefinitionsForCatalogSurface,
  listActionSpecsForCatalogSurface,
  searchSerializedActionSpecsForSurface,
  serializeActionFieldOptions,
  searchSerializedActionSpecs,
  serializeActionSpec,
  projectActionAutomationChoices,
  type ActionAutomationSubjectDeclaration,
  type ResolvedActionOption,
  type SerializedActionSpec,
} from './actionCatalog.js';

export {
  ActionJsonSchemaProjectionError,
  zodSchemaToJsonSchemaObject,
  type JsonSchemaObject,
} from './actionInputJsonSchema.js';
export {
  ActionCliCommandBindingSchema,
  ActionCliProjectionSchema,
  actionCliDerivedDefault,
  actionCliFlagNameForField,
  readActionCliDerivedDefault,
  readActionSchemaTopLevelFieldNames,
  type ActionCliBindContext,
  type ActionCliBindInput,
  type ActionCliDerivedDefault,
  type ActionCliCommandBinding,
  type ActionCliProjection,
} from './actionCliProjection.js';
export {
  SESSION_WAIT_DEFAULT_TIMEOUT_SECONDS,
  resolveSessionWaitTimeoutSeconds,
} from './specs/sessionCommandCli.js';
export {
  SessionListCliInputSchema,
  bindSessionListCliInput,
  type SessionListCliInput,
} from './specs/session/listCli.js';
export {
  DiscussionCreateCliInputSchema,
  DiscussionPostCliInputSchema,
  bindDiscussionCreateCliInput,
  bindDiscussionPostCliInput,
  type DiscussionCreateCliInput,
  type DiscussionPostCliInput,
} from './specs/discussionCli.js';
export {
  defaultExecutionRunClass,
  defaultExecutionRunIoMode,
  defaultExecutionRunPermissionMode,
  defaultExecutionRunRetention,
  readExecutionRunCliBackendTarget,
} from './specs/executionRunCli.js';
export { resolveRequestedSessionModeId } from './sessionModeIds.js';
export { TEAM_IDENTITY_ACTION_PATHS_V1 } from './specs/teamsIdentity.js';
export { HOME_IDENTITY_ACTION_PATHS_V1, HOME_IDENTITY_ACTION_INPUT_SCHEMAS_V1, HOME_IDENTITY_ACTION_OUTPUT_SCHEMAS_V1 } from './specs/homeIdentity.js';
export { MANAGED_IDENTITY_PROVIDER_ACTION_PATHS_V1 } from '../identity/providers.js';
export { TEAM_DIRECTORY_ACTION_PATHS_V1 } from '../teams/directory/v1.js';
export { TEAM_EXTERNAL_GROUP_BINDING_ACTION_PATHS_V1 } from '../teams/externalGroupBindings/v1.js';

export {
  ExecutionRunStartFailureDetailsV1Schema,
  ExecutionRunStartRunCreationSchema,
  readExecutionRunStartRunCreation,
  withExecutionRunStartFailureDetails,
  type ExecutionRunStartFailureDetailsV1,
  type ExecutionRunStartRunCreation,
} from '../execution/runs/index.js';

export {
  SESSION_LIST_QUERY_RESULT_VERSION_V1,
  SESSION_LIST_QUERY_UPDATE_REQUIRED_ERROR_CODE,
  SessionListQueryActionResultV1Schema,
  markSessionListQueryResultV1,
  parseSessionListQueryActionResultV1,
  type SessionListQueryActionResultV1,
} from '../sessions/awareness/action.js';
export { ReviewStartTerminalValueV1Schema, readReviewStartActionResultV1,
  type ReviewStartActionResultV1 } from './specs/executionRunCompletion.js';
export * from './specs/machineConnection.js';
export * from './sessionTerminalActionFamily.js';
export * from '../todos/todoSessionLinkV1.js';
export { PendingReorderInputV1Schema, TodoReorderInputV1Schema, ListReorderOutputV1Schema,
  type PendingReorderInputV1, type TodoReorderInputV1, type ListReorderOutputV1 } from './listReorderAction.js';
export { MACHINE_TERMINAL_ACTION_IDS, MACHINE_TERMINAL_ACTION_INPUT_SCHEMAS, MACHINE_TERMINAL_ACTION_OUTPUT_SCHEMAS, isMachineTerminalActionId } from './specs/machineTerminal.js';
export type { MachineTerminalActionId, MachineTerminalActionInput } from './specs/machineTerminal.js';
export * from './settings/automationSettingsDeclarationAction.js';
export * from './actionPolicyActionFamily.js';
export * from './approvalProfiles.js';
export * from './actionAudiencePolicy.js';

export * from './sessionSpaceMembership.js';
