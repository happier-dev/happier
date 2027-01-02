import { ActionApprovalRequestCreatedResultAnswerSchema } from '../actionApprovalRequestCreatedResultV1.js';
import { readAdmittedAgentStarterV1 } from './admittedAgentStarter.js';
import { WORKFLOW_RUN_UPDATE_ACTION_ID_V1 } from '../actionIds.js';
import { WorkflowRunUpdateResultV1Schema, type WorkflowRunUpdateResultV1 } from '../../workflows/actionsV1.js';
import { canReplaceWorkflowRunLeafEngineV1, compareWorkflowRunDefinitionRevisionV1, createWorkflowRunHeldEngineChoicesV1, createWorkflowRunRevisionHistoryV1, keepsWorkflowRunStepsV1, projectWorkflowRunEditedLeafV1, readWorkflowRunEditedLeafV1, readWorkflowRunStarterAccountIdV1,
  projectWorkflowRunStepSettingsV1, readWorkflowRunStepSettingsV1, workflowRunUpdateRequestDigestV1,
  readWorkflowRunUneditedSelectionV1, type WorkflowRunEditedLeafV1 } from '../../workflows/workflowRunRevisionV1.js';
import { workflowRunRevisionRecordIdV1, type WorkflowRunRevisionRecordV1 } from '../../workflows/workflowRunStorageV1.js';
import type { WorkflowSelectedTestV1 } from '../../workflows/workflowTestSelectionV1.js';
import { BrowserCommandDispatchResultV1AnswerSchema, BrowserOpenViewCommandV1Schema, BrowserSetViewportCommandV1Schema } from '../../browser/control/v1.js';
import { BROWSER_VIEW_OPEN_ACTION_ID_V1, BROWSER_VIEW_SET_VIEWPORT_ACTION_ID_V1 } from '../actionIdsBrowser.js';
import {
  WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1, WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1,
  WORKFLOW_RUN_START_ACTION_ID_V1, WORKFLOW_RUN_EDIT_ACTION_ID_V1, WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1,
} from '../actionIds.js';
import { WorkflowDefinitionGetActionResultV1Schema, WorkflowDefinitionUpdateActionResultV1Schema,
  WorkflowRunStartResultV1Schema, type WorkflowRunEditorV1 } from '../../workflows/actionsV1.js';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '../internalTaskActionIdsV1.js';
import { InternalTaskWorkflowPlanCreateInputSchema } from '../internalTaskActions.js';
import {
  fingerprintWorkflowLocatorRepairLeafV1, projectWorkflowLocatorRepairSourceV1, readWorkflowLocatorRepairTargetV1,
  readWorkflowLocatorRepairSearchStepV1, replaceWorkflowLocatorV1, type WorkflowLocatorRepairBrowserCaptureV1,
  WorkflowLocatorRepairResultV1Schema, WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1,
  workflowLocatorRepairAcceptedRunIdV1, workflowLocatorRepairDefinitionV1, workflowLocatorRepairSearchRunIdV1,
} from '../../workflows/workflowLocatorRepairV1.js';
import { listRestrictedWorkflowStepActionIdsV1, readRestrictedWorkflowRunStepActionIdsV1 } from '../../workflows/workflowRunLaunchProfilesV1.js';
import { collectWorkflowLeavesV1 } from '../../workflows/workflowDestinationsV1.js';
import {
  createWorkflowActionApprovalSigningInputV1,
  digestWorkflowActionApprovalInputV1,
  isWorkflowActionApprovalInvocationV1,
  isWorkflowAdmissionReviewInvocationV1,
  WorkflowActionApprovalDecisionV1Schema,
  WorkflowActionApprovalFactsV1Schema,
  workflowAdmissionReviewIdV1,
  WorkflowPrAdmissionReviewFactsV1Schema,
  WorkflowRunListRepositoryLookupKeyByRunIdV1Schema,
} from '../../workflows/workflowRunStorageV1.js';
import { ACTION_INVOKE_ACTION_ID_V1 } from '../actionIds.js';
import { projectTriageEntryAutomationSubjectV1 } from '../../automations/automationSubjectV1.js';
import { internalTaskAddressFromRefV1, internalTaskLocalRefV1, INTERNAL_TASK_SOURCE_V1, isInternalTaskReferenceV1, type TriageEntryRefV1 } from '../../tasks/entryRefV1.js';
import { PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS } from '../../workflows/workflowEffectActionIdsV1.js';
import { artifactSavedByFromActionContextV1 } from '../../artifacts/artifactBinaryV1.js';
import { isConfirmedActionWriteRefusal } from './actionFailureEnvelope.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { encodeBase64 } from '../../crypto/base64.js';
import { openBrokerAnswerV1 } from '../../broker/brokerOAuthV1.js';
import { deriveBrokerScheduledJobOperationIdV1 } from '../../broker/brokerScheduledJobOperationIdV1.js';
import { BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1 } from '../../broker/brokerPermissionV1.js';
import { BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1, BrokerDataViewDeliveryReadingAnswerV1Schema,
  type BrokerDataViewSealedReadingV1 } from '../../dataViews/brokerDataViewDeliveryV1.js';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '../../dataViews/hostedDataViewActionIdsV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../../machines/peer/mediation/strictBase64Url.js';
import type { SessionInitialTriggerAdmissionV1 } from '../../sessions/creation/sessionInitialTriggerAdmissionV1.js';
import type { ActionAutomationWaitV1, ActionAutomationCancelV1, ActionAutomationRunObservationV1 } from './actionAutomationAdmission.js';
import { readManagedGithubRepositoryEventV1 } from '../../automations/automationEventSetupResultV1.js';
import { isTerminalAutomationRunStateV3 } from '../../automations/automationRunStateV3.js';
import type { KeptWorkflowSavedSettingsV1 } from '../../workflows/armedWorkflowCopyV1.js';
import type { KeptWorkflowStartV1, ReadKeptWorkflowSignInsV1 } from '../../automations/automationArmedWorkflowMaterialV1.js';
import type { AutomationKeptStartGrantRequestV1 } from '../../automations/automationApiV3.js';
import { WorkflowApprovedOperationStepV1Schema } from '../approvedOperationV1.js';
export { DeploymentShaApprovalInputV1Schema, WorkflowApprovedOperationStepV1Schema,
  matchesApprovedOperationStepV1 } from '../approvedOperationV1.js';
import { projectWorkflowProducerResultApprovalStep } from './workflowTriggerConsent.js';
export { projectWorkflowTriggerConsentSteps } from './workflowTriggerConsent.js';
export { prepareApiTokenDeploymentAuthoring, type ApiTokenDeploymentAuthoringHost } from './apiTokenDeploymentAuthoring.js';
import { deriveBackupReceiverSetupRunIdV1, deriveReviewWorkflowNewRoundRunIdV1, deriveWorkflowReplacementId, followReviewWorkflowContinuationV1 } from '../../workflows/workflowInvocationIdentityV1.js';
import { isFromAnotherPersonV1, isSharedRequesterActionV1, readAccountChangeRefusalV1, RUN_STEPS_CHANGE_REFUSAL_V1, readActionPrincipalAccountIdV1, readAuthenticatedActionRequesterAccountIdV1 } from '../actionRequestAttributionV1.js';
import { readWorkflowRunDisplayMetadataV1, readWorkflowRunSourceSavedByV1 } from '../../workflows/workflowRunDisplayMetadataV1.js';
import { z as zodMiniCore0 } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

import { WorkflowAcceptedSnapshotV1Schema, WorkflowApprovedOperationV1Schema, type WorkflowApprovedOperationV1, type WorkflowAcceptedOriginV1, type WorkflowRunExecutionSeedV1,
  type WorkflowAcceptedSnapshotV1, type WorkflowRunAcceptedContentV1, type WorkflowMaterializedLeafV1, type WorkflowDefinitionSavedByV1, type WorkflowRunDisplaySummaryV1, readWorkflowRunRequesterStartV1, workflowRunStepNameKeyV1, workflowResultFollowsRunV1 } from '../../workflows/workflowDefinitionV1.js';
import { WorkflowDiscussionOriginV1Schema, type WorkflowDiscussionOriginV1 } from '../../workflows/workflowDestinationsV1.js';
import { listWorkflowAcceptedLeafSelectionsV1, prepareWorkflowAcceptedStepSelectionV1, resolveWorkflowAcceptedStepSelectionV1, resolveWorkflowStepSelectionV1,
  workflowSelectionChoosesEngineV1 } from '../../workflows/workflowStepSelectionV1.js';
import { readWorkflowJudgedGoalRevisionV1 } from '../../workflows/workflowSessionContextV1.js';
import { walkWorkflowBlocks, workflowSequenceKeyV1 } from '../../workflows/workflowDefinitionEditV1.js';
import { readInputPath } from '../../inputs/inputPredicates.js';
import { SessionInputHandoffSendResultV1Schema } from '../../sessions/messages/sessionInputHandoffV1.js';
import { isMorningDigestWorkflowV1 } from '../../workflows/builtins/morningDigest.js';
import { WORKFLOW_INVOCATION_NOT_RECOVERABLE, WORKFLOW_STEP_STOPPED_BY_PERSON, WORKFLOW_STEP_STOPPED_WITH_DAEMON, workflowWaitDateSettlementReasonV1, readWorkflowInvocationDefinitionPinV1 } from '../../workflows/workflowProgressV1.js';
import { isWorkflowDecisionPromptStatic, workflowChildLists, workflowDefinitionInvocationBlocksV1, workflowWaitAsksForAnswerV1 } from '../../workflows/workflowV1.js';
import type { WorkflowInvocationPathV1 } from '../../workflows/workflowProgressV1.js';
import { WorkflowRunAddressedSummariesResultV1Schema, WorkflowRunRepositorySummariesResultV1Schema, type RepositoryWorkflowRunSummariesResultV1,
  type WorkflowSuiteMemberResultV1 } from '../../workflows/actionsV1.js';
import { AutomationRunPreExecutionFailureV1Schema, isAutomationRunPreExecutionFailureDetailCodeV1, openAutomationRunFailureDetailStoredEnvelopeV1,
  parseAutomationRunFailureDetailStoredEnvelopeV1 } from '../../automations/automationRunFailureDetailStoredContent.js';
import { createWorkflowRunUsageAccumulatorV1, isWorkflowCodeFailureSettledV1, WORKFLOW_INVOCATION_LIFECYCLES_V1, WorkflowAuthoredInputV1Schema, WorkflowCheckpointEnvelopeV1Schema, WorkflowProgressEnvelopeV1Schema, WorkflowRunInvocationIndexV1Reader, WorkflowRunSummaryV1Schema, WorkflowRunSummaryV1Reader, WorkflowResultRecipientEncryptionRequiredDetailsV1Schema, type WorkflowAuthoredInputV1, type WorkflowInvocationLifecycleV1, type WorkflowProgressEnvelopeV1, type WorkflowTargetUnavailableDetailsV1, type WorkflowUsageV1, type WorkflowInvocationRecoveryAvailabilityV1, type WorkflowRunInvocationIndexV1, type WorkflowRunSummaryV1, classifyWorkflowHoldV1, readWorkflowOperationProblemCopyV1, isWorkflowDraftPublicationLifecycleV1, applyWorkflowInvocationFactV1 } from '../../workflows/workflowProgressV1.js';
import { WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1, WorkflowRunWaitSnapshotV1Schema, WorkflowRunListResultV1Schema, WorkflowRunListResultV1Reader, WorkflowInvocationListResultV1Reader,
  WorkflowRunAcceptedContextV1Schema, WorkflowRepositoryRunReviewCustodyV1Schema, WorkflowRunStartRequestV1Schema,
  type WorkflowRepositoryRunReviewCustodyV1, type WorkflowRepositoryTrustSnapshotV1,
  isWorkflowLocatorRepairSourceEligible, readMorningDigestAdmissionSpanV1, readWorkflowSourceDefinitionId, readWorkflowFullReplayRequestV1, readWorkflowRunMaterializationSourceV1, type WorkflowRepositoryDefinitionGetResultV1, type WorkflowRunPrivateMetadataV1, type WorkflowRunAcceptedContextV1, type WorkflowRunStartRequestV1 } from '../../workflows/actionsV1.js';
import { materializeWorkflowAcceptedSnapshotV1, readFrozenWorkflowChildV1, type WorkflowRolePolicyRefusalV1, workflowStepStartsAgentV1, resolveWorkflowRunStartedByForActionCallerV1, readWorkflowAcceptedAgentStartLeavesV1, readWorkflowRunLeafStartRequestV1,
  hasUnresolvedWorkflowValueV1, bindWorkflowActionFieldV1, readSuppliedWorkflowShellCommandV1, type WorkflowMaterializationAdmissionV1 } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { resolveMachineRpcRoutePolicy } from '../../machines/peer/mediation/rpc/routePolicyV1.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { WorkflowRunReadingsRequestV1Schema, WorkflowRunReadingsResultV1Schema } from '../../workflows/workflowRunReadingsV1.js';
import type { WorkflowCheckReadingV1 } from '../../workflows/workflowReadingV1.js';
import { workflowStoredContentReadErrorCodeV1, openWorkflowRunSealedTeamIdV1, openWorkflowRunAcceptedContentStoredEnvelopeV1, openWorkflowCheckpointStoredEnvelopeV1, openWorkflowFinalResultStoredEnvelopeV1, openWorkflowInvocationFilmStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1, openWorkflowProgressSnapshotV1, openWorkflowRunDisplaySummaryStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1, sealWorkflowResultRecipientStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, openWorkflowRunRevisionRangeV1, openWorkflowRunRevisionRecordV1, sealWorkflowRunRevisionStoredEnvelopeV1 } from '../../workflows/workflowStoredContentV1.js';
import { readWorkflowStartIssuesV1, validateWorkflowDefinition, validateWorkflowDefinitionWithSchemaRefusal, matchesWorkflowAcceptedDefinitionV1, normalizeWorkflowIngress } from '../../workflows/workflowValidationV1.js';
import { omitWorkflowSavedFromV1, WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { readNamedSessionIdsV1, readWorkflowRunNamedSessionIdsV1, type WorkflowRunSavedSourceV1 } from '../../workflows/workflowRunSourcesV1.js';
import { projectRecordedWorkflowTriggerEventValuesV1 } from '../../workflows/workflowTriggerEventReferenceV1.js';
import { readLatestReviewRoundForWorkflowV1 } from '../../reviews/reviewArtifactV1.js';
import { ReviewRoundBindingV1Schema } from '../../reviews/reviewRoundAddressV1.js';
import { ReviewStartInputSchema, reviewReviewerIdsForStartV1, reviewTryItReviewerIdsForStartV1 } from '../../reviews/reviewStart.js';
import type { ReviewDocumentEditionRequestV1 } from '../../reviews/reviewKindsV1.js';
import { ActionIdSchema, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_PREPARE_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, WORKFLOW_RUN_CANCEL_ACTION_ID_V1, WORKFLOW_RUN_HANDOVER_ACTION_ID_V1, type ActionId, type WorkflowActionIdV1 } from '../actionIds.js';
import { workflowReadsPreviousRoundField } from './workflowRoundContext.js';
import { requiresLiveApprovalInput } from '../specs/definition.js';
import { getActionSpec, readWorkflowRunEditableLiteralInputNamesV1 } from '../actionSpecs.js';
import { TEST_INBOX_CODE_READ_ACTION_ID_V1 } from '../projectActionIdsV1.js';
import { isWorkflowExecutionRunStartAndWaitV1 } from '../../workflows/workflowActionOutputRefusalV1.js';
import { isHomeAdmittedPresentUserHostInvocation, isPresentUserHostInvocation, readApprovalReplayAskingSessionV1, resolveHostStampedAuthority } from '../invocationAuthority.js';
import { isHomeKeptRunStartV1 } from '../externalActionBindingAuthority.js';
import { isRestrictedWorkflowStartBindingV1, readsOnlyNamedContentV1 } from '../externalActionApi.js';
import { isExternalRestrictedApprovalProfileIdV1 } from '../approvalProfiles.js';
import { readPersonsYesV1 } from '../actionApprovalPolicy.js';
import { computeActionInputApprovalDigestV1 } from '../decisionAuthority.js';
import { isHostAdmittedReviewedChildPolicyV1, readHostAdmittedReviewedChildHttpProofV1, readHostAdmittedReviewedChildV1,
  readHostAdmittedBackupReceiverSetupApplyV1, readHostAdmittedReviewedChildPlanV1, readHostReviewedChildOperationV1, readHostReviewedChildReceivingAdmissionV1, readHostReviewedChildRootV1 } from './deploymentRoleChild.js';
import { projectTargetActionApprovalInput } from '../actionApprovalPresentation.js';
import { workflowInputToFieldHint, type WorkflowBlock, type WorkflowDefinitionV1, type WorkflowIngressContextV1, type WorkflowStepExecutionSelection } from '../../workflows/workflowV1.js';
import type { WorkflowAcceptedWorkspaceTargetPreparation, WorkflowWorkspaceProgressV1, WorkflowProjectTargetV1 } from '../../workflows/workflowWorkspaceV1.js';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, WORKFLOW_CONTINUATION_REVISION_RESULT_V1,
  WorkflowCommittedRevisionV1Schema, prepareWorkflowReplacementWorkspaceV1, withoutUnchosenWorkflowCloneV1 } from '../../workflows/workflowWorkspaceV1.js';
import type { MachineSetupApplyInputV1, MachineSetupUpdatesRolloutInputV1 } from '../../machines/managed/actionsV1.js';
import { BACKUP_RECEIVER_SETUP_CHILDREN_V1, MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '../../machines/managed/actionIdsV1.js';
import { formatWorkflowDefinitionRefV1, parseWorkflowDefinitionRefV1, projectWorkflowListedRepositorySourceV1 } from '../../workflows/workflowDefinitionRefV1.js';
import { deriveAdmittedRepositoryWorkflowLookupKeyV1, prepareRepositoryWorkflowRunLookupV1, projectRepositoryWorkflowLookupSourceV1,
  type RepositoryWorkflowLookupSourceV1 } from '../../workflows/repositoryWorkflowLookupV1.js';
import { AccountRecipientKeyUnavailableError } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { hasResourceAccessLevelV1 } from '../../teams/resourceGrantAccessV1.js';
import { deriveAccountXWingDraft11PublicKey } from '../../crypto/xWingDraft11.js';
import { projectWorkflowRepositoryDefinitionV1, resolveWorkflowDefinitionRefV1,
  type WorkflowResolvedRepositoryDefinitionV1 } from '../../workflows/workflowDefinitionResolverV1.js';
import { WorkflowRunAdmissionPreparationResultV1Schema, WorkflowRunRecipientCensusResponseV1Schema, WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema, type WorkflowRunRecipientCensusResponseV1, type WorkflowRunExecutionAdmissionV1 } from '../../workflows/workflowRunKeyV1.js';
import { confirmWorkflowRunTeamV1, isRetainedWorkflowRunCensusV1, prepareWorkflowRunDataKeyV1, resolveWorkflowRunDataKeyV1, runWorkflowRecipientKeyPreparationV1, withWorkflowRunOwnerKeyOpenerV1, type WorkflowRunAccountEncryptionV1, type WorkflowRunEncryptionV1, type WorkflowRunOwnerKeyOpenerV1, type WorkflowRunReadEncryptionV1 } from '../../workflows/workflowRunDataKeyV1.js';
import { compareWorkflowAuthoredOccurrenceOrderV1, compareWorkflowAuthoredOccurrencesV1, compareWorkflowReplayOccurrenceV1, createWorkflowAuthoredOccurrenceLocatorV1,
  projectWorkflowSeedInvocationBindingV1, resolveWorkflowInvocationStructureV1,
  readWorkflowRunRemainingPiecesV1, resolveWorkflowRetainedConversationAttemptV1, resolveWorkflowRunAdmittedLeafV1, type WorkflowInvocationBindingRowV1 } from '../../workflows/workflowInvocationStructureV1.js';
import { readWorkflowCodeResultValueError, readWorkflowStepResult, readWorkflowTestStepCheckFailureV1, resolveWorkflowCodeResultContract, storeWorkflowCodeResult, storeWorkflowStepResult } from '../../workflows/workflowResultFieldsV1.js';
import { decodeExecutionRunResultObservation, validateExecutionRunProfileResult, type ExecutionRunProfileResultContract } from '../../execution/runs/resultContract.js';
import { PluginJsonSchemaV2Schema } from '../../plugins/contributions/jsonSchema.js';
import { isWorkflowRepositorySourceRefusalCodeV1 } from '../../workflows/workflowDefinitionRefV1.js';
import type { WorkflowTriggerActions, WorkflowTriggerActionsDependencies } from './workflowTriggerActions.js';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import { readWorkflowActionOutputSchemaV1 } from '../actionCatalog.js';
import { AgentPermissionIntentV1Schema } from '../../runtime/permissionIntentV1.js';
import { SessionInputCausalPermissionAuthorityV1Schema } from '../../sessions/messages/sessionInputAdmission.js';
import { isSessionTurnEndNoticeIssueCode } from '../../sessions/turns/sessionTurnMutationV1.js';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '../externalActionLimits.js';
import { assertNonEscalatingPermissionMode, resolveEffectivePermissionMode } from '../permissionPrivilege.js';
import { answerReader, exactAnswerPart } from '../../json/storedReadSchema.js';
import { computeSha256HexDigest } from '../../crypto/canonicalDigest.js';
import { editWorkflowYamlLocatorsV1, readWorkflowYamlLocatorTokenV1 } from '../../workflows/workflowDocumentYaml.js';
import { StrictJsonValueSchema, isJsonObject, projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '../../json/strictJsonValue.js';
import { createRecoveredWorkflowInvocationProgress, normalizeWorkflowInvocationRecoveryInput } from './workflowInvocationRecoveryProgress.js';
import type { ActionExecuteFailure, ActionExecutorContext, ActionExecutorDeps, HostReviewedChildrenPreparationV1, WorkflowActionExecuteArgs } from './types.js';
import { prepareWorkflowRunApprovalPreview } from './workflowRunApproval.js';
import { readActionAccountChangeRefusalV1 } from './accountChangeRefusal.js';
import { pluginActionDeclarationAlwaysNeedsAccountOwner } from '../../plugins/actions/readOnly.js';
import { materializeWorkflowTriggerActionDefinition } from './workflowTriggerConsent.js';
import { normalizeWorkflowActionThrownError, type WorkflowRunActionOwner } from './workflowAccountActions.js';
import { admitActionAgentStartV1, resolveActionAgentStartContextV1 } from './agentStartAdmission.js';
import { readWorkflowDiscussionRoundBindingV1 } from '../../workflows/builtins/catalog.js';
import { isApiTokenGrantRestrictedV1 } from '../../auth/apiTokenGrantSchemaV1.js';
import type { ApiTokenGrantDenialReasonV1 } from '../../auth/apiTokenGrantDenialReasonV1.js';
import type { WorkflowPluginSourceReaderV1 } from '../../workflows/workflowPluginSourceContractV1.js';
import { resolveInputTypeOptions, readInputFieldOptionsConstraint, validateInputFieldSchema, validateInputFieldValue } from '../../inputs/inputTypeRuntime.js';
import type { InputOption } from '../../inputs/inputFields.js';
import { usesAgentApprovalDefault } from '../actionApprovalPolicy.js';
import type { ActionFailureCauseV1 } from '../actionFailureCauseV1.js';
import { ActionExecuteFailureSchema, createActionExecuteFailureError, parseActionExecuteFailure, projectActionFailureCauseV1, readActionFailureCauseV1, SAVED_CONTENT_AUTHORSHIP_REQUIRED } from '../actionExecutionResult.js';
import { WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1,
  WorkflowOperationErrorCodeV1Schema, type WorkflowOperationErrorCodeV1,
  projectWorkflowFinalResultProducerV1, readWorkflowTestOutcomeV1, readWorkflowTestSettlementV1 } from '../../workflows/workflowProgressV1.js';
import { actionStartTargetUnavailableV1, measureActionStartPhaseV1 } from './actionStartDiagnostics.js';
import { createWorkflowEnclosingSuiteTestLocatorV1, createWorkflowSuiteTestLocatorV1, prepareWorkflowRunStartV1, resolveWorkflowContextInputsV1, WorkflowInputErrorV1, resolveWorkflowRunStartInputsV1 as resolveInputs, resolveWorkflowRunTestSelectionV1,
  readWorkflowContinuationFromOutcomesV1, supportsWorkflowAnotherRoundV1, workflowSuiteTestRowsMatchV1, WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1 } from '../../workflows/workflowStartPreparationV1.js';
import { readOtherPersonRecordRefusal, resolveActionCurrentSessionScopeFailure } from './sessionListAccess.js';
import { readActionCallerLedSubtreeSessionIds } from './sessionLedSubtree.js';
import { areServerProfileIdentifiersEquivalent } from '../../features/payload/capabilities/serverIdentityCapabilities.js';
import { FollowPolicyV1Schema, type FollowPolicyV1 } from '../../sessions/follow/sessionFollowPolicyV1.js';
import { isWorkflowVersionOfOwnerV1 } from '../../workflows/workflowVersionOwnerV1.js';
import { readWorkflowCurrentInvocationAncestryV1, readWorkflowInvocationMembersV1 } from '../../workflows/workflowInvocationMembersV1.js';

const readWorkflowAdmissionPreparation = answerReader(lazyZodSchema(() => zodMiniCore0.strictObject({
  ...WorkflowRunAdmissionPreparationResultV1Schema.shape,
  keyCensus: exactAnswerPart(WorkflowRunRecipientCensusResponseV1Schema),
})));
const readWorkflowRepositorySummaries = answerReader(WorkflowRunRepositorySummariesResultV1Schema);
const readWorkflowRunUpdate = answerReader(WorkflowRunUpdateResultV1Schema);
const readWorkflowHomeAction = {
  'workflow.run.summaries': answerReader(WorkflowActionOutputSchemasV1['workflow.run.summaries']),
  'workflow.run.pause': answerReader(WorkflowActionOutputSchemasV1['workflow.run.pause']),
  'workflow.run.cancel': answerReader(WorkflowActionOutputSchemasV1['workflow.run.cancel']),
  'workflow.run.delete': answerReader(WorkflowActionOutputSchemasV1['workflow.run.delete']),
  'workflow.run.read_state.set': answerReader(WorkflowActionOutputSchemasV1['workflow.run.read_state.set']),
  'workflow.run.resume': answerReader(WorkflowActionOutputSchemasV1['workflow.run.resume']),
  'workflow.run.wait': answerReader(WorkflowActionOutputSchemasV1['workflow.run.wait']),
  [WORKFLOW_RUN_HANDOVER_ACTION_ID_V1]: answerReader(WorkflowActionOutputSchemasV1[WORKFLOW_RUN_HANDOVER_ACTION_ID_V1]),
  'workflow.run.invocations.list': WorkflowInvocationListResultV1Reader,
};

export type WorkflowAccountRunEncryption = WorkflowRunAccountEncryptionV1;

type RunActionId = Extract<WorkflowActionIdV1, `workflow.run.${string}`>;
type RunArgs = { [TActionId in RunActionId]: WorkflowActionExecuteArgs<TActionId> }[RunActionId];
type WorkflowMachineTarget = Extract<NonNullable<RunArgs['context']['externalActionTarget']>, { kind: 'machine' }>;
type WorkflowAcceptedAuthorizationCurrentness = (input: Readonly<{
  authorization: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse>['authorization'];
  signal?: AbortSignal;
  onCredentialNotCurrent?: () => void;
}>) => boolean | Promise<boolean>;

const EXACT_RECOVERY_ACTIVE_LIFECYCLES = new Set([
  'admitting', 'running', 'waiting_for_approval', 'needs_attention', 'cancel_requested', 'outcome_uncertain',
]);
const EXACT_RECOVERY_RETRY_LIFECYCLES = new Set(['failed', 'cancelled']);
const EXACT_RECOVERY_WORKSPACE_FAILURES = new Set([
  'conversation_workspace_mismatch', 'source_workspace_unavailable', 'committed_revision_unavailable',
  'workspace_unavailable', 'workspace_conflict', 'scm_unavailable',
]);

/** Native observation only: a stopped acknowledgement is not proof of inactivity. */
export type WorkflowInvocationRecoveryEvidence = Readonly<{
  requesterFailureCause?: ActionFailureCauseV1;
  activity: 'active' | 'not_active' | 'unknown';
  canReattach: boolean;
  canContinueConversation: boolean;
}>;
export type WorkflowRetainedSessionRecoverySelection = Readonly<{
  execution: WorkflowStepExecutionSelection;
  origin?: WorkflowAcceptedOriginV1;
  toolFree: boolean;
  keepSessionAgent: boolean;
  discussionModel: boolean;
}>;
export type WorkflowInvocationRecoveryObservationInput = Readonly<{
  includeRequesterFailureCause?: true;
  run: WorkflowRunSummaryV1;
  index: WorkflowRunInvocationIndexV1;
  progress: WorkflowProgressEnvelopeV1;
  readRetainedSessionSelection?: () => Promise<WorkflowRetainedSessionRecoverySelection | undefined>;
  signal?: AbortSignal;
}>;

const RECOVERY_CANDIDATE_LIFECYCLES: readonly WorkflowInvocationLifecycleV1[] = WORKFLOW_INVOCATION_LIFECYCLES_V1.filter(
  (lifecycle) => lifecycle !== 'completed' && lifecycle !== 'skipped' && lifecycle !== 'superseded',
);
const RECOVERY_CANDIDATE_LIFECYCLE_SET = new Set<string>(RECOVERY_CANDIDATE_LIFECYCLES);

function isInvocationNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const recordError = error as {
    status?: unknown;
    code?: unknown;
    response?: { status?: unknown; data?: { error?: unknown } };
  };
  return recordError.status === 404
    || recordError.response?.status === 404
    || recordError.code === 'invocation_not_found'
    || recordError.response?.data?.error === 'invocation_not_found';
}

function isStructuralRecoveryFrame(kind: WorkflowProgressEnvelopeV1['blockKind']): boolean {
  switch (kind) {
    case 'root':
    case 'group':
    case 'parallel':
    case 'loop':
    case 'if':
    case 'workflow': return true;
    case 'step':
    case 'action':
    case 'wait':
    case 'code':
    case 'finish': return false;
  }
  // A new executable leaf must supply its own observation contract, not
  // inherit the absence of agent activity on the existing structural frames.
  const exhaustive: never = kind;
  return exhaustive;
}

function isPreExecutionWorkspaceFailure(progress: WorkflowProgressEnvelopeV1): boolean {
  return progress.reason?.code === 'workspace_unavailable' && progress.execution === undefined;
}

function isPersonStoppedStep(progress: WorkflowProgressEnvelopeV1): boolean {
  return progress.blockKind === 'step' && progress.reason?.code === WORKFLOW_STEP_STOPPED_BY_PERSON;
}

function hasRecordedEndedStepWork(progress: WorkflowProgressEnvelopeV1): boolean {
  return progress.blockKind === 'step' && (
    progress.uncertainPriorEffects?.activity === 'stopped'
    || progress.reason?.code === WORKFLOW_STEP_STOPPED_WITH_DAEMON
    || isPersonStoppedStep(progress)
    || (progress.execution?.kind === 'session' && isSessionTurnEndNoticeIssueCode(progress.reason?.code))
  );
}

function isRetryableInvocationState(index: WorkflowRunInvocationIndexV1, progress: WorkflowProgressEnvelopeV1): boolean {
  return EXACT_RECOVERY_RETRY_LIFECYCLES.has(index.lifecycle)
    || (index.lifecycle === 'needs_attention'
      && (isStructuralRecoveryFrame(progress.blockKind) || isPreExecutionWorkspaceFailure(progress)
        || isPersonStoppedStep(progress) || progress.reason?.runtimeIssueV1?.source === 'usage_limit'
        || progress.uncertainPriorEffects?.activity === 'stopped'));
}

function allowsInvocationRecovery(state: WorkflowRunSummaryV1['state']): boolean {
  return state === 'interrupted';
}

function deriveExactInvocationRecoveryAvailability(params: Readonly<{
  run: WorkflowRunSummaryV1;
  index: WorkflowRunInvocationIndexV1;
  progress: WorkflowProgressEnvelopeV1;
  evidence: WorkflowInvocationRecoveryEvidence;
  current?: boolean;
  retryCausalSet?: WorkflowInvocationRecoveryAvailabilityV1['retry'];
  restoreWorkspaces?: readonly WorkflowWorkspaceProgressV1[];
}>): WorkflowInvocationRecoveryAvailabilityV1 {
  const unavailable = (reason: Exclude<WorkflowInvocationRecoveryAvailabilityV1['retry'], { kind: 'available' }>['reason']) =>
    ({ kind: 'unavailable' as const, reason });
  const available = { kind: 'available' as const };
  if (!allowsInvocationRecovery(params.run.state)) {
    const state = unavailable('run_not_interrupted');
    return { reattach: state, retry: state, continueSameConversation: state, continueFreshAgent: state, restoreWorkspace: state };
  }
  if (params.current === false) {
    const state = unavailable('invocation_not_recoverable');
    return { reattach: state, retry: state, continueSameConversation: state, continueFreshAgent: state, restoreWorkspace: state };
  }
  const workspaceUnavailable = EXACT_RECOVERY_WORKSPACE_FAILURES.has(params.progress.reason?.code ?? '');
  const stopPending = params.index.lifecycle === 'cancel_requested';
  const reattach = workspaceUnavailable
    ? unavailable('workspace_unavailable')
    : params.progress.execution === undefined
      ? unavailable('execution_not_admitted')
      : hasRecordedEndedStepWork(params.progress)
        ? unavailable(WORKFLOW_INVOCATION_NOT_RECOVERABLE)
        : EXACT_RECOVERY_ACTIVE_LIFECYCLES.has(params.index.lifecycle) && params.evidence.canReattach
          ? available
          : unavailable(stopPending ? 'stop_pending' : WORKFLOW_INVOCATION_NOT_RECOVERABLE);
  const retryable = isRetryableInvocationState(params.index, params.progress)
    && params.evidence.activity === 'not_active';
  const retry = workspaceUnavailable
    ? unavailable('workspace_unavailable')
    : retryable
      ? params.retryCausalSet ?? { kind: 'available' as const, causalInvocationIds: [params.index.id] }
      : unavailable(stopPending ? 'stop_pending' : 'invocation_not_recoverable');
  const continuationUnavailable = workspaceUnavailable
    ? unavailable('workspace_unavailable')
    : stopPending
      ? unavailable('stop_pending')
      : unavailable('recovery_not_prepared');
  const recordedWorkspaces = params.restoreWorkspaces ?? [];
  const restorable = params.progress.reason?.code === 'workspace_unavailable'
    && recordedWorkspaces.length > 0
    && recordedWorkspaces.every(workspace => workspace.creationIntent !== undefined
      && workspace.descriptor?.machineId === params.run.machineId
      && workspace.descriptor.checkout?.kind === 'git_worktree');
  return {
    reattach,
    retry,
    continueSameConversation: params.progress.blockKind === 'step' && retry.kind === 'available' && params.evidence.canContinueConversation ? available : continuationUnavailable,
    continueFreshAgent: params.progress.blockKind === 'step' && retry.kind === 'available' ? available : continuationUnavailable,
    restoreWorkspace: restorable
      ? retryable && !stopPending ? available : unavailable(stopPending ? 'stop_pending' : 'invocation_not_recoverable')
      : unavailable('workspace_unavailable'),
  };
}

function workflowProjectTarget(context: RunArgs['context']): WorkflowMachineTarget['project'] {
  return context.workflowStartProject ?? (context.externalActionTarget?.kind === 'machine'
    ? context.externalActionTarget.project
    : undefined);
}

function normalizeProjectTargetForComparison(target: NonNullable<WorkflowMachineTarget['project']>, normalizeAbsolutePath: WorkflowAccountRunActionDeps['normalizeAbsolutePath']) {
  const resolved = normalizeAbsolutePath(target.directory);
  if (!resolved) return null;
  const workspaceRefId = target.workspaceRefId
    ?? (target.sessionPlacement?.kind === 'in_place' ? target.sessionPlacement.workspace.workspaceId : undefined);
  return {
    machineId: target.machineId,
    directory: resolved,
    ...(workspaceRefId ? { workspaceRefId } : {}),
  };
}

/** A start may name only the computer and the folder. Its Run also saved the Workspace admission found for them. */
function isAcceptedProjectPlace(requested: ReturnType<typeof normalizeProjectTargetForComparison>, accepted: typeof requested): boolean {
  return requested !== null && accepted !== null
    && requested.machineId === accepted.machineId && requested.directory === accepted.directory
    && (requested.workspaceRefId === undefined || requested.workspaceRefId === accepted.workspaceRefId);
}

async function admitRunTriageSubject(input: NonNullable<WorkflowActionExecuteArgs<'workflow.run.start'>['input']['subject']>,
  context: ActionExecutorContext, hasRequesterPress: boolean): Promise<TriageEntryRefV1> {
  const action = parseQualifiedPluginActionId(PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS.reobserve);
  if (!action || !context.executeOrdinaryChildAction) throw workflowStartRefusal('source_unavailable');
  const observed = await context.executeOrdinaryChildAction(ACTION_INVOKE_ACTION_ID_V1, { action, input: { v: 1, ...input } });
  if (!observed.ok) {
    // At Start, the guest has already seen the entry. Keep its reference when
    // this computer lacks the source's Account key. An actual source answer still counts.
    if (hasRequesterPress && observed.errorCode === 'requester_account_material_unavailable') return input.entryRef;
    throw createActionExecuteFailureError({ ...observed, effectAttempted: false });
  }
  const result = record(observed.result);
  const matchingRead = (result.kind === 'observed' || result.kind === 'present_content_withheld')
    && sameStrictJsonValue(result.entryRef, input.entryRef);
  if (result.kind === 'present_content_withheld' && matchingRead) return input.entryRef;
  const outcome = result.kind === 'observed' && matchingRead ? record(record(result.observation).outcome) : {};
  if (outcome.kind === 'present') return input.entryRef;
  const sourceFailure = result.kind === 'unavailable' ? result.failure : outcome.kind === 'unresolved' ? outcome.failure : undefined;
  if (sourceFailure !== undefined) {
    const failure = record(sourceFailure);
    throw createActionExecuteFailureError({ ok: false, errorCode: 'source_unavailable', error: 'source_unavailable',
      effectAttempted: false,
      failureCause: readActionFailureCauseV1({ phase: 'workflow.triage.admit', errorClass: 'Error',
        errorCode: 'source_unavailable', nativeErrorCode: failure.code, nativeErrorReason: failure.class, httpStatus: null }),
    });
  }
  throw workflowStartRefusal('source_unavailable');
}

type Storage = Readonly<{
  supportsTestFilms?: (signal?: AbortSignal) => Promise<boolean>;
  /** Existing Account feed, including a current-facts invalidation on reconnect. */
  observeChanges?: (
    runId: string,
    onChange: () => void,
    onError: (error: unknown) => void,
    options?: Readonly<{ suppressProgressOnly?: boolean }>,
  ) => Readonly<{ dispose(): void | Promise<void> }>;
  execute: (operation: import('../../workflows/workflowRunStorageV1.js').WorkflowRunStorageOperation, options?: Readonly<{
    signal?: AbortSignal;
    /** Host-only witness emitted at delete or wait dispatch, never storage input. */
    onTransportIssued?: () => void;
    /** Exact daemon machine that is authorized to publish this operation. */
    publisherMachineId?: string;
  }>) => Promise<unknown>;
}>;

type WorkflowCheckpoint = ReturnType<typeof WorkflowCheckpointEnvelopeV1Schema.parse>;

type SavedDefinitionRead = Readonly<{ definitionId: string; signal?: AbortSignal; requireAccountAuthorship?: true }>;
type DefinitionReader = Readonly<{
  get: (input: SavedDefinitionRead) => Promise<Readonly<{
    definitionId: string;
    revision: Readonly<{ headerVersion: number; bodyVersion: number }>;
    definition: WorkflowDefinitionV1;
    metadata: ReturnType<typeof WorkflowRunAcceptedContextV1Schema.parse>['metadata'];
    savedBy?: WorkflowDefinitionSavedByV1;
  }>>;
  read?: (input: SavedDefinitionRead) => Promise<Readonly<{
    definitionId: string;
    revision: Readonly<{ headerVersion: number; bodyVersion: number }>;
    definition: WorkflowDefinitionV1;
    metadata: ReturnType<typeof WorkflowRunAcceptedContextV1Schema.parse>['metadata'];
    savedBy?: WorkflowDefinitionSavedByV1;
  }>>;
}>;

function record(value: unknown): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw workflowError('content_unavailable');
  return value as Readonly<Record<string, unknown>>;
}

function projectRunCallerAccess(census: Pick<WorkflowRunRecipientCensusResponseV1, 'access'>, historyOnly = false) {
  return historyOnly ? { canEdit: false, historyOnly: true as const } : { canEdit: hasResourceAccessLevelV1(census.access, 'edit') };
}

/** Retained content can be requested by the signed-in person's own Account app. */
export function canRequestWorkflowRunRetainedHistoryV1(context: ActionExecutorContext): boolean {
  return context.surface === 'ui' && isPresentUserHostInvocation(context) && !context.accountMadeRunContentOnly;
}

function invalidWorkflowProposalInput(details?: unknown) {
  return createActionExecuteFailureError({ ok: false, errorCode: 'invalid_parameters',
    error: 'invalid_parameters', effectAttempted: false, ...(details === undefined ? {} : { details }) });
}

function workflowError(code: string, details?: unknown, message = code, refusedBeforeEffect = false): Error & { code: string; details?: unknown } {
  return createActionExecuteFailureError({ ok: false, errorCode: code, error: message,
    ...(refusedBeforeEffect || code === 'approval_stale' || code === 'workflow_requester_confirmation_required' ? { effectAttempted: false } : {}),
    ...(details === undefined ? {} : { details }) });
}

/** Refusal at a local check before the Home is asked to admit this Run. */
function workflowStartRefusal(code: string, details?: unknown, message = code) {
  return workflowError(code, details, message, true);
}

/** Nothing ran for this request: the person has to accept first that the earlier attempt may have changed something. */
function unacknowledgedPriorEffects(): Error {
  return workflowError('workflow_outcome_unresolved', undefined,
    'An earlier attempt may already have changed something, so nothing was started. Check what it did, then confirm with acknowledgeUncertainPriorEffects: true.');
}



function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === 'object'
    && ((error as { response?: { status?: unknown } }).response?.status === 404
      || (error as { code?: unknown }).code === 'run_not_found'));
}

function isIndeterminateWrite(error: unknown): boolean {
  return Boolean(error && typeof error === 'object'
    && !(error as { response?: unknown }).response
    // Fetch's Account transport carries HTTP status directly; a received
    // storage refusal is no more ambiguous than Axios's response wrapper.
    && typeof (error as { status?: unknown }).status !== 'number'
    && (error as { code?: unknown }).code !== 'ERR_CANCELED');
}

function openMode(encryption: WorkflowRunEncryptionV1) {
  return encryption.runCrypto;
}

function sealMode(encryption: WorkflowRunEncryptionV1, randomBytes: (length: number) => Uint8Array) {
  return encryption.runCrypto.mode === 'e2ee'
    ? { ...encryption.runCrypto, randomBytes }
    : encryption.runCrypto;
}

function parseSnapshot(value: unknown) {
  const parsed = record(value);
  return {
    managedCreationId: parsed.managedCreationId === undefined || parsed.managedCreationId === null ? null
      : typeof parsed.managedCreationId === 'string' && parsed.managedCreationId.length > 0 ? parsed.managedCreationId
      : (() => { throw workflowError('content_unavailable'); })(),
    run: WorkflowRunSummaryV1Reader.parse(parsed.run),
    compareObservation: parsed.compareObservation === true,
    acceptedEnvelope: typeof parsed.acceptedEnvelope === 'string' ? parsed.acceptedEnvelope : (() => { throw workflowError('content_unavailable'); })(),
    checkpointEnvelope: parsed.checkpointEnvelope === null || typeof parsed.checkpointEnvelope === 'string' ? parsed.checkpointEnvelope : (() => { throw workflowError('content_unavailable'); })(),
    resultEnvelope: parsed.resultEnvelope === null || typeof parsed.resultEnvelope === 'string' ? parsed.resultEnvelope : (() => { throw workflowError('content_unavailable'); })(),
    keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse(parsed.keyCensus),
    rootProgress: parsed.rootProgress,
    heldProgress: parsed.heldProgress,
    displayEnvelope: parsed.displayEnvelope,
  };
}

function readStoredRunDisplaySummary(runId: string, accountId: string, enc: WorkflowRunEncryptionV1, raw: unknown) {
  const envelope = typeof raw === 'string' ? parseWorkflowStoredContentEnvelopeV1(raw) : null;
  if (!envelope) throw workflowError('content_unavailable');
  const summary = openWorkflowRunDisplaySummaryStoredEnvelopeV1({ ...openMode(enc), envelope,
    binding: { v: 1, purpose: 'display_summary', accountId, runId } });
  if (summary.kind !== 'available') throw workflowError(workflowStoredContentReadErrorCodeV1(summary));
  return summary.content;
}

function readStoredAcceptedContent(runId: string, snapshot: Pick<ReturnType<typeof parseSnapshot>, 'acceptedEnvelope' | 'keyCensus'>, enc: WorkflowRunEncryptionV1) {
  const envelope = parseWorkflowStoredContentEnvelopeV1(snapshot.acceptedEnvelope);
  if (!envelope) throw workflowError('content_unavailable');
  const opened = openWorkflowRunAcceptedContentStoredEnvelopeV1({
    ...openMode(enc), binding: { v: 1, purpose: 'accepted_snapshot', accountId: snapshot.keyCensus.ownerAccountId, runId }, envelope,
  });
  if (opened.kind !== 'available') throw workflowError(workflowStoredContentReadErrorCodeV1(opened));
  return opened.content;
}

function readStoredFinalResult(runId: string, accountId: string, enc: WorkflowRunEncryptionV1, resultEnvelope: string) {
  const envelope = parseWorkflowStoredContentEnvelopeV1(resultEnvelope);
  if (!envelope) throw workflowError('content_unavailable');
  const opened = openWorkflowFinalResultStoredEnvelopeV1({
    ...openMode(enc), binding: { v: 1, purpose: 'final_result', accountId, runId }, envelope,
  });
  if (opened.kind !== 'available') throw workflowError(workflowStoredContentReadErrorCodeV1(opened));
  return opened.content;
}

function readRunAssignmentLink(runId: string, keyCensus: WorkflowRunRecipientCensusResponseV1,
  enc: WorkflowRunEncryptionV1, entry: TriageEntryRefV1, resultEnvelope: unknown): WorkflowRunSummaryV1['assignmentLink'] {
  if (typeof resultEnvelope !== 'string') return undefined;
  try {
    const outcome = readStoredFinalResult(runId, keyCensus.ownerAccountId, enc, resultEnvelope);
    const handoff = SessionInputHandoffSendResultV1Schema.safeParse(readInputPath(outcome.result.value, 'handoff'));
    return handoff.success ? { entry, session: handoff.data.session } : undefined;
  } catch (error) {
    if (WorkflowOperationErrorCodeV1Schema.safeParse((error as { code?: unknown })?.code).success) return undefined;
    throw error;
  }
}

/**
 * A Run whose inputs name the Run itself (a Design panel's Board card) names the new Run once it is repeated.
 * An input this start changed says what it means: an experiment that keeps a version points at the Run that measured it.
 */
function renameRunInReplayInput(value: JsonValue, from: string, to: string): JsonValue {
  if (value === from) return to;
  if (Array.isArray(value)) return value.map((entry: JsonValue) => renameRunInReplayInput(entry, from, to));
  if (!isJsonObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, renameRunInReplayInput(entry, from, to)]));
}

function readWorkflowReplayInputsV1(
  replay: ReturnType<typeof readWorkflowFullReplayRequestV1>,
  acceptedInputs: WorkflowRunAcceptedContentV1['inputs'],
  requestedInputs: WorkflowRunStartRequestV1['inputs'],
  newRunId?: string,
) {
  const inputs = replay?.intent === 'another_round' ? acceptedInputs : requestedInputs ?? acceptedInputs;
  if (!replay || newRunId === undefined) return inputs;
  return Object.fromEntries(Object.entries(inputs)
    .map(([name, value]) => [name, acceptedInputs[name] !== undefined && sameStrictJsonValue(acceptedInputs[name], value)
      ? renameRunInReplayInput(value, replay.runId, newRunId) : value]));
}

function wasRepositoryInputApproved(
  prior: Readonly<{ accountId: string; accepted: WorkflowRunAcceptedContentV1 }>,
  accountId: string,
  name: string,
  value: JsonValue | undefined,
): boolean {
  const { source, inputs } = prior.accepted;
  const approval = source.kind === 'repo' ? source.versionApproval : undefined;
  const origin = 'origin' in prior.accepted ? prior.accepted.origin : undefined;
  return prior.accountId === accountId && approval?.accountId === accountId
    && (approval.kind === 'schedule' && origin !== undefined && !origin.triggerAsks
      || approval.kind === 'start' && approval.inputNames?.includes(name) === true)
    && sameStrictJsonValue(inputs[name], value);
}

function readWorkflowOccurrenceReplayRoleOverridesV1(
  requested: WorkflowRunStartRequestV1['roleOverrides'],
  source: WorkflowRunAcceptedContentV1['roleOverrides'],
) {
  return requested ?? source;
}

function openSnapshotCheckpoint(params: Readonly<{
  runId: string;
  checkpointEnvelope: string | null;
  accountId: string;
  enc: WorkflowRunEncryptionV1;
  signal?: AbortSignal;
}>): WorkflowCheckpoint | null {
  if (!params.checkpointEnvelope) return null;
  const envelope = parseWorkflowStoredContentEnvelopeV1(params.checkpointEnvelope);
  const opened = envelope && openWorkflowCheckpointStoredEnvelopeV1({
    ...openMode(params.enc),
    binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: params.runId },
    envelope,
  });
  if (!opened) throw workflowError('content_unavailable');
  if (opened.kind !== 'available') throw workflowError(workflowStoredContentReadErrorCodeV1(opened));
  return WorkflowCheckpointEnvelopeV1Schema.parse(opened.content);
}

function readWorkflowRunRepeatSettings(checkpoint: WorkflowCheckpoint | null) {
  const lastRevision = Number(checkpoint?.definitionRevision ?? 0);
  return lastRevision > 0 ? { repeatExactly: false as const, firstRevision: 0 as const, lastRevision } : undefined;
}

async function readWorkflowDefinitionHistory(
  storage: WorkflowAccountRunActionDeps['storage'],
  opened: Readonly<{ snapshot: ReturnType<typeof parseSnapshot>; enc: WorkflowRunEncryptionV1 }>,
  revision: number, signal?: AbortSignal,
) {
  const runId = opened.snapshot.run.id;
  const history = createWorkflowRunRevisionHistoryV1(async range => {
    const { revisionRecords } = record(await storage.execute({ operation: 'run-revisions.read', runId, selector: range },
      signal ? { signal } : {}));
    const edits = openWorkflowRunRevisionRangeV1({ ...openMode(opened.enc), accountId: opened.snapshot.keyCensus.ownerAccountId,
      runId, range, revisionRecords });
    if (edits.kind !== 'available') throw workflowError(workflowStoredContentReadErrorCodeV1(edits));
    return edits.contents;
  });
  if (!await history.loadThrough(revision)) throw workflowError('content_unavailable');
  return history;
}

async function readWorkflowRepeatStart(
  storage: WorkflowAccountRunActionDeps['storage'],
  opened: Readonly<{ snapshot: ReturnType<typeof parseSnapshot>; enc: WorkflowRunEncryptionV1; accepted: WorkflowRunAcceptedContentV1 }>,
  steps: NonNullable<ReturnType<typeof readWorkflowFullReplayRequestV1>>['steps'],
  inputs: WorkflowRunStartRequestV1['inputs'],
  signal?: AbortSignal,
) {
  const { snapshot, enc, accepted } = opened;
  const checkpoint = openSnapshotCheckpoint({ runId: snapshot.run.id, accountId: snapshot.keyCensus.ownerAccountId,
    checkpointEnvelope: snapshot.checkpointEnvelope, enc });
  const settings = readWorkflowRunRepeatSettings(checkpoint);
  if (steps === undefined) {
    if (settings) throw workflowError('ineligible_state');
    return undefined;
  }
  if (!settings || !isTerminalAutomationRunStateV3(snapshot.run.state)) throw workflowError('ineligible_state');
  const definition = steps === 'first' ? accepted.authoredDefinition
    : WorkflowDefinitionV1Schema.parse(projectNativeJsonValueForTransport(
      (await readWorkflowDefinitionHistory(storage, opened, settings.lastRevision, signal))
        .projectDefinition(settings.lastRevision, accepted.authoredDefinition)));
  const visibleTeamId = accepted.visibleTeamId;
  const sourceArtifactId = readWorkflowSourceDefinitionId(accepted.source) ?? snapshot.run.sourceArtifactId ?? undefined;
  // Only the chosen definition's children contribute to requester-side admission.
  const children = new Map<string, WorkflowDefinitionV1>();
  const savedBy: NonNullable<WorkflowAcceptedSnapshotV1['frozenChildrenSavedBy']> = {};
  const pending = new Set([definition]);
  for (const current of pending) {
    for (const leaf of collectWorkflowLeavesV1(current)) {
      if (leaf.kind !== 'workflow') continue;
      const ref = parseWorkflowDefinitionRefV1(leaf.workflowRef);
      const child = ref && readFrozenWorkflowChildV1(accepted, ref);
      if (!child) throw createActionExecuteFailureError({ ok: false, errorCode: 'source_unavailable',
        error: 'source_unavailable', effectAttempted: false,
        details: { blockId: leaf.id, blockTitle: leaf.name?.trim() || leaf.id } });
      if (children.has(child.sourceKey)) continue;
      children.set(child.sourceKey, child.definition);
      if (child.savedBy !== undefined) savedBy[child.sourceKey] = child.savedBy;
      pending.add(child.definition);
    }
  }
  return { source: { kind: 'inline' as const, definition, frozenChildren: Object.fromEntries(children),
    ...(sourceArtifactId === undefined ? {} : { sourceArtifactId, ...(visibleTeamId === undefined ? {} : { visibleTeamId }) }) },
    inputs: inputs ?? accepted.inputs, savedBy };
}

type WorkflowReplaySourceRead = Parameters<typeof prepareWorkflowReplaySourceV1>[0];

function isStartSourceRefusal(error: unknown) {
  const code = parseActionExecuteFailure(error)?.errorCode;
  return code === 'run_not_found' || code === 'run_access_denied' || code === 'history_not_readable' || code === 'waiting_for_keys';
}

async function readStartSourceOrExisting<S, E>(source: () => Promise<S>, recover: () => Promise<E>, signal?: AbortSignal) {
  try {
    return { kind: 'source' as const, source: await source() };
  } catch (error) {
    signal?.throwIfAborted();
    if (!isStartSourceRefusal(error)) throw error;
    try {
      const existing = await recover();
      signal?.throwIfAborted();
      return { kind: 'existing' as const, existing };
    } catch (refusal) {
      signal?.throwIfAborted();
      const failure = parseActionExecuteFailure(refusal);
      if (!failure || failure.errorCode === 'currentness_conflict') throw refusal;
      throw error;
    }
  }
}

function assertStartRunOwner(snapshot: ReturnType<typeof parseSnapshot>, runId: string, accountId: string | undefined) {
  const { run, keyCensus } = snapshot;
  if (run.id !== runId || keyCensus.runId !== runId || keyCensus.access !== 'owner'
    || run.ownerAccountId !== accountId || keyCensus.ownerAccountId !== accountId) throw workflowError('run_access_denied');
}

function readReviewReplayRound(accepted: WorkflowRunAcceptedContentV1) {
  const name = walkWorkflowBlocks(accepted.authoredDefinition.blocks).flatMap(block =>
    block.kind === 'action' && block.actionId === REVIEW_PREPARE_ROUND_ACTION_ID_V1
    && block.input.previousRoundContext?.kind === 'input'
    && block.input.previousRoundContext.name === WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1
    && block.input.reviewRound?.kind === 'input' ? [block.input.reviewRound.name] : [])[0];
  return name === undefined ? undefined : { binding: ReviewRoundBindingV1Schema.safeParse(accepted.inputs[name]).data };
}

function assertExistingStartMatches(
  accepted: WorkflowRunAcceptedContentV1,
  choices: Partial<Pick<WorkflowRunStartRequestV1, 'source' | 'inputs' | 'roleOverrides' | 'newSessionPlacement' | 'executionTarget' | 'metadata'>> & Readonly<{
    definition?: unknown;
    ingressContext?: WorkflowIngressContextV1;
    targetMachineId?: string;
    project?: NonNullable<WorkflowMachineTarget['project']>;
    normalizeAbsolutePath?: WorkflowAccountRunActionDeps['normalizeAbsolutePath'];
    compareUnspecifiedPlacement?: boolean;
    requester?: { accountId?: string; serverId?: string };
    eventValues?: WorkflowRunAcceptedContentV1['triggerEventValues'];
  }>,
): void {
  const { source, requester, project } = choices;
  const inline = source?.kind === 'inline' ? source : undefined;
  const test = inline?.testStep;
  const replay = inline?.replay?.intent === 'from_occurrence' ? inline.replay : undefined;
  const seed = source && readWorkflowOccurrenceSeedAddress(source);
  const existingSeed = 'executionSeed' in accepted ? accepted.executionSeed : undefined;
  const origin = 'origin' in accepted ? accepted.origin : undefined;
  const admittedRequester = (origin?.actionRequestAttributionV1 ?? origin?.authenticatedStarterV1)?.requester;
  if (requester && admittedRequester && (
    (requester.accountId !== undefined && admittedRequester.accountId !== requester.accountId)
    || (requester.serverId !== undefined && admittedRequester.serverId !== requester.serverId))) {
    throw workflowError('run_access_denied');
  }
  const definitionOptions = { context: choices.ingressContext, allowOutsideServiceRecording: inline?.sourceArtifactId !== undefined && !test };
  if (choices.definition !== undefined
    && !matchesWorkflowAcceptedDefinitionV1(accepted.authoredDefinition, choices.definition, definitionOptions)) {
    const fullReplay = source && readWorkflowFullReplayRequestV1(source);
    // Run again sends the displayed definition with the recorded step targets.
    if (!fullReplay || fullReplay.intent !== undefined || fullReplay.steps !== undefined || accepted.machineId === null
      || !matchesWorkflowAcceptedDefinitionV1(
        prepareWorkflowRunStartV1({ definition: accepted.definition, acceptedContext: accepted }).definition,
        choices.definition, definitionOptions)) {
      throw workflowError('currentness_conflict');
    }
  }
  if ((choices.targetMachineId !== undefined && accepted.machineId !== choices.targetMachineId)
    || (source !== undefined && (existingSeed?.kind !== (test ? 'test_step' : replay ? 'replay' : undefined)
      || !sameStrictJsonValue(existingSeed?.fromOccurrencePath, test?.fromOccurrencePath ?? replay?.fromOccurrencePath)
      || existingSeed?.source?.seededFromRunId !== seed?.seededFromRunId
      || existingSeed?.source?.sourceAttemptId !== seed?.sourceAttemptId
      || !sameStrictJsonValue(existingSeed?.kind === 'test_step' ? existingSeed.mockOutputs : undefined, test?.mockOutputs)))
    || (choices.roleOverrides !== undefined && !sameStrictJsonValue(accepted.roleOverrides ?? [], choices.roleOverrides))
    || (choices.executionTarget !== undefined && !sameStrictJsonValue(accepted.executionTarget, choices.executionTarget))
    || (choices.metadata !== undefined && !sameStrictJsonValue(accepted.metadata, choices.metadata))
    || (choices.newSessionPlacement !== undefined && !sameStrictJsonValue(accepted.workspaceTarget?.newSessionPlacement, choices.newSessionPlacement))
    || (choices.eventValues !== undefined && !sameStrictJsonValue(accepted.triggerEventValues ?? [], projectRecordedWorkflowTriggerEventValuesV1(
      [accepted.definition, ...Object.values(accepted.frozenChildren)], choices.eventValues)))) {
    throw workflowError('currentness_conflict');
  }
  if (project && choices.normalizeAbsolutePath) {
    if (!accepted.workspaceTarget || !accepted.machineId) throw workflowError('currentness_conflict');
    const { directory, workspaceRefId } = accepted.workspaceTarget.project;
    // Without a folder choice, the admitted workspace supplies the location.
    const unchosen = project.directory === WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 && !project.workspaceRefId
      ? { ...withoutUnchosenWorkflowCloneV1(project), directory } : undefined;
    const requested = normalizeProjectTargetForComparison(unchosen ?? project, choices.normalizeAbsolutePath);
    const placement = accepted.workspaceTarget.sessionPlacement;
    const matchesPlacement = (!choices.compareUnspecifiedPlacement && project.sessionPlacement === undefined)
      || sameStrictJsonValue(placement, project.sessionPlacement)
      || (unchosen !== undefined && sameStrictJsonValue(placement, unchosen.sessionPlacement))
      || (project.sessionPlacement === undefined && placement?.kind === 'in_place' && project.workspaceRefId === placement.workspace.workspaceId);
    if (!matchesPlacement || !isAcceptedProjectPlace(requested, { machineId: accepted.machineId, directory, workspaceRefId })) {
      throw workflowError('currentness_conflict');
    }
  }
  if (choices.inputs !== undefined) {
    const expected = { ...choices.inputs };
    for (const field of accepted.authoredDefinition.inputs) {
      const value = accepted.inputs[field.name];
      if (!Object.hasOwn(expected, field.name) && field.defaultFrom === 'origin_session'
        && value && typeof value === 'object' && 'sessionId' in value
        && value.sessionId === origin?.originSessionId) expected[field.name] = value;
    }
    try {
      if (!sameStrictJsonValue(accepted.inputs, resolveInputs(accepted.definition, expected))) throw workflowError('currentness_conflict');
    } catch (error) {
      if (!(error instanceof WorkflowInputErrorV1)) throw error;
      throw workflowError('currentness_conflict');
    }
  }
}

function projectExistingStart({ run }: ReturnType<typeof parseSnapshot>, accepted: WorkflowRunAcceptedContentV1) {
  return WorkflowActionOutputSchemasV1['workflow.run.start'].parse({ run: { ...run,
    origin: projectAcceptedOrigin('origin' in accepted ? accepted.origin : undefined, run.origin) }, admission: 'existing',
    ...(accepted.testSelection ? { testSelection: accepted.testSelection } : {}) });
}

async function getRequesterReplaySnapshot({ storage, signal }: WorkflowReplaySourceRead, runId: string) {
  try {
    return parseSnapshot(await storage.execute({ operation: 'get', runId }, signal ? { signal } : undefined));
  } catch (error) {
    if (isNotFound(error)) throw workflowError('run_not_found');
    translateStorageError(error);
  }
}

async function openRequesterReplayContent({ encryption, openOwnerKey, signal }: WorkflowReplaySourceRead,
  runId: string, snapshot: ReturnType<typeof parseSnapshot>) {
  const resolved = await resolveWorkflowRunDataKeyV1({ encryption, census: snapshot.keyCensus, ...(openOwnerKey ? { openOwnerKey } : {}) });
  signal?.throwIfAborted();
  if (resolved.kind !== 'available') throw workflowError(resolved.reason);
  return { enc: resolved.encryption, accepted: readStoredAcceptedContent(runId, snapshot, resolved.encryption) };
}

export async function prepareWorkflowReplayStartV1(params: WorkflowReplaySourceRead & {
  destinationRunId: string; requesterAccountId: string;
}) {
  return readStartSourceOrExisting(() => prepareWorkflowReplaySourceV1(params), async () => {
    const snapshot = await getRequesterReplaySnapshot(params, params.destinationRunId);
    assertStartRunOwner(snapshot, params.destinationRunId, params.requesterAccountId);
    const { accepted } = await openRequesterReplayContent(params, params.destinationRunId, snapshot);
    const request = params.request;
    assertExistingStartMatches(accepted, {
      ...request, definition: request?.source.kind === 'inline' ? request.source.definition : undefined,
      targetMachineId: params.targetMachineId, requester: { accountId: params.requesterAccountId },
    });
    return projectExistingStart(snapshot, accepted);
  }, params.signal);
}

/** A requester prepares replay material from the source Run they can open. */
export async function prepareWorkflowReplaySourceV1(params: Readonly<{
  runId: string;
  targetMachineId: string;
  request?: Pick<WorkflowRunStartRequestV1, 'source' | 'inputs' | 'roleOverrides'>;
  storage: WorkflowAccountRunActionDeps['storage'];
  readSavedSources?: (source: WorkflowRunStartRequestV1['source']) => Promise<readonly WorkflowRunSavedSourceV1[]>;
  encryption: WorkflowRunReadEncryptionV1;
  openOwnerKey?: WorkflowRunOwnerKeyOpenerV1;
  signal?: AbortSignal;
}>) {
  const { runId, targetMachineId, encryption } = params;
  const snapshot = await getRequesterReplaySnapshot(params, runId);
  const { keyCensus: census } = snapshot;
  if (snapshot.run.id !== runId || census.runId !== runId) throw workflowError('content_unavailable');
  if (encryption.witness.mode === 'e2ee' && census.encryptionMode !== 'e2ee') return undefined;
  const source = params.request?.source;
  if (source && readWorkflowOccurrenceSeedAddress(source)) {
    assertWorkflowOccurrenceSeedSource(source, snapshot.run, { externalActionTarget: { kind: 'machine', machineId: targetMachineId } });
  }
  const { enc, accepted } = await openRequesterReplayContent(params, runId, snapshot);
  if (accepted.machineId !== targetMachineId) return undefined;
  const key = enc.runCrypto.mode === 'e2ee' ? { runId, runDataKey: encodeBase64(enc.runCrypto.runDataKey) } : undefined;
  if (params.request?.source.kind === 'inline' && params.request.source.testStep !== undefined) return { key };
  const replay = params.request && readWorkflowFullReplayRequestV1(params.request.source);
  if (params.request?.source.kind === 'inline' && params.request.source.replay?.intent === 'from_occurrence') {
    return { key, roleOverrides: readWorkflowOccurrenceReplayRoleOverridesV1(params.request.roleOverrides, accepted.roleOverrides) };
  }
  const selectedRepeat = replay && replay.intent === undefined
    ? await readWorkflowRepeatStart(params.storage, { snapshot, enc, accepted }, replay.steps, params.request?.inputs, params.signal)
    : undefined;
  if (selectedRepeat) {
    const savedSources = await params.readSavedSources?.(selectedRepeat.source) ?? [];
    const choices = { request: selectedRepeat, savedSources };
    return { key, selectedRepeat, repeatSavedSources: savedSources,
      namedSessionIds: readWorkflowRunNamedSessionIdsV1(choices), stepActionIds: readRestrictedWorkflowRunStepActionIdsV1(choices) };
  }
  const { definition, frozenChildren } = accepted;
  const inputs = readWorkflowReplayInputsV1(replay, accepted.inputs, params.request?.inputs);
  const reviewers = replay?.intent === 'another_round' ? replay.reviewers : undefined;
  let changedReview: ReturnType<typeof import('../../workflows/builtins/reviewAndConverge.js').rebuildReviewStepsWorkflowV1> = null;
  if (reviewers) {
    const { rebuildReviewStepsWorkflowV1 } = await import('../../workflows/builtins/reviewAndConverge.js');
    changedReview = rebuildReviewStepsWorkflowV1({ inputs, origin: accepted.origin, title: accepted.metadata?.title }, reviewers);
    if (!changedReview) throw workflowError('invalid_input');
  }
  const namedSessionIds = changedReview
    ? readNamedSessionIdsV1(changedReview.inputs, [changedReview.definition, changedReview.inputs])
    : readNamedSessionIdsV1(inputs, [definition, ...Object.values(frozenChildren), inputs]);
  const acceptedStarts = !changedReview && 'origin' in accepted ? await readWorkflowAcceptedAgentStartLeavesV1(accepted) : undefined;
  const { sourceKey, blockId, ...step } = replay?.agentOverride ?? {};
  const matchesOverride = (leaf: { sourceKey?: string; blockId: string }) => leaf.sourceKey === sourceKey && leaf.blockId === blockId;
  const frozen = sourceKey && 'origin' in accepted ? accepted.materializedLeaves.find(matchesOverride) : undefined;
  const override = frozen && !frozen.unavailableEngine && !frozen.participantBindings && workflowStepStartsAgentV1(frozen)
    ? { selection: { defaults: frozen.selection, step }, executionTarget: frozen.executionTarget } : undefined;
  const signInChoices = acceptedStarts && { acceptedStarts: override ? acceptedStarts.filter(leaf => !matchesOverride(leaf)) : acceptedStarts, override };
  const approvalProfileIds = 'materializedLeaves' in accepted
    ? accepted.materializedLeaves.flatMap(leaf => [leaf.selection, ...leaf.engineBindings?.selections.map(choice => choice.selection) ?? [],
        ...leaf.participantBindings?.selections.map(choice => choice.selection) ?? []])
        .flatMap(({ approvalProfileId }) => approvalProfileId ? [approvalProfileId] : [])
    : [];
  const stepActionIds = listRestrictedWorkflowStepActionIdsV1({
    root: changedReview?.definition ?? definition,
    read: ref => changedReview ? undefined : frozenChildren[ref],
  });
  return { key, stepActionIds, namedSessionIds, approvalProfileIds,
    // A full rerun answers the Discussion its earlier Run answered.
    discussionId: 'origin' in accepted ? accepted.origin?.discussion?.discussion.discussionId : undefined,
    signInChoices, replacementReview: changedReview,
    startChoicesReceipt: 'startChoicesReceipt' in accepted ? accepted.startChoicesReceipt : undefined };
}

function principal(args: RunArgs) {
  if (args.context.actionCaller?.kind === 'workflowRun') return args.context.actionCaller.authorization.principal;
  if (args.context.externalActionCredential) {
    const { accountId, principalId, credentialId } = args.context.externalActionCredential;
    return { kind: 'api' as const, accountId, principalId, credentialId };
  }
  if (args.context.actionCaller?.kind === 'session') {
    return { kind: 'session' as const, sessionId: args.context.actionCaller.sessionId };
  }
  if (args.context.actionCaller?.kind === 'plugin') {
    const sourceCustody = args.context.actionCaller.sourceCustody;
    if (!sourceCustody) throw workflowError('run_access_denied');
    return {
    kind: 'plugin' as const,
    pluginId: args.context.actionCaller.pluginId,
    ...(args.context.actionCaller.contributionLocalId ? { contributionLocalId: args.context.actionCaller.contributionLocalId } : {}),
    sourceCustody,
  };
  }
  return { kind: 'host' as const };
}

function currentControllerAuthorization(args: RunArgs, retainCombinedAccountRoot = false) {
  const causalPresent = Object.prototype.hasOwnProperty.call(args.context, 'causalPermissionAuthority');
  const causal = causalPresent
    ? SessionInputCausalPermissionAuthorityV1Schema.safeParse(args.context.causalPermissionAuthority)
    : null;
  if (causal && !causal.success) throw workflowError('run_access_denied');
  const callerPermission = AgentPermissionIntentV1Schema.safeParse(args.context.callerPermissionMode);
  if (!callerPermission.success) throw workflowError('run_access_denied');
  const callerPermissionMode = callerPermission.data;
  const effective = causal?.success
    ? resolveEffectivePermissionMode({
        currentMode: callerPermissionMode,
        admittedPermissionCeiling: causal.data.admittedPermissionCeiling,
      })
    : { ok: true as const, effectiveMode: callerPermissionMode };
  if (!effective.ok) throw workflowError('run_access_denied');
  const accepted = args.context.actionCaller?.kind === 'workflowRun' ? args.context.actionCaller.authorization : undefined;
  // The start of another person's turn is no parent: it never replaces the root this start was admitted with.
  const original = (accepted && !readWorkflowRunRequesterStartV1(accepted) ? accepted.externalActionExecutionAuthorization : undefined) ?? (args.context.externalActionCredential || retainCombinedAccountRoot
    ? args.context.externalActionExecutionAuthorization : undefined);
  const reviewed = accepted?.reviewedChild ?? readHostAdmittedReviewedChildHttpProofV1(args.context);
  // Another person's turn keeps its signed start, so the Run's Asks can go to them.
  const requesterStart = isSharedRequesterActionV1({ ...args.context, runtimeAccountId: readActionPrincipalAccountIdV1(args.context) })
    ? readWorkflowRunRequesterStartV1(accepted ?? args.context) : undefined;
  return {
    effectivePermissionMode: effective.effectiveMode,
    principal: principal(args),
    ...(original && (!('authentication' in original.binding) || retainCombinedAccountRoot) ? {
      externalActionExecutionAuthorization: { v: original.v, token: original.token, binding: original.binding,
        ...(original.requesterAccountContext ? { requesterAccountContext: original.requesterAccountContext } : {}) },
      ...(reviewed ? { reviewedChild: reviewed } : {}),
    } : requesterStart ? {
      externalActionExecutionAuthorization: { v: requesterStart.v, token: requesterStart.token, binding: requesterStart.binding },
    } : {}),
    ...(args.context.actionCaller?.kind === 'workflowRun' && args.context.actionCaller.authorization.sourceAuthority
      ? { sourceAuthority: args.context.actionCaller.authorization.sourceAuthority } : {}),
    ...(causal?.success && causal.data.sourceAuthority ? {
      sourceAuthority: {
        mediatorPluginId: causal.data.sourceAuthority.mediatorPluginId,
        sourceRef: causal.data.sourceAuthority.sourceRef,
        sourceRevisionOrEpoch: causal.data.sourceAuthority.sourceRevisionOrEpoch,
        remoteApprovalMaxScope: causal.data.sourceAuthority.remoteApprovalMaxScope,
      },
    } : {}),
  };
}

/** Public routing metadata excludes the host-private accepted request cause. */
function projectAcceptedOrigin(
  origin: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse>['origin'],
  publicOrigin?: WorkflowRunSummaryV1['origin'],
) {
  if (publicOrigin?.kind === 'automation') return publicOrigin;
  return origin ? { kind: origin.kind, ...(origin.originSessionId ? { originSessionId: origin.originSessionId } : {}),
    ...(origin.discussion ? { discussion: origin.discussion } : {}) } : publicOrigin;
}

function qualifyRunSubject(subject: TriageEntryRefV1, viewerAccountId: string): TriageEntryRefV1 {
  const personalTask = subject.collisionScope === 'personal' ? internalTaskAddressFromRefV1(subject, viewerAccountId) : null;
  return personalTask
    ? { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(personalTask.taskId, personalTask.ownerAccountId) } : subject;
}

function qualifyAcceptedRunSubject(accepted: WorkflowRunAcceptedContentV1, runOwnerAccountId: string): TriageEntryRefV1 | undefined {
  const subject = 'subject' in accepted ? accepted.subject : undefined;
  if (subject?.collisionScope !== 'personal') return subject;
  const origin = 'origin' in accepted ? accepted.origin : undefined;
  const requester = (origin?.actionRequestAttributionV1 ?? origin?.authenticatedStarterV1)?.requester;
  return qualifyRunSubject(subject, requester?.accountId ?? runOwnerAccountId);
}

/** The recorded engine of an inserted or changed step for Run presentation. */
function projectInsertedStepLeaf(leaf: WorkflowMaterializedLeafV1): WorkflowMaterializedLeafV1 {
  const { sourceKey, blockId, kind, authoredWorkspace, executionTarget, role, participant, engineBindings, participantBindings,
    sessionBindings } = leaf;
  const engineSelection = ({ agentTarget, modelSelection }: WorkflowMaterializedLeafV1['selection']) =>
    ({ agentTarget, modelSelection });
  return { sourceKey, blockId, kind, authoredWorkspace, executionTarget, role, participant, sessionBindings,
    selection: engineSelection(leaf.selection),
    ...(engineBindings && { engineBindings: { reference: engineBindings.reference,
      selections: engineBindings.selections.map(({ value, selection, executionTarget, role }) =>
        ({ value, selection: engineSelection(selection), executionTarget, role })) } }),
    ...(participantBindings && { participantBindings: { reference: participantBindings.reference,
      selections: participantBindings.selections.map(({ value, selection, executionTarget, role, participant }) =>
        ({ value, selection: engineSelection(selection), executionTarget, role, participant })) } }),
  };
}

function projectAcceptedContext(accepted: WorkflowRunAcceptedContentV1, runOwnerAccountId: string) {
  const { materializedLeaves } = accepted;
  const omitStartProvenance = ({ profileRevision: _revision, ...selection }: typeof materializedLeaves[number]['selection']) => selection;
  const projectedSubject = qualifyAcceptedRunSubject(accepted, runOwnerAccountId);
  return WorkflowRunAcceptedContextV1Schema.parse({
    startedBy: accepted.startedBy,
    source: accepted.source,
    ...(accepted.metadata ? { metadata: accepted.metadata } : {}),
    inputs: accepted.inputs,
    ...('morningDigestSpan' in accepted && accepted.morningDigestSpan ? { morningDigestSpan: accepted.morningDigestSpan } : {}),
    ...('testSelection' in accepted && accepted.testSelection ? { testSelection: accepted.testSelection } : {}),
    machineId: accepted.machineId,
    executionTarget: accepted.executionTarget,
    workspaceTarget: accepted.workspaceTarget,
    ...(accepted.roleOverrides === undefined ? {} : { roleOverrides: accepted.roleOverrides }),
    materializedLeaves: materializedLeaves.map(leaf => ({ ...leaf, selection: omitStartProvenance(leaf.selection),
      ...(leaf.engineBindings ? { engineBindings: { ...leaf.engineBindings,
        selections: leaf.engineBindings.selections.map(choice => ({ ...choice, selection: omitStartProvenance(choice.selection) })) } } : {}),
      ...(leaf.participantBindings ? { participantBindings: { ...leaf.participantBindings,
        selections: leaf.participantBindings.selections.map(choice => ({ ...choice, selection: omitStartProvenance(choice.selection) })) } } : {}),
    })),
    frozenChildren: accepted.frozenChildren,
    ...(projectedSubject === undefined ? {} : { subject: projectedSubject }),
    ...('origin' in accepted ? { origin: projectAcceptedOrigin(accepted.origin) } : {}),
  });
}

function assertRunMachineRestriction(
  context: Pick<RunArgs['context'], 'externalActionTarget'>,
  machineId: string | null,
): void {
  const target = context.externalActionTarget;
  if (target && (target.kind !== 'machine' || target.machineId !== machineId)) throw workflowError('target_unavailable',
    { code: 'target_unavailable', reason: 'target_binding_mismatch' });
}

function readWorkflowOccurrenceSeedAddress(source: WorkflowRunStartRequestV1['source']) {
  if (source.kind !== 'inline') return undefined;
  const replay = source.replay;
  return replay?.intent === 'from_occurrence' && replay.sourceAttemptId
    ? { seededFromRunId: replay.runId, sourceAttemptId: replay.sourceAttemptId } : source.testStep?.seed;
}

function assertWorkflowOccurrenceSeedSource(
  source: WorkflowRunStartRequestV1['source'],
  run: Pick<WorkflowRunSummaryV1, 'sourceArtifactId' | 'machineId'>,
  context: Pick<RunArgs['context'], 'externalActionTarget'>,
): void {
  if (source.kind !== 'inline' || run.sourceArtifactId !== source.sourceArtifactId) throw workflowError('invalid_input');
  assertRunMachineRestriction(context, run.machineId);
}

function assertRunResourceRestriction(
  context: Pick<RunArgs['context'], 'externalActionTarget'>,
  resource: Readonly<{ machineId: string | null; project?: NonNullable<WorkflowMachineTarget['project']> }>,
  normalizeAbsolutePath: WorkflowAccountRunActionDeps['normalizeAbsolutePath'],
): void {
  assertRunMachineRestriction(context, resource.machineId);
  const target = context.externalActionTarget;
  if (target?.kind === 'machine' && target.project) {
    const requestedProject = normalizeProjectTargetForComparison(target.project, normalizeAbsolutePath);
    const acceptedProject = resource.project && normalizeProjectTargetForComparison(resource.project, normalizeAbsolutePath);
    if (!requestedProject || !acceptedProject || !sameStrictJsonValue(requestedProject, acceptedProject)) {
      throw workflowError('target_unavailable', { code: 'target_unavailable', reason: 'target_binding_mismatch' });
    }
  }
}

export async function assertControllerDominates(
  args: RunArgs,
  accepted: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse>,
  ingressContext: WorkflowIngressContextV1 | undefined,
  isAcceptedAuthorizationCurrent: WorkflowAcceptedAuthorizationCurrentness | undefined,
  host: Pick<WorkflowAccountRunActionDeps, 'normalizeAbsolutePath' | 'resolveAgentStartContext'>,
): Promise<void> {
  await assertRunControllerAuthority(args, accepted, host);
  // The App can't look up the token or connection a Run was started with. Home has admitted this person's right to
  // edit, the Run keeps its own authority, and its computer checks the source again before a Resume.
  // An answer that an Agent, an approved Ask or a plugin page prepared stays refused.
  const { context } = args;
  if (!isAcceptedAuthorizationCurrent && context.surface === 'ui' && isPresentUserHostInvocation(context)
    && !context.agentAuthoredContent && !context.contentFromAnotherPerson && !context.approvedActionReplay
    && context.presentedActionControlRequestId === undefined) return;
  await assertAcceptedAuthorizationCurrent(accepted.authorization, args.context.signal, isAcceptedAuthorizationCurrent);
}

/**
 * A person started this Run themselves from the Session an Agent works in, and the Agent acts in that same person's turn:
 * asking the Agent there is their yes to try a step again, continue it, or edit the next steps. Steps the Agent adds
 * or changes ask separately before they run. Leaving steps out or moving them, the places where the Run waits, the answers
 * to them, and how many helpers may work stay with the person.
 */
function isRunOfAgentsOwnPerson(
  args: RunArgs,
  current: ReturnType<typeof currentControllerAuthorization>,
  accepted: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse>,
): boolean {
  if (args.actionId !== 'workflow.run.invocations.retry' && args.actionId !== 'workflow.run.resume'
    && args.actionId !== 'workflow.run.update'
    && !(args.actionId === 'workflow.run.get' && args.input.includeEditableSteps === true)) return false;
  const { authorization, origin } = accepted;
  if (current.principal.kind !== 'session' || 'sourceAuthority' in current
    || authorization.principal.kind !== 'host' || authorization.sourceAuthority || authorization.externalActionExecutionAuthorization
    || origin?.originSessionId !== current.principal.sessionId) return false;
  const accountId = readActionPrincipalAccountIdV1(args.context);
  return accountId !== undefined
    && !isFromAnotherPersonV1(origin.actionRequestAttributionV1 ?? origin.authenticatedStarterV1, accountId)
    && !isFromAnotherPersonV1(args.context.actionRequestAttributionV1, accountId);
}

async function assertRunControllerAuthority(
  args: RunArgs,
  accepted: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse>,
  host: Pick<WorkflowAccountRunActionDeps, 'normalizeAbsolutePath' | 'resolveAgentStartContext'>,
): Promise<void> {
  // Recompute the complete live caller authority, including causal Session
  // admission. This is a control gate: a narrower caller is rejected rather
  // than silently clamping the Run's immutable admitted ceiling.
  const current = currentControllerAuthorization(args);
  if (!assertNonEscalatingPermissionMode({
    requestedMode: accepted.authorization.admittedPermissionCeiling,
    callerMode: current.effectivePermissionMode,
  }).ok) {
    throw workflowError('run_access_denied');
  }

  if (args.context.authority !== 'present_user') {
    if (!sameStrictJsonValue(current.principal, accepted.authorization.principal) && !isRunOfAgentsOwnPerson(args, current, accepted)) {
      throw workflowError('run_access_denied');
    }
    if (accepted.authorization.sourceAuthority
      && JSON.stringify('sourceAuthority' in current ? current.sourceAuthority : undefined)
        !== JSON.stringify(accepted.authorization.sourceAuthority)) {
      throw workflowError('run_access_denied');
    }
  }

  // The Get action already checks the target before reading any Run content it returns.
  if (args.actionId !== 'workflow.run.get') {
    assertRunResourceRestriction(args.context, { machineId: accepted.machineId, project: accepted.workspaceTarget.project }, host.normalizeAbsolutePath);
  }

  if (args.context.surface === 'agent') {
    const leaves = await readWorkflowAcceptedAgentStartLeavesV1(accepted);
    const resolved = leaves.length > 0 ? await resolveActionAgentStartContextV1(host, args.context) : null;
    for (const leaf of leaves) {
      const owner = accepted.materializedLeaves.find((entry) => entry.sourceKey === leaf.sourceKey && entry.blockId === leaf.blockId);
      const role = leaf.roleId === undefined ? undefined
        : owner?.role?.roleId === leaf.roleId ? owner.role : owner?.inputRoles?.[leaf.roleId];
      const authority = resolved && !('ok' in resolved) && role ? { ...resolved, roles: { ...resolved.roles, [role.roleId]: role } } : resolved;
      const admitted = admitActionAgentStartV1(args.context, readWorkflowRunLeafStartRequestV1(leaf), authority,
        readWorkflowStepPlacement(args.context, accepted.source, accepted.frozenChildrenSavedBy));
      if (!admitted.ok) throw workflowError(admitted.error.errorCode ?? 'run_access_denied', admitted.error.details);
    }
  }
}

/** Text, a result or a yes given to a Run speaks for the person the Run was accepted for. Another person's is refused. */
function assertRunTextFromItsPerson(context: ActionExecutorContext, accepted: WorkflowRunAcceptedContentV1,
  words?: typeof RUN_STEPS_CHANGE_REFUSAL_V1): void {
  const accountRefusal = readAccountChangeRefusalV1(context);
  if (!accountRefusal) return;
  const refusal = words ?? accountRefusal;
  const origin = 'origin' in accepted ? accepted.origin : undefined;
  const person = (origin?.actionRequestAttributionV1 ?? origin?.authenticatedStarterV1)?.requester;
  if (person && person.accountId === context.actionRequestAttributionV1?.requester?.accountId) return;
  throw createActionExecuteFailureError({ ...refusal, effectAttempted: false });
}

/** Whoever starts it, the steps of a Workflow its owner saved, and of those inside it, go to the computers the owner wrote there. */
function readWorkflowStepPlacement(context: ActionExecutorContext, source: WorkflowAcceptedSnapshotV1['source'],
  frozenChildrenSavedBy: WorkflowAcceptedSnapshotV1['frozenChildrenSavedBy'] = {}) {
  const owner = readActionPrincipalAccountIdV1(context);
  return { placedByOwner: source.kind === 'saved'
    && isWorkflowVersionOfOwnerV1([source.savedBy, ...Object.values(frozenChildrenSavedBy)], owner) };
}

async function assertAcceptedAuthorizationCurrent(
  authorization: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse>['authorization'],
  signal: AbortSignal | undefined,
  isAcceptedAuthorizationCurrent: WorkflowAcceptedAuthorizationCurrentness | undefined,
): Promise<void> {
  // Session attribution freezes the accepted principal and ceiling, not the
  // origin's lifetime. Independent Runs remain controllable after its deletion.
  const hasRevocableAuthority = (authorization.principal.kind !== 'host' && authorization.principal.kind !== 'session')
    || authorization.sourceAuthority !== undefined;
  let credentialNotCurrent = false;
  if ((isAcceptedAuthorizationCurrent && !(await isAcceptedAuthorizationCurrent({
    authorization, signal, onCredentialNotCurrent: () => { credentialNotCurrent = true; },
  }))) || (!isAcceptedAuthorizationCurrent && hasRevocableAuthority)) {
    const details = credentialNotCurrent ? { reason: 'credential_not_current' } : undefined;
    throw workflowError('run_access_denied', details,
      details && readWorkflowOperationProblemCopyV1('run_access_denied', details).text);
  }
}

/**
 * `unconfirmedWrite` names the code for a mutation whose reply was lost: the
 * write may have committed after the caller stopped waiting, so reporting it as
 * a storage failure would claim a refusal the owner never confirmed.
 */
function translateStorageError(error: unknown, options: Readonly<{
  unconfirmedWrite?: WorkflowOperationErrorCodeV1;
  confirmedStartRefusal?: boolean;
  extendedWorkflowList?: true;
}> = {}): never {
  if (error instanceof AccountRecipientKeyUnavailableError) throw error;
  // Admission validation belongs to the Start failure owner; a malformed stored
  // projection retains the existing storage-read classification.
  if (error instanceof zodMiniCore0.core.$ZodError) {
    if (options.unconfirmedWrite === 'workflow_outcome_unresolved') throw error;
    throw workflowError('content_unavailable');
  }
  const code = (error as { code?: unknown })?.code;
  if (code === 'ERR_CANCELED' || (error instanceof Error && error.name === 'AbortError')) throw error;
  const response = (error as { response?: { status?: unknown; data?: { error?: unknown; details?: unknown } } })?.response;
  const status = (error as { status?: unknown })?.status;
  const responseError = response?.data?.error;
  if (response?.status === 422 && responseError === SAVED_CONTENT_AUTHORSHIP_REQUIRED) {
    throw Object.assign(createActionExecuteFailureError({ ok: false, errorCode: responseError, error: responseError,
      ...(options.confirmedStartRefusal ? { effectAttempted: false } : {}) }),
      { cause: error, response });
  }
  const typedCode = WorkflowOperationErrorCodeV1Schema.safeParse(responseError ?? code);
  const ownDetails = error && typeof error === 'object' && 'details' in error ? error.details : undefined;
  const responseDetails = typedCode.success && typedCode.data === 'content_unavailable'
    ? WorkflowResultRecipientEncryptionRequiredDetailsV1Schema.safeParse(response?.data?.details).data : undefined;
  const details = ownDetails ?? responseDetails;
  if (typedCode.success && code === typedCode.data) {
    const failure = parseActionExecuteFailure(error);
    if (failure) {
      if (!options.confirmedStartRefusal || failure.effectAttempted !== undefined) throw error;
      throw Object.assign(createActionExecuteFailureError({ ...failure, effectAttempted: false }),
        { cause: error }, response === undefined ? {} : { response }, typeof status === 'number' ? { status } : {});
    }
    throw Object.assign(workflowError(typedCode.data, details, typedCode.data, options.confirmedStartRefusal),
      { cause: error }, response === undefined ? {} : { response }, typeof status === 'number' ? { status } : {});
  }
  const httpStatus = response?.status ?? status;
  if (options.extendedWorkflowList && httpStatus === 400 && (responseError ?? code) === 'invalid-params') {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_input', error: 'invalid_input',
      failureCause: { phase: 'workflow.run.list', errorClass: 'Error', errorCode: 'invalid-params', httpStatus } });
  }
  // Authentication middleware can refuse a signed storage phase with no JSON
  // error body. That is a permanent access refusal, not a storage outage.
  const accessDenied = httpStatus === 401 || httpStatus === 403;
  // A received HTTP response must stay distinguishable from a lost write
  // response; review/recovery use that fact to decide whether to rejoin.
  const unconfirmed = options.unconfirmedWrite !== undefined && !typedCode.success && isIndeterminateWrite(error);
  const failureCode = typedCode.success ? typedCode.data : accessDenied ? 'run_access_denied'
    : unconfirmed ? options.unconfirmedWrite! : 'storage_unavailable';
  throw Object.assign(workflowError(failureCode, responseDetails, failureCode, options.confirmedStartRefusal),
    { cause: error }, response === undefined ? {} : { response }, typeof status === 'number' ? { status } : {});
}

type WorkflowRepositoryRunSourceV1 = Readonly<{
  get: (workflow: string) => Promise<WorkflowRepositoryDefinitionGetResultV1>;
  captureTrust?: () => Promise<WorkflowRepositoryTrustSnapshotV1>;
}>;

/** Agents the Run's computer lacks and its host may install. A start reviews without them and installs once it is admitted. */
export type WorkflowMissingAgentsV1 = Readonly<{
  /** Why the start can't go on without an install; null when nothing is missing. */
  refusal: () => WorkflowTargetUnavailableDetailsV1 | null;
  /** Installs them and checks the computer again. Null when the Run can start. */
  install: (signal?: AbortSignal) => Promise<WorkflowTargetUnavailableDetailsV1 | WorkflowRolePolicyRefusalV1 | null>;
}>;

type HostedCheckReadingGrant = Readonly<{ answerKey: string; brokerId: string; homeId: string; triggerRevision: number }>;

function openHostedCheckReading(sealed: BrokerDataViewSealedReadingV1, grant: HostedCheckReadingGrant,
  accountId: string, triggerId: string): WorkflowCheckReadingV1 | undefined {
  const operationId = sealed.kind === 'manual' ? sealed.operationId : deriveBrokerScheduledJobOperationIdV1({
    accountId, triggerId, brokerId: grant.brokerId, homeId: grant.homeId, triggerRevision: grant.triggerRevision,
    permissionId: sealed.permissionId, actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, scheduledFor: sealed.plannedAt,
  });
  const answerKey = decodeCanonicalBase64UrlFixedLength(grant.answerKey, 32);
  if (!answerKey) return undefined;
  try {
    const answerKind = sealed.kind === 'manual' ? BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1
      : BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1;
    return openBrokerAnswerV1(answerKey, operationId, answerKind,
      sealed.sealedAnswer, BrokerDataViewDeliveryReadingAnswerV1Schema)?.reading;
  } finally { answerKey.fill(0); }
}

export type WorkflowAccountRunActionDeps = Readonly<{
  readScheduledRepositoryFiles?: WorkflowTriggerActions['readScheduledRepositoryFiles'];
  readCombinedRunHost?: ReadCombinedRunHostV1;
  approveRepositoryReview?: (review: WorkflowRepositoryRunReviewCustodyV1, context: ActionExecutorContext) => Promise<void>;
  signWorkflowActionApproval?: (message: Uint8Array, signal?: AbortSignal) => Promise<string | null>;
  /** Private authenticated local ingress; never derived from Action input or Run ownership. */
  resolveLocalAuthenticatedStarter?: (context: ActionExecutorContext) => Promise<NonNullable<
    NonNullable<WorkflowAcceptedSnapshotV1['origin']>['authenticatedStarterV1']> | undefined>;
  /** Private host custody, settled before admission; never part of Action input or stored Run content. */
  workflowRequesterCustody?: Readonly<{
    retain: (input: Readonly<{ scopeId: string; machineId: string; automationId?: string; machineInstallationId?: string }>,
      options?: Readonly<{ signal?: AbortSignal;
        keptStartRefusal?: string;
        /** A fixed placement whose Automation can hold the encrypted or plain start at the Home. */
        keptStartKind?: 'schedule' | 'conversation';
        /** Present when this computer already holds the schedule: retain prepares the private start, and it is published after the Home accepts the edit. */
        publishKeptWorkflowAfterCommit?: (publish: (templateVersion: number) => Promise<void>) => void;
        /** Present for a schedule or an ordinary message. Read only for a computer that can't open the person's Library: it keeps this start. */
        readKeptWorkflow?: (computer: Readonly<{ accountId: string; installationId: string; installationXWingPublicKey: string }>,
          readSignIns: ReadKeptWorkflowSignInsV1,
          /** The key of a Session that is the person's own and runs on that computer, or `null` for every other. It is cleared here. */
          readSessionKey: (sessionId: string) => Promise<Uint8Array | null>,
          readSavedWorkSettings?: (workspace: Readonly<{ machineId: string; checkoutRootPath: string; workspaceRefId?: string }> | undefined)
            => Promise<KeptWorkflowSavedSettingsV1>) => Promise<KeptWorkflowStartV1>;
      }>) => Promise<void | (() => Promise<void>) | AutomationKeptStartGrantRequestV1>;
    /** Session birth supplies the already minted trigger identities before their rows are committed. */
    retainInitialTriggers?: (admissions: readonly SessionInitialTriggerAdmissionV1[]) => Promise<Readonly<{
      cleanupOnFailure: () => Promise<void>;
    }>>;
    /** The host defers retirement until already admitted Runs release this scope. */
    retire: (input: Readonly<{ scopeId: string; machineId: string; machineInstallationId?: string }>,
      options?: Readonly<{ signal?: AbortSignal }>) => Promise<void>;
  }>;
  /** Told the accepted Run just before its admission, so the host can keep what the Run's follow-ups need.
   * The returned release runs when this start created no Run. */
  keepRunFollowUpContent?: (admitted: Readonly<{ runId: string; accepted: WorkflowAcceptedSnapshotV1;
    authorization?: ActionExecutorContext['externalActionExecutionAuthorization'] }>) => (() => void) | undefined;
  acquireWorkflowPlacement?: ActionExecutorDeps['acquireWorkflowPlacement'];
  resolveAccountId: (signal?: AbortSignal) => Promise<string>;
  resolveSubjectServerId?: (signal?: AbortSignal) => Promise<string | null>;
  storage: Storage;
  editWorkCapacityShare?: (input: Readonly<{
    runId: string; accountId: string; originSessionId: string; workCapacityShare: number | null; context: ActionExecutorContext;
  }>) => Promise<number | null>;
  definitions: DefinitionReader;
  /** What a contributed Action declares, read by the Machine that has the plugin. */
  listContributedActionDefinitions?: WorkflowTriggerActionsDependencies['listContributedActionDefinitions'];
  /** Whether this device knows that its Account or the Workflow's own sealed content shares the Workflow with this Team.
   * Without it, a start that names no Team opens for the person who started it. */
  isWorkflowSharedWithTeam?: (workflowId: string, teamId: string, signal?: AbortSignal) => Promise<boolean>;
  readPluginWorkflows?: WorkflowPluginSourceReaderV1;
  resolveEncryption: (signal?: AbortSignal) => Promise<WorkflowRunAccountEncryptionV1>;
  resolveAcceptedRunEncryption?: (runId: string, signal?: AbortSignal) => Promise<WorkflowRunAccountEncryptionV1>;
  /** Server-admitted list sidecars need caller key material, never an exact Account cursor. */
  resolveReadEncryption?: (signal?: AbortSignal) => Promise<WorkflowRunReadEncryptionV1>;
  /** Private Account reviews indexed by the requested Trigger and retained grant. */
  readHostedDataViewReadingGrants?: (checks: readonly Readonly<{ automationId: string; triggerId: string }>[], signal?: AbortSignal) =>
    Promise<ReadonlyMap<string, ReadonlyMap<string, HostedCheckReadingGrant>>>;
  /** Display-only opener borrowed once per read, and only when a retained encrypted row needs it. */
  resolveRetainedRunDataKeyOpener?: (signal?: AbortSignal) => Promise<((envelope: string) => Promise<Uint8Array | null>) | null>;
  /** Read once for a new Run with origin reports; retries retain the accepted snapshot. */
  resolveRunReportPolicy?: (args: WorkflowActionExecuteArgs<'workflow.run.start'>) => Promise<FollowPolicyV1>;
  /** Canonical C3 authorized read supplies the immutable message sequence, never frontend input. */
  resolveDiscussionOrigin?: (input: Readonly<{
    origin: NonNullable<WorkflowActionExecuteArgs<'workflow.run.start'>['input']['origin']>;
    context: WorkflowActionExecuteArgs<'workflow.run.start'>['context'];
  }>) => Promise<WorkflowDiscussionOriginV1>;
  normalizeAbsolutePath: (directory: string) => string | null;
  resolveAgentStartContext?: ActionExecutorDeps['resolveAgentStartContext'];
  sessionList?: ActionExecutorDeps['sessionList'];
  sessionRead?: ActionExecutorDeps['sessionRead'];
  resolveServerProfileScopeId?: ActionExecutorDeps['resolveServerProfileScopeId'];
  inputTypeDeps?: Pick<ActionExecutorDeps, 'resolveInputType' | 'readInputTypeResource'>;
  resolveMaterializationContext?: (args: Pick<WorkflowActionExecuteArgs<'workflow.run.start'>, 'context'>, target: Readonly<{
    machineId: string;
    directory: string;
  }>, readAgentStartContext: () => ReturnType<typeof resolveActionAgentStartContextV1>) => Promise<
    Pick<Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0], 'roleSelection' | 'effects'> & Readonly<{ missingAgents?: WorkflowMissingAgentsV1 }>>;
  assertCurrent?: () => void;
  matchesChangedPaths?: (patterns: readonly string[], paths: readonly string[]) => boolean;
  /** Resolve the exact requester checkout once, before repository source reads. */
  admitProjectWorkspace?: (input: Readonly<{
    projectTarget: WorkflowProjectTargetV1;
    repositorySource?: true;
    /** The host made this directory for a start that named no folder. */
    withoutFolder?: boolean;
    executionTargetKind: WorkflowAcceptedSnapshotV1['executionTarget']['kind'];
    accountId: string;
    signal?: AbortSignal;
    prepareWorkflowStartRepository?: ActionExecutorContext['prepareWorkflowStartRepository'];
  }>) => Promise<Readonly<{
    ok: true;
    checkoutRootPath?: string;
    openRepository?: (ingress?: WorkflowIngressContextV1) => Promise<WorkflowRepositoryRunSourceV1>;
    prepareWorkspace: (definition: WorkflowDefinitionV1) => Promise<WorkflowAcceptedWorkspaceTargetPreparation>;
  }> | Extract<WorkflowAcceptedWorkspaceTargetPreparation, { ok: false }>>;
  prepareWorkspace?: (input: Readonly<{ projectTarget: NonNullable<WorkflowMachineTarget['project']>; definition: WorkflowDefinitionV1 }>) =>
    Promise<WorkflowAcceptedWorkspaceTargetPreparation>;
  restoreWorkspace?: (workspace: NonNullable<WorkflowProgressEnvelopeV1['workspace']>, accepted?: Readonly<{
    workspaceTarget: WorkflowAcceptedSnapshotV1['workspaceTarget'];
    executionTargetKind: WorkflowAcceptedSnapshotV1['executionTarget']['kind'];
    accountId: string;
    signal?: AbortSignal;
  }>) => Promise<
    Readonly<{ ok: true }> | Readonly<{ ok: false; code: 'workflow_workspace_restore_unavailable' | 'workflow_workspace_restore_failed' }>>;
  observeRecovery?: (input: WorkflowInvocationRecoveryObservationInput) => Promise<WorkflowInvocationRecoveryEvidence>;
  reattachInvocation?: (input: WorkflowInvocationRecoveryObservationInput) => Promise<void>;
  doesImmediateEligibleStepTargetSession?: (input: Readonly<{
    definition: WorkflowDefinitionV1;
    checkpoint: WorkflowCheckpoint | null;
    executionTarget: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse>['executionTarget'];
    materializedLeaves: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse>['materializedLeaves'];
    inputs: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse>['inputs'];
    originSessionId?: string;
    sessionId: string;
  }>) => boolean;
  isAcceptedAuthorizationCurrent?: WorkflowAcceptedAuthorizationCurrentness;
  randomBytes: (length: number) => Uint8Array;
}>;

function hasDurableWorkflowApprovalInput(step: WorkflowApprovedOperationV1['steps'][number],
  materializedLeaves: Readonly<WorkflowAcceptedSnapshotV1['materializedLeaves']> = [],
  admittedStep: WorkflowApprovedOperationV1['steps'][number] = step): boolean {
  // Structured Event operands retain literals as well as references. They
  // belong to the same confidential-value scan as the fixed operands.
  const boundInput = step.binding?.kind === 'trigger_event'
    ? Object.fromEntries(Object.entries(step.binding.references).map(([field, binding]) =>
      [field, bindWorkflowActionFieldV1(binding, { inputs: {} }, field, 'definition')])) : undefined;
  const actionId = ActionIdSchema.safeParse(step.actionId);
  if (!actionId.success || actionId.data === 'action.invoke') {
    const envelope = actionId.success ? getActionSpec('action.invoke').inputSchema.safeParse(step.input) : null;
    if (envelope && (!envelope.success || !sameStrictJsonValue(envelope.data, step.input))) return false;
    const target = envelope?.success ? envelope.data.action : parseQualifiedPluginActionId(step.actionId);
    if (!target) return false;
    const admittedEnvelope = admittedStep.actionId === 'action.invoke'
      ? getActionSpec('action.invoke').inputSchema.safeParse(admittedStep.input) : null;
    if (admittedEnvelope && !admittedEnvelope.success) return false;
    const admittedInput = admittedEnvelope?.success ? admittedEnvelope.data.input ?? null : admittedStep.input;
    const references = admittedStep.binding && admittedStep.binding.kind !== 'deployment_sha' ? admittedStep.binding.references : undefined;
    const leaves = materializedLeaves.filter(leaf => {
      if (leaf.kind !== 'action' || leaf.actionId !== formatQualifiedPluginActionId(target)
        || leaf.actionInput === undefined) return false;
      const frozenInput = references
        ? Object.fromEntries(Object.entries(leaf.actionInput).filter(([field]) => !Object.hasOwn(references, field)))
        : leaf.actionInput;
      return sameStrictJsonValue(frozenInput, admittedInput);
    });
    if (leaves.length === 0) return false;
    const input = envelope?.success ? envelope.data.input ?? null : step.input;
    // Exact operands select their admitted occurrence. If indistinguishable
    // occurrences disagree, none may borrow a less confidential declaration.
    return leaves.every(leaf => {
      const contract = leaf.actionContract;
      // Older frozen schemas do not establish confidential operands.
      if (!contract || contract.secretInputPaths === undefined) return false;
      const schema = PluginJsonSchemaV2Schema.safeParse(contract.inputSchema);
      if (!schema.success || !step.binding
        && !validateExecutionRunProfileResult(input, { kind: 'json', schema: schema.data }).ok) return false;
      const projection = projectTargetActionApprovalInput(boundInput ? { ...readRecord(input), ...boundInput } : input, contract.secretInputPaths);
      return projection !== null && projection.confidentialPaths.length === 0;
    });
  }
  const spec = getActionSpec(actionId.data);
  if (requiresLiveApprovalInput(spec, boundInput ? { ...step.input, ...boundInput } : step.input)) return false;
  // Deferred operands cannot satisfy the concrete Action schema yet. The Run
  // owner resolves them before ordinary preparation validates the full input.
  if (step.binding?.kind === 'deployment_sha' || step.binding?.kind === 'trigger_event') {
    // The canonical binding schema retains fixed operands while the Run
    // supplies its admitted deployment or Event values.
    if (!WorkflowApprovedOperationStepV1Schema.safeParse(step).success || hasUnresolvedWorkflowValueV1(step.input)) return false;
  } else if (step.binding?.kind !== 'producer_result') {
    const parsed = spec.inputSchema.safeParse(step.input);
    if (!parsed.success || !sameStrictJsonValue(parsed.data, step.input)) return false;
  }
  const projection = projectTargetActionApprovalInput(boundInput ? { ...step.input, ...boundInput } : step.input,
    (spec.inputHints?.fields ?? []).filter(field => field.widget === 'secret').map(field => field.path));
  return projection !== null && projection.confidentialPaths.length === 0;
}

/** Captured native Account custody, supplied by the host and never Action JSON. */
export type WorkflowApprovedOperationNativeAccountV1 = Readonly<{
  accountId: string;
  serverId: string;
  isCurrent: () => Promise<boolean>;
}>;

function matchesRepositoryDigests(
  accepted: WorkflowAcceptedSnapshotV1, digests: Readonly<Record<string, string>>,
): boolean {
  return Object.entries(digests).every(([ref, digest]) => accepted.repositoryDigests?.[ref] === digest);
}

/** The person who approved this Action, or the reviewed Action whose child it is. */
function readApprovingAccountId(context: ActionExecutorContext,
  parent: Readonly<{ actionId: ActionId; input: unknown }>,
  nativeAccount?: WorkflowApprovedOperationNativeAccountV1): string | null {
  const proof = context.presentUserApproval;
  if (proof && context.approvedActionReplay && context.approvedActionReplay.artifactId === proof.artifactId
    && proof.actionId === parent.actionId && proof.requestId === context.actionRequestId
    && proof.inputDigest === computeActionInputApprovalDigestV1(parent.actionId, parent.input)
    && proof.decidingAccountId) return proof.decidingAccountId;
  const child = readHostReviewedChildOperationV1(context, parent.actionId, parent.input);
  if (!child || !isHostAdmittedReviewedChildPolicyV1(child, parent.actionId, parent.input)) return null;
  // The issuer admits the exact child; durable authoring retains the person
  // who reviewed its original parent, not a fabricated child decision.
  if (proof?.decidingAccountId && proof.decidingAccountId === context.runtimeAccountId
    && (!nativeAccount || nativeAccount.accountId === proof.decidingAccountId && nativeAccount.serverId === context.serverId)
    && proof.actionId === child.parent.actionId
    && proof.inputDigest === computeActionInputApprovalDigestV1(proof.actionId, child.parent.input)) return proof.decidingAccountId;
  // A token's yes covers its own setup only, never what a step of it would save as the person's.
  return child.approvedBy && child.approvedBy.tokenId === undefined && child.approvedBy.accountId === context.runtimeAccountId
    && child.approvedRequestId !== undefined && child.approvedRequestId === context.actionRequestId ? child.approvedBy.accountId : null;
}

/** One person-consent producer for the Run, saved trigger and API token. */
export async function prepareWorkflowApprovedOperation(params: Readonly<{
  parent: Readonly<{ actionId: ActionId; input: WorkflowApprovedOperationV1['parent']['input'] }>;
  steps: readonly WorkflowApprovedOperationV1['steps'][number][];
  context: ActionExecutorContext;
  nativeAccount?: WorkflowApprovedOperationNativeAccountV1;
  /** The Run materializer's admitted declarations, never authored Action JSON. */
  materializedLeaves?: Readonly<WorkflowAcceptedSnapshotV1['materializedLeaves']>;
}>): Promise<WorkflowApprovedOperationV1> {
  const { context, parent } = params;
  let accountId = readApprovingAccountId(context, parent, params.nativeAccount);
  let tokenId: string | undefined;
  if (!accountId) {
    const authorization = context.externalActionExecutionAuthorization;
    const binding = authorization?.binding;
    const requesterAccountId = binding ? readAuthenticatedActionRequesterAccountIdV1(binding) : null;
    const projection = authorization?.requesterAccountProjection;
    const directParent = context.authority === 'present_user' && context.actionCaller?.kind === 'host'
      && (context.surface === 'ui' || context.surface === 'cli' || context.surface === 'voice')
      && !context.sessionInputSource && !context.causalPermissionAuthority && !context.rpcSessionAuthorization
      && binding?.actionId === parent.actionId && binding.requestId === context.actionRequestId
      && !binding.sessionActionOrigin && !binding.workflowActionOrigin;
    const backupSetup = !directParent
      ? readHostAdmittedBackupReceiverSetupApplyV1({ context, actionId: parent.actionId, input: parent.input })
      : null;
    const admittedBackupReceiverSetup = backupSetup !== null
      && params.steps.length === 1
      && params.steps.every(step => step.actionId === backupSetup.child.actionId && step.binding === undefined
        && sameStrictJsonValue(step.input, parent.input));
    if ((directParent || admittedBackupReceiverSetup)
      && requesterAccountId && projection?.accountId === requesterAccountId && await projection.isCurrent()) {
      accountId = requesterAccountId;
    }
    // A token that names the setup of a computer is its person's yes for that setup, whose steps are the same Action for one
    // computer each. What the token may set up was checked with the call. A trigger or Workflow it saves or starts keeps asking.
    const token = context.externalActionCredential;
    if (!accountId && token && parent.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1
      && params.steps.every(step => step.actionId === parent.actionId && step.binding === undefined)
      && readPersonsYesV1(context, parent.actionId, parent.input) === 'named_token'
      && binding?.accountId === token.accountId && projection?.accountId === token.accountId && await projection.isCurrent()) {
      accountId = token.accountId;
      tokenId = token.credentialId;
    }
  }
  const nativeAccount = params.nativeAccount;
  const savedBy = artifactSavedByFromActionContextV1(context);
  const triggerConsent = readRecord(parent.input.triggerConsent);
  const actorConsentDecision = parent.actionId === 'approval.request.decide' && parent.input.decision === 'approve'
    && triggerConsent.decision === 'allow';
  if (!accountId && nativeAccount
    && (parent.actionId === 'workflow.trigger.add' || parent.actionId === 'workflow.trigger.update'
      || parent.actionId === 'account.apiTokens.create' || parent.actionId === 'account.apiTokens.update' || actorConsentDecision)
    && isPresentUserHostInvocation(context)
    && typeof context.actionRequestId === 'string' && context.actionRequestId.length > 0
    && !context.sessionInputSource && !context.causalPermissionAuthority
    && !context.presentUserApproval && !context.approvedActionReplay
    && savedBy?.kind === 'person' && savedBy.accountId === nativeAccount.accountId
    && context.runtimeAccountId === nativeAccount.accountId && context.serverId === nativeAccount.serverId
    && await nativeAccount.isCurrent()) accountId = nativeAccount.accountId;
  if (!accountId || !hasDurableWorkflowApprovalInput(parent)
    || params.steps.some(step => !hasDurableWorkflowApprovalInput(step, params.materializedLeaves))) {
    throw workflowError('approval_required');
  }
  return structuredClone(WorkflowApprovedOperationV1Schema.parse({
    parent, approvedBy: { accountId, ...(tokenId ? { tokenId } : {}) }, steps: params.steps,
  }));
}

/** Bind already-owned persisted consent to its admitted concrete effect. */
export function bindWorkflowApprovedOperationSteps(params: Readonly<{
  operation: WorkflowApprovedOperationV1;
  steps: readonly WorkflowApprovedOperationV1['steps'][number][];
  materializedLeaves?: WorkflowAcceptedSnapshotV1['materializedLeaves'];
}>): WorkflowApprovedOperationV1 {
  const operation = WorkflowApprovedOperationV1Schema.parse(params.operation);
  if (params.steps.some(step => {
    const native = ActionIdSchema.safeParse(step.actionId);
    if (native.success && native.data !== 'action.invoke') return !hasDurableWorkflowApprovalInput(step);
    // Preparation may add defaults or resolve producer operands. Select the
    // original reviewed fixed operands before reading their frozen declaration.
    const admitted = operation.steps.filter(candidate => candidate.actionId === step.actionId
      && Object.entries(candidate.input).every(([field, value]) => sameStrictJsonValue(value, step.input[field])));
    return admitted.length === 0 || admitted.some(candidate =>
      !hasDurableWorkflowApprovalInput(step, params.materializedLeaves, candidate));
  })) throw workflowError('approval_required');
  return structuredClone(WorkflowApprovedOperationV1Schema.parse({ ...operation, steps: params.steps }));
}

/** Exact parent consent sealed by the existing Run owner, never frozen policy. */
export async function prepareWorkflowApprovedOperationSnapshot(params: Readonly<{
  snapshot: WorkflowAcceptedSnapshotV1;
  parent: Readonly<{ actionId: ActionId; input: WorkflowApprovedOperationV1['parent']['input'] }>;
  steps: readonly WorkflowApprovedOperationV1['steps'][number][];
  context: ActionExecutorContext;
  nativeAccount?: WorkflowApprovedOperationNativeAccountV1;
}>): Promise<WorkflowAcceptedSnapshotV1> {
  return { ...params.snapshot, approvedOperation: await prepareWorkflowApprovedOperation({ ...params,
    materializedLeaves: params.snapshot.materializedLeaves }) };
}

function readWorkflowApprovedOperationLeaves(snapshot: Pick<WorkflowAcceptedSnapshotV1, 'definition' | 'frozenChildren'> & {
  materializedLeaves: readonly WorkflowAcceptedSnapshotV1['materializedLeaves'][number][];
}): {
  leaf: WorkflowAcceptedSnapshotV1['materializedLeaves'][number];
  step: WorkflowApprovedOperationV1['steps'][number];
}[] {
  const sources = new Map<string, WorkflowDefinitionV1>([['$root', snapshot.definition], ...Object.entries(snapshot.frozenChildren)]);
  const blocksBySource = new Map([...sources].map(([sourceKey, definition]) =>
    [sourceKey, new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).map(block => [block.id, block]))]));
  return snapshot.materializedLeaves.flatMap(leaf => {
    if (leaf.kind !== 'action' || !leaf.actionId || leaf.actionInput === undefined) return [];
    const concrete = { actionId: leaf.actionId, input: leaf.actionInput };
    const authored = blocksBySource.get(leaf.sourceKey)?.get(leaf.blockId);
    const deferred = authored?.kind === 'action' ? projectWorkflowProducerResultApprovalStep(authored, concrete) : undefined;
    return [{ leaf, step: deferred ?? concrete }];
  });
}

/** One Account run owner; hosts supply concrete storage, authority and machine effects. */
/** Host-only composition at the Run owner; never an Action input or consent carrier. */
export type WorkflowCombinedRunStartV1 = Readonly<{
  parent: Readonly<{ actionId: 'machines.setup.apply'; input: MachineSetupApplyInputV1 }
    | { actionId: 'machines.setup.updates.rollout'; input: MachineSetupUpdatesRolloutInputV1 }>;
  start: WorkflowActionExecuteArgs<'workflow.run.start'>['input'];
  context: ActionExecutorContext;
  orchestrationTarget: WorkflowProjectTargetV1;
}>;

export type ReadCombinedRunHostV1 = () => Promise<Readonly<{
  machineId: string;
  installationId: string;
  orchestrationDirectory: string;
}> | null>;

function combinedRunPlacementMismatch() {
  return workflowError('target_unavailable', { code: 'target_unavailable', reason: 'target_binding_mismatch' });
}

/** Resolve placement from the exact admitted Setup child or the ordinary root scope. */
export async function resolveWorkflowCombinedRunPlacementV1(
  request: WorkflowCombinedRunStartV1,
  runId: string | undefined,
  readHost: ReadCombinedRunHostV1 | undefined,
  normalizeAbsolutePath: WorkflowAccountRunActionDeps['normalizeAbsolutePath'],
): Promise<Readonly<{ project: WorkflowProjectTargetV1; receiverRunId?: string }>> {
  const { parent, context, orchestrationTarget } = request;
  const child = readHostAdmittedReviewedChildV1(context);
  const receiving = readHostReviewedChildReceivingAdmissionV1(context);
  const setup = BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply;
  if (!receiving && child?.role !== setup.role) return { project: orchestrationTarget };
  const binding = context.externalActionExecutionAuthorization?.binding;
  if (!child || !receiving || parent.actionId !== setup.action || child.actionId !== setup.action || child.role !== setup.role
    || !binding?.environmentId || child.environmentId !== binding.environmentId
    || !sameStrictJsonValue(child.input, parent.input) || parent.input.machineId !== receiving.machineId) {
    throw combinedRunPlacementMismatch();
  }
  const receiverRunId = deriveBackupReceiverSetupRunIdV1(binding, child);
  if (!receiverRunId || runId !== receiverRunId || request.start.runId !== receiverRunId) throw combinedRunPlacementMismatch();
  const host = await readHost?.();
  if (!host || receiving.machineId !== host.machineId || receiving.installationId !== host.installationId
    || orchestrationTarget.machineId !== host.machineId || orchestrationTarget.workspaceRefId !== undefined
    || orchestrationTarget.sessionPlacement !== undefined) throw combinedRunPlacementMismatch();
  const directory = normalizeAbsolutePath(host.orchestrationDirectory);
  if (!directory || directory !== normalizeAbsolutePath(orchestrationTarget.directory)) throw combinedRunPlacementMismatch();
  return { project: { machineId: host.machineId, directory }, receiverRunId };
}

/** Nested definitions own their local block ids. Branch scope preserves the authored lane. */
function authoredStepContext(
  { definition: root, frozenChildren }: WorkflowRunAcceptedContentV1,
  path: WorkflowProgressEnvelopeV1['invocationPath'],
) {
  let definition: WorkflowDefinitionV1 | undefined = root;
  let laneLabel: string | undefined;
  for (const scope of path.scope) {
    if (!definition) break;
    const block: WorkflowBlock | undefined = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))
      .find(block => block.id === scope.blockId);
    if (scope.kind === 'workflow') {
      definition = block?.kind === 'workflow' ? frozenChildren[block.workflowRef] : undefined;
    } else if (scope.kind === 'branch' && block?.kind === 'parallel') {
      laneLabel = block.branches.find(branch => branch.id === scope.branchId)?.name?.trim() || laneLabel;
    }
  }
  return { definition, laneLabel, block: definition
    ? walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).find(block => block.id === path.blockId)
    : undefined };
}

/** `authoredStepContext`'s answer from a display summary's step names (same keys as its writer). */
function summarizedStepContext(stepNames: WorkflowRunDisplaySummaryV1['stepNames'], path: WorkflowProgressEnvelopeV1['invocationPath']):
  Readonly<{ laneLabel?: string; block?: Readonly<{ kind: string; name?: string }> }> {
  const chain: string[] = [];
  let laneLabel: string | undefined;
  for (const scope of path.scope) {
    if (scope.kind === 'workflow') chain.push(scope.blockId);
    else if (scope.kind === 'branch') laneLabel = stepNames?.lanes[workflowRunStepNameKeyV1(chain, scope.blockId, scope.branchId)] || laneLabel;
  }
  return { ...(laneLabel ? { laneLabel } : {}), block: stepNames?.steps[workflowRunStepNameKeyV1(chain, path.blockId)] };
}

function projectHeldStep(
  raw: unknown,
  runId: string,
  accountId: string,
  enc: WorkflowRunEncryptionV1,
  resolveContext: (path: WorkflowProgressEnvelopeV1['invocationPath']) => ReturnType<typeof summarizedStepContext>,
): NonNullable<WorkflowRunSummaryV1['heldStep']> | null {
  for (const candidate of Array.isArray(raw) ? raw : [raw]) {
    const held = openHeldStep(candidate, runId, accountId, enc, resolveContext);
    if (held) return held;
  }
  return null;
}

function openHeldStep(
  raw: unknown,
  runId: string,
  accountId: string,
  enc: WorkflowRunEncryptionV1,
  resolveContext: (path: WorkflowProgressEnvelopeV1['invocationPath']) => ReturnType<typeof summarizedStepContext>,
): NonNullable<WorkflowRunSummaryV1['heldStep']> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const fact = record(raw);
  const parsed = WorkflowRunInvocationIndexV1Reader.safeParse(fact.index);
  if (!parsed.success || parsed.data.runId !== runId
    || (parsed.data.lifecycle !== 'waiting_for_review' && parsed.data.lifecycle !== 'waiting_for_approval')) return null;
  const index = parsed.data;
  const progress = openWorkflowProgressStoredEnvelopeV1({ ...openMode(enc),
    binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
      recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
      memberOrdinal: index.memberOrdinal, attempt: index.attempt },
    envelope: typeof fact.contentEnvelope === 'string' ? parseWorkflowStoredContentEnvelopeV1(fact.contentEnvelope) : null });
  if (progress.kind !== 'available') return null;
  if (isWorkflowAdmissionReviewInvocationV1(index)) {
    const facts = WorkflowPrAdmissionReviewFactsV1Schema.safeParse(progress.content.input);
    return facts.success ? { invocationId: index.id, attempt: index.attempt, label: `Approve pull request #${facts.data.number}` } : null;
  }
  const execution = progress.content.execution;
  const permissionSessionId = index.lifecycle === 'waiting_for_approval'
    && progress.content.sessionPermissionPending === true && execution?.kind === 'session' ? execution.sessionId : null;
  if (index.lifecycle === 'waiting_for_approval' && permissionSessionId === null) return null;
  const authored = resolveContext(progress.content.invocationPath);
  const label = (authored.block?.kind === progress.content.blockKind ? authored.block.name?.trim() : undefined)
    || progress.content.blockKind;
  const step = { invocationId: index.id, label, ...(authored.laneLabel ? { laneLabel: authored.laneLabel } : {}) };
  return permissionSessionId === null ? { ...step, attempt: index.attempt } : { ...step, kind: 'child_session_permission', sessionId: permissionSessionId };
}

type WorkflowCheckHistoryReading = WorkflowCheckReadingV1 & Readonly<{ runId: string }>;

export function createWorkflowAccountRunActionOwner(deps: WorkflowAccountRunActionDeps): WorkflowRunActionOwner & Readonly<{
  waitAutomaticCheck: ActionAutomationWaitV1;
  cancelAutomaticCheck: ActionAutomationCancelV1;
  readCheckHistory: (triggerIds: string[], signal?: AbortSignal) => Promise<ReadonlyMap<string, readonly WorkflowCheckHistoryReading[]>>;
  readCheckHistoryPage: (triggerId: string, cursor?: string, signal?: AbortSignal) =>
    Promise<{ readings: readonly WorkflowCheckHistoryReading[]; nextCursor?: string; hasUnreadableReadings?: true }>;
  prepareRunUpdateApproval: NonNullable<WorkflowRunActionOwner['prepareRunUpdateApproval']>;
  prepareStartApproval: (args: WorkflowActionExecuteArgs<'workflow.run.start'>, presentationDeps: Pick<ActionExecutorDeps, 'homeDomainAction'>,
    ingressContext?: WorkflowIngressContextV1) => Promise<HostReviewedChildrenPreparationV1 | ActionExecuteFailure>;
  startCombined: (request: WorkflowCombinedRunStartV1, ingressContext?: WorkflowIngressContextV1) => ReturnType<WorkflowRunActionOwner['execute']>;
  waitCombined: (request: WorkflowCombinedRunStartV1, ingressContext?: WorkflowIngressContextV1,
    runId?: string) => Promise<ReturnType<typeof WorkflowRunWaitSnapshotV1Schema.parse>>;
  readCombinedInvocations: (request: WorkflowCombinedRunStartV1, args: WorkflowActionExecuteArgs<'workflow.run.invocations.list'>,
    ingressContext?: WorkflowIngressContextV1) => ReturnType<WorkflowRunActionOwner['execute']>;
}> {
  const isSameHome = (context: RunArgs['context'], serverId: string) =>
    areServerProfileIdentifiersEquivalent(context.serverId, serverId, identifier =>
      context.serverIdentityId && (identifier === context.serverId || identifier === context.serverIdentityId)
        ? context.serverIdentityId : deps.resolveServerProfileScopeId?.(identifier));
  const readSubjectIndex = async (entry: TriageEntryRefV1 | undefined, context: ActionExecutorContext) => {
    if (!entry) return undefined;
    const serverId = context.externalActionExecutionAuthorization?.binding.serverIdentityId
      ?? context.serverIdentityId ?? await deps.resolveSubjectServerId?.(context.signal);
    if (!serverId) throw workflowError('source_unavailable');
    return projectTriageEntryAutomationSubjectV1(serverId, entry);
  };
  const storage = deps.storage;
  const prepareWorkspace = deps.prepareWorkspace;
  const restoreWorkspace = deps.restoreWorkspace;
  deps = {
    ...deps,
    storage: {
      ...storage,
      execute: async (operation, options) => {
        deps.assertCurrent?.();
        let result: unknown;
        try {
          result = await storage.execute(operation, options);
        } catch (error) {
          // Exact Run reads own their not-found projection; all other transport
          // failures are classified here before any private content is opened.
          if (isNotFound(error)) throw error;
          const selection = operation.operation === 'list' ? record(operation.request) : undefined;
          const extendedWorkflowList = selection?.repositoryWorkflowLookupKeys !== undefined || selection?.order !== undefined;
          const responseCode = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
          const errorCode = (error as { code?: unknown })?.code;
          translateStorageError(error, operation.operation === 'admit' || operation.operation === 'delivery.handover'
            ? { unconfirmedWrite: 'workflow_outcome_unresolved',
              confirmedStartRefusal: operation.operation === 'admit' && isConfirmedActionWriteRefusal(error)
                && responseCode !== 'currentness_conflict' && errorCode !== 'currentness_conflict' }
            : extendedWorkflowList ? { extendedWorkflowList: true } : {});
        }
        deps.assertCurrent?.();
        return result;
      },
    },
    ...(prepareWorkspace ? { prepareWorkspace: async (input) => {
      deps.assertCurrent?.();
      const result = await prepareWorkspace(input);
      deps.assertCurrent?.();
      return result;
    } } : {}),
    ...(restoreWorkspace ? { restoreWorkspace: async (input, accepted) => {
      deps.assertCurrent?.();
      const result = await (accepted ? restoreWorkspace(input, accepted) : restoreWorkspace(input));
      deps.assertCurrent?.();
      return result;
    } } : {}),
  };
  const encryption = async (signal?: AbortSignal) => await deps.resolveEncryption(signal);
  const readEncryption = deps.resolveReadEncryption ?? encryption;
  const retainedDisplay = (context: ActionExecutorContext) =>
    canRequestWorkflowRunRetainedHistoryV1(context) ? openRetainedHistory(context.signal) : undefined;
  /** Only the signed-in person's own App has this opener. */
  const openRetainedHistory = (signal?: AbortSignal) => {
    const borrowOpener = deps.resolveRetainedRunDataKeyOpener;
    if (!borrowOpener) return undefined;
    let opener: ReturnType<typeof borrowOpener> | undefined;
    return {
      isHistory: isRetainedWorkflowRunCensusV1,
      open: async (census: WorkflowRunRecipientCensusResponseV1): Promise<WorkflowRunEncryptionV1> => {
        const witness = census.ownerAccountCurrentness;
        if (census.encryptionMode === 'plain') return { witness, runCrypto: { mode: 'plain' } };
        if (!census.callerDataEncryptionKey) throw workflowError('history_not_readable');
        const open = await (opener ??= borrowOpener(signal));
        const runDataKey = await open?.(census.callerDataEncryptionKey);
        signal?.throwIfAborted();
        if (runDataKey?.length !== 32) throw workflowError('history_not_readable');
        return { witness, runCrypto: { mode: 'e2ee', runDataKey, ownerOnly: true } };
      },
    };
  };
  const rethrowPreExecutionFailure = async (error: unknown, runId: string, signal?: AbortSignal) => {
    if (!error || typeof error !== 'object' || !('response' in error)) return;
    const response = error.response;
    if (!response || typeof response !== 'object' || !('status' in response) || response.status !== 422
      || !('data' in response) || !response.data || typeof response.data !== 'object' || Array.isArray(response.data)) return;
    const data = record(response.data);
    if (!isAutomationRunPreExecutionFailureDetailCodeV1(data.error)) return;
    const failure = AutomationRunPreExecutionFailureV1Schema.safeParse(data.preExecutionFailure);
    if (!failure.success || failure.data.envelope === null) return;
    const envelope = parseAutomationRunFailureDetailStoredEnvelopeV1(failure.data.envelope);
    if (envelope === null) return;
    const enc = await readEncryption(signal).catch(() => {
      signal?.throwIfAborted();
      return null;
    });
    if (enc === null) return;
    const opened = openAutomationRunFailureDetailStoredEnvelopeV1({ mode: enc.witness.mode, envelope,
      ...('material' in enc ? { material: enc.material.material } : {}) });
    if (opened.kind !== 'available' || opened.correspondence.runId !== runId
      || opened.correspondence.automationId !== failure.data.automationId
      || opened.failureCause?.errorCode !== data.error) return;
    const failureCause = opened.failureCause;
    if (data.error === SAVED_CONTENT_AUTHORSHIP_REQUIRED) {
      const details = 'details' in failureCause ? failureCause.details : undefined;
      throw createActionExecuteFailureError({ ok: false, errorCode: data.error, error: opened.detail, failureCause,
        ...(details === undefined ? {} : { details }) });
    }
    if (data.error === 'invalid_input') {
      if (!('workflowInputReason' in failureCause) || failureCause.workflowInputReason === undefined) return;
      throw createActionExecuteFailureError({ ok: false, errorCode: data.error, error: data.error, failureCause });
    }
    if (!('diagnostic' in failureCause) || failureCause.diagnostic === undefined) return;
    throw createActionExecuteFailureError({ ok: false, errorCode: data.error, error: data.error,
      details: { code: data.error, ...failureCause.diagnostic }, failureCause });
  };
  const getSnapshot = async (
    runId: string,
    signal?: AbortSignal,
    publisherMachineId?: string,
    options?: Readonly<{ includeUsage?: boolean; retainedHistory?: true }>,
  ) => {
    try {
      return parseSnapshot(await deps.storage.execute(
        { operation: 'get', runId, ...(options?.includeUsage ? { includeUsage: true } : {}),
          ...(options?.retainedHistory ? { retainedHistory: true } : {}) },
        { ...(signal ? { signal } : {}), ...(publisherMachineId ? { publisherMachineId } : {}) },
      ));
    } catch (error) {
      if (isNotFound(error)) throw workflowError('run_not_found');
      await rethrowPreExecutionFailure(error, runId, signal);
      translateStorageError(error);
    }
  };
  const resolveCensusHome = async (
    census: WorkflowRunRecipientCensusResponseV1 | undefined,
    signal?: AbortSignal,
    readSubjectServerId?: () => Promise<string | undefined>,
  ) =>
    census?.recipients.some(recipient => recipient.recipientAccountId !== census.ownerAccountId
      && recipient.signedXWingRecipient)
      ? await (readSubjectServerId ? readSubjectServerId() : deps.resolveSubjectServerId?.(signal)) ?? undefined
      : undefined;
  const prepareRunRecipients = async (
    runId: string,
    enc: WorkflowRunEncryptionV1,
    census: WorkflowRunRecipientCensusResponseV1,
    readSealedTeamId: () => string | undefined | Promise<string | undefined>,
    signal?: AbortSignal,
    readSubjectServerId?: () => Promise<string | undefined>,
  ) =>
    await runWorkflowRecipientKeyPreparationV1({ runId, runCrypto: enc.runCrypto, readSealedTeamId,
      readActor: async () => ({ accountId: await deps.resolveAccountId(signal), readXWingPublicKey: async () => {
        const current = await readEncryption(signal);
        const contentRoot = 'material' in current ? current.material?.material.contentRoot : undefined;
        return contentRoot ? await deriveAccountXWingDraft11PublicKey(contentRoot) : null;
      } }),
      openedDataEncryptionKey: census.callerDataEncryptionKey, randomBytes: deps.randomBytes,
      homeId: await resolveCensusHome(census, signal, readSubjectServerId),
      // The authorized snapshot/page already carries this census. Re-reading it
      // serially for every row gates the whole list on N redundant round trips.
      // The commit rechecks live access, the owner key and recipient bindings.
      readCensus: async () => census,
      commit: async input => WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema.parse(await deps.storage.execute({ operation: 'run-key.commit', ...input }, signal ? { signal } : {})),
      ...(signal ? { signal } : {}),
    });
  /** For reads that carry a Run's key but not its accepted content. Only this key opens it, never a second answer's. */
  const readSealedTeamId = async (runId: string, enc: WorkflowRunEncryptionV1, accountId: string, signal?: AbortSignal) =>
    openWorkflowRunSealedTeamIdV1({ runCrypto: enc.runCrypto, accountId, runId,
      acceptedEnvelope: (await getSnapshot(runId, signal)).acceptedEnvelope });
  const resolveRunContentKey = async (
    census: WorkflowRunRecipientCensusResponseV1,
    caller: WorkflowRunReadEncryptionV1,
    signal?: AbortSignal,
    options?: Readonly<{ accountMadeOnly?: true; readReplaySource?: true; write?: true }>,
  ) => {
    const writeAsAccountId = options?.write && census.encryptionMode === 'plain' && 'witness' in caller && caller.witness.mode === 'e2ee'
      ? await deps.resolveAccountId(signal) : undefined;
    return resolveWorkflowRunDataKeyV1({ encryption: caller, census,
      accountMadeOnly: options?.accountMadeOnly, readReplaySource: options?.readReplaySource, writeAsAccountId });
  };
  const readAcceptedContent = async (
    runId: string,
    signal?: AbortSignal,
    publisherMachineId?: string,
    suppliedSnapshot?: ReturnType<typeof parseSnapshot>,
    options?: Readonly<{ includeUsage?: boolean; projectionOnly?: true; accountMadeOnly?: true; readReplaySource?: true; write?: true;
      display?: ReturnType<typeof retainedDisplay>; accountEncryption?: WorkflowRunAccountEncryptionV1 }>,
  ) => {
    const display = options?.display;
    const snapshot = suppliedSnapshot ?? await getSnapshot(runId, signal, publisherMachineId,
      display ? { includeUsage: options?.includeUsage, retainedHistory: true } : options);
    const accountId = snapshot.keyCensus.ownerAccountId;
    if (display?.isHistory(snapshot.keyCensus)) {
      const enc = await display.open(snapshot.keyCensus);
      return { accountId, enc, snapshot, accepted: readStoredAcceptedContent(runId, snapshot, enc), historyOnly: true };
    }
    const callerEncryption = options?.accountEncryption ?? (options?.projectionOnly ? await readEncryption(signal)
      : !options?.accountMadeOnly && deps.resolveAcceptedRunEncryption
        ? await deps.resolveAcceptedRunEncryption(runId, signal) : await encryption(signal));
    const resolved = await resolveRunContentKey(snapshot.keyCensus, callerEncryption, signal, options);
    if (resolved.kind !== 'available') throw workflowError(resolved.reason);
    const enc = resolved.encryption;
    return { accountId, enc, snapshot, accepted: readStoredAcceptedContent(runId, snapshot, enc), historyOnly: false };
  };
  const readAccepted = async (...args: Parameters<typeof readAcceptedContent>) => {
    const { accepted, ...opened } = await readAcceptedContent(...args);
    if (accepted.machineId === null) throw workflowError('target_unavailable');
    return { ...opened, accepted };
  };
  const openAccepted: typeof readAccepted = async (...args) => {
    const opened = await readAccepted(...args);
    if (!opened.historyOnly) await prepareRunRecipients(args[0], opened.enc, opened.snapshot.keyCensus, () => opened.accepted.visibleTeamId, args[1]);
    return opened;
  };

  // Read the worker's current root facts. Neither list nor detail recounts invocations or infers a wait.
  const openRootProgress = (
    run: Pick<WorkflowRunSummaryV1, 'id'> & Partial<Pick<WorkflowRunSummaryV1, 'state'>>,
    raw: unknown,
    enc: WorkflowRunEncryptionV1 | undefined,
    accountId: string,
    errorCode?: string | null,
    openProgressEnvelope: typeof openWorkflowProgressSnapshotV1 = openWorkflowProgressSnapshotV1,
  ) => {
    const runId = run.id;
    // A storage read may omit the root observation. Omission does
    // not revoke an already-opened count; an observed invalid/unreadable root
    // below still explicitly projects null and fails closed.
    if (raw === undefined || raw === null) return {
      stepProgress: undefined, stepProgressCurrentness: undefined, resultProvenance: undefined, answerRecording: undefined, outsideServiceOrigins: undefined, startWaitReason: undefined, observedAgentTurns: undefined, skippedSummary: undefined, checkReading: undefined,
    };
    const root = record(raw ?? {});
    const parsed = WorkflowRunInvocationIndexV1Reader.safeParse(root.index);
    let stepProgress: WorkflowRunSummaryV1['stepProgress'] = null;
    let stepProgressCurrentness: WorkflowRunSummaryV1['stepProgressCurrentness'] = null;
    let resultProvenance: WorkflowProgressEnvelopeV1['resultProvenance'];
    let answerRecording: WorkflowRunSummaryV1['answerRecording'] = null;
    let outsideServiceOrigins: WorkflowRunSummaryV1['outsideServiceOrigins'] = null;
    let startWaitReason: WorkflowRunSummaryV1['startWaitReason'] = null;
    let observedAgentTurns: WorkflowRunSummaryV1['observedAgentTurns'];
    let skippedSummary: WorkflowRunSummaryV1['skippedSummary'];
    let failureCause: NonNullable<WorkflowProgressEnvelopeV1['reason']>['failureCause'];
    let checkReading: WorkflowProgressEnvelopeV1['checkReading'];
    let rootContentAvailable = false;
    if (parsed.success) {
      const index = parsed.data;
      if (index.runId === runId && index.parentRecordId === null && index.sequence === '0'
        && index.memberOrdinal === '0' && index.attempt === '0') {
        stepProgressCurrentness = { recordId: index.id, attempt: index.attempt, contentRevision: index.contentRevision };
        if (!enc) return { stepProgress, stepProgressCurrentness, resultProvenance, answerRecording, outsideServiceOrigins, startWaitReason, observedAgentTurns, skippedSummary, checkReading };
        const opened = openProgressEnvelope({ ...openMode(enc),
          destinationEnvelopes: root.destinationEnvelopes,
          binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id,
            sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
          envelope: typeof root.contentEnvelope === 'string' ? parseWorkflowStoredContentEnvelopeV1(root.contentEnvelope) : null });
        if (opened.kind === 'bindingMismatch' || opened.kind === 'modeMismatch'
          || (opened.kind === 'available' && opened.content.blockKind !== 'root')) stepProgressCurrentness = null;
        else if (opened.kind === 'available') {
          stepProgress = opened.content.stepProgress ?? null;
          resultProvenance = opened.content.resultProvenance;
          answerRecording = opened.content.answerRecording ?? null;
          outsideServiceOrigins = opened.content.outsideServiceOrigins ?? null;
          rootContentAvailable = true;
          checkReading = opened.content.checkReading;
          observedAgentTurns = opened.content.observedAgentTurns;
          const reason = opened.content.reason;
          if (errorCode === SAVED_CONTENT_AUTHORSHIP_REQUIRED && reason?.code === errorCode
            && reason.failureCause?.errorCode === errorCode) failureCause = reason.failureCause;
          if (run.state === 'skipped' && index.lifecycle === 'skipped' && opened.content.reason?.code === 'no_work') {
            skippedSummary = opened.content.reason.message?.trim() || undefined;
          }
          if (index.lifecycle === 'running' && opened.content.reason?.code === WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1) {
            startWaitReason = WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1;
          }
        }
      }
    }
    return { stepProgress, stepProgressCurrentness, resultProvenance, answerRecording, outsideServiceOrigins, startWaitReason, observedAgentTurns, skippedSummary, failureCause, checkReading, rootContentAvailable };
  };

  const assertWaitDoesNotOccupyTargetConversation = async (
    args: WorkflowActionExecuteArgs<'workflow.run.wait'>,
    preopened?: Awaited<ReturnType<typeof openAccepted>>,
    preopenedSnapshot?: ReturnType<typeof parseSnapshot>,
  ): Promise<Readonly<{ afterRevision: number | undefined; runRevision: number }> | undefined> => {
    const sessionId = args.context.defaultSessionId ?? undefined;
    if (!sessionId || (args.context.surface !== 'agent' && args.context.surface !== 'mcp')) return undefined;
    const opened = preopened ?? await openAccepted(args.input.runId, args.context.signal, undefined, preopenedSnapshot);
    const { enc, accountId } = opened;
    let cursor: string | undefined;
    do {
      const page = record(await deps.storage.execute({
        operation: 'invocations.list', runId: args.input.runId,
        lifecycles: ['pending', 'waiting_for_capacity', 'admitting', 'running', 'waiting_for_approval', 'needs_attention', 'cancel_requested'],
        progressEnvelopes: true,
        ...(cursor ? { cursor } : {}),
        pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
      }, args.context.signal ? { signal: args.context.signal } : {}));
      const rawInvocations = Array.isArray(page.invocations) ? page.invocations : [];
      const envelopes = rawInvocations.length > 0 ? record(page.progressEnvelopesByInvocationId) : {};
      for (const raw of rawInvocations) {
        const index = WorkflowRunInvocationIndexV1Reader.parse(raw);
        const progress = openProgress(args.input.runId, index, envelopes[index.id], { accountId, enc });
        if (progress.execution?.kind === 'session' && progress.execution.sessionId === sessionId) {
          throw workflowError('workflow_wait_self_dependency', { runId: args.input.runId });
        }
      }
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
    } while (cursor);
    if (deps.doesImmediateEligibleStepTargetSession) {
      const checkpoint = await openSnapshotCheckpoint({
        runId: args.input.runId,
        checkpointEnvelope: opened.snapshot.checkpointEnvelope,
        accountId: opened.accountId,
        enc: opened.enc,
        ...(args.context.signal ? { signal: args.context.signal } : {}),
      });
      let { definition, materializedLeaves } = opened.accepted;
      const frontier = checkpoint?.frontier;
      const cursor = frontier?.sequenceCursor;
      const nextBlockId = cursor?.ahead[0];
      if (!frontier?.paused && cursor && nextBlockId && !definition.blocks.some(block => block.id === nextBlockId)) {
        const revision = Number(cursor.revision);
        const history = await readDefinitionHistory(opened, revision, args.context.signal);
        const inserted = history.readEditedSequence(revision, workflowSequenceKeyV1('$root', 'body'), definition.blocks)
          ?.members.find(member => member.block.id === nextBlockId)?.block;
        const { insertedLeaf } = history.readChanges(revision, '$root', nextBlockId);
        if (inserted && insertedLeaf) {
          definition = { ...definition, blocks: [...definition.blocks, inserted] };
          materializedLeaves = [...materializedLeaves, insertedLeaf];
        }
      }
      if (deps.doesImmediateEligibleStepTargetSession({
        definition,
        checkpoint,
        executionTarget: opened.accepted.executionTarget,
        materializedLeaves,
        inputs: opened.accepted.inputs,
        ...(opened.accepted.origin?.originSessionId ? { originSessionId: opened.accepted.origin.originSessionId } : {}),
        sessionId,
      })) {
        throw workflowError('workflow_wait_self_dependency', { runId: args.input.runId });
      }
      return { afterRevision: opened.snapshot.run.revision, runRevision: opened.snapshot.run.revision };
    }
    return { afterRevision: undefined, runRevision: opened.snapshot.run.revision };
  };

  type PreparedStart = Readonly<{ snapshot: WorkflowAcceptedSnapshotV1; repositoryReview?: WorkflowRepositoryRunReviewCustodyV1;
    suppliedShellCommandNeedsApproval?: true;
    execute: (context: ActionExecutorContext) => ReturnType<WorkflowRunActionOwner['execute']> }>;
  type CloudApproval = Readonly<{ cloudApproval: HostReviewedChildrenPreparationV1 }>;

  const readSavedDefinitionForStart = (definitionId: string, context: ActionExecutorContext) =>
    (deps.definitions.read ?? deps.definitions.get)({ definitionId,
      ...(context.signal ? { signal: context.signal } : {}),
      ...(resolveHostStampedAuthority(context) === 'account_automation' ? { requireAccountAuthorship: true } : {}) });

  const readStartDefinition = async (args: WorkflowActionExecuteArgs<'workflow.run.start'>,
    inputSource: WorkflowActionExecuteArgs<'workflow.run.start'>['input']['source'],
    ingressContext: WorkflowIngressContextV1 | undefined,
    replaySource: Awaited<ReturnType<typeof readAccepted>> | undefined,
    checkedInline: ReturnType<typeof validateWorkflowDefinition> | undefined,
    projectExisting?: () => Promise<PreparedStart>,
    readRepository?: (workflow: string) => Promise<WorkflowResolvedRepositoryDefinitionV1>,
    selectedRepeatSource?: WorkflowRunAcceptedContentV1['source']) => {
    const input = args.input;
    const normalizedInline = checkedInline?.normalizedDefinition;
    let definition: WorkflowDefinitionV1;
    let definitionValidation = checkedInline;
    let metadata = replaySource ? replaySource.accepted.metadata ?? undefined : input.metadata;
    let source: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['source'];
    if (replaySource) {
      definition = replaySource.accepted.authoredDefinition;
      if (replaySource.accepted.source.kind === 'repo') {
        const { versionApproval: _versionApproval, ...replayedSource } = replaySource.accepted.source;
        source = replayedSource;
      } else {
        source = replaySource.accepted.source;
      }
    } else if (inputSource.kind === 'inline') {
      definition = normalizedInline!;
      let sourceSavedBy: WorkflowDefinitionSavedByV1 | undefined;
      if (inputSource.sourceArtifactId !== undefined) {
        try {
          // The authorized Artifact read binds grants; the reviewed content remains authoritative for this Run.
          if (selectedRepeatSource) {
            await readSavedDefinitionForStart(inputSource.sourceArtifactId, args.context);
          } else {
            ({ savedBy: sourceSavedBy } = await (deps.definitions.read ?? deps.definitions.get)({ definitionId: inputSource.sourceArtifactId,
              ...(args.context.signal ? { signal: args.context.signal } : {}) }));
          }
        } catch (sourceError) {
          args.context.signal?.throwIfAborted();
          try {
            if (!projectExisting) throw sourceError;
            return { kind: 'existing' as const, prepared: await projectExisting() };
          }
          catch (rejoinError) { if (!isNotFound(rejoinError)) throw rejoinError; throw sourceError; }
        }
      }
      // Keep the recorded provenance when a chosen revision is copied inline.
      const repeatNeedsSourceAttribution = selectedRepeatSource?.kind === 'repo' || selectedRepeatSource?.kind === 'catalog'
        || (selectedRepeatSource?.kind === 'inline' && selectedRepeatSource.sourceSavedBy === null);
      source = { kind: 'inline', ...(inputSource.sourceArtifactId !== undefined
        ? { sourceArtifactId: inputSource.sourceArtifactId, sourceSavedBy: sourceSavedBy ?? null }
        : repeatNeedsSourceAttribution ? { sourceSavedBy: null } : {}) };
    } else if (inputSource.kind === 'saved') {
      let saved: Awaited<ReturnType<DefinitionReader['get']>>;
      try {
        saved = await readSavedDefinitionForStart(inputSource.definitionId, args.context);
        if (!sameStrictJsonValue(saved.revision, inputSource.revision)) throw workflowError('currentness_conflict');
      } catch (sourceError) {
        args.context.signal?.throwIfAborted();
        // An admission may commit between the initial missing read and mutable
        // Artifact resolution. Rejoin that immutable effect before surfacing a
        // source edit/deletion failure.
        try {
          if (!projectExisting) throw sourceError;
          return { kind: 'existing' as const, prepared: await projectExisting() };
        } catch (rejoinError) {
          if (!isNotFound(rejoinError)) throw rejoinError;
          throw sourceError;
        }
      }
      const checkedSaved = validateWorkflowDefinition(
        saved.definition,
        ingressContext ? { context: ingressContext } : {},
      );
      if (!checkedSaved.valid || !checkedSaved.normalizedDefinition) throw workflowError('invalid_input');
      definition = checkedSaved.normalizedDefinition;
      definitionValidation = checkedSaved;
      metadata = saved.metadata;
      source = { kind: 'saved', definitionId: inputSource.definitionId, revision: inputSource.revision,
        savedBy: saved.savedBy ?? null };
    } else if (inputSource.kind === 'repo') {
      if (!readRepository) throw workflowError('source_unavailable');
      const resolved = await resolveWorkflowDefinitionRefV1(inputSource.workflow, { readRepository });
      if (!resolved || resolved.kind !== 'repo') throw workflowError('source_unavailable');
      definition = resolved.definition;
      definitionValidation = { valid: true, normalizedDefinition: definition, issues: [], targetValidation: 'not_requested' };
      metadata = resolved.metadata;
      source = resolved.acceptedSource;
    } else {
      const resolved = await resolveWorkflowDefinitionRefV1(inputSource.workflow, {
        readPluginWorkflows: deps.readPluginWorkflows,
        ...(args.context.signal ? { signal: args.context.signal } : {}),
      });
      if (!resolved || resolved.kind !== 'catalog') throw workflowError('source_unavailable');
      if (typeof resolved.version === 'string' && inputSource.pluginVersion !== undefined
        && inputSource.pluginVersion !== resolved.version) throw workflowError('currentness_conflict');
      const checked = validateWorkflowDefinition(resolved.definition, ingressContext ? { context: ingressContext } : {});
      if (!checked.valid || !checked.normalizedDefinition) throw workflowError('invalid_input', { issues: checked.issues });
      definition = checked.normalizedDefinition;
      definitionValidation = checked;
      metadata = resolved.metadata ?? metadata;
      source = { kind: 'catalog', ref: inputSource.workflow, version: resolved.version };
    }
    return { kind: 'source' as const, definition, definitionValidation, metadata, source };
  };

  type RebuiltReviewRound = Readonly<{
    reviewRoundAdmitted?: true;
    reviewImproveSource?: NonNullable<WorkflowAcceptedSnapshotV1['origin']>['reviewImproveSource'];
    correctionStepIds?: readonly string[];
    reviewedRoot: ReturnType<typeof readHostReviewedChildRootV1>;
    sourceSavedBy?: null;
  }>;
  function prepareStart(args: WorkflowActionExecuteArgs<'workflow.run.start'>, ingressContext: WorkflowIngressContextV1 | undefined,
    combined: WorkflowCombinedRunStartV1 | undefined, approvalOnly: true,
    approvalPresentationDeps: Pick<ActionExecutorDeps, 'homeDomainAction'>,
    rebuiltRound?: RebuiltReviewRound): Promise<PreparedStart | CloudApproval | ActionExecuteFailure>;
  function prepareStart(args: WorkflowActionExecuteArgs<'workflow.run.start'>, ingressContext?: WorkflowIngressContextV1,
    combined?: WorkflowCombinedRunStartV1, approvalOnly?: false, approvalPresentationDeps?: undefined,
    rebuiltRound?: RebuiltReviewRound): Promise<PreparedStart>;
  async function prepareStart(args: WorkflowActionExecuteArgs<'workflow.run.start'>, ingressContext?: WorkflowIngressContextV1,
    combined?: WorkflowCombinedRunStartV1, approvalOnly = false,
    approvalPresentationDeps?: Pick<ActionExecutorDeps, 'homeDomainAction'>,
    rebuiltRound?: RebuiltReviewRound): Promise<PreparedStart | CloudApproval | ActionExecuteFailure> {
    const reviewedRoot = rebuiltRound ? rebuiltRound.reviewedRoot : readHostReviewedChildRootV1(args.context, args.actionId, args.input);
    // A new Workflow admits its own leaves; the caller's leaf stamp belongs
    // only to dispatch of the original admitted Action.
    const { agentStartWorkDepth: _parentStartDepth, agentStartWorkspaceWrites: _parentWorkspaceWrites,
      reviewReviewerLaunchInputs: _parentReviewLaunchInputs, workflowStartProject: _workflowStartProject, workflowReviewCorrectionStepIds,
      prepareManagedWorkflowStartProject, prepareWorkflowStartRepository, workflowStartSessionScope, ...caller } = args.context;
    const combinedPlacement = combined && await resolveWorkflowCombinedRunPlacementV1(
      combined, args.input.runId, deps.readCombinedRunHost, deps.normalizeAbsolutePath);
    const requestedTarget = combinedPlacement?.project ?? workflowProjectTarget(args.context);
    args = { ...args, context: caller };
    if (combined && combinedPlacement && !combinedPlacement.receiverRunId) {
      const project = combinedPlacement.project;
      if (combined.parent.input.machineId !== project.machineId) throw workflowError('target_unavailable');
      assertRunResourceRestriction(args.context, { machineId: project.machineId, project }, deps.normalizeAbsolutePath);
    }
    const reviewedRound = reviewedRoot?.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 ? reviewedRoot.input : undefined;
    const reviewContinuationSourceRunId = typeof reviewedRound?.runId === 'string'
      && args.input.runId === deriveReviewWorkflowNewRoundRunIdV1(reviewedRound.runId, reviewedRound) ? reviewedRound.runId : undefined;
    const rawSource = args.input.source;
    const proposal = args.context.approvedActionReplay?.workflowProposalInputs;
    const replayRequest = rawSource.kind === 'inline' ? rawSource.replay : undefined;
    const occurrenceReplay = replayRequest?.intent === 'from_occurrence' ? replayRequest : undefined;
    const testStep = rawSource.kind === 'inline' ? rawSource.testStep : undefined;
    const eventSourceRunId = testStep?.eventSourceRunId;
    const fromOccurrencePath = occurrenceReplay?.fromOccurrencePath ?? testStep?.fromOccurrencePath;
    const seedAddress = readWorkflowOccurrenceSeedAddress(rawSource);
    const executionAdmission: WorkflowRunExecutionAdmissionV1 | undefined = occurrenceReplay && seedAddress
      ? { kind: 'replay', ...seedAddress, ...(occurrenceReplay.targetRevision ? { targetRevision: occurrenceReplay.targetRevision } : {}) }
      : testStep ? { kind: 'test_step', ...(seedAddress ? { seed: seedAddress } : {}) } : undefined;
    const selectiveReviewRetry = reviewedRound
      && (reviewedRound.reviewerIds !== undefined || reviewedRound.tryItScope === 'failed_only');
    if (reviewContinuationSourceRunId !== undefined && selectiveReviewRetry) {
      const next = await followReviewWorkflowContinuationV1(reviewContinuationSourceRunId, reviewedRound, async runId => {
        const existing = await readAccepted(runId, caller.signal).catch((error: unknown) => {
          if (isNotFound(error)) return null;
          throw error;
        });
        if (!existing) return null;
        assertReviewContinuationAccess(existing);
        return { state: existing.snapshot.run.state, value: existing };
      }, async (runId, { accepted }) => {
        const binding = readReviewReplayRound(accepted)?.binding;
        const review = binding && await args.readReviewRecord?.(binding.reviewId, caller);
        if (!review) throw workflowError('review_record_unavailable');
        return readLatestReviewRoundForWorkflowV1(review, runId) !== undefined;
      });
      if (next.incumbent) return preparedExisting(next.incumbent);
      // The failed attempt chooses the next address. The recorded round still supplies the replay inputs.
      args = { ...args, input: { ...args.input, runId: next.nextRunId } };
    }
    const input = args.input;
    const managedWorkspace = input.managedCreation && prepareManagedWorkflowStartProject
      ? { homeId: input.managedCreation.homeId, prepare: prepareManagedWorkflowStartProject } : undefined;
    // The controller opens private preset content after the signed authored Run.
    // Only its exact host-issued continuation can add that runtime default.
    if (input.managedProjectFiles && readHostReviewedChildOperationV1(args.context,
      args.actionId, input)?.parent.actionId !== args.actionId) throw workflowStartRefusal('run_access_denied');
    if (input.testSelection?.kind === 'failed_in_run'
      && (input.testSelection.runId === input.runId || (readWorkflowSourceDefinitionId(rawSource) === undefined && rawSource.kind !== 'repo'))) {
      throw workflowStartRefusal('invalid_input');
    }
    if (replayRequest && input.subject !== undefined || replayRequest?.runId === input.runId || seedAddress?.seededFromRunId === input.runId
      || eventSourceRunId === input.runId
      || (occurrenceReplay && (!fromOccurrencePath || !seedAddress))
      || (executionAdmission && (input.origin || input.onComplete || input.subject))) throw workflowStartRefusal('invalid_input');
    const fullReplay = readWorkflowFullReplayRequestV1(rawSource);
    if (fullReplay && reviewContinuationSourceRunId !== undefined && !selectiveReviewRetry) {
      // The accepted continuation owns the result even if the source cannot be reopened.
      try { return await projectExisting(); }
      catch (error) { if (!isNotFound(error)) throw error; }
    }
    const signal = args.context.signal;
    const readSource = (id: string, snapshot?: ReturnType<typeof parseSnapshot>) =>
      readAccepted(id, signal, undefined, snapshot, { readReplaySource: true });
    const replay = fullReplay && await readStartSourceOrExisting(() => readSource(fullReplay.runId), projectOwnedExisting, signal);
    if (replay?.kind === 'existing') return replay.existing;
    const sourceRun = replay?.source;
    if (sourceRun && fullReplay?.steps !== undefined) {
      // The new Run belongs to this Session, so it can repeat only steps that are readable from here.
      const refusal = await readOtherPersonRecordRefusal(sourceRun.snapshot.run.origin.originSessionId, args.context,
        { sessionList: deps.sessionList, sessionRead: deps.sessionRead });
      if (refusal) throw createActionExecuteFailureError({ ...refusal, effectAttempted: false });
    }
    const selectedRepeat = sourceRun && fullReplay?.intent === undefined
      ? await readWorkflowRepeatStart(storage, sourceRun, fullReplay?.steps, input.inputs, signal) : undefined;
    const selectedRepeatSource = selectedRepeat ? sourceRun?.accepted.source : undefined;
    const replaySource = selectedRepeat ? undefined : sourceRun;
    const inputSource: WorkflowRunStartRequestV1['source'] = selectedRepeat?.source ?? readWorkflowRunMaterializationSourceV1(rawSource);
    const visibleTeamId = occurrenceReplay ? undefined : testStep ? null : sourceRun ? sourceRun.snapshot.keyCensus.visibleTeamId
      : inputSource.kind === 'saved' || inputSource.kind === 'inline' ? inputSource.visibleTeamId : undefined;
    const readStartAccount = () => Promise.all([
      encryption(args.context.signal),
      deps.resolveAccountId(args.context.signal),
    ]);
    const seed = seedAddress && fromOccurrencePath
      ? await readStartSourceOrExisting(() => getSnapshot(seedAddress.seededFromRunId, signal), projectOwnedExisting, signal)
      : undefined;
    if (seed?.kind === 'existing') return seed.existing;
    const seedSnapshot = seed?.source;
    if (seedSnapshot) assertWorkflowOccurrenceSeedSource(rawSource, seedSnapshot.run, args.context);
    const seedAccount = seedSnapshot ? await readStartAccount() : undefined;
    const seedDestination = seedAccount && await readStartDestination(seedAccount[0],
      testStep ? seedSnapshot?.run.machineId ?? undefined : requestedTarget?.machineId);
    const openedSource = seedSnapshot && seedAddress
      ? await readStartSourceOrExisting(() => readSource(seedAddress.seededFromRunId, seedSnapshot),
        () => projectOwnedExisting(seedDestination?.existing), signal)
      : undefined;
    if (openedSource?.kind === 'existing') return openedSource.existing;
    const seededSource = openedSource?.source;
    // The Home row can reject the wrong Machine early. Check the sealed placement before using the source.
    if (seededSource) {
      assertRunResourceRestriction(args.context, { machineId: seededSource.accepted.machineId,
        project: seededSource.accepted.workspaceTarget.project }, deps.normalizeAbsolutePath);
    }
    async function projectOwnedExisting(snapshot?: ReturnType<typeof parseSnapshot>): Promise<PreparedStart> {
      snapshot ??= await getSnapshot(input.runId, signal);
      const requester = args.context.actionRequestAttributionV1
        ? args.context.actionRequestAttributionV1.requester?.accountId
        : readActionPrincipalAccountIdV1(args.context) ?? await deps.resolveAccountId(signal);
      assertStartRunOwner(snapshot, input.runId, requester);
      const existing = await readAccepted(input.runId, signal, undefined, snapshot);
      assertRunResourceRestriction(args.context, { machineId: existing.accepted.machineId,
        project: existing.accepted.workspaceTarget.project }, deps.normalizeAbsolutePath);
      if (combined && !sameStrictJsonValue(existing.accepted.approvedOperation?.parent, combined.parent)) throw workflowError('run_access_denied');
      assertExistingStartMatches(existing.accepted, {
        ...input, definition: rawSource.kind === 'inline' ? rawSource.definition : undefined, ingressContext,
        project: requestedTarget, normalizeAbsolutePath: deps.normalizeAbsolutePath,
        requester: args.context.actionRequestAttributionV1?.requester ?? { accountId: requester },
      });
      return preparedExisting(existing);
    }

    const readRecordedTestEvent = async () => {
      if (eventSourceRunId === undefined) return undefined;
      const { accepted } = await readSource(eventSourceRunId);
      assertRunResourceRestriction(args.context, { machineId: accepted.machineId,
        project: accepted.workspaceTarget.project }, deps.normalizeAbsolutePath);
      return accepted.triggerEventValues;
    };
    let eventRead: ReturnType<typeof readRecordedTestEvent> | undefined;
    const readEvent = () => eventRead ??= readRecordedTestEvent();
    const recordedTestEvent = (recover = projectOwnedExisting) => eventSourceRunId === undefined ? undefined
      : readStartSourceOrExisting(readEvent, recover, signal);
    const previous = replaySource ?? seededSource;
    const previousOrigin = previous?.accepted.origin;
    const roleOverrides = replaySource?.accepted.roleOverrides ?? readWorkflowOccurrenceReplayRoleOverridesV1(
      input.roleOverrides, occurrenceReplay ? seededSource?.accepted.roleOverrides : undefined);
    if (replaySource && 'executionSeed' in replaySource.accepted && replaySource.accepted.executionSeed) {
      if (replaySource.accepted.executionSeed.kind === 'test_step') throw workflowError('invalid_input');
    }
    // A full replay can name a different managed birth after the prior Run ends.
    // The usual Home admission still proves the new birth belongs to the requester and computer.
    const replacementTarget = replaySource && (fullReplay?.intent === undefined || fullReplay.intent === 'another_round') && !combined
      && args.context.approvedActionReplay?.repositoryWorkflowReview === undefined
      && isTerminalAutomationRunStateV3(replaySource.snapshot.run.state)
      && replaySource.snapshot.managedCreationId && input.managedCreation
      && replaySource.snapshot.managedCreationId !== input.managedCreation.managedId
      && requestedTarget && requestedTarget.machineId !== replaySource.accepted.machineId
      ? requestedTarget : undefined;
    const replayWorkspace = replacementTarget ? undefined : replaySource?.accepted.workspaceTarget;
    if (replaySource) {
      const boundProject = replacementTarget ?? replaySource.accepted.workspaceTarget.project;
      assertRunResourceRestriction(args.context, { machineId: boundProject.machineId,
        project: boundProject }, deps.normalizeAbsolutePath);
      if ((input.roleOverrides !== undefined && !sameStrictJsonValue(input.roleOverrides, replaySource.accepted.roleOverrides ?? []))
        || (input.executionTarget !== undefined && !sameStrictJsonValue(input.executionTarget, replaySource.accepted.executionTarget))
        || (input.metadata !== undefined && !sameStrictJsonValue(input.metadata, replaySource.accepted.metadata))) throw workflowError('invalid_input');
    }
    if (replaySource && replayRequest?.reviewerIds
      && !(await import('../../workflows/builtins/reviewAndConverge.js'))
        .supportsReviewReviewerRetryV1(replaySource.accepted.authoredDefinition, replayRequest.reviewerIds)) {
      throw workflowError('review_reviewer_retry_unavailable');
    }
    const replayInputs = replaySource
      ? readWorkflowReplayInputsV1(fullReplay, replaySource.accepted.inputs, input.inputs, input.runId)
      : undefined;
    const reviewReplayRound = replaySource && readReviewReplayRound(replaySource.accepted);
    const reviewBinding = reviewReplayRound?.binding;
    if (replayRequest?.tryItScope === 'failed_only') {
      if (reviewedRoot?.actionId !== REVIEW_NEW_ROUND_ACTION_ID_V1
        || reviewedRoot.input.tryItScope !== replayRequest.tryItScope
        || replaySource?.snapshot.keyCensus.access === 'view') throw workflowError('run_access_denied');
      const reviewInput = ReviewStartInputSchema.safeParse(replaySource?.accepted.inputs.reviewInput).data;
      const { supportsReviewReviewerRetryV1 } = await import('../../workflows/builtins/reviewAndConverge.js');
      if (!replaySource?.accepted.origin?.reviewRoundAdmitted || !reviewBinding || !reviewInput
        || reviewInput.then === 'improve' || reviewTryItReviewerIdsForStartV1(reviewInput).length === 0
        || !supportsReviewReviewerRetryV1(replaySource.accepted.authoredDefinition, reviewReviewerIdsForStartV1(reviewInput))) {
        throw workflowError('review_reviewer_retry_unavailable');
      }
    }
    const startsAnotherRound = replayRequest?.intent === 'another_round' || reviewBinding !== undefined;
    let reviewImproveSource = rebuiltRound?.reviewImproveSource;
    const originalInputs = proposal ? WorkflowRunStartRequestV1Schema.shape.inputs.parse(proposal.original) : undefined;
    const originalStartInputs = proposal && replaySource
      ? readWorkflowReplayInputsV1(fullReplay, replaySource.accepted.inputs, originalInputs, input.runId) : originalInputs;
    let startInputs = selectedRepeat?.inputs ?? replayInputs ?? input.inputs;
    let previousOutcomes: readonly unknown[] = [];
    if (replayRequest && replaySource && replayInputs && startsAnotherRound) {
      const { state } = replaySource.snapshot.run;
      // An interrupted Run executes nothing (a reviewer that hit its usage limit leaves one): a person may start anew.
      if (!(isTerminalAutomationRunStateV3(state) || state === 'interrupted')
        || !supportsWorkflowAnotherRoundV1(replaySource.accepted.authoredDefinition)
        || (replayRequest.intent === 'another_round' && input.inputs !== undefined
          && !sameStrictJsonValue(input.inputs, replaySource.accepted.inputs))) {
        throw workflowError('invalid_input');
      }
      const previousInputs = replayInputs;
      const previousSubject = ReviewStartInputSchema.safeParse(previousInputs.reviewInput).data?.subject;
      const selectedSubject = replayRequest.subject;
      const opensCurrentDocument = previousSubject && replaySource.accepted.origin?.reviewRoundAdmitted
        && replayRequest.intent === 'another_round' && !replayRequest.reviewerIds && !selectedSubject;
      const documentRequest: ReviewDocumentEditionRequestV1 | undefined = selectedSubject ?? (opensCurrentDocument ? { artifactId: previousSubject.artifactId } : undefined);
      let document;
      if (documentRequest) {
        if (previousSubject?.artifactId !== documentRequest.artifactId || replayRequest.scope === 'new_commits'
          || replayRequest.reviewerIds || reviewReplayRound === undefined) {
          throw workflowError('invalid_input');
        }
        if (previousSubject.bodyVersion !== documentRequest.bodyVersion) {
          if (!replaySource.accepted.origin?.reviewRoundAdmitted || !args.readReviewDocumentEdition)
            throw workflowError('run_access_denied');
          const opened = await args.readReviewDocumentEdition(documentRequest, args.context);
          if (!opened.ok) throw createActionExecuteFailureError(opened);
          if (previousSubject.bodyVersion !== opened.subject.bodyVersion) {
            document = { subject: opened.subject, edition: opened.edition };
          }
        }
      }
      const continuationInputs: Record<string, JsonValue> = {};
      if (readRecord(previousInputs.reviewInput).then === 'improve') {
        const { REVIEW_WORKFLOW_IMPROVE_EVALUATIONS_INPUT_V1: evaluationLimit, reviewImproveEvaluationCountV1 } =
          await import('../../workflows/builtins/reviewAndConverge.js');
        const reviewInput = typeof previousInputs[evaluationLimit] === 'number'
          ? ReviewStartInputSchema.safeParse(previousInputs.reviewInput).data : undefined;
        const continuationReview = reviewInput ? reviewBinding : undefined;
        if (reviewInput && replaySource.accepted.origin?.reviewImproveSource) {
          continuationInputs[evaluationLimit] = reviewImproveEvaluationCountV1(reviewInput);
        }
        if (replayRequest.intent === 'another_round' && replayRequest.scope !== 'new_commits'
          && !replayRequest.reviewerIds && replaySource.snapshot.resultEnvelope && continuationReview) {
          const { result } = readStoredFinalResult(replayRequest.runId, replaySource.accountId, replaySource.enc, replaySource.snapshot.resultEnvelope);
          if (result.kind === 'json' && readRecord(result.value).kind === 'exhausted') {
            continuationInputs[evaluationLimit] = reviewImproveEvaluationCountV1({ automaticFixRounds: 1 });
            reviewImproveSource = { runId: replayRequest.runId, reviewId: continuationReview.reviewId };
          }
        }
      }
      // Existing authorized invocation readers own paging, encryption and exact attempts.
      // Only committed results are included; private held drafts and execution credentials never become context.
      const graph = !document && workflowReadsPreviousRoundField([replaySource.accepted.definition,
        ...Object.values(replaySource.accepted.frozenChildren)], 'outcomes')
        ? await readInvocationGraph(replayRequest.runId, replaySource, args.context.signal) : undefined;
      previousOutcomes = graph ? [...graph.values()]
        .filter(row => !isStructuralRecoveryFrame(row.progress.blockKind) && isCurrentInvocation(graph, row))
        .sort((a, b) => BigInt(a.index.sequence) < BigInt(b.index.sequence) ? -1 : BigInt(a.index.sequence) > BigInt(b.index.sequence) ? 1 : 0)
        .map(({ index, progress }) => ({ invocationRecordId: index.id, attempt: index.attempt,
          blockId: progress.invocationPath.blockId, lifecycle: index.lifecycle,
          ...(progress.result === undefined ? {} : { result: progress.result }),
          ...(progress.reason === undefined ? {} : { reason: progress.reason }),
        })) : [];
      startInputs = { ...previousInputs, ...continuationInputs,
        [WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1]: StrictJsonValueSchema.parse({ runId: replayRequest.runId,
          state: replaySource.snapshot.run.state, outcomes: previousOutcomes,
          ...(replayRequest.scope === undefined ? {} : { scope: replayRequest.scope }),
          ...(replayRequest.tryItScope ? { tryItScope: replayRequest.tryItScope } : {}),
          ...(replayRequest.reviewerIds ? { reviewerIds: replayRequest.reviewerIds } : {}) }) };
      if (replayRequest.reviewers || document) {
        // A changed program is admitted like any start, in the place of the round before.
        const { bindReviewWorkflowPreparedScopeV1, rebuildReviewStepsWorkflowV1 } = await import('../../workflows/builtins/reviewAndConverge.js');
        const { accepted } = replaySource;
        const changed = rebuildReviewStepsWorkflowV1({ inputs: previousInputs, origin: accepted.origin, title: accepted.metadata?.title },
          replayRequest.reviewers, document);
        if (!changed) throw workflowError('invalid_input');
        const { replay: _replay, ...inlineSource } = rawSource.kind === 'inline' ? rawSource : { kind: 'inline' as const };
        const start = { ...args, context: { ...args.context,
          workflowStartProject: requestedTarget ?? { ...accepted.workspaceTarget.project, sessionPlacement: accepted.workspaceTarget.sessionPlacement },
          ...(accepted.origin?.originSessionId ? { defaultSessionId: accepted.origin.originSessionId } : {}),
        }, input: WorkflowActionInputSchemasV1['workflow.run.start'].parse({ ...input, executionTarget: accepted.executionTarget,
          source: { ...inlineSource, definition: replayRequest.scope === 'new_commits'
            ? bindReviewWorkflowPreparedScopeV1(changed.definition, changed.inputs.reviewInput) : changed.definition },
          inputs: { ...changed.inputs, ...continuationInputs, [WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1]: startInputs[WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1]! },
          ...(accepted.metadata ? { metadata: accepted.metadata } : {}),
          ...(accepted.roleOverrides ? { roleOverrides: accepted.roleOverrides } : {}),
        }) };
        // The rebuilt program has new slots. Its parent request and prior source provenance were already opened.
        const round: RebuiltReviewRound = { reviewedRoot,
          ...(reviewImproveSource ? { reviewImproveSource } : {}),
          ...(accepted.origin?.reviewCorrectionStepIds && changed.correctionStepIds ? { correctionStepIds: changed.correctionStepIds } : {}),
          ...(accepted.origin?.reviewRoundAdmitted ? { reviewRoundAdmitted: true } : {}),
          ...(accepted.source.kind === 'inline' && accepted.source.sourceSavedBy === null ? { sourceSavedBy: null } : {}) };
        return await (approvalOnly ? prepareStart(start, ingressContext, combined, true, approvalPresentationDeps!, round)
          : prepareStart(start, ingressContext, combined, false, undefined, round));
      }
    }
    if (replaySource && startInputs) {
      const definitions = [replaySource.accepted.definition, ...Object.values(replaySource.accepted.frozenChildren)];
      const readsContinuation = workflowReadsPreviousRoundField(definitions, 'continuation');
      const readsReplacement = workflowReadsPreviousRoundField(definitions, 'replacement');
      const field = WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1;
      const context = startInputs[field];
      if ((readsContinuation || readsReplacement) && (replacementTarget || fullReplay?.intent === 'another_round')) {
        const { run, resultEnvelope } = replaySource.snapshot;
        const result = resultEnvelope ? readStoredFinalResult(run.id, replaySource.accountId, replaySource.enc, resultEnvelope).result : undefined;
        // Resolved inputs can appear during approval; carry only the committed revision from the result.
        const publishedRevision = result?.kind === 'json' ? WorkflowCommittedRevisionV1Schema.safeParse(
          readRecord(result.value)[WORKFLOW_CONTINUATION_REVISION_RESULT_V1]).data : undefined;
        const recoveredRevision = !resultEnvelope && fullReplay?.intent === 'another_round'
          ? await readWorkflowContinuationFromOutcomesV1(replaySource.accepted.authoredDefinition, previousOutcomes) : undefined;
        const keptRevision = publishedRevision ?? recoveredRevision;
        const priorContext = readRecord(replaySource.accepted.inputs[field]);
        const admittedRevision = WorkflowCommittedRevisionV1Schema.safeParse(readRecord(priorContext.continuation).revision).data;
        const revision = keptRevision ?? admittedRevision
          ?? (replacementTarget ? replaySource.accepted.workspaceTarget.originalCommittedRevision : undefined);
        if (replacementTarget || revision !== undefined) {
          const basis = revision === undefined ? {} : { revision };
          startInputs = { ...startInputs, [field]: StrictJsonValueSchema.parse({
            ...(startsAnotherRound && isJsonObject(context) ? context : { runId: run.id, state: run.state, outcomes: [] }),
            continuation: { ...basis, replacementComputer: replacementTarget !== undefined },
            // Stored definitions can still reference the old field.
            ...(readsReplacement ? { replacement: basis } : {}),
          }) };
        }
      } else if (isJsonObject(context)) {
        if (readsContinuation && !startsAnotherRound) {
          // A fresh start never inherits the preceding admission's basis or outcomes.
          startInputs = { ...startInputs, [field]: null };
        } else if (readsReplacement && Object.hasOwn(context, 'replacement')) {
          const { replacement: _priorPlacement, continuation: _priorBasis, ...rest } = context;
          startInputs = { ...startInputs, [field]: rest };
        }
      }
    }
    const testStepSource = testStep ? seededSource?.accepted : undefined;
    const sourceContext = replaySource?.accepted ?? testStepSource;
    const sourcePlacement = sourceContext?.workspaceTarget ?? (selectedRepeat ? sourceRun?.accepted.workspaceTarget : undefined);
    const sourceTarget = sourcePlacement ? {
      machineId: sourcePlacement.project.machineId,
      directory: sourcePlacement.project.directory,
      workspaceRefId: sourcePlacement.project.workspaceRefId,
      sessionPlacement: sourcePlacement.sessionPlacement,
    } : undefined;
    const admittedTarget = testStepSource ? sourceTarget : requestedTarget ?? sourceTarget;
    const replayDiscussion = replaySource?.accepted.origin?.discussion;
    const requestedDiscussion = input.origin ?? (replayDiscussion ? { kind: 'discussion' as const,
      discussion: replayDiscussion.discussion, addressingMessageId: replayDiscussion.messageId } : undefined);
    if (replaySource && input.origin && !sameStrictJsonValue(input.origin,
      replayDiscussion ? { kind: 'discussion', discussion: replayDiscussion.discussion, addressingMessageId: replayDiscussion.messageId } : undefined)) {
      throw workflowError('invalid_input');
    }
    const originSessionId = previous ? previousOrigin?.originSessionId
      : requestedDiscussion ? undefined : args.context.defaultSessionId ?? undefined;
    // An event or a schedule started this Run without a Session, so a Session's Agent can repeat it like anybody else.
    if (originSessionId && replaySource && !replayDiscussion && args.context.defaultSessionId && args.context.defaultSessionId !== originSessionId) throw workflowError('invalid_input');
    const approvalOrigin = args.context.approvedActionReplay?.origin;
    const approvedOriginCaller = readApprovalReplayAskingSessionV1(args.context, originSessionId);
    const approvedSessionAsked = approvedOriginCaller !== undefined
      || args.context.agentAuthoredContent === true && args.context.defaultSessionId === originSessionId
        && args.context.externalActionExecutionAuthorization?.binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1;
    const sessionAsked = approvedSessionAsked || (args.context.surface === 'agent'
      && args.context.authority !== 'present_user' && args.context.actionCaller?.kind !== 'workflowRun');
    const starter = approvalOrigin && approvedOriginCaller
      ? readAdmittedAgentStarterV1({ actionCaller: approvedOriginCaller,
          runtimeRunId: approvalOrigin.runId, sessionInputSource: approvalOrigin.sessionInputSource })
      : !approvalOrigin && sessionAsked ? readAdmittedAgentStarterV1(args.context) : undefined;
    const executionRunStarter = starter?.kind === 'execution_run' && starter.sessionId && starter.sessionId === originSessionId
      ? { kind: starter.kind, runId: starter.runId, sessionId: starter.sessionId,
        ...(starter.requestLocalId === undefined ? {} : { requestLocalId: starter.requestLocalId }) }
      : undefined;
    const resultDelivery = executionAdmission ? undefined : input.onComplete ?? (replaySource?.accepted.resultDelivery
      ? { kind: replaySource.accepted.resultDelivery.kind } : undefined) ?? (sessionAsked && originSessionId
      ? { kind: 'originating_session' as const }
      : undefined);
    if (resultDelivery?.kind === 'originating_session' && !originSessionId
      || resultDelivery?.kind === 'originating_discussion' && !requestedDiscussion) throw workflowStartRefusal('invalid_input');
    const resolveDiscussion = async () => {
      if (!requestedDiscussion) return undefined;
      if (!args.context.serverId || !isSameHome(args.context, requestedDiscussion.discussion.serverId)
        || !deps.resolveDiscussionOrigin) throw workflowError('run_access_denied');
      const resolved = WorkflowDiscussionOriginV1Schema.parse(await deps.resolveDiscussionOrigin({ origin: requestedDiscussion, context: args.context }));
      if (!sameStrictJsonValue(resolved.discussion, requestedDiscussion.discussion)
        || resolved.messageId !== requestedDiscussion.addressingMessageId) throw workflowError('run_access_denied');
      return resolved;
    };
    const reviewCloudPlacement = approvalOnly && !input.managedCreation && admittedTarget?.sessionPlacement?.kind === 'preset';
    if (inputSource.kind === 'catalog' && !deps.resolveMaterializationContext && !reviewCloudPlacement) throw workflowStartRefusal('source_unavailable');
    const executionTarget = replaySource?.accepted.executionTarget ?? input.executionTarget ?? { kind: 'session' as const };
    const checkedInline = inputSource.kind === 'inline' && !replaySource
      ? validateWorkflowDefinitionWithSchemaRefusal(
          inputSource.definition,
          { context: ingressContext, allowOutsideServiceRecording: inputSource.sourceArtifactId !== undefined && !testStep },
          // The definition's declared inputs are distinct from the values supplied for this Run.
          issues => {
            throw createActionExecuteFailureError({
              ok: false, errorCode: 'invalid_input', error: 'invalid_input', effectAttempted: false,
              details: { issues: issues.map(issue => ({ ...issue, path: `/source/definition${issue.path}` })) },
            });
          },
        )
      : undefined;
    const normalizedInline = checkedInline?.normalizedDefinition;
    if (inputSource.kind === 'inline' && !replaySource && (!checkedInline?.valid || !normalizedInline)) {
      throw workflowStartRefusal('invalid_input');
    }
    const prepareCloudApproval = async (definition: WorkflowDefinitionV1, project: WorkflowProjectTargetV1,
      testSelection?: WorkflowAcceptedSnapshotV1['testSelection'], resolveWorkflow?: (ref: string) => Promise<WorkflowDefinitionV1>): Promise<CloudApproval> => {
      const inputs = await resolveWorkflowContextInputsV1({ definition,
        inputs: startInputs, originSessionId });
      const preview = await materializeWorkflowTriggerActionDefinition({ definition, inputs, testSelection,
        project, executionTarget, deferTargetAvailability: true, resolveWorkflow: resolveWorkflow ?? (async ref => {
          const child = await resolveWorkflowDefinitionRefV1(ref, { readPluginWorkflows: deps.readPluginWorkflows,
            readArtifact: artifactId => readSavedDefinitionForStart(artifactId, args.context),
            ...(args.context.signal ? { signal: args.context.signal } : {}) });
          if (!child) throw workflowError('source_unavailable');
          return child.definition;
        }) });
      if (!preview.materialized.ok) throw workflowError(preview.materialized.error.code, preview.materialized.error);
      const scope = { definition: preview.program.definition, frozenChildren: preview.program.children,
        materializedLeaves: preview.materialized.materializedLeaves };
      const children = readWorkflowApprovedOperationLeaves(scope).flatMap(({ leaf, step }) => {
        const action = ActionIdSchema.safeParse(step.actionId);
        return action.success && !step.binding && hasDurableWorkflowApprovalInput(step)
          ? [{ action: action.data, role: leaf.blockId, input: step.input }] : [];
      });
      const approvalPreview = await prepareWorkflowRunApprovalPreview(scope, approvalPresentationDeps ?? {}, args.context);
      return { cloudApproval: { children, newComputerRole: 'acquire-workflow-placement', ...(approvalPreview ? { approvalPreview } : {}), executeAdmittedAction: async request => {
        deps.assertCurrent?.();
        request.context.signal?.throwIfAborted();
        if (!deps.acquireWorkflowPlacement) throw workflowError('target_unavailable');
        try {
          return await deps.acquireWorkflowPlacement({ start: input, project, context: request.context });
        } finally { deps.assertCurrent?.(); }
      } } };
    };
    if (reviewCloudPlacement && !input.testSelection) {
      const resolved = await readStartDefinition(args, inputSource, ingressContext, replaySource, checkedInline, undefined, undefined, selectedRepeatSource);
      if (resolved.kind === 'existing') throw workflowError('continuation_unavailable');
      return await prepareCloudApproval(resolved.definition, admittedTarget, undefined, selectedRepeat
        ? async ref => {
          const definition = selectedRepeat.source.frozenChildren[ref];
          if (!definition) throw workflowError('source_unavailable');
          return definition;
        } : undefined);
    }
    const rootConfirmation = args.context.externalActionExecutionAuthorization?.binding.workflowRequesterConfirmation;
    const requesterConfirmation = rootConfirmation?.runId === input.runId ? rootConfirmation : undefined;
    let replayAccepted: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse> | undefined;
    function assertReviewContinuationAccess(existing: Awaited<ReturnType<typeof readAccepted>>) {
      if (existing.snapshot.keyCensus.access !== 'owner') throw workflowError('currentness_conflict');
      assertRunResourceRestriction(args.context, { machineId: existing.accepted.machineId,
        project: existing.accepted.workspaceTarget.project }, deps.normalizeAbsolutePath);
    }
    async function projectExisting(snapshot?: ReturnType<typeof parseSnapshot>): Promise<PreparedStart> {
      const existing = await readAccepted(input.runId, args.context.signal,
        reviewContinuationSourceRunId === undefined ? admittedTarget?.machineId : undefined, snapshot);
      if (reviewContinuationSourceRunId !== undefined) {
        assertReviewContinuationAccess(existing);
        return preparedExisting(existing);
      }
      const event = await recordedTestEvent(() => projectOwnedExisting(existing.snapshot));
      if (event?.kind === 'existing') return event.existing;
      const sameSource = replaySource
        ? replayAccepted !== undefined
          && sameStrictJsonValue(existing.accepted.source, replayAccepted.source)
          && sameStrictJsonValue(existing.accepted.authoredDefinition, replayAccepted.authoredDefinition)
          && sameStrictJsonValue(existing.accepted.definition, replayAccepted.definition)
          && sameStrictJsonValue(existing.accepted.frozenChildren, replayAccepted.frozenChildren)
          && sameStrictJsonValue(existing.accepted.materializedLeaves, replayAccepted.materializedLeaves)
          && sameStrictJsonValue(existing.accepted.workspaceTarget, replayAccepted.workspaceTarget)
        : inputSource.kind === 'inline'
        ? existing.accepted.source.kind === 'inline'
          && existing.accepted.source.sourceArtifactId === inputSource.sourceArtifactId && normalizedInline !== undefined
        : inputSource.kind === 'catalog'
          ? existing.accepted.source.kind === 'catalog' && existing.accepted.source.ref === inputSource.workflow
          : inputSource.kind === 'repo'
            ? existing.accepted.source.kind === 'repo' && existing.accepted.source.workflow === inputSource.workflow
              && (inputSource.locatorRepairDigests === undefined || matchesRepositoryDigests(existing.accepted, inputSource.locatorRepairDigests))
          : existing.accepted.source.kind === 'saved'
          && existing.accepted.source.definitionId === inputSource.definitionId
          && sameStrictJsonValue(existing.accepted.source.revision, inputSource.revision);
      const expectedMetadata = inputSource.kind === 'inline' ? input.metadata : undefined;
      // The signed continuation binds this Run to its managed creation and guest.
      // A matching accepted Run owns its resolved checkout, even after guest edits.
      const expectedTarget = managedWorkspace && admittedTarget ? {
        ...existing.accepted.workspaceTarget.project, machineId: admittedTarget.machineId,
        sessionPlacement: { kind: 'machine' as const,
          target: { serverId: managedWorkspace.homeId, machineId: admittedTarget.machineId } },
      } : admittedTarget;
      assertExistingStartMatches(existing.accepted, {
        source: rawSource, definition: !replaySource && inputSource.kind === 'inline' ? normalizedInline : undefined,
        inputs: (executionAdmission ? input.inputs ?? existing.accepted.inputs : startInputs) ?? {},
        roleOverrides: roleOverrides ?? [], newSessionPlacement: input.newSessionPlacement,
        requester: args.context.actionRequestAttributionV1?.requester ?? undefined,
        project: expectedTarget, normalizeAbsolutePath: deps.normalizeAbsolutePath, compareUnspecifiedPlacement: true,
        eventValues: executionAdmission?.kind === 'test_step' && seedAddress === undefined ? event?.source ?? [] : undefined,
      });
      if (!sameSource || !expectedTarget
        || existing.accepted.keepPassedTestFilms !== (input.keepPassedTestFilms ?? replayAccepted?.keepPassedTestFilms)
        || existing.snapshot.compareObservation !== (input.observationComparison === 'compare')
        || !sameStrictJsonValue(existing.accepted.testSelection?.request, replayAccepted?.testSelection?.request ?? input.testSelection)
        || !sameStrictJsonValue(existing.accepted.subject, replaySource ? replayAccepted?.subject : input.subject?.entryRef)
        || (combined !== undefined && !sameStrictJsonValue(existing.accepted.approvedOperation?.parent, combined.parent))
        || existing.snapshot.managedCreationId !== (input.managedCreation?.managedId ?? null)
        || (visibleTeamId !== undefined && visibleTeamId !== existing.snapshot.keyCensus.visibleTeamId)
        || (expectedMetadata !== undefined && !sameStrictJsonValue(existing.accepted.metadata, expectedMetadata))
        || existing.accepted.executionTarget.kind !== executionTarget.kind
        || !('origin' in existing.accepted)
        || existing.accepted.origin === undefined
        || (!requestedDiscussion && args.context.defaultSessionId !== undefined && args.context.defaultSessionId !== null
          && existing.accepted.origin.originSessionId !== originSessionId)
        || !sameStrictJsonValue(existing.accepted.origin.discussion ? { kind: 'discussion',
          discussion: existing.accepted.origin.discussion.discussion, addressingMessageId: existing.accepted.origin.discussion.messageId } : undefined, requestedDiscussion)
        || existing.accepted.resultDelivery?.kind !== resultDelivery?.kind) {
        throw workflowError('currentness_conflict');
      }
      if (requestedDiscussion && !sameStrictJsonValue(existing.accepted.origin.discussion, await resolveDiscussion())) {
        throw workflowError('currentness_conflict');
      }
      if (combined) {
        const witnessed = await prepareWorkflowApprovedOperationSnapshot({ snapshot: existing.accepted,
          parent: { actionId: combined.parent.actionId,
            input: WorkflowApprovedOperationV1Schema.shape.parent.shape.input.parse(combined.parent.input) },
          steps: existing.accepted.approvedOperation?.steps ?? [], context: args.context });
        if (!sameStrictJsonValue(witnessed.approvedOperation, existing.accepted.approvedOperation)) throw workflowError('run_access_denied');
      }
      await assertAcceptedAuthorizationCurrent(existing.accepted.authorization, args.context.signal, deps.isAcceptedAuthorizationCurrent);
      return preparedExisting(existing);
    }
    function preparedExisting(existing: Awaited<ReturnType<typeof readAccepted>>): PreparedStart {
      const result = projectExistingStart(existing.snapshot, existing.accepted);
      return { snapshot: existing.accepted, execute: async (context: ActionExecutorContext) => {
        context.signal?.throwIfAborted();
        if (!executionAdmission) await prepareRunRecipients(existing.snapshot.run.id, existing.enc, existing.snapshot.keyCensus,
          () => existing.accepted.visibleTeamId, context.signal);
        return result;
      } };
    }
    async function readEncryptedStartDestination(sourceArtifactId: string | null, publisherMachineId?: string): Promise<Readonly<{
      census?: WorkflowRunRecipientCensusResponseV1;
      existing?: ReturnType<typeof parseSnapshot>;
    }>> {
      // The Home returns either the accepted Run or a census for a new admission.
      let raw: unknown;
      try {
        raw = await deps.storage.execute({ operation: 'get', runId: input.runId,
          prepareAdmission: { sourceArtifactId,
            ...(visibleTeamId !== undefined ? { visibleTeamId } : {}),
            ...(executionAdmission ? { executionAdmission } : {}) },
        }, { ...(args.context.signal ? { signal: args.context.signal } : {}),
          ...(publisherMachineId ? { publisherMachineId } : {}) });
      } catch (error) { translateStorageError(error); }
      const preparation = readWorkflowAdmissionPreparation.safeParse(raw);
      return preparation.success ? { census: preparation.data.keyCensus } : { existing: parseSnapshot(raw) };
    }
    async function readStartDestination(enc: WorkflowRunAccountEncryptionV1, publisherMachineId?: string): Promise<Readonly<{
      census?: WorkflowRunRecipientCensusResponseV1;
      existing?: ReturnType<typeof parseSnapshot>;
    }> | undefined> {
      if (enc.witness.mode === 'e2ee' && (inputSource.kind === 'inline' || inputSource.kind === 'saved')) {
        return await readEncryptedStartDestination(inputSource.kind === 'saved'
          ? inputSource.definitionId : inputSource.sourceArtifactId ?? null, publisherMachineId);
      }
      if (executionAdmission || enc.witness.mode !== 'plain'
        || (reviewedRoot?.actionId !== REVIEW_START_ACTION_ID_V1 && reviewContinuationSourceRunId === undefined)) {
        try {
          return { existing: await getSnapshot(input.runId, args.context.signal,
            reviewContinuationSourceRunId === undefined ? publisherMachineId : undefined) };
        } catch (error) { if (!isNotFound(error)) throw error; }
      }
      return undefined;
    }
    // Reuse the same destination read and Account witness for preparation, sealing and admission.
    const [enc, accountId] = seedAccount ?? await readStartAccount();
    const destination = seedAccount ? seedDestination
      : !replaySource ? await readStartDestination(enc, admittedTarget?.machineId) : undefined;
    if (destination?.existing) return await projectExisting(destination.existing);
    const admissionCensus = destination?.census;
    // A Code Test may open the source Event only once its destination has been checked.
    const event = await recordedTestEvent();
    if (event?.kind === 'existing') return event.existing;
    const recordedTriggerEventValues = event?.source;
    let openedSeed: WorkflowRunExecutionSeedV1['source'];
    const editedSeedLeaves = new Map<string, WorkflowRunEditedLeafV1>();
    if (seededSource && seedAddress && fromOccurrencePath) {
      const source = seededSource;
      if (occurrenceReplay) {
        if ('executionSeed' in source.accepted && source.accepted.executionSeed?.kind === 'test_step') throw workflowError('invalid_input');
        const sourceRevision = (source.accepted.source.kind === 'saved' || source.accepted.source.kind === 'automation')
          ? source.accepted.source.revision : undefined;
        const targetRevision = occurrenceReplay.targetRevision;
        // The current saved revision may be the one that failed. The saved source read
        // verifies that the editor still names the current revision before admission.
        if (targetRevision && sourceRevision && (targetRevision.headerVersion < sourceRevision.headerVersion
          || targetRevision.bodyVersion < sourceRevision.bodyVersion)) {
          throw workflowError('currentness_conflict');
        }
      }
      const sourceCheckpoint = openSnapshotCheckpoint({ runId: seedAddress.seededFromRunId, accountId: source.accountId,
        checkpointEnvelope: source.snapshot.checkpointEnvelope, enc: source.enc });
      const revision = Number(sourceCheckpoint?.definitionRevision ?? 0);
      const history = revision === 0 ? undefined : await readDefinitionHistory(source, revision, args.context.signal);
      // Seed cuts compare retained ordinals in birth order. Inserted or moved
      // slots can cross the cut, omitting pending work or repeating completed work.
      if (history && (history.readStructures(revision).some(sequence => sequence.inserted?.length)
        || history.hasReorderedStructure(revision, source.accepted.authoredDefinition))) {
        throw workflowError('workflow_seed_cut_invalid');
      }
      const locate = createWorkflowAuthoredOccurrenceLocatorV1(source.accepted.authoredDefinition, source.accepted.frozenChildren);
      const cut = locate(fromOccurrencePath);
      if (!cut) throw workflowError('invalid_input');
      const parallelFrameDepths: boolean[] = [];
      if (occurrenceReplay) {
        let path = fromOccurrencePath;
        for (let location = cut; location; ) {
          parallelFrameDepths.unshift(location.parallelFrame === true);
          path = location.parent;
          const parent = locate(path);
          if (!parent) break;
          location = parent;
        }
        parallelFrameDepths.unshift(false); // The physical root has no authored occurrence.
      }
      const graph = await readSeedInvocationGraph(seedAddress.seededFromRunId, seedAddress.sourceAttemptId,
        source, parallelFrameDepths, args.context.signal);
      const exactAttempt = graph.get(seedAddress.sourceAttemptId);
      if (!exactAttempt || !sameStrictJsonValue(exactAttempt.progress.invocationPath, fromOccurrencePath)) throw workflowError('invalid_input');
      const lineage = new Set<string>();
      let ancestor: PriorInvocationRow | undefined = exactAttempt;
      while (ancestor) {
        if (lineage.has(ancestor.index.id)) throw workflowError('content_unavailable');
        lineage.add(ancestor.index.id);
        const parentId: string | null = ancestor.index.parentRecordId;
        if (parentId === null) break;
        ancestor = graph.get(parentId);
        if (!ancestor) throw workflowError('content_unavailable');
      }
      const pathKey = (path: { readonly blockId: string; readonly scope: readonly unknown[] }) => JSON.stringify(path);
      const inheritedSource = 'executionSeed' in source.accepted && source.accepted.executionSeed?.kind === 'replay'
        ? source.accepted.executionSeed.source : undefined;
      const completedFrames = new Set<string>();
      for (const { index, progress } of inheritedSource?.facts ?? []) {
        if (index.lifecycle === 'completed' && progress.frame !== undefined) {
          completedFrames.add(pathKey(progress.invocationPath));
        }
      }
      for (const row of graph.values()) {
        if (!row.progress.frame || !isCurrentInvocation(graph, row)) continue;
        const key = pathKey(row.progress.invocationPath);
        if (row.index.lifecycle === 'completed') completedFrames.add(key);
        else completedFrames.delete(key);
      }
      const positionOf = (path: typeof fromOccurrencePath, occurrence: NonNullable<ReturnType<typeof locate>>) => occurrenceReplay
        ? compareWorkflowReplayOccurrenceV1({ path, occurrence, cut: fromOccurrencePath, cutOccurrence: cut, locate,
          wasFrameCompleted: frame => completedFrames.has(pathKey(frame)) })
        : compareWorkflowAuthoredOccurrencesV1(occurrence, cut);
      const openSeedContainer = (
        container: NonNullable<WorkflowRunExecutionSeedV1['source']>['facts'][number]['progress']['container'],
        position: ReturnType<typeof compareWorkflowAuthoredOccurrenceOrderV1> | undefined,
      ) => {
        if (!container) return undefined;
        if (container.kind === 'body') {
          const { frameProjectWorkspace: _workspace, closing: _closing, ...body } = container;
          return body;
        }
        const { closing, ...open } = container;
        return open.kind === 'loop' && position === 'before' && closing?.outcome
          ? { ...open, closing: { code: closing.code, outcome: closing.outcome } }
          : open;
      };
      const openSeedOutput = (
        { result, reading, wait }: Pick<WorkflowProgressEnvelopeV1, 'result' | 'reading' | 'wait'>,
        lifecycle: WorkflowInvocationLifecycleV1,
        position: ReturnType<typeof compareWorkflowAuthoredOccurrenceOrderV1> | undefined,
      ) => {
        if (position !== 'before') return {};
        const date = lifecycle === 'skipped' && wait?.waitEndsAt !== undefined
          ? { waitEndsAt: wait.waitEndsAt, ...(wait.dateOnly === undefined ? {} : { dateOnly: wait.dateOnly }) }
          : undefined;
        return {
          ...(date === undefined ? {} : { wait: date }),
          ...(lifecycle === 'completed' && result !== undefined ? { result } : {}),
          ...(reading !== undefined && (lifecycle === 'completed' || lifecycle === 'failed') ? { reading } : {}),
        };
      };
      const facts: NonNullable<WorkflowRunExecutionSeedV1['source']>['facts'] = [];
      const factIdByPath = new Map<string, string>();
      for (const row of graph.values()) {
        const { index, progress } = row;
        const { blockKind, invocationPath, attempt, frame, container, reason } = progress;
        const location = locate(invocationPath);
        const position = location ? positionOf(invocationPath, location) : undefined;
        const isCurrent = isCurrentInvocation(graph, row);
        const prior = isCurrent && (position === 'before' || position === 'enclosing');
        if (!prior && !lineage.has(index.id) && !(isCurrent && invocationPath.blockId === '$root')) continue;
        const openedContainer = prior ? openSeedContainer(container, position) : undefined;
        const reuseCompleted = position === 'before' && prior && index.lifecycle === 'completed';
        const pin = reuseCompleted && history && location?.definition === source.accepted.authoredDefinition
          ? Number(readWorkflowInvocationDefinitionPinV1(progress, index.lifecycle) ?? 0) : 0;
        const pinned = pin > 0 ? history!.readChanges(pin, '$root', invocationPath.blockId) : undefined;
        if (pinned?.leaf) editedSeedLeaves.set(index.id, pinned.leaf);
        const authoredInput = reuseCompleted && blockKind === 'step' && progress.input !== undefined
          ? WorkflowAuthoredInputV1Schema.safeParse(progress.input) : undefined;
        const judgedGoalRevision = authoredInput?.success ? readWorkflowJudgedGoalRevisionV1(authoredInput.data.input) : undefined;
        const quietOccurrence = blockKind === 'finish' || index.lifecycle === 'skipped';
        const openedReason = position === 'before' && prior && reason && (quietOccurrence || index.lifecycle !== 'completed')
          ? { code: reason.code, ...(quietOccurrence && reason.message !== undefined ? { message: reason.message } : {}) }
          : undefined;
        if (isCurrent) factIdByPath.set(pathKey(invocationPath), index.id);
        facts.push({
          index: lineage.has(index.id) ? index
            : { ...index, parentRecordId: graph.currentParents.get(index.id) ?? index.parentRecordId },
          progress: { blockKind, invocationPath, attempt,
            ...(frame === undefined ? {} : { frame }),
            ...(openedContainer === undefined ? {} : { container: openedContainer }),
            ...openSeedOutput(progress, index.lifecycle, prior ? position : undefined),
            ...(pinned?.settings === undefined ? {} : { stepSettings: pinned.settings }),
            ...(judgedGoalRevision === undefined ? {} : { judgedGoalRevision }),
            ...(openedReason === undefined ? {} : { reason: openedReason }) },
        });
      }
      if (inheritedSource) {
        const inheritedEntries: Array<{
          fact: NonNullable<WorkflowRunExecutionSeedV1['source']>['facts'][number];
          location: NonNullable<ReturnType<typeof locate>>;
          position: 'before' | 'enclosing';
        }> = [];
        for (const fact of inheritedSource.facts) {
          const { index, progress } = fact;
          if (index.lifecycle === 'superseded' || progress.invocationPath.blockId === '$root') continue;
          const key = pathKey(progress.invocationPath);
          if (factIdByPath.has(key)) continue;
          const location = locate(progress.invocationPath);
          if (!location) continue;
          const position = positionOf(progress.invocationPath, location);
          if (position !== 'before' && position !== 'enclosing') continue;
          factIdByPath.set(key, index.id);
          inheritedEntries.push({ fact, location, position });
        }
        for (const { fact: { index, progress }, location, position } of inheritedEntries) {
          const openedContainer = openSeedContainer(progress.container, position);
          const reuseCompleted = position === 'before' && index.lifecycle === 'completed';
          const judgedGoalRevision = reuseCompleted && progress.blockKind === 'step' ? progress.judgedGoalRevision : undefined;
          facts.push({
            index: {
              ...index,
              parentRecordId: factIdByPath.get(pathKey(location.parent)) ?? index.parentRecordId,
            },
            progress: {
              blockKind: progress.blockKind,
              invocationPath: progress.invocationPath,
              attempt: progress.attempt,
              ...(progress.frame === undefined ? {} : { frame: progress.frame }),
              ...(openedContainer === undefined ? {} : { container: openedContainer }),
              ...openSeedOutput(progress, index.lifecycle, position),
              ...(reuseCompleted && progress.stepSettings !== undefined ? { stepSettings: progress.stepSettings } : {}),
              ...(judgedGoalRevision === undefined ? {} : { judgedGoalRevision }),
              ...(position !== 'before' || !progress.reason ? {} : { reason: progress.reason }),
            },
          });
        }
      }
      openedSeed = { ...seedAddress, definition: source.accepted.authoredDefinition, frozenChildren: source.accepted.frozenChildren,
        inputs: source.accepted.inputs, facts,
        ...(source.accepted.triggerEventValues === undefined ? {} : { triggerEventValues: source.accepted.triggerEventValues }) };
      startInputs = input.inputs ?? source.accepted.inputs;
    }
    const executionSeed: WorkflowRunExecutionSeedV1 | undefined = fromOccurrencePath
      ? occurrenceReplay && openedSeed ? { kind: 'replay', fromOccurrencePath, source: openedSeed }
        : testStep ? { kind: 'test_step', fromOccurrencePath, ...(openedSeed ? { source: openedSeed } : {}),
          ...(testStep.mockOutputs ? { mockOutputs: testStep.mockOutputs } : {}) } : undefined
      : undefined;
    const retainedReview = args.context.approvedActionReplay?.repositoryWorkflowReview;
    const reviewedSources = retainedReview === undefined ? undefined : WorkflowRepositoryRunReviewCustodyV1Schema.parse(retainedReview);
    if (reviewedSources && !args.context.presentUserApproval) throw workflowStartRefusal('approval_required');
    // A repository review holds the exact accepted graph and workspace. Rebind the
    // chosen inputs to that graph without reopening the reviewed files or folder.
    const reviewedSnapshot = reviewedSources?.accepted;
    const keepPassedTestFilms = reviewedSnapshot ? reviewedSnapshot.keepPassedTestFilms
      : input.keepPassedTestFilms ?? replaySource?.accepted.keepPassedTestFilms;
    if (keepPassedTestFilms && !reviewedSnapshot && !await storage.supportsTestFilms?.(args.context.signal)) {
      args.context.signal?.throwIfAborted();
      throw workflowStartRefusal('target_unavailable', { reason: 'run_film_unsupported' });
    }
    const startBinding = args.context.externalActionExecutionAuthorization?.binding;
    const hasRequesterPress = requesterConfirmation?.requesterDisclosure.effectiveAccessClass === 'full'
      && startBinding?.fullRequesterStart === true && startBinding.accountEncryptionMode === 'e2ee'
      && startBinding.accountId !== startBinding.custodianAccountId
      && args.context.surface === 'ui' && args.context.authority === 'present_user' && !args.context.externalActionCredential;
    const subject = reviewedSources ? reviewedSources.accepted.subject
      : replaySource ? replaySource.accepted.subject
      : input.subject ? await admitRunTriageSubject(input.subject, args.context, hasRequesterPress) : undefined;
    const discussionOrigin = reviewedSources ? reviewedSources.accepted.origin?.discussion : await resolveDiscussion();

    if (!admittedTarget) throw workflowStartRefusal('target_unavailable',
      actionStartTargetUnavailableV1(args.context, 'workflow_workspace', 'workspace_unavailable').details,
      'No folder was given for this Workflow to run in. Add --project-directory <path> with --machine-id <id>, or start it from a Session, whose folder it then uses.');
    const machineAdmission = readHostReviewedChildReceivingAdmissionV1(args.context) ?? args.context.machineAdmission
      ?? args.context.admittedHostWorkflowRequester;
    const sharedMachineAdmission = machineAdmission?.machineId === admittedTarget.machineId
      && machineAdmission.actorAccountId !== machineAdmission.custodianAccountId ? machineAdmission : undefined;
    const newSessionPlacement = reviewedSnapshot ? reviewedSnapshot.workspaceTarget.newSessionPlacement
      : input.newSessionPlacement ?? replaySource?.accepted.workspaceTarget.newSessionPlacement;
    if (newSessionPlacement && !isSameHome(args.context, newSessionPlacement.homeId)) {
      throw workflowStartRefusal('target_unavailable', { reason: 'selection_unavailable' });
    }
    const commandMachineRole = resolveMachineRpcRoutePolicy(RPC_METHODS.MACHINES_COMMAND_RUN).sharedMachineAccess;
    const commandMachineRefusal = !sharedMachineAdmission ? undefined
      : commandMachineRole === 'custodian_only' ? 'custodian_only'
        : sharedMachineAdmission.actorAccountId !== accountId || commandMachineRole === 'manage' && sharedMachineAdmission.role !== 'manage'
          ? 'access_denied' : undefined;
    // A signed Pool checkout allocates during admission. Only a repository definition needs it for source discovery.
    const deferCheckout = Boolean(commandMachineRefusal && prepareWorkflowStartRepository
      && inputSource.kind !== 'repo' && !replaySource && !reviewedSnapshot);
    let controller: ReturnType<typeof currentControllerAuthorization> | undefined;
    const readController = () => controller ??= currentControllerAuthorization(args, combined !== undefined);
    let missingAgents: WorkflowMissingAgentsV1 | undefined;
    type StartMaterialization =
      | ({ kind: 'prepared'; repositoryVersionTrusted?: true;
        locatorRepairPrior?: Awaited<ReturnType<typeof readLocatorRepairInputApproval>> } & Omit<PreparedStart, 'execute'>)
      | { kind: 'existing'; prepared: PreparedStart }
      | { kind: 'cloud'; approval: CloudApproval }
      | { kind: 'refused'; failure: ActionExecuteFailure };
    const materialize = async (): Promise<StartMaterialization> => {
      const requestSelection = input.testSelection;
      let prepared: Readonly<{ project: WorkflowProjectTargetV1; withoutFolder?: boolean }> = { project: admittedTarget };
      const prepareProject = async () => {
        if (managedWorkspace && !replayWorkspace && !reviewedSnapshot) prepared = await managedWorkspace.prepare();
        return prepared.project;
      };
      const admitWorkspace = async (projectTarget: WorkflowProjectTargetV1, observeReplay = false) => {
        if ((!observeReplay && (replayWorkspace || reviewedSnapshot))
          || (!deps.admitProjectWorkspace && projectTarget.sessionPlacement?.kind !== 'in_place')) return null;
        const admission = await measureActionStartPhaseV1(args.context, 'workflow_workspace', async () => {
          deps.assertCurrent?.();
          const admitted = await deps.admitProjectWorkspace?.({ projectTarget, executionTargetKind: executionTarget.kind, accountId,
            ...(inputSource.kind === 'repo' ? { repositorySource: true as const } : {}),
            ...(prepared.withoutFolder ? { withoutFolder: true } : {}),
            ...(!observeReplay && prepareWorkflowStartRepository ? { prepareWorkflowStartRepository } : {}),
            ...(args.context.signal ? { signal: args.context.signal } : {}) });
          deps.assertCurrent?.();
          args.context.signal?.throwIfAborted();
          return admitted ?? { ok: false as const, code: 'workspace_unavailable' as const };
        });
        if (!admission.ok) throw workflowStartRefusal('target_unavailable', {
          ...actionStartTargetUnavailableV1(args.context, 'workflow_workspace', 'workspace_unavailable').details,
          errorCode: admission.code,
        });
        return admission;
      };
      let projectTarget = requestSelection ? admittedTarget : await prepareProject();
      let workspaceAdmissionPromise: ReturnType<typeof admitWorkspace> | undefined;
      const readWorkspaceAdmission = () => workspaceAdmissionPromise ??= admitWorkspace(projectTarget);
      if (!requestSelection && !deferCheckout) readWorkspaceAdmission().catch(() => {});
      let agentStartContext: ReturnType<typeof resolveActionAgentStartContextV1> | undefined;
      const readAgentStartContext = () => agentStartContext ??= resolveActionAgentStartContextV1(deps, args.context);
      // A repeated Review may be started from its detail page. Resolve its Session
      // using the origin of the accepted Run that this requester opened above.
      const materializationArgs = fullReplay?.intent === 'another_round' && replaySource && originSessionId
        ? { context: { ...args.context, defaultSessionId: originSessionId } } : args;
      const resolveMaterialization = () => deps.resolveMaterializationContext
        ? measureActionStartPhaseV1(args.context, 'workflow_materialization_context',
          () => deps.resolveMaterializationContext!(materializationArgs, projectTarget, readAgentStartContext))
        : null;
      let materializationPromise = !requestSelection ? resolveMaterialization() : null;
      const repositoryFiles = new Map<string, Promise<WorkflowRepositoryDefinitionGetResultV1>>();
      let repository: Promise<WorkflowRepositoryRunSourceV1 | undefined> | undefined;
      const openRepository = () => repository ??= readWorkspaceAdmission().then(admitted => admitted?.openRepository?.(ingressContext));
      const readRepository = async (workflow: string): Promise<WorkflowResolvedRepositoryDefinitionV1> => {
        if (!repositoryFiles.has(workflow)) {
          repositoryFiles.set(workflow, (async () => {
            const checkout = await openRepository();
            if (!checkout) throw workflowStartRefusal('source_unavailable');
            return await checkout.get(workflow);
          })());
        }
        return projectWorkflowRepositoryDefinitionV1(await repositoryFiles.get(workflow)!);
      };
      const resolvedDefinitionPromise = reviewedSnapshot ? Promise.resolve({ kind: 'source' as const,
        definition: reviewedSnapshot.authoredDefinition, definitionValidation: undefined,
        metadata: reviewedSnapshot.metadata ?? undefined, source: reviewedSnapshot.source })
        : readStartDefinition(args, inputSource, ingressContext, replaySource, checkedInline, projectExisting, readRepository, selectedRepeatSource);
      // Attach rejection handlers so parallel failures never surface as unhandledRejection before ordered awaits.
      materializationPromise?.catch(() => {});
      resolvedDefinitionPromise.catch(() => {});

      let workspaceAdmission = await workspaceAdmissionPromise;
      if (!replaySource && inputSource.kind === 'catalog' && !deps.resolveMaterializationContext) {
        throw workflowStartRefusal('source_unavailable');
      }
      const resolvedDefinition = (await resolvedDefinitionPromise)!;
      if (resolvedDefinition.kind === 'existing') return resolvedDefinition;
      let { definition, definitionValidation, metadata, source } = resolvedDefinition;
      materializationPromise ??= resolveMaterialization();
      if (!materializationPromise) {
        throw workflowStartRefusal('target_unavailable', actionStartTargetUnavailableV1(args.context,
          'workflow_materialization_context', 'materialization_owner_unavailable').details);
      }
      let materialization = await materializationPromise;
      const readArtifactDefinition = materialization.effects.readWorkflowDefinition;
      const resolveSessionTarget = materialization.effects.resolveSessionTarget;
      const inlineChildren = inputSource.kind === 'inline' ? inputSource.frozenChildren : undefined;
      const readChild = async (ref: Parameters<NonNullable<typeof readArtifactDefinition>>[0]) => {
        const key = formatWorkflowDefinitionRefV1(ref);
        if (inlineChildren !== undefined) {
          if (!Object.hasOwn(inlineChildren, key)) return null;
          return { definition: inlineChildren[key]!, sourceKey: key, savedBy: selectedRepeat ? selectedRepeat.savedBy[key] : null };
        }
        return resolveWorkflowDefinitionRefV1(key, {
          readRepository,
          readPluginWorkflows: deps.readPluginWorkflows,
          readArtifact: async (artifactId) => await readArtifactDefinition?.({ kind: 'artifact', artifactId }) ?? null,
          ...(args.context.signal ? { signal: args.context.signal } : {}),
        });
      };
      const childDefinitions = requestSelection?.kind === 'changed_files' ? new Map<string, ReturnType<typeof readChild>>() : undefined;
      const readMaterializedChild = childDefinitions ? (ref: Parameters<typeof readChild>[0]) => {
        const key = formatWorkflowDefinitionRefV1(ref);
        let pending = childDefinitions.get(key);
        if (!pending) {
          pending = readChild(ref);
          childDefinitions.set(key, pending);
        }
        return pending;
      } : readChild;
      materialization = { ...materialization, effects: { ...materialization.effects,
        ...(testStepSource && resolveSessionTarget ? {
          resolveSessionTarget: async (value: JsonValue) => {
            const target = await resolveSessionTarget(value);
            if (!target && (value === originSessionId || testStepSource.materializedLeaves.some(leaf =>
              leaf.sessionBindings?.targets.some(accepted => sameStrictJsonValue(accepted.address, value))))) {
              throw workflowStartRefusal('target_unavailable', { code: 'target_unavailable', reason: 'session_unavailable' });
            }
            return target;
          },
        } : {}),
        readWorkflowDefinition: readMaterializedChild,
        readReplayRepositorySource: async workflow => {
          try {
            const file = await (await readReplayRepository())?.get(workflow);
            return file ? projectWorkflowRepositoryDefinitionV1(file).acceptedSource : undefined;
          } catch {
            // Frozen replay still runs when the checkout cannot describe the old member's file.
            args.context.signal?.throwIfAborted();
            return undefined;
          }
        },
      } };
      if (requestSelection && replaySource) throw workflowStartRefusal('invalid_input');
      const priorSuite = requestSelection?.kind === 'failed_in_run' && !reviewedSnapshot
        ? await readPriorSuiteRetry(requestSelection.runId, source, projectTarget, args.context) : undefined;
      const testSelection = reviewedSnapshot?.testSelection ?? replaySource?.accepted.testSelection ?? (requestSelection
        ? await resolveWorkflowRunTestSelectionV1({
          definition, request: requestSelection, ingressContext,
          ...(priorSuite ? { priorFailures: priorSuite.failures } : {}),
          readDefinition: materialization.effects.readWorkflowDefinition!,
          matchesChangedPaths: (patterns, paths) => {
            if (!deps.matchesChangedPaths) throw workflowStartRefusal('target_unavailable');
            return deps.matchesChangedPaths(patterns, paths);
          },
        }) : undefined);
      if (priorSuite && testSelection && !workflowSuiteTestRowsMatchV1(priorSuite.accepted.definition, definition, testSelection.tests)) {
        throw workflowError('currentness_conflict');
      }
      const noMatchingTests = testSelection?.tests.length === 0;
      if (reviewCloudPlacement && !noMatchingTests) {
        const approval = await prepareCloudApproval(definition, admittedTarget, testSelection, async ref => {
          const parsed = parseWorkflowDefinitionRefV1(ref);
          const child = parsed && await readMaterializedChild(parsed);
          if (!child) throw workflowStartRefusal('source_unavailable');
          const checked = validateWorkflowDefinition(child.definition, ingressContext ? { context: ingressContext } : {});
          if (!checked.valid || !checked.normalizedDefinition) throw workflowStartRefusal('invalid_input', { issues: checked.issues });
          return checked.normalizedDefinition;
        });
        return { kind: 'cloud' as const, approval };
      }
      if (!noMatchingTests) missingAgents = materialization.missingAgents;
      if (requestSelection && !noMatchingTests) {
        projectTarget = await prepareProject();
        if (!deferCheckout) workspaceAdmission = await readWorkspaceAdmission();
      }
      const preparedStart = prepareWorkflowRunStartV1({ definition, inputs: startInputs });
      const resolvedInputs = await resolveWorkflowContextInputsV1({ definition, inputs: preparedStart.inputs,
        originSessionId, resolveSessionTarget: materialization.effects.resolveSessionTarget });
      for (const field of definition.inputs ?? []) {
        if (!field.inputType || resolvedInputs[field.name] === undefined) continue;
        const hint = workflowInputToFieldHint(field);
        const type = 'pluginId' in field.inputType ? await deps.inputTypeDeps?.resolveInputType?.(field.inputType, args.context) : undefined;
        args.context.signal?.throwIfAborted();
        const schema = validateInputFieldSchema({ field: hint, value: resolvedInputs[field.name]!, type });
        if (schema.status !== 'valid') throw workflowStartRefusal(schema.reasonCode);
        let options: readonly InputOption[] | undefined;
        if (readInputFieldOptionsConstraint(hint, type).kind === 'dynamic') {
          const result = await resolveInputTypeOptions({ deps: deps.inputTypeDeps ?? {}, ctx: args.context, identity: field.inputType,
            ...(originSessionId ? { sessionId: originSessionId } : {}),
            readFailure: result => {
              const parsed = ActionExecuteFailureSchema.safeParse(result);
              return parsed.success ? parsed.data : null;
            },
          });
          if (!result.ok) throw workflowStartRefusal(result.errorCode ?? 'input_type_options_unavailable');
          options = result.result;
        }
        const validation = validateInputFieldValue({ field: hint, value: resolvedInputs[field.name]!, type, options });
        if (validation.status !== 'valid') {
          if (proposal && validation.status === 'invalid') throw invalidWorkflowProposalInput();
          throw workflowStartRefusal(validation.reasonCode);
        }
        if ('hostType' in field.inputType) resolvedInputs[field.name] = validation.value;
        args.context.signal?.throwIfAborted();
        if (type && 'pluginId' in field.inputType) {
          const current = await deps.inputTypeDeps?.resolveInputType?.(field.inputType, args.context);
          args.context.signal?.throwIfAborted();
          if (!current || current.occurrenceId !== type.occurrenceId) throw workflowStartRefusal('input_type_retired');
        }
      }
      if (commandMachineRefusal && !noMatchingTests && readSuppliedWorkflowShellCommandV1(definition, resolvedInputs)) {
        return { kind: 'refused', failure: { ok: false, effectAttempted: false,
          errorCode: commandMachineRefusal, error: commandMachineRefusal } };
      }
      if (deferCheckout && !noMatchingTests) workspaceAdmission = await readWorkspaceAdmission();
      const prepare = workspaceAdmission?.prepareWorkspace
        ?? (deps.prepareWorkspace ? (definition: WorkflowDefinitionV1) => deps.prepareWorkspace!({ projectTarget, definition }) : undefined);
      const emptyCheckoutRootPath = noMatchingTests && source.kind === 'repo'
        ? (await readWorkspaceAdmission())?.checkoutRootPath : projectTarget.directory;
      if (noMatchingTests && !emptyCheckoutRootPath) throw workflowStartRefusal('target_unavailable',
        actionStartTargetUnavailableV1(args.context, 'workflow_workspace', 'workspace_unavailable').details);
      const acceptedWorkspace = reviewedSnapshot?.workspaceTarget ?? replayWorkspace;
      if (!acceptedWorkspace && !noMatchingTests && !prepare) throw workflowStartRefusal('target_unavailable', actionStartTargetUnavailableV1(args.context,
        'workflow_workspace', 'workspace_unavailable').details);
      const preparedWorkspace = acceptedWorkspace ? { ok: true as const, workspaceTarget: acceptedWorkspace }
        : noMatchingTests ? { ok: true as const, workspaceTarget: {
          project: { machineId: projectTarget.machineId, directory: projectTarget.directory, checkoutRootPath: emptyCheckoutRootPath!,
            ...(projectTarget.workspaceRefId ? { workspaceRefId: projectTarget.workspaceRefId } : {}) },
          ...(projectTarget.sessionPlacement ? { sessionPlacement: projectTarget.sessionPlacement } : {}),
        } }
        : await measureActionStartPhaseV1(args.context, 'workflow_workspace', async () => {
          const result = await prepare!(definition);
          if (workspaceAdmission) deps.assertCurrent?.();
          args.context.signal?.throwIfAborted();
          return result;
        });
      if (!preparedWorkspace.ok) throw workflowStartRefusal('target_unavailable', {
        ...actionStartTargetUnavailableV1(args.context, 'workflow_workspace', 'workspace_unavailable').details,
        errorCode: preparedWorkspace.code,
      });
      if (combinedPlacement?.receiverRunId) {
        const { project, sessionPlacement } = preparedWorkspace.workspaceTarget;
        if (sessionPlacement) throw combinedRunPlacementMismatch();
        assertRunResourceRestriction({ externalActionTarget: { kind: 'machine', machineId: combinedPlacement.project.machineId,
          project: combinedPlacement.project } }, { machineId: project.machineId, project }, deps.normalizeAbsolutePath);
      }
      const controller = readController();
      materialization = { ...materialization, effects: { ...materialization.effects,
        admitSessionAuthority: async target => {
          const context = args.context;
          if (context.serverId && !isSameHome(context, target.address.serverId)) return false;
          // Starter targets spend start authority; Workflow callers below consume
          // their existing accepted invocation scope instead of a read grant.
          if (controller.principal.kind === 'session' && context.actionCaller?.kind !== 'workflowRun') {
            const authority = await resolveActionAgentStartContextV1(deps, context, target.address.sessionId);
            const admission = admitActionAgentStartV1(context, { kind: 'session_target', targetSessionId: target.address.sessionId,
              targetMachineId: target.machineId }, authority);
            if (!admission.ok) throw createActionExecuteFailureError(admission.error);
            return true;
          }
          const failure = await resolveActionCurrentSessionScopeFailure('workflow.run.start', {
            sessionId: target.address.sessionId, serverId: target.address.serverId,
          }, controller.principal.kind === 'session' ? { ...context, surface: 'agent' } : context, { sessionId: 'current_session' }, {
            resolveAgentStartContext: deps.resolveAgentStartContext,
            sessionList: deps.sessionList ?? (async () => { throw new Error('session_scope_unavailable'); }),
            sessionRead: deps.sessionRead,
            resolveServerProfileScopeId: deps.resolveServerProfileScopeId,
          }, undefined, undefined, workflowStartSessionScope);
          return failure === null;
        },
      } };
      let reportPolicy: FollowPolicyV1 | undefined;
      if (resultDelivery?.kind === 'originating_session') {
        if (!deps.resolveRunReportPolicy) throw workflowError('content_unavailable');
        const resolvedReportPolicy = await deps.resolveRunReportPolicy(args);
        try {
          reportPolicy = FollowPolicyV1Schema.parse(resolvedReportPolicy);
        } catch {
          args.context.signal?.throwIfAborted();
          throw workflowError('content_unavailable');
        }
      }
      const callerAuthorization = args.context.externalActionExecutionAuthorization;
      const callerBinding = callerAuthorization?.binding;
      const requesterAccount = callerAuthorization?.requesterAccountProjection;
      const requesterAccountId = callerBinding ? readAuthenticatedActionRequesterAccountIdV1(callerBinding) : null;
      const directPersonSurface = args.context.surface === 'ui'
        ? isHomeKeptRunStartV1(callerBinding) || args.context.authority === 'present_user' && callerBinding && 'authentication' in callerBinding
          && callerBinding.authentication.kind === 'account'
        : args.context.surface === 'cli' && !args.context.sessionInputSource
          && !args.context.causalPermissionAuthority && !args.context.rpcSessionAuthorization;
      // Only the receiving host's privately admitted Account custody can stamp a
      // direct person. The worker bearer, Run owner and public inputs cannot.
      // A plugin's Action that a person ran starts the Run for that person; it stays the plugin's call.
      const personPluginStart = args.context.surface === 'plugin' && args.context.actionCaller?.kind === 'plugin'
        && resolveWorkflowRunStartedByForActionCallerV1(args.context.actionCaller) === 'user'
        && !args.context.sessionInputSource && !args.context.causalPermissionAuthority && !args.context.rpcSessionAuthorization;
      // The App sends the Action pressed on a plugin's page as one call; its page alone names the press, never an Action called in turn.
      const pageCaller = personPluginStart && args.context.actionCaller?.kind === 'plugin' ? args.context.actionCaller.initiatingCaller : undefined;
      const requestedActionId = pageCaller?.kind === 'plugin' && pageCaller.startedBy === 'user'
        ? ACTION_INVOKE_ACTION_ID_V1 : 'workflow.run.start';
      // For one Session the receiving host records that same press as the request behind the Run. Any other recorded request is another cause.
      const recordedRequest = args.context.actionRequestAttributionV1;
      const reviewRoot = reviewedRoot?.actionId === REVIEW_START_ACTION_ID_V1 || reviewedRoot?.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1;
      const recordsThisPress = (requestedActionId === ACTION_INVOKE_ACTION_ID_V1 || reviewRoot) && recordedRequest?.origin === null
        && requesterAccountId !== null && recordedRequest.requestRef === callerBinding?.requestId
        && recordedRequest.requester?.accountId === requesterAccountId
        && recordedRequest.requester.serverId === callerBinding.serverIdentityId;
      const directPerson = (!recordedRequest || recordsThisPress)
        && (directPersonSurface && args.context.actionCaller?.kind === 'host' || personPluginStart);
      const authenticatedStarter = directPerson
        ? callerBinding?.actionId === (combined?.parent.actionId ?? reviewedRoot?.actionId ?? requestedActionId)
        && 'authentication' in callerBinding
        && requesterAccountId
        && !callerBinding.sessionActionOrigin && !callerBinding.workflowActionOrigin
        && requesterAccount?.accountId === requesterAccountId
        && await requesterAccount.isCurrent()
        ? { requestRef: callerBinding.requestId,
          requester: { serverId: callerBinding.serverIdentityId, accountId: requesterAccountId } }
        : !callerAuthorization ? await deps.resolveLocalAuthenticatedStarter?.(args.context) : undefined
        : undefined;
      const reviewChild = reviewRoot && args.context.actionCaller?.kind === 'workflowRun' ? args.context.actionCaller : undefined;
      const reviewChildStarter = reviewChild?.authenticatedStarterV1
        && reviewChild.authenticatedStarterV1.requester.accountId === args.context.runtimeAccountId
        && reviewChild.authenticatedStarterV1.requester.serverId === (args.context.serverIdentityId ?? args.context.serverId)
        ? reviewChild : undefined;
      // The generated inline Review cannot gain the owner's step exceptions by dropping its parent's source.
      if (source.kind === 'inline' && (reviewChild && !reviewChild.stepSavedByOwner || rebuiltRound?.sourceSavedBy === null)) {
        source = { ...source, sourceSavedBy: null };
      }
      const runStarter = authenticatedStarter ?? reviewChildStarter?.authenticatedStarterV1;
      const runStarterSurface = reviewChildStarter?.authenticatedStarterPolicySurface ?? args.context.surface;
      let replaySnapshot = replaySource?.accepted;
      const agentEditedSteps = seededSource !== undefined && inputSource.kind === 'inline' && usesAgentApprovalDefault(args.context)
        && !matchesWorkflowAcceptedDefinitionV1(seededSource.accepted.authoredDefinition, normalizedInline);
      // A Run started again keeps what was chosen for its trigger. That choice was for the steps that ran, so with
      // steps an Agent brings along it can only still ask.
      const previousSource = previousOrigin?.actionPolicy?.approvalProfileSource;
      const triggerPolicy = previousOrigin?.actionPolicy && (previousSource === 'trigger' || previousSource === 'outside_start')
        && (!agentEditedSteps || isExternalRestrictedApprovalProfileIdV1(previousOrigin.actionPolicy.approvalProfileId))
        ? previousOrigin.actionPolicy : undefined;
      const triggerAsks = args.context.workflowTriggerAsk === true || (!authenticatedStarter && previousOrigin?.triggerAsks === true);
      const { approvalProfileId } = triggerPolicy ?? args.context;
      const approvalProfileSource = triggerPolicy ? previousSource : args.context.workflowApprovalProfileSource;
      const approvalProfileTeamOrGroupDerived = triggerPolicy ? undefined : args.context.approvalProfileTeamOrGroupDerived;
      if (replaySnapshot) {
        // A new Run reuses the frozen program, not its previous
        // requester. Retain the origin location without editing the prior Run.
        const { actionRequestAttributionV1: _priorCause, authenticatedStarterV1: _priorStarter, executionRunStarter: _priorRunStarter,
          startApprovedBy: _priorApproval, invokedByOwner: _priorPress, outsideStartSourceKind: _priorOutsideStart, newSessionApprovalProfileId: _priorSessionDefault,
          reviewRoundAdmitted, reviewImproveSource: _previousImproveSource, triggerAsks: _priorTriggerAsks, ...origin } = replaySnapshot.origin ?? { kind: 'direct' as const };
        const { approvalProfileId: _priorProfile, approvalProfileSource: _priorProfileSource,
          approvalProfileTeamOrGroupDerived: _priorDerivedProfile, ...actionPolicy } = origin.actionPolicy
          ?? { authority: args.context.authority ?? 'account_automation' as const };
        const { executionSeed: _priorSeed, ...base } = 'executionSeed' in replaySnapshot ? replaySnapshot : { ...replaySnapshot, executionSeed: undefined };
        replaySnapshot = { ...base, ...(replacementTarget ? {
          machineId: preparedWorkspace.workspaceTarget.project.machineId, workspaceTarget: preparedWorkspace.workspaceTarget,
        } : {}), origin: { ...origin,
          ...(triggerAsks ? { triggerAsks: true as const } : {}),
          ...(executionRunStarter ? { executionRunStarter } : {}),
          ...(reviewImproveSource ? { reviewImproveSource } : {}),
          ...(reviewRoundAdmitted && startsAnotherRound && (input.inputs === undefined
            || sameStrictJsonValue(input.inputs, replaySnapshot.inputs)) ? { reviewRoundAdmitted } : {}),
          actionPolicy: { ...actionPolicy,
            // A person who starts it again brings the approvals they chose for where they press.
            ...(authenticatedStarter && args.context.surface ? { surface: args.context.surface } : {}),
            ...(authenticatedStarter && args.context.actionsSettings ? { actionsSettings: args.context.actionsSettings } : {}),
            ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
            ...(approvalProfileId === undefined || approvalProfileSource === undefined ? {} : { approvalProfileSource }),
            ...(approvalProfileTeamOrGroupDerived === undefined ? {} : { approvalProfileTeamOrGroupDerived }) },
          ...(authenticatedStarter ? { authenticatedStarterV1: authenticatedStarter } : {}),
          ...(args.context.actionRequestAttributionV1 ? { actionRequestAttributionV1: args.context.actionRequestAttributionV1 } : {}) } };
      }
      const originActionsSettings = args.context.actionsSettings ? { ...args.context.actionsSettings } : undefined;
      const reviewRequest = reviewedRoot?.actionId === REVIEW_START_ACTION_ID_V1
        ? ReviewStartInputSchema.safeParse(resolvedInputs.reviewInput) : undefined;
      const correctionStepIds = rebuiltRound ? rebuiltRound.correctionStepIds
        : source.kind === 'inline' && reviewedRoot?.actionId === REVIEW_START_ACTION_ID_V1
          ? workflowReviewCorrectionStepIds : undefined;
      const reviewRoundAdmitted = rebuiltRound?.reviewRoundAdmitted
        || reviewRequest?.success && (reviewRequest.data.subject !== undefined
          || reviewTryItReviewerIdsForStartV1(reviewRequest.data).length > 0);
      const personAdmittedShellCommand = readApprovingAccountId(args.context, combined?.parent ?? args) === accountId
        || !combined && !reviewedRoot && directPersonSurface && args.context.authority === 'present_user'
          && !args.context.externalActionCredential && authenticatedStarter?.requester.accountId === accountId;
      // A replay, a tested step and selected tests run only part of these steps, so nothing here is sure to be refused.
      const startIssues = replaySource || reviewedSnapshot || executionSeed || testSelection ? [] : readWorkflowStartIssuesV1(definition);
      const refusedStepId = startIssues[0]?.blockId;
      if (refusedStepId !== undefined) {
        const blockTitle = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))
          .find(block => block.id === refusedStepId)?.name?.trim();
        throw createActionExecuteFailureError({ ok: false, effectAttempted: false, errorCode: 'invalid_input', error: startIssues[0]!.message,
          details: { blockId: refusedStepId, ...(blockTitle ? { blockTitle } : {}), issues: startIssues } });
      }
      // Profile bodies remain in the held Artifact catalog, never frozen Run rules.
      let replayRepository: Promise<WorkflowRepositoryRunSourceV1 | undefined> | undefined;
      const readReplayRepository = () => replayRepository ??= (async () => {
        const { project, sessionPlacement } = preparedWorkspace.workspaceTarget;
        // A replay reads its resolved checkout, without opening a fresh Pool checkout or copying a preset's files.
        const admitted = await admitWorkspace({
          ...project, ...(sessionPlacement?.kind === 'in_place' ? { sessionPlacement } : {}),
        }, true);
        return admitted?.openRepository?.(ingressContext);
      })();
      const materialized = await measureActionStartPhaseV1(args.context, 'workflow_materialization',
        () => materializeWorkflowAcceptedSnapshotV1({
        definition, definitionValidation, ...materialization,
        ...(approvalOnly || personAdmittedShellCommand ? { allowsSuppliedShellCommand: true as const } : {}),
        ...(proposal ? { originalProposalInputs: originalStartInputs ?? {} } : {}),
        ...(reviewedSnapshot ? { replay: { snapshot: reviewedSnapshot, reviewedStart: true as const } } : {}),
        holdsOnlyRunKey: 'heldRun' in enc && enc.heldRun !== undefined,
        ...(ingressContext ? { ingressContext } : {}),
        roleOverrides,
        requestSettings: input.settings,
        ...(executionSeed?.kind === 'test_step' ? { testStepPath: executionSeed.fromOccurrencePath } : {}),
        ...(recordedTriggerEventValues === undefined ? {} : { recordedTriggerEventValues }),
        ...(replaySnapshot && replayRequest ? { replay: { snapshot: replaySnapshot, reviewScope: replayRequest.scope,
          anotherRound: startsAnotherRound,
          ...(replayRequest.agentOverride ? { agentOverride: replayRequest.agentOverride } : {}) } } : {}),
        admission: workflowStartAdmission(args.context, source, projectTarget, originSessionId, readAgentStartContext,
          reviewedSnapshot?.workCapacityShareV1 ?? args.context.approvedActionReplay?.workflowRunWorkCapacityShareV1
            ?? args.context.workflowRunWorkCapacityShareV1),
        context: {
        actionCaller: args.context.actionCaller ?? { kind: 'host' },
        ...(metadata ? { metadata } : {}), source, inputs: resolvedInputs, machineId: projectTarget.machineId,
        ...(testSelection ? { testSelection } : {}),
        ...(keepPassedTestFilms ? { keepPassedTestFilms } : {}),
        ...(subject === undefined ? {} : { subject }),
        executionTarget,
        workspaceTarget: { ...preparedWorkspace.workspaceTarget, ...(newSessionPlacement ? { newSessionPlacement } : {}) },
        origin: { kind: 'direct', ...(originSessionId ? { originSessionId } : {}),
          ...(triggerAsks ? { triggerAsks: true as const } : {}),
          ...(executionRunStarter ? { executionRunStarter } : {}),
          ...(reviewRoundAdmitted ? { reviewRoundAdmitted: true as const } : {}),
          ...(reviewImproveSource ? { reviewImproveSource } : {}),
          ...(correctionStepIds ? { reviewCorrectionStepIds: [...correctionStepIds] } : {}),
          ...(discussionOrigin ? { discussion: discussionOrigin } : {}),
          ...(runStarter ? { authenticatedStarterV1: runStarter } : {}),
          actionPolicy: { ...(runStarterSurface ? { surface: runStarterSurface } : {}),
            authority: args.context.authority ?? 'account_automation',
            ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
            ...(approvalProfileId === undefined || approvalProfileSource === undefined ? {} : { approvalProfileSource }),
            ...(approvalProfileTeamOrGroupDerived === undefined ? {} : { approvalProfileTeamOrGroupDerived }),
            ...(originActionsSettings ? { actionsSettings: originActionsSettings } : {}),
            ...(args.context.pressedWorkflowApprovalProfiles?.length
              ? { pressedWorkflowApprovalProfiles: [...args.context.pressedWorkflowApprovalProfiles] } : {}) },
          ...(args.context.actionRequestAttributionV1 ? { actionRequestAttributionV1: args.context.actionRequestAttributionV1 } : {}) },
        authorization: { principal: controller.principal,
          ...('externalActionExecutionAuthorization' in controller ? {
            externalActionExecutionAuthorization: controller.externalActionExecutionAuthorization,
            ...('reviewedChild' in controller ? { reviewedChild: controller.reviewedChild } : {}),
          } : {}),
          ...('sourceAuthority' in controller ? { sourceAuthority: controller.sourceAuthority } : {}) },
        ...(resultDelivery?.kind === 'originating_session' && originSessionId ? {
          resultDelivery: {
            kind: 'originating_session',
            originSessionId,
            reportPolicy,
          },
        } : {}),
        ...(resultDelivery?.kind === 'originating_discussion' && discussionOrigin ? {
          resultDelivery: { kind: 'originating_discussion', ...discussionOrigin },
        } : {}),
        },
      }));
      if (!materialized.ok) {
        if (proposal && materialized.error.code === 'invalid_input' && 'issues' in materialized.error
          && materialized.error.issues?.some(issue => issue.path.startsWith('/inputs/'))) {
          throw invalidWorkflowProposalInput(materialized.error);
        }
        if (materialized.error.code === 'target_unavailable' && 'reason' in materialized.error)
          args.context.recordActionStartDiagnostic?.({ phase: 'workflow_materialization', refusalReason: materialized.error.reason });
        throw createActionExecuteFailureError({ ok: false, effectAttempted: false,
          errorCode: materialized.error.code,
          error: materialized.error.code === 'role_policy_unenforceable' || materialized.error.code === 'review_fix_requires_workspace_writes'
            ? readWorkflowOperationProblemCopyV1(materialized.error.code).text : materialized.error.code,
          details: materialized.error });
      }
      // A step that would be refused refuses the start, before the steps ahead of it do half the work. An Action whose
      // answer depends on its input is asked only when that input is already known; the step itself asks it otherwise.
      for (const { kind, actionId, actionInput } of materialized.snapshot.materializedLeaves) {
        const action = kind === 'action' ? ActionIdSchema.safeParse(actionId).data : undefined;
        if (!action || (typeof getActionSpec(action).changesAccount === 'function'
          && (actionInput === undefined || hasUnresolvedWorkflowValueV1(actionInput)))) continue;
        const refusal = readActionAccountChangeRefusalV1(action, actionInput, args.context);
        if (refusal) throw createActionExecuteFailureError({ ...refusal, effectAttempted: false });
      }
      // An installed plugin's Action says so in its declaration; one that decides by its input answers in the step.
      const contributedRefusal = readAccountChangeRefusalV1(args.context);
      const contributedIds = contributedRefusal ? new Set(materialized.snapshot.materializedLeaves.flatMap(leaf => {
        const identity = leaf.kind === 'action' && leaf.actionId ? parseQualifiedPluginActionId(leaf.actionId) : null;
        return identity ? [formatQualifiedPluginActionId(identity)] : [];
      })) : [];
      for (const id of contributedIds) {
        const definition = (await deps.listContributedActionDefinitions?.({ id }, args.context))?.[0];
        if (contributedRefusal && definition && pluginActionDeclarationAlwaysNeedsAccountOwner(definition)) {
          throw createActionExecuteFailureError({ ...contributedRefusal, effectAttempted: false });
        }
      }
      // A reused answer must come from the same effective Role, including saved Role choices.
      if (occurrenceReplay && openedSeed && seededSource) {
        const { snapshot } = materialized;
        const rows = new Map(openedSeed.facts.map(fact =>
          [fact.index.id, projectWorkflowSeedInvocationBindingV1(fact, openedSeed.seededFromRunId)]));
        for (const invocation of rows.values()) {
          if (invocation.progress.result === undefined) continue;
          const structure = await resolveWorkflowInvocationStructureV1({ definition: openedSeed.definition,
            frozenChildren: openedSeed.frozenChildren, inputs: openedSeed.inputs, invocation,
            readInvocation: async id => rows.get(id), keyOfInvocation: row => row.index.id });
          if (!structure) throw workflowError('workflow_seed_cut_invalid');
          const selections = [seededSource.accepted, snapshot].map(accepted => {
            const leaf = accepted.materializedLeaves.find(leaf => leaf.sourceKey === structure.sourceKey && leaf.blockId === structure.leaf.id);
            const edit = accepted === seededSource.accepted ? editedSeedLeaves.get(invocation.index.id) : undefined;
            return { leaf: leaf && edit ? projectWorkflowRunEditedLeafV1(leaf, edit) : leaf,
              inputs: structure.sourceKey === '$root' ? accepted.inputs : structure.inputs };
          });
          // A conditional step can lose its Agent after its answer was saved. Replay does not run it again.
          if (selections.some(({ leaf }) => leaf?.unavailableEngine)) continue;
          const [earlier, next] = selections.map(({ leaf, inputs }) => {
            const role = leaf && resolveWorkflowAcceptedStepSelectionV1(leaf, structure.frame.item?.value, inputs).role;
            return role && { ...role, changedAt: undefined };
          });
          if (!sameStrictJsonValue(earlier, next, { omitUndefinedObjectMembers: true })) {
            throw workflowError('workflow_seed_cut_invalid', undefined,
              'The changed Role choices apply to a step before this one. Start again from that step or from the beginning.');
          }
        }
      }
      const reviewedFiles = await Promise.all(repositoryFiles.values());
      // On the person's own computer an Agent starts with that computer's sign-in. The steps of a Workflow they saved are
      // theirs, and so are the fields they declared in it. Steps or role changes that a limited token brings along could
      // make the Agent do more than the token may, so say so now instead of in the failed Run.
      const startsPersonsOwnSteps = rawSource.kind !== 'inline' && !input.roleOverrides?.length
        && reviewedFiles.every(file => file.consent === 'trusted');
      if (callerBinding && !('authentication' in callerBinding) && callerBinding.accountId === callerBinding.custodianAccountId
        && isApiTokenGrantRestrictedV1(callerBinding.grant) && (callerBinding.grant.oauth !== undefined || !startsPersonsOwnSteps)
        && materialized.snapshot.materializedLeaves.some(workflowStepStartsAgentV1)) {
        throw createActionExecuteFailureError({ ok: false, effectAttempted: false,
          errorCode: 'credential_scope_denied',
          error: "A limited API token can start an Agent on your own computer only from a Workflow you saved, without steps or role changes of its own. Use a full-access token for this Workflow.",
          details: { reason: 'run_agent_start_not_granted' satisfies ApiTokenGrantDenialReasonV1 } });
      }
      // A file nobody approved is what the starter could have sent inline, and gets the same answer.
      for (const { consent, document } of reviewedFiles) {
        const refusal = consent === 'trusted' ? null
          : readActionAccountChangeRefusalV1(args.actionId, { source: { definition: document.definition } }, args.context);
        if (refusal) throw createActionExecuteFailureError({ ...refusal, effectAttempted: false });
      }
      const repositoryDigests = reviewedFiles.length > 0
        ? Object.fromEntries(reviewedFiles.map(file => [file.workflow, file.digest])) : (reviewedSnapshot ?? replaySnapshot)?.repositoryDigests;
      let snapshot = { ...materialized.snapshot, ...(repositoryDigests ? { repositoryDigests } : {}),
        ...(approvedSessionAsked ? { startedBy: 'agent' as const } : {}),
        ...(executionSeed ? { executionSeed } : {}),
        ...(openedSeed?.triggerEventValues === undefined ? {} : { triggerEventValues: openedSeed.triggerEventValues }) };
      const priorRepositoryApproval = replaySource?.accepted.source.kind === 'repo'
        ? replaySource.accepted.source.versionApproval : undefined;
      const directRepositoryStarter = source.kind === 'repo' && authenticatedStarter?.requester.accountId === accountId;
      const repositoryVersionTrusted = directRepositoryStarter
        && (reviewedFiles.length > 0 && reviewedFiles.every(file => file.consent === 'trusted')
          || (priorRepositoryApproval !== undefined
            && (priorRepositoryApproval.kind === 'start' || priorRepositoryApproval.kind === 'schedule')
            && priorRepositoryApproval.accountId === accountId));
      if (rawSource.kind === 'repo' && rawSource.locatorRepairDigests
        && !matchesRepositoryDigests(snapshot, rawSource.locatorRepairDigests)) {
        throw workflowError('currentness_conflict');
      }
      if (priorSuite && input.inputs && directRepositoryStarter && snapshot.source.kind === 'repo' && snapshot.origin) {
        // The review carries only the earlier Run's admitted input names. Replay must not read it again.
        const inputNames = Object.keys(input.inputs).filter(name =>
          wasRepositoryInputApproved(priorSuite, accountId, name, snapshot.inputs[name]));
        if (inputNames.length > 0) {
          snapshot = { ...snapshot, origin: snapshot.origin,
            source: { ...snapshot.source, versionApproval: { kind: 'start', accountId, inputNames } } };
        }
      }
      const locatorRepairPrior = rawSource.kind === 'repo' && rawSource.locatorRepair && reviewedFiles.length === 1
        && reviewedFiles[0]?.workflow === rawSource.workflow && repositoryVersionTrusted
        && !openedSeed && !combined && !triggerAsks && !args.context.sessionInputSource && !args.context.causalPermissionAuthority
        && !args.context.approvedActionReplay && (isPresentUserHostInvocation(args.context)
          || isHomeAdmittedPresentUserHostInvocation(args.context, args.actionId))
        ? await readLocatorRepairInputApproval(input.runId, rawSource, snapshot, reviewedFiles[0].yaml, accountId, args.context) : undefined;
      const preparedRun = { kind: 'prepared' as const, snapshot,
        ...(locatorRepairPrior ? { locatorRepairPrior } : {}),
        ...(repositoryVersionTrusted ? { repositoryVersionTrusted: true as const } : {}),
        ...(materialized.hasSuppliedShellCommand && !personAdmittedShellCommand ? { suppliedShellCommandNeedsApproval: true as const } : {}) };
      if (noMatchingTests || !reviewedFiles.some(file => file.consent !== 'trusted')) return preparedRun;
      // The approved review replays this snapshot without another look at the computer.
      const missing = missingAgents?.refusal();
      if (missing) throw workflowStartRefusal('target_unavailable', missing);
      const trust = await (await repository)?.captureTrust?.();
      return { ...preparedRun,
        repositoryReview: { files: reviewedFiles, accepted: snapshot, ...(trust ? { trust } : {}) } };
    };
    const preparedStart: StartMaterialization = reviewedSnapshot && !proposal
      ? { kind: 'prepared', snapshot: reviewedSnapshot } : await materialize();
    if (preparedStart.kind === 'existing') return preparedStart.prepared;
    if (preparedStart.kind === 'cloud') return preparedStart.approval;
    if (preparedStart.kind === 'refused') {
      if (approvalOnly) return preparedStart.failure;
      throw createActionExecuteFailureError(preparedStart.failure);
    }
    const { snapshot, repositoryReview, repositoryVersionTrusted, suppliedShellCommandNeedsApproval, locatorRepairPrior } = preparedStart;
    const admittedCallerMode = readController().effectivePermissionMode;
    return { snapshot, ...(repositoryReview ? { repositoryReview } : {}),
      ...(suppliedShellCommandNeedsApproval ? { suppliedShellCommandNeedsApproval } : {}), execute: async context => {
      args = { ...args, context };
      context.signal?.throwIfAborted();
      if (repositoryReview || reviewedSources && !context.presentUserApproval
        || suppliedShellCommandNeedsApproval && readApprovingAccountId(context, combined?.parent ?? args) !== accountId) {
        throw workflowStartRefusal('approval_required');
      }
      const missing = await missingAgents?.install(context.signal);
      context.signal?.throwIfAborted();
      if (missing) throw workflowStartRefusal(missing.code, missing);
      // A Restricted start on another person's computer reads its own Run and the one it repeats, and changes no other.
      const rootBinding = context.externalActionExecutionAuthorization?.binding;
      const readsNamedRuns = rootBinding !== undefined && readsOnlyNamedContentV1(rootBinding);
      if (replaySource && !readsNamedRuns) await prepareRunRecipients(replayRequest!.runId, replaySource.enc,
        replaySource.snapshot.keyCensus, () => replaySource.accepted.visibleTeamId, context.signal);
      const retryBasis = input.testSelection?.kind === 'failed_in_run' ? (reviewedSnapshot ?? snapshot) : undefined;
      let accepted = snapshot;
      const origin = accepted.origin;
      if (retryBasis && accepted.source.kind === 'repo' && accepted.source.versionApproval && origin) {
        const { versionApproval: _priorInputApproval, ...source } = accepted.source;
        accepted = { ...accepted, origin, source };
      }
      const approvedByStarter = readApprovingAccountId(context, combined?.parent ?? args) === accountId;
      if (accepted.source.kind === 'repo' && origin && (repositoryVersionTrusted || (reviewedSources && approvedByStarter))) {
        // Repository bytes get their version decision from Project trust or the exact reviewed Start graph.
        if (accepted.repositoryDigests?.[accepted.source.workflow] === accepted.source.digest) {
          const isRepair = rawSource.kind === 'repo' && rawSource.locatorRepairDigests !== undefined;
          const authenticatedInputSource = accepted.startedBy !== 'agent'
            && origin.authenticatedStarterV1?.requester.accountId === accountId;
          const inputNames = accepted.authoredDefinition.inputs.filter(({ name, default: authoredDefault, defaultFrom }) => {
            if (isRepair) return locatorRepairPrior !== undefined && authenticatedInputSource
              && wasRepositoryInputApproved(locatorRepairPrior, accountId, name, accepted.inputs[name]);
            if (openedSeed) return false;
            if (replaySource) return authenticatedInputSource
              && wasRepositoryInputApproved(replaySource, accountId, name, accepted.inputs[name]);
            if (input.inputs && Object.hasOwn(input.inputs, name)) {
              return authenticatedInputSource && sameStrictJsonValue(input.inputs[name], accepted.inputs[name])
                && (!retryBasis || wasRepositoryInputApproved({ accountId, accepted: retryBasis }, accountId, name, accepted.inputs[name]));
            }
            return !defaultFrom && authoredDefault !== undefined && sameStrictJsonValue(authoredDefault, accepted.inputs[name]);
          }).map(({ name }) => name);
          accepted = { ...accepted, origin, source: { ...accepted.source, versionApproval: {
            kind: 'start' as const, accountId, ...(inputNames.length > 0 ? { inputNames } : {}),
          } } };
        }
      }
      if (accepted.origin && !accepted.origin.authenticatedStarterV1 && approvedByStarter) {
        let approvedGraph = true;
        const definition = selectedRepeat?.source.definition ?? replaySource?.accepted.authoredDefinition;
        if (definition && rawSource.kind === 'inline') {
          const submitted = normalizeWorkflowIngress(rawSource.definition, ingressContext);
          // Run again can send the same authored graph with its recorded step targets spelled out.
          if (submitted.kind !== 'parsed') approvedGraph = false;
          else {
            const program = omitWorkflowSavedFromV1(submitted.definition);
            approvedGraph = sameStrictJsonValue(omitWorkflowSavedFromV1(definition), program)
              || replaySource !== undefined && sameStrictJsonValue(
                prepareWorkflowRunStartV1({ definition: omitWorkflowSavedFromV1(definition), acceptedContext: replaySource.accepted }).definition,
                program);
          }
        }
        if (approvedGraph) accepted = { ...accepted, origin: { ...accepted.origin, startApprovedBy: { accountId } } };
      }
      // Only the exact witnessed parent review covers its materialized children.
      // Ordinary starts and unsupported deferred/live-only inputs keep per-child approval.
      if (combined || (args.context.presentUserApproval && accepted.source.kind !== 'repo')) {
        const steps = readWorkflowApprovedOperationLeaves(accepted).flatMap(({ leaf, step }) => {
          if (!proposal) return [step];
          const action = ActionIdSchema.safeParse(step.actionId);
          return action.success && readHostAdmittedReviewedChildPlanV1(context.hostReviewedChild, { action: action.data, role: leaf.blockId })
            ? [step] : [];
        });
        if (combined && steps.length === 0) throw workflowStartRefusal('approval_required');
        if (steps.length > 0) {
          try {
            accepted = await prepareWorkflowApprovedOperationSnapshot({ snapshot: accepted,
              parent: combined ? { actionId: combined.parent.actionId,
                input: WorkflowApprovedOperationV1Schema.shape.parent.shape.input.parse(combined.parent.input) }
                : { actionId: args.actionId, input: WorkflowApprovedOperationV1Schema.shape.parent.shape.input.parse(args.input) },
              steps, context: args.context });
          } catch (error) {
            if (combined || !(error instanceof Error && 'code' in error && error.code === 'approval_required')) throw error;
          }
        }
      }
      const discussionRound = readWorkflowDiscussionRoundBindingV1(accepted);
      if (!('origin' in accepted)) throw workflowStartRefusal('invalid_input');
      const startChoicesReceipt = 'heldRun' in enc && enc.heldRun.runId === input.runId
        ? enc.heldRun.birth.startChoicesReceipt : undefined;
      if (startChoicesReceipt) accepted = { ...accepted, startChoicesReceipt };
      if (!assertNonEscalatingPermissionMode({ requestedMode: accepted.authorization.admittedPermissionCeiling,
        callerMode: admittedCallerMode }).ok) throw workflowStartRefusal('run_access_denied');
      if (reviewedSources && !requesterConfirmation) await deps.approveRepositoryReview?.(reviewedSources, context);
      if (replaySource) {
        // Another person starting it again keeps the original Task, which their own `personal` address would not name.
        const subject = qualifyAcceptedRunSubject(replaySource.accepted, replaySource.accountId);
        if (!sameStrictJsonValue(qualifyAcceptedRunSubject(accepted, accountId), subject)) accepted = { ...accepted, subject };
        replayAccepted = accepted;
      }
      const sourceArtifactId = readWorkflowSourceDefinitionId(accepted.source)
        ?? (accepted.source.kind === 'inline' ? replaySource?.snapshot.run.sourceArtifactId : undefined) ?? null;
      if (!testStep && isMorningDigestWorkflowV1(accepted.authoredDefinition)) {
        const signal = args.context.signal;
        const morningDigestSpan = await readMorningDigestAdmissionSpanV1({
          // Without the list of earlier Runs, the digest covers its usual period.
          accountId, runId: input.runId, scope: { origin: 'direct', sourceArtifactId: readsNamedRuns ? null : sourceArtifactId },
          readPage: async request => deps.storage.execute({ operation: 'list', request,
            pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES }, signal ? { signal } : {}),
          isDigest: async runId => {
            try {
              const prior = await readAcceptedContent(runId, signal, undefined, undefined, { accountMadeOnly: true, accountEncryption: enc });
              return prior.accountId === accountId && 'morningDigestSpan' in prior.accepted && prior.accepted.morningDigestSpan !== undefined;
            } catch (error) {
              if (isNotFound(error)) return false;
              throw error;
            }
          },
        }).catch(translateStorageError);
        accepted = { ...accepted, morningDigestSpan };
      }
      // Only now are the replay's source audience and comparable accepted snapshot known.
      const replayDestination = enc.witness.mode === 'e2ee' && replaySource && fullReplay?.intent === 'another_round'
        ? await readEncryptedStartDestination(sourceArtifactId, accepted.machineId) : undefined;
      if (replayDestination?.existing) {
        const existing = await projectExisting(replayDestination.existing);
        return existing.execute(context);
      }
      const census = enc.witness.mode === 'e2ee'
        ? admissionCensus ?? replayDestination?.census ?? WorkflowRunRecipientCensusResponseV1Schema.parse(await deps.storage.execute({ operation: 'run-key.census',
          runId: input.runId, sourceArtifactId, ...(visibleTeamId !== undefined ? { visibleTeamId } : {}),
          ...(executionAdmission ? { executionAdmission } : {}) }, args.context.signal ? { signal: args.context.signal } : {}))
        : undefined;
      // A repeated Run stays with the Team its source names. That Team and the caller's own choice are this device's knowledge.
      const confirmedTeamId = await confirmWorkflowRunTeamV1({ census, workflowId: sourceArtifactId, signal: args.context.signal,
        named: testStep ? null : occurrenceReplay ? previous?.accepted.visibleTeamId : inputSource.kind === 'saved' || inputSource.kind === 'inline' && inputSource.visibleTeamId !== undefined
          ? inputSource.visibleTeamId : previous?.accepted.visibleTeamId,
        ...(deps.isWorkflowSharedWithTeam ? { isSharedWithTeam: deps.isWorkflowSharedWithTeam } : {}) });
      if (confirmedTeamId) accepted = { ...accepted, visibleTeamId: confirmedTeamId };
      const prepared = await prepareWorkflowRunDataKeyV1({ accountId, encryption: enc, ...(census ? { census } : {}),
        ...(confirmedTeamId ? { visibleTeamId: confirmedTeamId } : {}),
        homeId: context.serverIdentityId ?? await resolveCensusHome(census, args.context.signal), randomBytes: deps.randomBytes });
      const { acceptedEnvelope, displayEnvelope, hasCleanup, starterOrigin } = sealWorkflowRunAcceptedEnvelopesV1({
        ...sealMode({ witness: enc.witness, runCrypto: prepared.runCrypto }, deps.randomBytes),
        accountId, runId: input.runId, acceptedSnapshot: accepted,
      });
      const subjectIndex = await readSubjectIndex(qualifyAcceptedRunSubject(accepted, accountId), args.context);
      const requesterScope = { scopeId: input.runId, machineId: accepted.machineId };
      await deps.workflowRequesterCustody?.retain(requesterScope);
      let result: Readonly<Record<string, unknown>>;
      let releaseFollowUpContent: (() => void) | undefined;
      try {
        const callerAuthorization = context.externalActionExecutionAuthorization;
        const binding = callerAuthorization?.binding;
        releaseFollowUpContent = deps.keepRunFollowUpContent?.({ runId: input.runId, accepted,
          ...(callerAuthorization ? { authorization: callerAuthorization } : {}) });
        const grant = context.externalActionCredential?.grant ?? (binding && !('authentication' in binding) ? binding.grant : undefined);
        const lookupSource = accepted.source.kind === 'repo'
          && (enc.witness.mode === 'plain' || enc.material !== undefined)
          && (!binding || (binding.custodianAccountId === accountId && !isRestrictedWorkflowStartBindingV1(binding)))
          && (!grant || !isApiTokenGrantRestrictedV1(grant))
          ? projectRepositoryWorkflowLookupSourceV1(accepted.source) : undefined;
        const repositoryWorkflowLookupKey = lookupSource ? deriveAdmittedRepositoryWorkflowLookupKeyV1({ accountId,
          homeId: context.serverIdentityId ?? binding?.serverIdentityId ?? await deps.resolveSubjectServerId?.(context.signal),
        }, lookupSource, enc) : undefined;
        result = record(await deps.storage.execute({
          operation: 'admit', runId: input.runId, origin: projectAcceptedOrigin(accepted.origin), machineId: requesterScope.machineId,
          ...(input.observationComparison === undefined ? {} : { observationComparison: input.observationComparison }),
          ...(callerAuthorization && isRestrictedWorkflowStartBindingV1(callerAuthorization.binding) ? {
            pressedWorkflowStart: {
              v: callerAuthorization.v, token: callerAuthorization.token, binding: callerAuthorization.binding,
              ...(callerAuthorization.requesterAccountContext ? { requesterAccountContext: callerAuthorization.requesterAccountContext } : {}),
            },
            ...(context.pressedWorkflowEnvelope?.workflowRunProviderSignIns ? { pressedWorkflowEnvelope: context.pressedWorkflowEnvelope } : {}),
          } : {}),
          ...(subjectIndex === undefined ? {} : { subjectIndex }),
          ...(input.managedCreation ? { managedCreation: input.managedCreation } : {}),
          accountCurrentness: enc.witness, acceptedEnvelope, displayEnvelope, hasCleanup,
          ...(starterOrigin === undefined ? {} : { starterOrigin }),
          sourceArtifactId,
          ...(repositoryWorkflowLookupKey === undefined ? {} : { repositoryWorkflowLookupKey }),
          recipientKeyEnvelopes: prepared.recipientKeyEnvelopes,
          ...(census ? { visibleTeamId: census.visibleTeamId } : visibleTeamId !== undefined ? { visibleTeamId } : {}),
          ...(executionAdmission ? { executionAdmission } : {}),
          ...(accepted.resultDelivery ? { resultDelivery: { kind: accepted.resultDelivery.kind } } : {}),
          ...(discussionRound ? { discussionRoundPattern: discussionRound.pattern } : {}),
          ...(discussionOrigin ? { discussionTargetSessionIds: [...new Set(accepted.materializedLeaves
            .flatMap(listWorkflowAcceptedLeafSelectionsV1).flatMap(leaf => leaf.kind === 'step'
              && leaf.selection.conversation?.kind === 'existing_session' ? [leaf.selection.conversation.sessionId] : []))] } : {}),
        }, {
          ...(args.context.signal ? { signal: args.context.signal } : {}),
          publisherMachineId: requesterScope.machineId,
        }));
      } catch (error) {
        releaseFollowUpContent?.();
        const responseCode = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
        const errorCode = (error as { code?: unknown })?.code;
        if (responseCode === 'currentness_conflict' || errorCode === 'currentness_conflict') {
          // Another admission may have won the caller-allocated Run id race. The
          // accepted E2EE envelope is randomized, so only the Action host can
          // reopen the committed snapshot and compare semantic correspondence.
          const existing = await projectExisting().catch((rejoinError: unknown) => {
            if (!isNotFound(rejoinError)) throw rejoinError;
            // A stale admission can fail before creating any Run to rejoin.
            // Preserve the server's typed refusal in that case.
            return undefined;
          });
          if (existing) {
            const result = WorkflowActionOutputSchemasV1['workflow.run.start'].parse(await existing.execute(args.context));
            if (isTerminalAutomationRunStateV3(result.run.state) && result.run.workflowCustodyState !== 'pending') {
              await deps.workflowRequesterCustody?.retire(requesterScope, { signal: args.context.signal });
            }
            return result;
          }
        }
        // A lost reply may already have queued the Run. Only a received client
        // refusal proves there is no new admitted work needing this custody.
        if (isConfirmedActionWriteRefusal(error)) {
          await deps.workflowRequesterCustody?.retire(requesterScope, { signal: args.context.signal });
        }
        translateStorageError(error, { unconfirmedWrite: 'workflow_outcome_unresolved' });
      }
      if (result.kind !== 'created') releaseFollowUpContent?.();
      if (reviewedSources && requesterConfirmation) await deps.approveRepositoryReview?.(reviewedSources, context);
      const run = WorkflowRunSummaryV1Reader.parse(result.run);
      return WorkflowActionOutputSchemasV1['workflow.run.start'].parse({ run: { ...run,
        origin: projectAcceptedOrigin(accepted.origin, run.origin) }, admission: result.kind,
        ...(accepted.testSelection ? { testSelection: accepted.testSelection } : {}) });
    } };
  };
  const readStartPreparationFailure = (args: WorkflowActionExecuteArgs<'workflow.run.start'>, error: unknown): ActionExecuteFailure => {
    if (!args.context.approvedActionReplay?.workflowProposalInputs) throw error;
    args.context.signal?.throwIfAborted();
    if (error instanceof WorkflowInputErrorV1) {
      return invalidWorkflowProposalInput(error.details);
    }
    const failure = parseActionExecuteFailure(error) ?? normalizeWorkflowActionThrownError(error, undefined, true, args.actionId);
    return { ...failure, effectAttempted: false };
  };

  const start = async (args: WorkflowActionExecuteArgs<'workflow.run.start'>, ingressContext?: WorkflowIngressContextV1,
    combined?: WorkflowCombinedRunStartV1) => {
    const prepared = await prepareStart(args, ingressContext, combined).catch((error: unknown) => {
      throw createActionExecuteFailureError(readStartPreparationFailure(args, error));
    });
    return await prepared.execute(args.context);
  };

  /** Opens one row's private progress under its exact row binding. */
  const openProgress = (
    runId: string,
    index: WorkflowRunInvocationIndexV1,
    rawEnvelope: unknown,
    resolvedEncryption: Readonly<{ accountId: string; enc: WorkflowRunEncryptionV1 }>,
  ) => {
    const envelope = typeof rawEnvelope === 'string' ? parseWorkflowStoredContentEnvelopeV1(rawEnvelope) : null;
    const opened = envelope && openWorkflowProgressStoredEnvelopeV1({
      ...openMode(resolvedEncryption.enc),
      envelope,
      binding: {
        v: 1, purpose: 'invocation_progress', accountId: resolvedEncryption.accountId, runId,
        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
        memberOrdinal: index.memberOrdinal, attempt: index.attempt,
      },
    });
    if (!opened) throw workflowError('content_unavailable');
    if (opened.kind !== 'available') throw workflowError(workflowStoredContentReadErrorCodeV1(opened));
    const reason = workflowWaitDateSettlementReasonV1(index.lifecycle, opened.content.wait);
    return reason ? { ...opened.content, reason: { code: reason } } : opened.content;
  };

  /** The caller's device is the owner of the file-to-key mapping. */
  const prepareRepositoryWorkflowLookup = async (
    sources: readonly RepositoryWorkflowLookupSourceV1[], context: ActionExecutorContext,
  ) => {
    const { signal } = context;
    const homeId = context.serverIdentityId ?? context.externalActionExecutionAuthorization?.binding.serverIdentityId
      ?? await deps.resolveSubjectServerId?.(signal);
    const current = await readEncryption(signal);
    const account = current.witness.mode === 'plain' ? { mode: 'plain' as const } : { mode: 'e2ee' as const,
      ...('material' in current && current.material ? { contentRoot: current.material.material.contentRoot } : {}),
      ...('readPredecessorHistory' in current && current.readPredecessorHistory ? { readPredecessorHistory: current.readPredecessorHistory } : {}) };
    if (!homeId) return undefined;
    return await prepareRepositoryWorkflowRunLookupV1({ homeId, accountId: await deps.resolveAccountId(signal) }, sources, account);
  };

  const summarizeRepositoryWorkflows = async (
    sources: readonly RepositoryWorkflowLookupSourceV1[], context: ActionExecutorContext,
  ): Promise<RepositoryWorkflowRunSummariesResultV1> => {
    const { signal } = context;
    const lookup = await prepareRepositoryWorkflowLookup(sources, context);
    const lastRuns = new Map<string, RepositoryWorkflowRunSummariesResultV1['repositoryWorkflowSummaries'][number]['lastRun']>();
    if (lookup) {
      const { request } = lookup;
      let keys = request.repositoryWorkflowLookupKeys;
      while (keys.length > 0) {
        const page = readWorkflowRepositorySummaries.parse(await deps.storage.execute({
          operation: 'summaries', request: { ...request, repositoryWorkflowLookupKeys: keys },
          pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
        }, signal ? { signal } : {}));
        if (page.repositorySummaries.length === 0) throw workflowError('content_unavailable');
        for (const { repositoryWorkflowLookupKey, lastRun } of page.repositorySummaries) lastRuns.set(repositoryWorkflowLookupKey, lastRun);
        keys = page.remainingRepositoryWorkflowLookupKeys;
      }
    }
    return { repositoryWorkflowSummaries: sources.map((source, index) => {
      const key = lookup?.currentKeyBySourceIndex.get(index);
      return { ...source, lastRun: key && lastRuns.get(key) || null };
    }) };
  };

  const projectAddressedRunSummaries = async (raw: unknown, runIds: readonly string[], signal?: AbortSignal) => {
    const page = record(raw);
    const requested = new Set(runIds);
    const acceptedByRun = record(page.acceptedEnvelopesByRunId);
    const censusByRun = record(page.keyCensusByRunId);
    const rowsByRun = record(page.invocationProgressByRunId);
    let callerEncryption: Promise<WorkflowRunReadEncryptionV1> | undefined;
    const runSummaries = await Promise.all(answerReader(WorkflowRunListResultV1Schema.shape.runs).parse(page.runs).map(async run => {
      if (!requested.has(run.id)) throw workflowError('content_unavailable');
      const { id: runId } = run;
      const acceptedEnvelope = acceptedByRun[runId];
      if (acceptedEnvelope === undefined) return { runId };
      if (typeof acceptedEnvelope !== 'string') throw workflowError('content_unavailable');
      const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse(censusByRun[runId]);
      callerEncryption ??= readEncryption(signal);
      const resolved = await resolveRunContentKey(keyCensus, await callerEncryption, signal);
      if (resolved.kind !== 'available') throw workflowError(resolved.reason);
      const keys = { accountId: keyCensus.ownerAccountId, enc: resolved.encryption };
      const accepted = readStoredAcceptedContent(runId, { acceptedEnvelope, keyCensus }, keys.enc);
      const purpose = accepted.definition.purpose;
      if (!purpose) return { runId };
      const rows = rowsByRun[runId];
      if (!Array.isArray(rows)) throw workflowError('content_unavailable');
      type RetainedRow = Readonly<{ index: WorkflowRunInvocationIndexV1; contentEnvelope: unknown }>;
      const children = new Map<string | null, RetainedRow[]>();
      for (const rawRow of rows) {
        const row = record(rawRow);
        const index = WorkflowRunInvocationIndexV1Reader.parse(row.index);
        if (index.runId !== runId) throw workflowError('content_unavailable');
        const siblings = children.get(index.parentRecordId) ?? [];
        siblings.push({ index, contentEnvelope: row.contentEnvelope });
        children.set(index.parentRecordId, siblings);
      }
      type OpenedRow = RetainedRow & Readonly<{ progress: WorkflowProgressEnvelopeV1 }>;
      const opened = new Map<string, OpenedRow>();
      const openRow = (row: RetainedRow): OpenedRow => {
        const prior = opened.get(row.index.id);
        if (prior) return prior;
        const fact = { ...row, progress: openProgress(runId, row.index, row.contentEnvelope, keys) };
        opened.set(row.index.id, fact);
        return fact;
      };
      const roots = (children.get(null) ?? []).map(openRow);
      const finished = isTerminalAutomationRunStateV3(run.state);
      const locate = createWorkflowAuthoredOccurrenceLocatorV1(accepted.definition, accepted.frozenChildren);
      type FailedStep = NonNullable<ReturnType<typeof locate>> & Readonly<{ id: string; progress: WorkflowProgressEnvelopeV1 }>;
      const failureByRow = new Map<string, FailedStep | undefined>();
      // Reuse the same retained page and opened facts for the Run and its members.
      const firstFailedStep = (row: RetainedRow): FailedStep | undefined => {
        const { index } = row;
        if (index.lifecycle === 'superseded') return undefined;
        if (failureByRow.has(index.id)) return failureByRow.get(index.id);
        let first: FailedStep | undefined;
        if (index.lifecycle === 'failed') {
          const { progress } = openRow(row);
          const { blockKind, invocationPath } = progress;
          if (blockKind === 'step' || blockKind === 'action' || blockKind === 'code' || blockKind === 'wait') {
            const authored = locate(invocationPath);
            if (authored?.block.kind === blockKind && !authored.inCleanup) first = { ...authored, id: index.id, progress };
          }
        }
        for (const child of children.get(index.id) ?? []) {
          const failure = firstFailedStep(child);
          if (failure && (!first || compareWorkflowAuthoredOccurrenceOrderV1(failure.order, first.order) === 'before')) first = failure;
        }
        failureByRow.set(index.id, first);
        return first;
      };
      const summarize = (attempts: readonly OpenedRow[], settledRun?: typeof run) => {
        const { current, outcome, errorCode } = attempts.length || finished
          ? readWorkflowTestSettlementV1(attempts, settledRun) : {};
        const failed = outcome === 'failed' || outcome === 'not_set_up';
        const failedStep = failed && current ? firstFailedStep(current) : undefined;
        const failedStepTitle = failedStep?.block.name;
        const reason = failedStep?.progress.reason?.code;
        const repairable = failedStep && readWorkflowLocatorRepairTargetV1(accepted.definition, accepted.frozenChildren,
          failedStep.progress.invocationPath, reason);
        return { current: current?.index, summary: { outcome,
          ...(errorCode ? { errorCode } : {}), ...(failedStepTitle ? { failedStepTitle } : {}),
          ...(failedStep ? { failedStepInvocationId: failedStep.id } : {}),
          ...(repairable ? { missingControl: { locator: repairable.locator, ambiguous: reason === 'selector_ambiguous' } } : {}),
        } };
      };
      const { summary } = summarize(roots, finished ? run : undefined);
      const runFacts = { ...(finished && run.finishedAt ? { at: run.finishedAt } : {}),
        ...(run.origin.kind === 'automation' ? { origin: run.origin, ownerAccountId: run.ownerAccountId } : {}) };
      if (purpose === 'test') return { runId, purpose, ...summary, ...runFacts };

      type Scope = WorkflowInvocationPathV1['scope'];
      const pathKey = (blockId: string, scope: Scope) => JSON.stringify([blockId, scope.map(marker => marker.kind === 'iteration'
        ? [marker.kind, marker.blockId, marker.index] : marker.kind === 'branch'
          ? [marker.kind, marker.blockId, marker.branchId] : [marker.kind, marker.blockId])]);
      const occurrences = new Map<string, OpenedRow[]>();
      const iterations = new Map<string, Set<number>>();
      const pending = roots.map(root => root.index.id);
      for (const parentId of pending) {
        for (const row of children.get(parentId) ?? []) {
          const fact = openRow(row);
          const path = fact.progress.invocationPath;
          if (path.scope.some(marker => marker.kind === 'workflow')) continue;
          const authored = locate(path);
          if (!authored) continue;
          if (authored.block.kind === 'workflow') {
            const key = pathKey(path.blockId, path.scope);
            const attempts = occurrences.get(key) ?? [];
            attempts.push(fact);
            occurrences.set(key, attempts);
            // Failure handlers can contain other suite members. The child
            // Workflow body is used for failure details, never as suite member rows.
            if (!authored.block.onFailure?.steps?.length) continue;
          }
          const marker = path.scope.at(-1);
          if (fact.progress.frame && marker?.kind === 'iteration' && marker.blockId === path.blockId) {
            const key = pathKey(path.blockId, path.scope.slice(0, -1));
            const indices = iterations.get(key) ?? new Set<number>();
            indices.add(marker.index);
            iterations.set(key, indices);
          }
          pending.push(row.index.id);
        }
      }

      const memberResults: WorkflowSuiteMemberResultV1[] = [];
      const visit = (blocks: readonly WorkflowBlock[], scope: Scope) => {
        for (const block of blocks) {
          if (block.kind === 'workflow' && Object.hasOwn(accepted.frozenChildren, block.workflowRef)) {
            const attempts = occurrences.get(pathKey(block.id, scope)) ?? [];
            const { current, summary: member } = summarize(attempts);
            const at = current?.updatedAt ?? run.finishedAt;
            if (member.outcome && at) {
              const row = scope.flatMap(marker => marker.kind === 'iteration' ? [{ blockId: marker.blockId, index: marker.index }] : []);
              const location = 'frozenRepositoryTestSources' in accepted
                ? accepted.frozenRepositoryTestSources?.[block.workflowRef] : undefined;
              const checkout = location?.checkout;
              const repositorySource = location && checkout ? {
                ...(location.branch === undefined ? {} : { branch: location.branch }),
                checkout: { projectKey: checkout.projectKey,
                  workspace: { serverId: checkout.workspace.serverId, workspaceId: checkout.workspace.workspaceId } },
              } : undefined;
              memberResults.push({ workflowRef: block.workflowRef, ...(repositorySource ? { repositorySource } : {}),
                blockId: block.id, ...(row.length ? { row } : {}), ...member,
                outcome: member.outcome, ...(current ? { invocationId: current.id } : {}), at });
            }
          }
          if (block.kind === 'parallel') {
            for (const branch of block.branches) visit(branch.blocks, [...scope, { kind: 'branch', blockId: block.id, branchId: branch.id }]);
            continue;
          }
          if (block.kind === 'loop') {
            const indices = iterations.get(pathKey(block.id, scope));
            if (indices?.size) {
              for (const index of [...indices].sort((a, b) => a - b)) visit(block.body, [...scope, { kind: 'iteration', blockId: block.id, index }]);
            } else {
              visit(block.body, scope);
            }
            continue;
          }
          for (const list of workflowChildLists(block)) visit(list.blocks, scope);
        }
      };
      visit(workflowDefinitionInvocationBlocksV1(accepted.definition), []);
      const workspaceRefId = accepted.workspaceTarget?.project.workspaceRefId;
      return { runId, purpose, ...summary, ...runFacts, ...(workspaceRefId === undefined ? {} : { workspaceRefId }), memberResults };
    }));
    return WorkflowRunAddressedSummariesResultV1Schema.parse({ runSummaries, nextCursor: page.nextCursor });
  };

  /** The deterministic binder can open Inbox results. Agent inspection exposes only the invocation state. */
  const projectProgressForCaller = (progress: WorkflowProgressEnvelopeV1, context: ActionExecutorContext): WorkflowProgressEnvelopeV1 => {
    if (context.surface !== 'agent' && context.surface !== 'mcp' && context.actionCaller?.kind !== 'session') return progress;
    if (progress.execution?.kind !== 'action' || progress.execution.actionId !== TEST_INBOX_CODE_READ_ACTION_ID_V1) return progress;
    const { result: _result, execution, ...state } = progress;
    const { output: _output, ...correspondence } = execution;
    return { ...state, execution: correspondence };
  };

  type PriorInvocationRow = {
    accountId: string;
    enc: WorkflowRunEncryptionV1;
    index: ReturnType<typeof WorkflowRunInvocationIndexV1Reader.parse>;
    parentRevision: number;
    progress: WorkflowProgressEnvelopeV1;
    filmEnvelope?: unknown;
  };

  const readPriorProgress = async (
    runId: string,
    invocationId: string,
    resolvedEncryption: Readonly<{
      accountId: string;
      enc: WorkflowRunEncryptionV1;
    }>,
    signal?: AbortSignal,
    prefetched?: Promise<unknown>,
  ): Promise<PriorInvocationRow> => {
    const { accountId, enc } = resolvedEncryption;
    let detail: unknown;
    try {
      detail = await (prefetched ?? deps.storage.execute({ operation: 'invocations.get', runId, invocationId }, signal ? { signal } : {}));
    } catch (error) {
      translateStorageError(error);
    }
    const body = record(detail);
    const invocation = record(body.invocation);
    const index = WorkflowRunInvocationIndexV1Reader.parse(invocation.index);
    return {
      accountId,
      enc,
      index,
      parentRevision: readProgressParentRevision(invocation.parentRevision),
      progress: openProgress(runId, index, invocation.contentEnvelope, resolvedEncryption),
      filmEnvelope: invocation.filmEnvelope,
    };
  };

  const readAdmissionReview = async (runId: string, invocationId: string, signal?: AbortSignal, write?: true) => {
    let raw: unknown;
    try {
      raw = await deps.storage.execute({ operation: 'invocations.get', runId, invocationId }, signal ? { signal } : {});
    } catch (error) {
      translateStorageError(error);
    }
    const body = record(raw);
    const census = WorkflowRunRecipientCensusResponseV1Schema.parse(body.keyCensus);
    const exact = record(body.invocation);
    const index = WorkflowRunInvocationIndexV1Reader.parse(exact.index);
    if (census.runId !== runId || index.id !== invocationId || index.runId !== runId || typeof exact.contentEnvelope !== 'string')
      throw workflowError('content_unavailable');
    const key = await resolveRunContentKey(census, await (write ? encryption : readEncryption)(signal), signal, { write });
    if (key.kind !== 'available') throw workflowError(key.reason);
    const owner = { accountId: census.ownerAccountId, enc: key.encryption };
    const progress = openProgress(runId, index, exact.contentEnvelope, owner);
    if (!WorkflowPrAdmissionReviewFactsV1Schema.safeParse(progress.input).success) throw workflowError('content_unavailable');
    return { ...owner, index, progress, parentRevision: readProgressParentRevision(exact.parentRevision), census };
  };

  function readProgressParentRevision(value: unknown): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw workflowError('content_unavailable');
    return value;
  }

  // Reuse the same scoped graph shape whether read via full scan or targeted recovery lineage.
  type InvocationGraph = Map<string, PriorInvocationRow> & {
    currentParents: Map<string, string | null>;
    resolveInvocation?: (id: string) => Promise<PriorInvocationRow | undefined>;
  };

  // The same storage-side byte budget bounds the index and private progress sidecar together.
  const readRunInvocationProgressPage = async (
    runId: string,
    cursor: string | undefined,
    signal?: AbortSignal,
    filter?: Readonly<{
      parentRecordId?: string | null;
      memberOrdinal?: string;
      lifecycles?: readonly WorkflowInvocationLifecycleV1[];
      invocationIds?: readonly string[];
      indexOnly?: boolean;
      retainedHistory?: true;
    }>,
  ) => {
    try {
      return record(await deps.storage.execute({
        operation: 'invocations.list', runId, ...(filter?.indexOnly ? {} : { progressEnvelopes: true }),
        ...(filter?.retainedHistory ? { retainedHistory: true } : {}),
        ...(filter && Object.hasOwn(filter, 'parentRecordId') ? { parentRecordId: filter.parentRecordId } : {}),
        ...(filter?.memberOrdinal !== undefined ? { memberOrdinal: filter.memberOrdinal } : {}),
        ...(filter?.lifecycles !== undefined ? { lifecycles: filter.lifecycles } : {}),
        ...(filter?.invocationIds !== undefined ? { invocationIds: filter.invocationIds } : {}),
        ...(cursor ? { cursor } : {}),
        pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
      }, signal ? { signal } : {}));
    } catch (error) {
      translateStorageError(error);
    }
  };

  const readRecoveryProgress = async (
    runId: string,
    invocationIds: readonly string[],
    revision: number,
    encryption: Readonly<{ accountId: string; enc: WorkflowRunEncryptionV1 }>,
    signal?: AbortSignal,
  ): Promise<PriorInvocationRow[]> => {
    const remaining = new Set(invocationIds);
    const rows = new Map<string, PriorInvocationRow>();
    let cursor: string | undefined;
    do {
      const page = await readRunInvocationProgressPage(runId, cursor, signal, { invocationIds });
      if (!Array.isArray(page.invocations)) throw workflowError('content_unavailable');
      const parentRevision = readProgressParentRevision(page.parentRevision);
      if (parentRevision !== revision) throw workflowError('currentness_conflict');
      const envelopes = page.invocations.length ? record(page.progressEnvelopesByInvocationId) : {};
      for (const raw of page.invocations) {
        const index = WorkflowRunInvocationIndexV1Reader.parse(raw);
        if (index.runId !== runId || !remaining.delete(index.id)) throw workflowError('content_unavailable');
        rows.set(index.id, { ...encryption, index, parentRevision,
          progress: openProgress(runId, index, envelopes[index.id], encryption) });
      }
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
    } while (cursor);
    if (remaining.size > 0) throw workflowError('run_not_found');
    return invocationIds.map(id => rows.get(id)!);
  };

  const readPriorSuiteRetry = async (
    runId: string,
    source: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['source'],
    project: NonNullable<WorkflowMachineTarget['project']>,
    context: ActionExecutorContext,
  ) => {
    const display = retainedDisplay(context);
    const prior = await readAcceptedContent(runId, context.signal, undefined, undefined, {
      projectionOnly: true, display, ...(context.accountMadeRunContentOnly ? { accountMadeOnly: true } : {}),
    });
    const earlier = prior.accepted.source;
    const earlierProject = prior.accepted.workspaceTarget?.project;
    const definitionId = readWorkflowSourceDefinitionId(source);
    const sameSuite = definitionId !== undefined ? definitionId === readWorkflowSourceDefinitionId(earlier)
      : source.kind === 'repo' && earlier.kind === 'repo' && source.workflow === earlier.workflow
        && earlierProject !== undefined
        && (project.workspaceRefId !== undefined ? project.workspaceRefId === earlierProject.workspaceRefId
          : isAcceptedProjectPlace(normalizeProjectTargetForComparison(project, deps.normalizeAbsolutePath),
            normalizeProjectTargetForComparison(earlierProject, deps.normalizeAbsolutePath)));
    if (!sameSuite || prior.accepted.definition.purpose !== 'suite'
      || !isTerminalAutomationRunStateV3(prior.snapshot.run.state)) throw workflowError('invalid_input');
    const locate = createWorkflowSuiteTestLocatorV1(prior.accepted.definition);
    const graph = await readInvocationGraph(runId, prior, context.signal, undefined, display ? true : undefined);
    const failures: { test: WorkflowInvocationPathV1; workflowRef: string }[] = [];
    for (const id of graph.currentParents.keys()) {
      const row = graph.get(id)!;
      const path = row.progress.invocationPath;
      if (row.progress.blockKind !== 'workflow' || path.scope.some(marker => marker.kind === 'workflow')) continue;
      const authored = locate(path);
      if (!authored) continue;
      const outcome = readWorkflowTestOutcomeV1([row]);
      if (outcome === 'failed' || outcome === 'not_set_up') failures.push({ test: path, workflowRef: authored.workflowRef });
    }
    return { failures, accountId: prior.accountId, accepted: prior.accepted };
  };

  const readInvocationGraph = async (
    runId: string,
    resolvedEncryption: Readonly<{ accountId: string; enc: WorkflowRunEncryptionV1 }>,
    signal?: AbortSignal,
    seed?: PriorInvocationRow,
    retainedHistory?: true,
  ): Promise<InvocationGraph> => {
    const graph = new Map<string, PriorInvocationRow>();
    if (seed) graph.set(seed.index.id, seed);
    let cursor: string | undefined;
    do {
      const page = await readRunInvocationProgressPage(runId, cursor, signal, { retainedHistory });
      if (!Array.isArray(page.invocations)) throw workflowError('content_unavailable');
      const envelopes = page.invocations.length > 0 ? record(page.progressEnvelopesByInvocationId) : {};
      for (const raw of page.invocations) {
        const index = WorkflowRunInvocationIndexV1Reader.parse(raw);
        if (index.runId !== runId) throw workflowError('content_unavailable');
        const prior = graph.get(index.id);
        if (prior) {
          if (prior.index.lifecycle !== index.lifecycle || prior.index.contentRevision !== index.contentRevision) {
            throw workflowError('currentness_conflict');
          }
          continue;
        }
        graph.set(index.id, {
          accountId: resolvedEncryption.accountId,
          enc: resolvedEncryption.enc,
          index,
          parentRevision: readProgressParentRevision(page.parentRevision),
          progress: openProgress(runId, index, envelopes[index.id], resolvedEncryption),
        });
      }
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
    } while (cursor);
    return resolveCurrentInvocationGraph(graph);
  };

  const readSeedInvocationGraph = async (
    runId: string,
    attemptId: string,
    encryption: Readonly<{ accountId: string; enc: WorkflowRunEncryptionV1 }>,
    parallelFrameDepths: readonly boolean[],
    signal?: AbortSignal,
  ): Promise<InvocationGraph> => {
    const indexById = new Map<string, WorkflowRunInvocationIndexV1>();
    const indexPages: WorkflowRunInvocationIndexV1[][] = [];
    const children = new Map<string | null, WorkflowRunInvocationIndexV1[]>();
    let cursor: string | undefined;
    do {
      const page = await readRunInvocationProgressPage(runId, cursor, signal, { indexOnly: true });
      if (!Array.isArray(page.invocations)) throw workflowError('content_unavailable');
      const pageIndexes = page.invocations.map(raw => WorkflowRunInvocationIndexV1Reader.parse(raw));
      indexPages.push(pageIndexes);
      for (const index of pageIndexes) {
        if (index.runId !== runId) throw workflowError('content_unavailable');
        indexById.set(index.id, index);
        const members = children.get(index.parentRecordId) ?? [];
        members.push(index);
        children.set(index.parentRecordId, members);
      }
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
    } while (cursor);

    let index = indexById.get(attemptId);
    if (!index) throw workflowError('invalid_input');
    const cut: bigint[] = [];
    const seen = new Set<string>();
    for (;;) {
      if (seen.has(index.id)) throw workflowError('content_unavailable');
      seen.add(index.id);
      cut.push(BigInt(index.memberOrdinal));
      if (index.parentRecordId === null) break;
      index = indexById.get(index.parentRecordId);
      if (!index) throw workflowError('content_unavailable');
    }
    cut.reverse();

    // Keep preceding slots and all attempts of the enclosing slots. Recovered
    // parents may inherit members from an older attempt at the same address.
    const applicable = new Set<string>();
    const pending: Array<Readonly<{ parentId: string | null; cutDepth: number | null }>> = [{ parentId: null, cutDepth: 0 }];
    for (const { parentId, cutDepth } of pending) {
      const cutOrdinal = cutDepth === null ? undefined : cut[cutDepth];
      for (const member of children.get(parentId) ?? []) {
        const ordinal = BigInt(member.memberOrdinal);
        // Open sibling frame facts at a parallel cut even if authored later.
        // Descendants are needed only for a sibling whose effects already finished.
        const siblingFrame = cutDepth !== null && parallelFrameDepths[cutDepth] === true && ordinal !== cutOrdinal;
        if (!siblingFrame && cutOrdinal !== undefined && ordinal > cutOrdinal) continue;
        applicable.add(member.id);
        if (siblingFrame && member.lifecycle !== 'completed') continue;
        const nextDepth = cutOrdinal !== undefined && ordinal === cutOrdinal ? cutDepth! + 1 : null;
        if (nextDepth !== cut.length) pending.push({ parentId: member.id, cutDepth: nextDepth });
      }
    }

    const graph = new Map<string, PriorInvocationRow>();
    // Select only the cut's physical rows. The source index pages bound each ID
    // request, and the same storage pager bounds the private response bytes.
    for (const indexPage of indexPages) {
      const invocationIds = indexPage.filter(index => applicable.has(index.id)).map(index => index.id);
      if (invocationIds.length === 0) continue;
      const remaining = new Set(invocationIds);
      let progressCursor: string | undefined;
      do {
        const page = await readRunInvocationProgressPage(runId, progressCursor, signal, { invocationIds });
        if (!Array.isArray(page.invocations)) throw workflowError('content_unavailable');
        const envelopes = record(page.progressEnvelopesByInvocationId);
        const parentRevision = readProgressParentRevision(page.parentRevision);
        for (const raw of page.invocations) {
          const index = WorkflowRunInvocationIndexV1Reader.parse(raw);
          const expected = indexById.get(index.id);
          if (!expected || !remaining.delete(index.id) || index.runId !== runId
            || index.sequence !== expected.sequence || index.parentRecordId !== expected.parentRecordId
            || index.memberOrdinal !== expected.memberOrdinal || index.attempt !== expected.attempt
            || index.lifecycle !== expected.lifecycle || index.contentRevision !== expected.contentRevision) {
            throw workflowError('currentness_conflict');
          }
          graph.set(index.id, { ...encryption, index, parentRevision,
            progress: openProgress(runId, index, envelopes[index.id], encryption) });
        }
        progressCursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
      } while (progressCursor);
      if (remaining.size !== 0) throw workflowError('currentness_conflict');
    }
    return resolveCurrentInvocationGraph(graph);
  };

  const resolveCurrentInvocationGraph = async (graph: Map<string, PriorInvocationRow>): Promise<InvocationGraph> => {
    // Reuse the admitted graph: resolving effective ancestry adds no storage
    // reads and never rewrites an authenticated physical parent binding.
    const children = new Map<string | null, PriorInvocationRow[]>();
    const childrenByParentOrdinal = new Map<string, PriorInvocationRow[]>();
    for (const row of graph.values()) {
      const siblings = children.get(row.index.parentRecordId) ?? [];
      siblings.push(row);
      children.set(row.index.parentRecordId, siblings);
      const ordinalKey = `${row.index.parentRecordId ?? ''}\u0000${row.index.memberOrdinal}`;
      const byOrdinal = childrenByParentOrdinal.get(ordinalKey);
      if (byOrdinal) byOrdinal.push(row);
      else childrenByParentOrdinal.set(ordinalKey, [row]);
    }
    const roots = children.get(null) ?? [];
    const currentRoot = roots.reduce<PriorInvocationRow | undefined>((selected, row) => !selected
      || BigInt(row.index.attempt) > BigInt(selected.index.attempt) ? row : selected, undefined);
    const members = await readWorkflowInvocationMembersV1({
      parentRecordIds: [...children.keys()].filter(id => id !== null),
      readParent: async id => graph.get(id), readChildren: async parents => parents.flatMap(id => children.get(id) ?? []),
      indexOf: row => row.index,
    });
    const physicalMembers = new Set([...members].flatMap(([parentId, rows]) => rows
      .filter(row => row.index.parentRecordId === parentId).map(row => row.index.id)));
    const currentParents = new Map<string, string | null>();
    for (const row of graph.values()) {
      if (row.index.parentRecordId !== null && !physicalMembers.has(row.index.id)) continue;
      const ancestry = await readWorkflowCurrentInvocationAncestryV1({ invocation: row,
        currentRootRecordId: currentRoot?.index.id,
        readInvocation: async id => graph.get(id), readCurrentRoot: async () => currentRoot,
        readChildren: async (parents, ordinal) => parents.flatMap(id => childrenByParentOrdinal.get(`${id}\u0000${ordinal}`) ?? []) });
      if (ancestry?.at(-1)?.index.id === row.index.id && row.index.lifecycle !== 'superseded') {
        currentParents.set(row.index.id, ancestry.at(-2)?.index.id ?? null);
      }
    }
    return Object.assign(graph, { currentParents });
  };

  /** Read an exact invocation and its effective ancestry without paging unrelated history. */
  const createInvocationLineageReader = (
    runId: string,
    resolvedEncryption: Readonly<{ accountId: string; enc: WorkflowRunEncryptionV1 }>,
    signal?: AbortSignal,
    seed?: PriorInvocationRow,
  ) => {
    const graph = new Map<string, PriorInvocationRow>();
    if (seed) graph.set(seed.index.id, seed);

    const cacheRow = (
      index: WorkflowRunInvocationIndexV1,
      parentRevision: number,
      rawEnvelope: unknown,
    ): PriorInvocationRow => {
      const existing = graph.get(index.id);
      if (existing) {
        if (existing.index.lifecycle !== index.lifecycle || existing.index.contentRevision !== index.contentRevision) {
          throw workflowError('currentness_conflict');
        }
        return existing;
      }
      const opened: PriorInvocationRow = {
        accountId: resolvedEncryption.accountId,
        enc: resolvedEncryption.enc,
        index,
        parentRevision,
        progress: openProgress(runId, index, rawEnvelope, resolvedEncryption),
      };
      graph.set(index.id, opened);
      return opened;
    };

    const readRowById = async (id: string): Promise<PriorInvocationRow | undefined> => {
      const cached = graph.get(id);
      if (cached) return cached;
      let detail: unknown;
      try {
        detail = await deps.storage.execute(
          { operation: 'invocations.get', runId, invocationId: id },
          signal ? { signal } : {},
        );
      } catch (error) {
        if (isInvocationNotFound(error)) return undefined;
        translateStorageError(error);
      }
      const body = record(detail);
      const invocation = record(body.invocation);
      const index = WorkflowRunInvocationIndexV1Reader.parse(invocation.index);
      if (index.runId !== runId || index.id !== id) throw workflowError('content_unavailable');
      return cacheRow(index, readProgressParentRevision(invocation.parentRevision), invocation.contentEnvelope);
    };

    const readScopedInvocations = async (query: Readonly<{
      parentRecordId: string | null;
      memberOrdinal?: string;
      lifecycles?: readonly WorkflowInvocationLifecycleV1[];
    }>): Promise<readonly PriorInvocationRow[]> => {
      const newestByOrdinal = new Map<string, Readonly<{
        index: WorkflowRunInvocationIndexV1;
        parentRevision: number;
        rawEnvelope: unknown;
      }>>();
      let cursor: string | undefined;
      do {
        const page = await readRunInvocationProgressPage(runId, cursor, signal, query);
        if (!Array.isArray(page.invocations)) throw workflowError('content_unavailable');
        const envelopes = page.invocations.length > 0 ? record(page.progressEnvelopesByInvocationId) : {};
        const parentRevision = readProgressParentRevision(page.parentRevision);
        for (const raw of page.invocations) {
          const index = WorkflowRunInvocationIndexV1Reader.parse(raw);
          if (index.runId !== runId) throw workflowError('content_unavailable');
          if (index.parentRecordId !== query.parentRecordId) continue;
          if (query.memberOrdinal !== undefined && index.memberOrdinal !== query.memberOrdinal) continue;
          const previous = newestByOrdinal.get(index.memberOrdinal);
          if (!previous || BigInt(index.attempt) > BigInt(previous.index.attempt)) {
            newestByOrdinal.set(index.memberOrdinal, { index, parentRevision, rawEnvelope: envelopes[index.id] });
          }
        }
        cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
      } while (cursor);
      const lifecycleSet = query.lifecycles ? new Set<string>(query.lifecycles) : undefined;
      const result: PriorInvocationRow[] = [];
      for (const candidate of newestByOrdinal.values()) {
        if (lifecycleSet && !lifecycleSet.has(candidate.index.lifecycle)) continue;
        result.push(cacheRow(candidate.index, candidate.parentRevision, candidate.rawEnvelope));
      }
      return result;
    };

    let root: ReturnType<typeof readScopedInvocations> | undefined;
    const readCurrentAncestry = async (target: PriorInvocationRow) => {
      const [currentRoot] = await (root ??= readScopedInvocations({ parentRecordId: null, memberOrdinal: '0' }));
      const ancestry = await readWorkflowCurrentInvocationAncestryV1({
        invocation: target,
        currentRootRecordId: currentRoot?.index.id,
        readInvocation: readRowById,
        readCurrentRoot: async () => currentRoot,
        readChildren: async ([parentId], ordinal) =>
          parentId === undefined ? [] : readScopedInvocations({ parentRecordId: parentId, memberOrdinal: ordinal }),
      });
      if (!ancestry || ancestry.at(-1)?.index.id !== target.index.id || target.index.lifecycle === 'superseded') return undefined;
      // The ancestry resolver maps recovered parents to their effective children. A physical slot
      // along that route must still name its newest attempt.
      for (let i = 1; i < ancestry.length; i += 1) {
        const parent = ancestry[i - 1]!;
        const child = ancestry[i]!;
        if (child.index.parentRecordId !== parent.index.id) continue;
        const [latest] = await readScopedInvocations({ parentRecordId: parent.index.id, memberOrdinal: child.index.memberOrdinal });
        if (latest?.index.id !== child.index.id) return undefined;
      }
      return ancestry;
    };
    return { graph, readRowById, readScopedInvocations, readCurrentAncestry };
  };

  const readInvocationRecoveryLineage = async (
    runId: string,
    resolvedEncryption: Readonly<{ accountId: string; enc: WorkflowRunEncryptionV1 }>,
    seed: PriorInvocationRow,
    signal?: AbortSignal,
  ): Promise<InvocationGraph> => {
    const { graph, readRowById, readScopedInvocations, readCurrentAncestry } = createInvocationLineageReader(runId, resolvedEncryption, signal, seed);
    const currentParents = new Map<string, string | null>();
    const ancestry = await readCurrentAncestry(seed);
    if (!ancestry) return Object.assign(graph, { currentParents, resolveInvocation: readRowById });
    for (let i = 0; i < ancestry.length; i += 1) {
      currentParents.set(ancestry[i]!.index.id, i === 0 ? null : ancestry[i - 1]!.index.id);
    }

    const expandedContainers = new Set<string>();
    const queue = ancestry.filter((row) => row.progress.blockKind === 'parallel' || row.progress.blockKind === 'loop');
    while (queue.length > 0) {
      const container = queue.shift()!;
      if (expandedContainers.has(container.index.id)) continue;
      expandedContainers.add(container.index.id);
      const children = container.index.attempt === '0'
        ? await readScopedInvocations({
            parentRecordId: container.index.id,
            lifecycles: RECOVERY_CANDIDATE_LIFECYCLES,
          })
        : (await readWorkflowInvocationMembersV1({
            parentRecordIds: [container.index.id],
            readParent: readRowById,
            readChildren: async ([parentId]) =>
              parentId === undefined ? [] : readScopedInvocations({ parentRecordId: parentId }),
            indexOf: row => row.index,
          })).get(container.index.id) ?? [];
      for (const child of children) {
        if (!RECOVERY_CANDIDATE_LIFECYCLE_SET.has(child.index.lifecycle)) continue;
        currentParents.set(child.index.id, container.index.id);
        if (isStructuralRecoveryFrame(child.progress.blockKind)) {
          queue.push(child);
        }
      }
    }

    return Object.assign(graph, { currentParents, resolveInvocation: readRowById });
  };

  const isCurrentInvocation = (graph: InvocationGraph, target: PriorInvocationRow) =>
    graph.currentParents.has(target.index.id);

  const deriveRetryCausalSet = async (
    graph: Awaited<ReturnType<typeof readInvocationGraph>>,
    targetId: string,
    run: WorkflowRunSummaryV1,
    signal?: AbortSignal,
    workspaceRestore?: Readonly<{ kind: 'admit' | 'rejoin'; invocationIds: readonly string[] }>,
    observeCache?: Map<string, Promise<WorkflowInvocationRecoveryEvidence>>,
  ): Promise<WorkflowInvocationRecoveryAvailabilityV1['retry']> => {
    const unavailable = (reason: Exclude<WorkflowInvocationRecoveryAvailabilityV1['retry'], { kind: 'available' }>['reason']) =>
      ({ kind: 'unavailable' as const, reason });
    const target = graph.get(targetId);
    if (!target || (workspaceRestore?.kind !== 'rejoin' && !isCurrentInvocation(graph, target))) {
      return unavailable('invocation_not_recoverable');
    }
    const targets = new Set(workspaceRestore?.invocationIds ?? [targetId]);
    let parents = graph.currentParents;
    if (workspaceRestore?.kind === 'rejoin') {
      // Project the canonical current ancestry back through this recovery's
      // predecessor links, including members inherited from an older frame.
      // Storage assigns the transaction's replacements consecutive new sequences;
      // earlier completed/active recoveries retain their current identities.
      const start = [...graph.currentParents.keys()].reduce<bigint | undefined>((first, id) => {
        const row = graph.get(id)!;
        if (!targets.has(row.progress.previousAttemptRecordId ?? '')) return first;
        const sequence = BigInt(row.index.sequence);
        return first === undefined || sequence < first ? sequence : first;
      }, undefined);
      const originalId = (id: string) => {
        const row = graph.get(id)!;
        return start !== undefined && BigInt(row.index.sequence) >= start
          ? row.progress.previousAttemptRecordId ?? id : id;
      };
      parents = new Map([...graph.currentParents].map(([id, parentId]) => [
        originalId(id), parentId === null ? null : originalId(parentId),
      ]));
    }
    const ancestors = new Set<string>();
    for (let current: typeof target | undefined = workspaceRestore ? undefined : target; current;) {
      if (ancestors.has(current.index.id)) return unavailable('causal_set_requires_batch_review');
      ancestors.add(current.index.id);
      const parentId = parents.get(current.index.id);
      if (parentId === null) break;
      const parent = parentId === undefined ? undefined : graph.get(parentId);
      if (!parent) return unavailable('causal_set_requires_batch_review');
      current = parent;
    }
    const groupIds = new Set<string>();
    for (const row of graph.values()) {
      if (workspaceRestore || !isCurrentInvocation(graph, row)) continue;
      const code = row.progress.reason?.code;
      if (code === 'container_fail_stop') return unavailable('causal_set_requires_batch_review');
      if (!code?.startsWith('container_fail_stop:')) continue;
      const groupId = code.slice('container_fail_stop:'.length);
      const group = graph.get(groupId);
      if (!group || (group.progress.blockKind !== 'parallel' && group.progress.blockKind !== 'loop')) {
        return unavailable('causal_set_requires_batch_review');
      }
      if (ancestors.has(groupId)) groupIds.add(groupId);
    }
    const selected = new Set(targets);
    for (const row of graph.values()) {
      if (workspaceRestore) {
        if (row.index.lifecycle !== (workspaceRestore?.kind === 'rejoin' ? 'superseded' : 'needs_attention')
          || !isPreExecutionWorkspaceFailure(row.progress)) continue;
      } else if (!isCurrentInvocation(graph, row)) continue;
      // A stop request can race with successful completion. Its retained
      // causal reason is history, not permission to replay the successful leaf.
      if (row.index.lifecycle === 'completed' || row.index.lifecycle === 'skipped') continue;
      const code = row.progress.reason?.code;
      const groupId = code?.startsWith('container_fail_stop:')
        ? code.slice('container_fail_stop:'.length)
        : undefined;
      if (groupId && groupIds.has(groupId)) {
        selected.add(row.index.id);
        continue;
      }
      // The initiating failure may have its native failure reason rather than
      // the stop reason attached to cancelled siblings. Selecting a sibling
      // must recover that failure too, and must not overlook a still-active
      // member whose stop fact has not arrived yet.
      if (!workspaceRestore && !EXACT_RECOVERY_RETRY_LIFECYCLES.has(row.index.lifecycle)
        && !EXACT_RECOVERY_ACTIVE_LIFECYCLES.has(row.index.lifecycle)
        && row.progress.execution === undefined) continue;
      let parentId = parents.get(row.index.id);
      while (parentId != null) {
        if (workspaceRestore ? targets.has(parentId) : groupIds.has(parentId)) {
          selected.add(row.index.id);
          break;
        }
        parentId = parents.get(parentId);
      }
    }
    for (const seedId of workspaceRestore ? [] : [...selected]) {
      let current = graph.get(seedId);
      while (current) {
        // An independent failure replaces only its interrupted ancestry. A
        // healthy ancestor still owns the slot; replaying it is not causal.
        // Fail-stop groups retain their complete closure and eligibility check.
        if (groupIds.size === 0 && current.index.id !== seedId
          && !EXACT_RECOVERY_RETRY_LIFECYCLES.has(current.index.lifecycle)
          && !(current.index.lifecycle === 'needs_attention' && isStructuralRecoveryFrame(current.progress.blockKind))) break;
        selected.add(current.index.id);
        const parentId = parents.get(current.index.id);
        if (groupIds.has(current.index.id) || parentId === null) break;
        current = parentId === undefined ? undefined : graph.get(parentId);
        if (!current) return unavailable('causal_set_requires_batch_review');
      }
    }
    const rows = [...selected].map((id) => graph.get(id));
    if (rows.some((row) => !row)) return unavailable('causal_set_requires_batch_review');
    if (rows.some((row) => row!.index.lifecycle === 'cancel_requested')) return unavailable('stop_pending');
    if (rows.some((row) => workspaceRestore
      ? !targets.has(row!.index.id) && (row!.index.lifecycle !== (workspaceRestore.kind === 'rejoin' ? 'superseded' : 'needs_attention')
        || !isPreExecutionWorkspaceFailure(row!.progress))
      : !isRetryableInvocationState(row!.index, row!.progress))) {
      return unavailable('causal_set_requires_batch_review');
    }
    const observedRows = workspaceRestore ? [] : rows.filter((row): row is NonNullable<typeof row> => {
      if (!row) return false;
      const { blockKind, execution } = row.progress;
      return blockKind === 'step' || (execution?.kind === 'action'
        && isWorkflowExecutionRunStartAndWaitV1(execution.actionId, execution.input));
    });
    const evidence = await Promise.all(observedRows.map((row) => recoveryEvidence(run, row, signal, observeCache)));
    for (let i = 0; i < observedRows.length; i += 1) {
      const row = observedRows[i]!;
      const availability = deriveExactInvocationRecoveryAvailability({ run, index: row.index, progress: row.progress,
        evidence: evidence[i]!, current: isCurrentInvocation(graph, row) });
      if (availability.retry.kind !== 'available') return availability.retry;
    }
    const depth = (row: NonNullable<typeof rows[number]>): number => {
      let value = 0;
      let parentId = parents.get(row.index.id);
      const seen = new Set<string>();
      while (parentId != null && selected.has(parentId)) {
        if (seen.has(parentId)) return Number.MAX_SAFE_INTEGER;
        seen.add(parentId);
        value += 1;
        parentId = parents.get(parentId);
      }
      return value;
    };
    const ordered = rows.filter((row): row is NonNullable<typeof row> => row !== undefined)
      .sort((left, right) => {
        const depthOrder = depth(left) - depth(right);
        if (depthOrder !== 0) return depthOrder;
        const leftSequence = BigInt(left.index.sequence);
        const rightSequence = BigInt(right.index.sequence);
        return leftSequence < rightSequence ? -1 : leftSequence > rightSequence ? 1 : 0;
      });
    return { kind: 'available', causalInvocationIds: ordered.map((row) => row.index.id) };
  };

  const readRetainedSessionSelection = async (
    opened: OpenedWorkflowRunContent,
    prior: PriorInvocationRow,
    signal?: AbortSignal,
  ): Promise<WorkflowRetainedSessionRecoverySelection | undefined> => {
    const revision = Number(readWorkflowInvocationDefinitionPinV1(prior.progress, prior.index.lifecycle) ?? 0);
    const revisions = await readDefinitionHistory(opened, revision, signal);
    const checkpoint = openSnapshotCheckpoint({ ...opened, runId: prior.index.runId, checkpointEnvelope: opened.snapshot.checkpointEnvelope, signal });
    const resolved = await resolveWorkflowRunAdmittedLeafV1({
      ...opened.accepted, definition: opened.accepted.authoredDefinition, invocation: prior, revisions, keyOfInvocation: row => row.index.id,
      rootSequenceCursor: checkpoint?.frontier.sequenceCursor,
      readInvocation: id => readPriorProgress(prior.index.runId, id, opened, signal),
    });
    if (resolved?.leaf.kind !== 'step' || !resolved.materializedLeaf) return;
    const selected = prepareWorkflowAcceptedStepSelectionV1({
      leaf: resolved.materializedLeaf, defaults: resolved.definition.defaults, step: resolved.leaf.execution,
      frame: resolved.frame, itemValue: resolved.frame.item?.value, inputs: resolved.inputs,
    }).select('session');
    if (selected.executionTarget.kind !== 'session') return;
    return {
      execution: selected.selection, origin: 'origin' in opened.accepted ? opened.accepted.origin : undefined,
      toolFree: resolved.leaf.decisionMode !== undefined,
      keepSessionAgent: selected.selection.conversation?.kind === 'origin_session',
      discussionModel: selected.participant?.kind === 'model',
    };
  };

  const recoveryEvidence = async (
    run: WorkflowRunSummaryV1,
    prior: PriorInvocationRow,
    signal?: AbortSignal,
    observeCache?: Map<string, Promise<WorkflowInvocationRecoveryEvidence>>,
    opened?: OpenedWorkflowRunContent,
    includeRequesterFailureCause?: true,
  ): Promise<WorkflowInvocationRecoveryEvidence> => {
    // Structural frames do not own an executable input. Their replacement
    // eligibility is derived from the exact causal leaves below.
    // The workspace owner refuses before execution admission. Its retained
    // typed failure proves inactivity; absence of execution by itself does not.
    const codeFailureSettled = prior.index.lifecycle === 'failed' && prior.progress.blockKind === 'code'
      && isWorkflowCodeFailureSettledV1(prior.progress.reason?.code, prior.progress.reason?.failureCause);
    const execution = prior.progress.execution;
    // A settled graph save has no child execution to observe. Its next attempt
    // uses the same Run and logical invocation identity even if the reply was lost.
    const planSaveSettled = prior.index.lifecycle === 'failed' && prior.progress.blockKind === 'action'
      && execution?.kind === 'action' && execution.actionId === INTERNAL_TASK_CREATE_ACTION_ID_V1
      && InternalTaskWorkflowPlanCreateInputSchema.safeParse(execution.input).success;
    if (isStructuralRecoveryFrame(prior.progress.blockKind) || isPreExecutionWorkspaceFailure(prior.progress)
      || codeFailureSettled || planSaveSettled) {
      return { activity: 'not_active' as const, canReattach: false, canContinueConversation: false };
    }
    deps.assertCurrent?.();
    const cacheKey = `${run.id}\u0000${prior.index.id}\u0000${prior.index.attempt}\u0000${prior.index.contentRevision}`;
    let pending = observeCache?.get(cacheKey);
    if (!pending) {
      pending = Promise.resolve(
        deps.observeRecovery?.({ run, index: prior.index, progress: prior.progress,
          ...(includeRequesterFailureCause ? { includeRequesterFailureCause } : {}), ...(signal ? { signal } : {}),
          ...(prior.progress.blockKind === 'step' ? {
            readRetainedSessionSelection: async () => readRetainedSessionSelection(
              opened ?? await readAcceptedContent(run.id, signal), prior, signal),
          } : {}),
        })
          // Missing correspondence does not prove that admission never happened.
          // Account-only readers retain unknown activity until the execution owner
          // observes it, or an exact stopped-effects fact is already recorded.
          ?? { activity: prior.progress.uncertainPriorEffects?.activity === 'stopped' ? 'not_active' as const : 'unknown' as const,
            canReattach: false, canContinueConversation: false },
      );
      observeCache?.set(cacheKey, pending);
    }
    const evidence = await pending;
    deps.assertCurrent?.();
    // A Session's exact input ended with its Agent process. Its recorded stop
    // remains evidence for a fresh attempt even after the Session is unreachable.
    if (evidence.activity === 'unknown' && execution?.kind === 'session'
      && prior.progress.uncertainPriorEffects?.activity === 'stopped') {
      return { activity: 'not_active' as const, canReattach: false, canContinueConversation: false };
    }
    return evidence;
  };

  const resolveRestoreWorkspaces = async (opened: Awaited<ReturnType<typeof openAccepted>>,
    prior: PriorInvocationRow, signal?: AbortSignal): Promise<readonly WorkflowWorkspaceProgressV1[]> => {
    // A leaf's own correspondence is exact, including an inherited pair copied
    // at admission. Only an unmaterialized leaf needs its qualified frame root.
    if (prior.progress.blockKind !== 'workflow' && prior.progress.workspace?.descriptor) return [prior.progress.workspace];
    const structure = await resolveWorkflowInvocationStructureV1({ definition: opened.accepted.definition,
      frozenChildren: opened.accepted.frozenChildren, invocation: prior,
      includeStructuralFrames: true,
      keyOfInvocation: row => row.index.id,
      readInvocation: id => readPriorProgress(prior.index.runId, id, opened, signal) });
    if (!structure) return [];
    if (structure.leaf.kind === 'workflow') {
      // A frame can propagate either slot's failure. Restore verifies every
      // recorded generated slot, not a guessed failing slot or a new checkout.
      const project = prior.progress.container?.kind === 'body' ? prior.progress.container.frameProjectWorkspace : undefined;
      return [project, prior.progress.workspace].filter((workspace): workspace is WorkflowWorkspaceProgressV1 =>
        workspace !== undefined && workspace.creationIntent !== undefined);
    }
    const frozen = opened.accepted.materializedLeaves.find(leaf => leaf.sourceKey === structure.sourceKey
      && leaf.blockId === structure.leaf.id && leaf.kind === structure.leaf.kind);
    // Structural frames have no independent workspace selection; they share
    // the exact generated default owned by this frozen definition's root.
    const selection = frozen?.authoredWorkspace ?? { kind: 'inherit' as const };
    if (structure.definition.defaults.workspace?.kind !== 'new_worktree'
      || (selection.kind !== 'inherit'
        && !(selection.kind === 'new_worktree' && selection.source.kind === 'workflow'))) return [];
    const workspace = structure.rootConversationOwnerWorkspace;
    return workspace ? [workspace] : [];
  };

  const recoveryAvailability = async (run: WorkflowRunSummaryV1, prior: PriorInvocationRow, signal?: AbortSignal,
    retryCausalSet?: WorkflowInvocationRecoveryAvailabilityV1['retry'], graph?: Awaited<ReturnType<typeof readInvocationGraph>>,
    restoreWorkspaces?: readonly WorkflowWorkspaceProgressV1[],
    observeCache?: Map<string, Promise<WorkflowInvocationRecoveryEvidence>>) => {
    const [recordedWorkspaces, currentGraph, evidence] = await Promise.all([
      restoreWorkspaces !== undefined
        ? Promise.resolve(restoreWorkspaces)
        : prior.progress.reason?.code === 'workspace_unavailable'
          ? resolveRestoreWorkspaces(await openAccepted(run.id, signal), prior, signal)
          : Promise.resolve<readonly WorkflowWorkspaceProgressV1[]>([]),
      graph !== undefined
        ? Promise.resolve(graph)
        : readInvocationGraph(run.id, { accountId: prior.accountId, enc: prior.enc }, signal, prior),
      recoveryEvidence(run, prior, signal, observeCache),
    ]);
    const current = isCurrentInvocation(currentGraph, prior);
    const initial = deriveExactInvocationRecoveryAvailability({ run, index: prior.index, progress: prior.progress, evidence, current,
      restoreWorkspaces: recordedWorkspaces });
    const causalSet = retryCausalSet ?? (initial.retry.kind === 'available'
      ? await deriveRetryCausalSet(currentGraph, prior.index.id, run, signal, undefined, observeCache) : initial.retry);
    // The executor rejoins this exact attempt lineage. A live native runtime
    // alone cannot supply correspondence missing from the Workflow record.
    const canRetainConversation = async (row: typeof prior, observation: WorkflowInvocationRecoveryEvidence) =>
      observation.canContinueConversation
        && await resolveWorkflowRetainedConversationAttemptV1({ invocation: row,
          readInvocation: async id => (await currentGraph.resolveInvocation?.(id)) ?? currentGraph.get(id) }) !== undefined;
    let canContinueConversation = await canRetainConversation(prior, evidence);
    if (canContinueConversation && causalSet.kind === 'available') {
      const siblingSteps = causalSet.causalInvocationIds
        .map((id) => currentGraph.get(id))
        .filter((row): row is NonNullable<typeof row> => Boolean(row && row.progress.blockKind === 'step' && row.index.id !== prior.index.id));
      const leafEligible = await Promise.all(siblingSteps.map(async (row) => {
        const observation = await recoveryEvidence(run, row, signal, observeCache);
        const leaf = deriveExactInvocationRecoveryAvailability({ run, index: row.index, progress: row.progress,
          evidence: { ...observation, canContinueConversation: await canRetainConversation(row, observation) },
          current: isCurrentInvocation(currentGraph, row) });
        return leaf.continueSameConversation.kind === 'available';
      }));
      if (leafEligible.some((ok) => !ok)) canContinueConversation = false;
    }
    return deriveExactInvocationRecoveryAvailability({ run, index: prior.index, progress: prior.progress,
      evidence: { ...evidence, canContinueConversation }, current, retryCausalSet: causalSet, restoreWorkspaces: recordedWorkspaces });
  };

  const readRunUsage = async (
    runId: string,
    resolvedEncryption: Readonly<{
      accountId: string;
      enc: WorkflowRunEncryptionV1;
    }>,
    signal?: AbortSignal,
    retainedHistory?: true,
  ): Promise<WorkflowUsageV1 | undefined> => {
    let cursor: string | undefined;
    const usageAccumulator = createWorkflowRunUsageAccumulatorV1();

    do {
      const page = await readRunInvocationProgressPage(runId, cursor, signal, retainedHistory ? { retainedHistory } : undefined);
      // A row whose envelope is absent from the sidecar fails closed below.
      const sidecar = page.progressEnvelopesByInvocationId;
      const envelopesById: Readonly<Record<string, unknown>> = sidecar && typeof sidecar === 'object' && !Array.isArray(sidecar)
        ? sidecar as Readonly<Record<string, unknown>>
        : {};
      for (const raw of Array.isArray(page.invocations) ? page.invocations : []) {
        const index = WorkflowRunInvocationIndexV1Reader.parse(raw);
        const progress = openProgress(runId, index, envelopesById[index.id], resolvedEncryption);
        usageAccumulator.add(progress);
      }
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
    } while (cursor);

    return usageAccumulator.read();
  };

  const sealProgress = async (params: Readonly<{
    accountId: string;
    runId: string;
    recordId: string;
    sequence: string;
    parentRecordId: string | null;
    memberOrdinal: string;
    attempt: string;
    progress: WorkflowProgressEnvelopeV1;
    enc: WorkflowRunEncryptionV1;
    signal?: AbortSignal;
  }>): Promise<string> => {
    return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...sealMode(params.enc, deps.randomBytes),
      binding: {
        v: 1, purpose: 'invocation_progress', accountId: params.accountId, runId: params.runId,
        recordId: params.recordId, sequence: params.sequence, parentRecordId: params.parentRecordId,
        memberOrdinal: params.memberOrdinal, attempt: params.attempt,
      },
      progress: params.progress,
    }));
  };

  type OpenedWorkflowRunContent = Awaited<ReturnType<typeof readAcceptedContent>>;
  const readDefinitionEdit = async (
    opened: OpenedWorkflowRunContent,
    selector: { recordId: string },
    signal?: AbortSignal,
  ) => {
    const runId = opened.snapshot.run.id;
    const { revisionRecord } = record(await storage.execute({ operation: 'run-revisions.read', runId, selector },
      signal ? { signal } : {}));
    const edit = openWorkflowRunRevisionRecordV1({ ...openMode(opened.enc), accountId: opened.accountId,
      runId, selector, revisionRecord });
    if (edit.kind === 'missing') return undefined;
    if (edit.kind !== 'available') throw workflowError(workflowStoredContentReadErrorCodeV1(edit));
    return edit;
  };

  const readDefinitionHistory = (opened: OpenedWorkflowRunContent, revision: number, signal?: AbortSignal) =>
    readWorkflowDefinitionHistory(storage, opened, revision, signal);

  const workflowStartAdmission = (
    context: ActionExecutorContext,
    source: WorkflowAcceptedSnapshotV1['source'],
    projectTarget: Pick<WorkflowAcceptedSnapshotV1['workspaceTarget']['project'], 'machineId' | 'directory'>,
    originSessionId: string | undefined,
    readAgentStartContext: () => ReturnType<typeof resolveActionAgentStartContextV1>,
    admittedWorkCapacityShareV1?: WorkflowAcceptedSnapshotV1['workCapacityShareV1'],
  ): WorkflowMaterializationAdmissionV1 => {
    if (context.surface !== 'agent') return {
      kind: 'user',
      ...(admittedWorkCapacityShareV1 === undefined ? {} : { admittedWorkCapacityShareV1 }),
    };
    return {
      kind: 'agent',
      needsRunWorkCapacityAdmission: admittedWorkCapacityShareV1 === undefined && context.agentStartWorkCapacityV1 !== undefined,
      admittedWorkCapacityShareV1,
      admitRun: async ({ permissionCeiling, frozenChildrenSavedBy }) => admitActionAgentStartV1(context, {
        kind: 'workflow_run', facts: { machineId: projectTarget.machineId, directory: projectTarget.directory,
          permissionMode: permissionCeiling }, ...(originSessionId ? { targetSessionId: originSessionId } : {}),
      }, await resolveActionAgentStartContextV1(deps, context, undefined, { purpose: 'workflow_scope', readBotPause: true }),
      readWorkflowStepPlacement(context, source, frozenChildrenSavedBy)),
      admitLeaf: async (leaf, facts) => {
        const resolvedAgentContext = await readAgentStartContext();
        const resolved = resolvedAgentContext && !('ok' in resolvedAgentContext) && facts.role ? { ...resolvedAgentContext,
          roles: { ...resolvedAgentContext.roles, [facts.role.roleId]: facts.role } } : resolvedAgentContext;
        // The Run owns its loan. Leaf preparation still admits policy and reach independently.
        return admitActionAgentStartV1(context.agentStartWorkCapacityV1 === undefined ? context
          : { ...context, agentStartWorkCapacityV1: undefined }, readWorkflowRunLeafStartRequestV1(leaf), resolved,
          readWorkflowStepPlacement(context, source, facts.frozenChildrenSavedBy));
      },
    };
  };

  const readRunEditorAccountId = async (context: ActionExecutorContext) =>
    context.actionRequestAttributionV1?.requester?.accountId
      ?? readActionPrincipalAccountIdV1(context) ?? await deps.resolveAccountId(context.signal);

  const readRunEditor = async (
    opened: OpenedWorkflowRunContent,
    callerAccess: ReturnType<typeof projectRunCallerAccess>,
    args: WorkflowActionExecuteArgs<'workflow.run.get'>,
    checkpoint: WorkflowCheckpoint | null,
    revision: number,
    history: Awaited<ReturnType<typeof readDefinitionHistory>>,
    entries: ReturnType<Awaited<ReturnType<typeof readDefinitionHistory>>['projectHistory']>,
  ): Promise<WorkflowRunEditorV1> => {
    const { accepted, accountId, enc, snapshot } = opened;
    if (!callerAccess.canEdit) {
      return { kind: 'unavailable', reason: 'run_access_denied' };
    }
    // A paused or queued Run goes on later; its page says when a change can't be taken yet.
    if (accepted.machineId === null || snapshot.run.state === 'interrupted' || isTerminalAutomationRunStateV3(snapshot.run.state)) {
      return { kind: 'unavailable', reason: 'ineligible_state' };
    }
    try {
      await assertRunControllerAuthority(args, accepted, deps);
    } catch (error) {
      if (!parseActionExecuteFailure(error)) throw error;
      return { kind: 'unavailable', reason: 'run_access_denied' };
    }
    const runId = args.input.runId;
    const signal = args.context.signal;
    const encryption = { accountId, enc };
    const readInvocation = (id: string) => readPriorProgress(runId, id, encryption, signal);
    const insertedIds = new Set(history.readStructures(revision).flatMap(sequence => sequence.inserted?.map(block => block.id) ?? []));
    const remaining = await readWorkflowRunRemainingPiecesV1({
      definition: accepted.definition,
      readEditedSequence: history.readEditedSequence, structureRevision: revision, insertedIds,
      inputs: accepted.inputs,
      checkpoint,
      readInvocation,
      readMember: async (parentRecordId, blockId, memberOrdinal) => {
        const members = await readWorkflowInvocationMembersV1<WorkflowInvocationBindingRowV1>({
          parentRecordIds: [parentRecordId], memberOrdinal, readParent: readInvocation, indexOf: row => row.index,
          readChildren: async parents => (await Promise.all(parents.map(async parentId => {
            let response: unknown;
            try {
              response = await deps.storage.execute({ operation: 'invocations.current', runId, parentRecordId: parentId, memberOrdinal },
                signal ? { signal } : {});
            } catch (error) {
              translateStorageError(error);
            }
            const result = record(response).invocation;
            if (result === null) return [];
            const row = record(result);
            const index = WorkflowRunInvocationIndexV1Reader.parse(row.index);
            return [{ index, progress: openProgress(runId, index, row.contentEnvelope, encryption) }];
          }))).flat(),
        });
        const row = members.get(parentRecordId)?.[0];
        if (row && row.progress.invocationPath.blockId !== blockId) throw workflowError('content_unavailable');
        return row;
      },
      listMembers: async parentRecordId => {
        const members = await readWorkflowInvocationMembersV1<WorkflowRunInvocationIndexV1>({
          parentRecordIds: [parentRecordId], readParent: readInvocation, indexOf: index => index,
          readChildren: async parents => (await Promise.all(parents.map(async id => {
            const indices: WorkflowRunInvocationIndexV1[] = [];
            let cursor: string | undefined;
            do {
              const page = await readRunInvocationProgressPage(runId, cursor, signal, { parentRecordId: id, indexOnly: true });
              if (!Array.isArray(page.invocations)) throw workflowError('content_unavailable');
              for (const raw of page.invocations) indices.push(WorkflowRunInvocationIndexV1Reader.parse(raw));
              cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
            } while (cursor);
            return indices;
          }))).flat(),
        });
        return members.get(parentRecordId) ?? [];
      },
    }).catch(() => {
      signal?.throwIfAborted();
      return undefined;
    });
    const actor = await readRunEditorAccountId(args.context);
    const starter = readWorkflowRunStarterAccountIdV1(accepted.origin, accountId);
    // The projected definition is also the next update's JSON input, including in an in-process editor.
    const definition = projectNativeJsonValueForTransport(
      history.projectDefinition(revision, accepted.authoredDefinition),
    ) as WorkflowDefinitionV1;
    const launchLeaves = accepted.materializedLeaves;
    const rootLeaves = new Map(launchLeaves.filter(leaf => leaf.sourceKey === '$root').map(leaf => [leaf.blockId, leaf]));
    const lastEdits = new Map(entries.flatMap(entry => entry.blockIds.map(blockId => [blockId, entry.attribution] as const)));
    const steps: Extract<WorkflowRunEditorV1, { kind: 'available' }>['steps'] = [];
    const blocks = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition));
    const acceptedBlocks = new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(accepted.definition))
      .map(block => [block.id, block]));
    const mayBringLaunchChoices = actor === accountId && actor === starter;
    const heldEngineChoices = mayBringLaunchChoices ? undefined : createWorkflowRunHeldEngineChoicesV1(
      launchLeaves, history.readMaterializedChoices(), accepted.authoredDefinition.defaults);
    for (const block of blocks) {
      const settings = readWorkflowRunStepSettingsV1(block);
      const remainingPieces = remaining?.get(block.id) ?? null;
      if (!settings) {
        // None of its fields changes in a Run, but it can still be left out until it has begun.
        if (block.kind === 'wait' || block.kind === 'workflow' || block.kind === 'code' || block.kind === 'finish') {
          steps.push({ blockId: block.id, fields: [], remainingPieces });
        }
        continue;
      }
      const fields: typeof steps[number]['fields'] = [];
      const lastEdit = lastEdits.get(block.id);
      if (settings.kind === 'loop') {
        const original = acceptedBlocks.get(block.id);
        const change = history.readChanges(revision, '$root', block.id).settings;
        const effective = original && change ? projectWorkflowRunStepSettingsV1(original, change) : original;
        if (effective?.kind !== 'loop' || effective.repetition.kind !== 'until') continue;
        const { maxIterations, maxElapsedMs } = effective.repetition;
        if (typeof maxIterations !== 'number' || (maxElapsedMs !== undefined && typeof maxElapsedMs !== 'number')) continue;
        fields.push('maxIterations');
        if (maxElapsedMs !== undefined) fields.push('maxElapsedMs');
        steps.push({ blockId: block.id, fields: remainingPieces === 0 ? [] : fields, remainingPieces,
          loopLimits: { maxIterations, ...(maxElapsedMs === undefined ? {} : { maxElapsedMs }) },
          ...(lastEdit === undefined ? {} : { lastEdit }) });
        continue;
      }
      let heldEngines: typeof steps[number]['heldEngines'];
      if (block.kind === 'step' && settings.kind === 'step') {
        fields.push('instructions');
        const original = rootLeaves.get(block.id);
        if (canReplaceWorkflowRunLeafEngineV1(original)) {
          const held = heldEngineChoices?.(original, history.readChanges(revision, '$root', block.id).leaf).project(block, settings);
          if (mayBringLaunchChoices || held?.length) fields.push('engine');
          if (held?.length) heldEngines = held;
        }
      }
      fields.push('timeLimit', 'retryLimit');
      const literalInputNames = block.kind === 'action' ? readWorkflowRunEditableLiteralInputNamesV1(block, actor === starter) : [];
      if (literalInputNames.length > 0) fields.push('literalInputs');
      steps.push({ blockId: block.id, fields: remainingPieces === 0 ? [] : fields, remainingPieces,
        ...(remainingPieces === 0 || literalInputNames.length === 0 ? {} : { literalInputNames: [...literalInputNames] }),
        ...(heldEngines === undefined ? {} : { heldEngines }),
        ...(lastEdit === undefined ? {} : { lastEdit }) });
    }
    const omittedSteps = [...history.readOmissions(revision)].map(blockId => ({
      blockId, remainingPieces: remaining?.get(blockId) ?? null,
    }));
    return { kind: 'available', revision, definition, steps,
      ...(omittedSteps.length === 0 ? {} : { omittedSteps }),
      ...(insertedIds.size === 0 ? {} : { insertedSteps: [...insertedIds].filter(blockId => !history.readOmissions(revision).has(blockId))
        .map(blockId => ({ blockId, remainingPieces: remaining?.get(blockId) ?? null })) }) };
  };

  const prepareRunUpdate = async (
    args: WorkflowActionExecuteArgs<'workflow.run.update'>,
    opened: Awaited<ReturnType<typeof readAccepted>>,
    ingress: WorkflowIngressContextV1 | undefined,
    admission: 'update' | 'review' = 'update',
  ): Promise<WorkflowRunUpdateResultV1 | { revisionRecord: WorkflowRunRevisionRecordV1 }> => {
    const { accepted, snapshot, accountId, enc } = opened;
    const { runId, requestId, expectedRevision, definition } = args.input;
    const { context } = args;
    const { signal } = context;
    if (admission === 'update' && !projectRunCallerAccess(snapshot.keyCensus).canEdit) throw workflowError('run_access_denied');
    const actor = await readRunEditorAccountId(context);
    const recordId = workflowRunRevisionRecordIdV1(runId, actor, requestId);
    const requestDigest = workflowRunUpdateRequestDigestV1(args.input);
    const reviewed = context.approvedActionReplay;
    if (reviewed?.workflowRunUpdateRevision) {
      const prepared = openWorkflowRunRevisionRecordV1({ ...openMode(enc), accountId, runId,
        selector: { recordId }, revisionRecord: reviewed.workflowRunUpdateRevision });
      if (prepared.kind !== 'available' || prepared.content.requestDigest !== requestDigest
        || prepared.row.revision !== expectedRevision + 1) throw workflowError('content_unavailable');
      return { revisionRecord: prepared.row };
    }
    if (admission === 'update' && reviewed?.artifactId) throw workflowError('content_unavailable');
    if (admission === 'update') await assertRunControllerAuthority(args, accepted, deps);
    const replay = await readDefinitionEdit(opened, { recordId }, signal);
    if (replay) return replay.content.requestDigest === requestDigest
      ? { kind: 'accepted' as const, revision: replay.row.revision } : { kind: 'unsupported_change' as const };
    if (isTerminalAutomationRunStateV3(snapshot.run.state)) throw workflowError('ineligible_state');
    const checkpoint = await openSnapshotCheckpoint({ runId, accountId, enc, checkpointEnvelope: snapshot.checkpointEnvelope, signal });
    const currentRevision = Number(checkpoint?.definitionRevision ?? 0);
    if (currentRevision !== expectedRevision) return { kind: 'stale_revision' as const, revision: currentRevision };
    const history = await readDefinitionHistory(opened, currentRevision, signal);
    const current = history.projectDefinition(currentRevision, accepted.authoredDefinition);
    const changes = compareWorkflowRunDefinitionRevisionV1(current, definition,
      history.readStructures(currentRevision), accepted.authoredDefinition);
    if (changes.kind === 'unsupported_change') return changes;
    // A Session's Agent can also call through the command line, so its surface alone doesn't tell.
    const editedByAgent = usesAgentApprovalDefault(context) || principal(args).kind === 'session';
    // The person said yes to these steps together. Without one of them, a later one would run on a yes that isn't theirs.
    if (editedByAgent && (accepted.authorization.principal.kind === 'host' || accepted.origin?.startApprovedBy || accepted.approvedOperation)
      && !keepsWorkflowRunStepsV1(current, definition)) {
      throw workflowError('run_access_denied', undefined, 'You can add steps to this Run and change their settings. Leaving a step out, '
        + 'moving it, changing where the Run waits, or lowering the limits of a repetition is up to the person, in the Run\u2019s steps editor.', true);
    }
    const before = new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(current)).map(block => [block.id, block]));
    const engineChanges = changes.steps.flatMap(step => {
      const block = before.get(step.blockId);
      if (step.kind !== 'step' || !block || block.kind !== 'step') return [];
      const prior = readWorkflowRunStepSettingsV1(block);
      return prior?.kind === 'step' && !sameStrictJsonValue(step.engine, prior.engine, { omitUndefinedObjectMembers: true }) ? [step] : [];
    });
    const materializedLeaves: WorkflowRunEditedLeafV1[] = [];
    const starter = readWorkflowRunStarterAccountIdV1(accepted.origin, accountId);
    if (engineChanges.length > 0 && actor === starter && starter === accountId) {
      const project = accepted.workspaceTarget.project;
      const admissionContext = { ...context, agentStartWorkCapacityV1: undefined };
      let agentStartContext: ReturnType<typeof resolveActionAgentStartContextV1> | undefined;
      const readAgentStartContext = () => agentStartContext ??= resolveActionAgentStartContextV1(deps, admissionContext);
      const materialization = await deps.resolveMaterializationContext?.(args, project, readAgentStartContext);
      if (!materialization) return { kind: 'needs_new_start' as const };
      const materialized = await materializeWorkflowAcceptedSnapshotV1({
        definition, ingressContext: ingress, roleOverrides: accepted.roleOverrides,
        ...materialization, effects: { ...materialization.effects,
          readWorkflowDefinition: async ref => readFrozenWorkflowChildV1(accepted, ref) },
        admission: workflowStartAdmission(admissionContext, accepted.source, project, accepted.origin?.originSessionId, readAgentStartContext),
        context: { ...accepted, metadata: accepted.metadata ?? undefined, actionCaller: context.actionCaller ?? { kind: 'host' } },
      });
      if (!materialized.ok) {
        if (context.surface === 'agent' && materialized.error.code === 'definition_exceeds_authority') {
          throw workflowError(materialized.error.code, materialized.error);
        }
        return { kind: 'needs_new_start' as const };
      }
      if (materialization.missingAgents?.refusal()) return { kind: 'needs_new_start' };
      for (const change of engineChanges) {
        const candidate = materialized.snapshot.materializedLeaves.find(leaf => leaf.sourceKey === '$root' && leaf.blockId === change.blockId);
        const original = accepted.materializedLeaves.find(leaf => leaf.sourceKey === '$root' && leaf.blockId === change.blockId);
        if (!candidate || !original || !sameStrictJsonValue(original.executionTarget, candidate.executionTarget)
          || !sameStrictJsonValue(readWorkflowRunUneditedSelectionV1(original.selection),
            readWorkflowRunUneditedSelectionV1(candidate.selection), { omitUndefinedObjectMembers: true })
          || candidate.initialTriggers?.length || candidate.role?.automations?.length || original.engineBindings || original.participantBindings) {
          return { kind: 'needs_new_start' as const };
        }
        materializedLeaves.push(readWorkflowRunEditedLeafV1(candidate));
      }
    }
    const revision = currentRevision + 1;
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunRevisionStoredEnvelopeV1({
      ...sealMode(enc, deps.randomBytes), binding: { v: 1, purpose: 'run_revision', accountId, runId, recordId, revision },
      revision: { requestDigest, settings: [...changes.steps], materializedLeaves,
        ...(editedByAgent ? { agentEdited: true } : {}),
        ...(changes.structure === undefined ? {} : { structure: changes.structure }) },
    }));
    return { revisionRecord: { id: recordId, revision, contentEnvelope } };
  };

  const updateRun = async (args: WorkflowActionExecuteArgs<'workflow.run.update'>,
    opened: Awaited<ReturnType<typeof readAccepted>>, ingress: WorkflowIngressContextV1 | undefined): Promise<WorkflowRunUpdateResultV1> => {
    const prepared = await prepareRunUpdate(args, opened, ingress);
    if ('kind' in prepared) return prepared;
    const { runId, requestId } = args.input;
    const { signal } = args.context;
    const result = readWorkflowRunUpdate.parse(await storage.execute({ operation: 'run-revisions.submit', runId, requestId,
      revisionRecord: prepared.revisionRecord }, signal ? { signal } : {}));
    if (result.kind === 'invalid_input') throw workflowError(result.kind, result.issues && { issues: result.issues });
    if (result.kind === 'run_access_denied') {
      const details = result.reason === undefined ? undefined : { reason: result.reason };
      throw workflowError(result.kind, details, details && readWorkflowOperationProblemCopyV1(result.kind, details).text);
    }
    return result;
  };

  const sealCheckpoint = async (params: Readonly<{
    runId: string;
    checkpoint: WorkflowCheckpoint;
    accountId: string;
    enc: WorkflowRunEncryptionV1;
    signal?: AbortSignal;
  }>): Promise<string> => {
    return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      ...sealMode(params.enc, deps.randomBytes),
      binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: params.runId },
      checkpoint: params.checkpoint,
    }));
  };

  const bumpCheckpointForNewSequences = (checkpoint: WorkflowCheckpoint, lastNewSequence: bigint): WorkflowCheckpoint => ({
    ...checkpoint,
    nextSequence: (lastNewSequence + 1n).toString(),
  });

  const assertDecisionRecoveryInput = (
    accepted: WorkflowRunAcceptedContentV1,
    path: WorkflowProgressEnvelopeV1['invocationPath'],
    authoredInput: WorkflowAuthoredInputV1,
  ): void => {
    const { block } = authoredStepContext(accepted, path);
    if (block?.kind === 'step' && block.decisionMode !== undefined
      && !isWorkflowDecisionPromptStatic(authoredInput.document.text)) {
      throw workflowError('invalid_input');
    }
  };

  const retryInvocation = async (
    args: WorkflowActionExecuteArgs<'workflow.run.invocations.retry'>,
    openedAccepted: Awaited<ReturnType<typeof openAccepted>>,
    ingressContext: WorkflowIngressContextV1 | undefined,
  ) => {
    await assertControllerDominates(args, openedAccepted.accepted, ingressContext, deps.isAcceptedAuthorizationCurrent, deps);
    if (args.input.input.kind === 'replacement') assertRunTextFromItsPerson(args.context, openedAccepted.accepted);
    const signal = args.context.signal;
    const resolvedEncryption = { accountId: openedAccepted.accountId, enc: openedAccepted.enc };
    const prior = await readPriorProgress(
      args.input.runId, args.input.invocation.recordId, resolvedEncryption, signal,
    );
    const graph = await readInvocationGraph(args.input.runId, resolvedEncryption, signal, prior);
    const requestedRows = args.input.causalInvocationIds.map((id) => graph.get(id));
    if (requestedRows.length > 0 && requestedRows.every((row) => row?.index.lifecycle === 'superseded')) {
      const replacementIds = args.input.causalInvocationIds.map((id, index) => deriveWorkflowReplacementId([
        'workflow.run.invocations.retry', args.context.actionRequestId ?? args.input,
        args.input.runId, id, args.input.expectedRevision, index,
      ]));
      const replacements = replacementIds.map((id) => graph.get(id));
      const replacementByPriorId = new Map(args.input.causalInvocationIds.map((id, index) => [id, replacementIds[index]!]));
      const exact = replacements.every((replacement, index) => {
        const previous = requestedRows[index]!;
        const expectedParent = previous.index.parentRecordId === null
          ? null
          : replacementByPriorId.get(previous.index.parentRecordId) ?? previous.index.parentRecordId;
        return replacement?.index.lifecycle === 'pending'
          && replacement.index.parentRecordId === expectedParent
          && replacement.index.memberOrdinal === previous.index.memberOrdinal
          && replacement.index.attempt === (BigInt(previous.index.attempt) + 1n).toString()
          && replacement.progress.previousAttemptRecordId === previous.index.id;
      });
      const selectedIndex = args.input.causalInvocationIds.indexOf(prior.index.id);
      const selected = replacements[selectedIndex];
      const expectedSelectedInput = normalizeWorkflowInvocationRecoveryInput(prior.progress, args.input.input);
      if (openedAccepted.snapshot.run.revision === args.input.expectedRevision + 1
        && exact && selected
        && selected.progress.recovery?.conversation === (expectedSelectedInput ? args.input.conversation : undefined)
        && sameStrictJsonValue(selected.progress.recovery?.input, expectedSelectedInput)) {
        return WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse({
          run: openedAccepted.snapshot.run,
          invocation: selected.index,
          disposition: 'accepted',
        });
      }
      throw workflowError('currentness_conflict');
    }
    if (args.input.input.kind === 'replacement') {
      assertDecisionRecoveryInput(openedAccepted.accepted, prior.progress.invocationPath, args.input.input.value);
    }
    const observeCache = new Map<string, Promise<WorkflowInvocationRecoveryEvidence>>();
    const selectedAvailability = await recoveryAvailability(openedAccepted.snapshot.run, prior, signal, undefined, graph, undefined, observeCache);
    if (selectedAvailability.retry.kind !== 'available'
      || (args.input.conversation === 'same_conversation' && selectedAvailability.continueSameConversation.kind !== 'available')) {
      throw workflowError('ineligible_state');
    }
    const stoppedWithUncertainEffects = prior.progress.uncertainPriorEffects?.activity === 'stopped';
    if (prior.index.lifecycle === 'outcome_uncertain') throw workflowError('workflow_outcome_unresolved');
    if (stoppedWithUncertainEffects && args.input.acknowledgeUncertainPriorEffects !== true) throw unacknowledgedPriorEffects();
    if (args.input.acknowledgeUncertainPriorEffects === true && !stoppedWithUncertainEffects) {
      throw workflowError('invalid_input');
    }
    const causalSet = await deriveRetryCausalSet(graph, prior.index.id, openedAccepted.snapshot.run, signal, undefined, observeCache);
    if (causalSet.kind !== 'available'
      || !sameStrictJsonValue(causalSet.causalInvocationIds, args.input.causalInvocationIds)) {
      throw workflowError('invalid_input');
    }
    const priors = causalSet.causalInvocationIds.map((id) => graph.get(id));
    if (priors.some((row) => row === undefined)) throw workflowError('currentness_conflict');
    const exactPriors = priors.filter((row): row is NonNullable<typeof row> => row !== undefined);
    const stepPriors = exactPriors.filter((row) => row.progress.blockKind === 'step');
    const stepAvailabilities = new Map(await Promise.all(stepPriors.map(async (row) => [
      row.index.id,
      await recoveryAvailability(openedAccepted.snapshot.run, row, signal, undefined, graph, undefined, observeCache),
    ] as const)));
    for (const row of stepPriors) {
      const availability = stepAvailabilities.get(row.index.id)!;
      if (availability.retry.kind !== 'available'
        || (args.input.conversation === 'same_conversation' && availability.continueSameConversation.kind !== 'available')) {
        throw workflowError('ineligible_state');
      }
      if (row.progress.uncertainPriorEffects?.activity === 'stopped' && args.input.acknowledgeUncertainPriorEffects !== true) {
        throw unacknowledgedPriorEffects();
      }
    }
    const checkpoint = await openSnapshotCheckpoint({
      runId: args.input.runId,
      checkpointEnvelope: openedAccepted.snapshot.checkpointEnvelope,
      ...resolvedEncryption,
      ...(signal ? { signal } : {}),
    });
    if (!checkpoint) throw workflowError('content_unavailable');
    const replacements = exactPriors.map((row, index) => ({
      prior: row,
      newId: deriveWorkflowReplacementId([
        'workflow.run.invocations.retry', args.context.actionRequestId ?? args.input,
        args.input.runId, row.index.id, args.input.expectedRevision, index,
      ]),
      newSequence: (BigInt(checkpoint.nextSequence) + BigInt(index)).toString(),
      newAttempt: (BigInt(row.index.attempt) + 1n).toString(),
    }));
    const replacementIdByPriorId = new Map(replacements.map((item) => [item.prior.index.id, item.newId]));
    const prepared = await Promise.all(replacements.map(async (item) => {
      const isSelected = item.prior.index.id === prior.index.id;
      const workspace = prepareWorkflowReplacementWorkspaceV1(
        item.prior.progress.workspace, openedAccepted.accepted.machineId, args.input.runId, item.newId);
      const progress = createRecoveredWorkflowInvocationProgress({
        prior: { ...item.prior.progress, ...(workspace ? { workspace } : {}) }, priorRecordId: item.prior.index.id, attempt: item.newAttempt,
        input: isSelected ? args.input.input : { kind: 'original' }, conversation: args.input.conversation,
        ...(isSelected && args.input.acknowledgeUncertainPriorEffects !== undefined
          ? { acknowledgeUncertainPriorEffects: args.input.acknowledgeUncertainPriorEffects } : {}),
      });
      const parentRecordId = item.prior.index.parentRecordId === null
        ? null
        : replacementIdByPriorId.get(item.prior.index.parentRecordId) ?? item.prior.index.parentRecordId;
      const contentEnvelope = await sealProgress({
        accountId: item.prior.accountId, runId: args.input.runId,
        recordId: item.newId, sequence: item.newSequence, parentRecordId,
        memberOrdinal: item.prior.index.memberOrdinal, attempt: item.newAttempt,
        progress, enc: openedAccepted.enc, ...(signal ? { signal } : {}),
      });
      return { ...item, parentRecordId, progress, contentEnvelope };
    }));
    const checkpointEnvelope = await sealCheckpoint({
      runId: args.input.runId,
      checkpoint: bumpCheckpointForNewSequences({ ...checkpoint,
        rootRecordId: prepared.find(item => item.parentRecordId === null && item.progress.blockKind === 'root')?.newId ?? checkpoint.rootRecordId,
      }, BigInt(checkpoint.nextSequence) + BigInt(prepared.length - 1)),
      ...resolvedEncryption,
      ...(signal ? { signal } : {}),
    });
    let stored: unknown;
    try {
      stored = await deps.storage.execute({
        operation: 'invocations.recover', runId: args.input.runId, expectedRevision: args.input.expectedRevision,
        accountCurrentness: openedAccepted.enc.witness,
        checkpointEnvelope,
        recoveries: prepared.map((item) => ({
          invocationId: item.prior.index.id,
          newInvocationId: item.newId,
          contentEnvelope: item.contentEnvelope,
        })),
      }, signal ? { signal } : {});
    } catch (error) {
      const code = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
      if (code === 'ineligible_state') {
        try {
          const fresh = await getSnapshot(args.input.runId, signal);
          return WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse({ run: fresh.run, invocation: prior.index, disposition: 'ineligible' });
        } catch {
          translateStorageError(error);
        }
      }
      if (isIndeterminateWrite(error) || code === 'conflict' || code === 'currentness_conflict') {
        const fresh = await openAccepted(args.input.runId, signal);
        const freshEncryption = { accountId: fresh.accountId, enc: fresh.enc };
        const reopened = await Promise.all(prepared.flatMap((item) => [
          readPriorProgress(args.input.runId, item.prior.index.id, freshEncryption, signal),
          readPriorProgress(args.input.runId, item.newId, freshEncryption, signal),
        ]));
        const freshCheckpoint = await openSnapshotCheckpoint({
          runId: args.input.runId,
          checkpointEnvelope: fresh.snapshot.checkpointEnvelope,
          ...freshEncryption,
          ...(signal ? { signal } : {}),
        });
        const exact = prepared.every((item, index) => {
          const freshPrior = reopened[index * 2]!;
          const replacement = reopened[index * 2 + 1]!;
          return freshPrior.index.lifecycle === 'superseded'
            && replacement.parentRevision === fresh.snapshot.run.revision
            && replacement.index.parentRecordId === item.parentRecordId
            && replacement.index.memberOrdinal === item.prior.index.memberOrdinal
            && replacement.index.attempt === item.newAttempt
            && replacement.index.lifecycle === 'pending'
            && sameStrictJsonValue(replacement.progress, item.progress);
        });
        if (fresh.snapshot.run.revision === args.input.expectedRevision + 1
          && exact
          && freshCheckpoint?.nextSequence === (BigInt(checkpoint.nextSequence) + BigInt(prepared.length)).toString()) {
          const selected = reopened[prepared.findIndex((item) => item.prior.index.id === prior.index.id) * 2 + 1]!;
          return WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse({
            run: fresh.snapshot.run,
            invocation: selected.index,
            disposition: 'accepted',
          });
        }
        if (code === 'conflict' || code === 'currentness_conflict') {
          return WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse({ run: fresh.snapshot.run, invocation: prior.index, disposition: 'conflict' });
        }
        throw workflowError('currentness_conflict');
      }
      translateStorageError(error);
    }
    const body = record(stored);
    const disposition = body.disposition === 'existing' ? 'accepted' : body.disposition;
    const invocations = Array.isArray(body.invocations) ? body.invocations : [];
    const selectedIndex = prepared.findIndex((item) => item.prior.index.id === prior.index.id);
    return WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse({
      run: WorkflowRunSummaryV1Reader.parse(body.run),
      invocation: WorkflowRunInvocationIndexV1Reader.parse(invocations[selectedIndex] ?? prior.index),
      disposition,
      ...(body.disposition === 'accepted' ? { createdByRequest: true } : {}),
    });
  };

  const recoverContinuations = async (
    args: WorkflowActionExecuteArgs<'workflow.run.resume'>,
    openedAccepted: Awaited<ReturnType<typeof openAccepted>>,
    ingressContext: WorkflowIngressContextV1 | undefined,
  ) => {
    if (args.input.mode !== 'recover') throw workflowError('continuation_unavailable');
    if (args.input.invocations.some((choice) => choice.kind !== 'reattach')) {
      await assertControllerDominates(args, openedAccepted.accepted, ingressContext, deps.isAcceptedAuthorizationCurrent, deps);
    }
    if (args.input.invocations.some(choice => choice.kind === 'continue'
      || choice.kind === 'restore_workspace' && 'kind' in choice.input && choice.input.kind === 'replacement')) {
      assertRunTextFromItsPerson(args.context, openedAccepted.accepted);
    }
    const restoresWorkspace = args.input.invocations.some((choice) => choice.kind === 'restore_workspace');
    const restoreMachineTarget = args.context.externalActionTarget?.kind === 'machine'
      ? args.context.externalActionTarget
      : null;
    if (restoresWorkspace
      && (!restoreMachineTarget || restoreMachineTarget.machineId !== openedAccepted.accepted.machineId)) {
      throw workflowError('target_unavailable');
    }
    const signal = args.context.signal;
    const resolvedEncryption = { accountId: openedAccepted.accountId, enc: openedAccepted.enc };
    const makeRecoveryProgress = (
      prior: PriorInvocationRow,
      choice: (typeof args.input.invocations)[number],
      recordId: string,
    ): WorkflowProgressEnvelopeV1 => {
      if (choice.kind === 'reattach') throw workflowError('invalid_input');
      const workspace = prepareWorkflowReplacementWorkspaceV1(
        prior.progress.workspace, openedAccepted.accepted.machineId, args.input.runId, recordId);
      return createRecoveredWorkflowInvocationProgress({
        prior: { ...prior.progress, ...(workspace ? { workspace } : {}) }, priorRecordId: prior.index.id,
        attempt: (BigInt(prior.index.attempt) + 1n).toString(),
        input: choice.kind === 'restore_workspace'
          ? choice.input as { kind: 'original' } | { kind: 'replacement'; value: WorkflowAuthoredInputV1 }
          : { kind: 'replacement', value: choice.input as WorkflowAuthoredInputV1 },
        conversation: choice.conversation as 'same_conversation' | 'fresh_agent',
        ...(choice.acknowledgeUncertainPriorEffects !== undefined
          ? { acknowledgeUncertainPriorEffects: choice.acknowledgeUncertainPriorEffects } : {}),
      });
    };
    const checkpoint = await openSnapshotCheckpoint({
      runId: args.input.runId,
      checkpointEnvelope: openedAccepted.snapshot.checkpointEnvelope,
      ...resolvedEncryption,
      ...(signal ? { signal } : {}),
    });
    const priors = await Promise.all(args.input.invocations.map(choice => readPriorProgress(
      args.input.runId,
      choice.invocation.recordId,
      resolvedEncryption,
      signal,
    )));
    const observeCache = new Map<string, Promise<WorkflowInvocationRecoveryEvidence>>();
    let restoreGraph: Awaited<ReturnType<typeof readInvocationGraph>> | undefined;
    for (let index = 0; index < args.input.invocations.length; index += 1) {
      const choice = args.input.invocations[index]!;
      const prior = priors[index]!;
      if (choice.kind === 'reattach') {
        const { reattach } = await recoveryAvailability(openedAccepted.snapshot.run, prior, signal, undefined, restoreGraph, undefined, observeCache);
        if (reattach.kind === 'unavailable' && reattach.reason === WORKFLOW_INVOCATION_NOT_RECOVERABLE) {
          throw workflowError(reattach.reason);
        }
        if (reattach.kind !== 'available' || !deps.reattachInvocation) throw workflowError('ineligible_state');
        deps.assertCurrent?.();
        await deps.reattachInvocation({ run: openedAccepted.snapshot.run, index: prior.index, progress: prior.progress, ...(signal ? { signal } : {}) });
        deps.assertCurrent?.();
      } else {
        // A committed deterministic replacement is checked below without
        // repeating observation or filesystem effects after response loss.
        if (prior.index.lifecycle === 'superseded') {
          continue;
        }
        if (choice.kind === 'continue') {
          assertDecisionRecoveryInput(openedAccepted.accepted, prior.progress.invocationPath, choice.input);
          const availability = await recoveryAvailability(openedAccepted.snapshot.run, prior, signal, undefined, restoreGraph, undefined, observeCache);
          const offered = choice.conversation === 'same_conversation' ? availability.continueSameConversation : availability.continueFreshAgent;
          if (offered.kind !== 'available') throw workflowError('ineligible_state');
          // A continuation choice cannot silently omit failed/cancelled
          // siblings or structural recomputation. That review belongs to the
          // existing retry operation with its explicit exact causal ids.
          if (availability.retry.kind !== 'available'
            || availability.retry.causalInvocationIds.length !== 1
            || availability.retry.causalInvocationIds[0] !== prior.index.id) {
            throw workflowError('invalid_input');
          }
        }
        const stoppedWithUncertainEffects = prior.progress.uncertainPriorEffects?.activity === 'stopped';
        if (prior.index.lifecycle === 'outcome_uncertain') throw workflowError('workflow_outcome_unresolved');
        if (stoppedWithUncertainEffects && choice.acknowledgeUncertainPriorEffects !== true) throw unacknowledgedPriorEffects();
        if (choice.acknowledgeUncertainPriorEffects === true && !stoppedWithUncertainEffects && choice.kind !== 'restore_workspace') {
          throw workflowError('invalid_input');
        }
        if (choice.kind === 'restore_workspace') {
          if (choice.input.kind === 'replacement') {
            assertDecisionRecoveryInput(openedAccepted.accepted, prior.progress.invocationPath, choice.input.value);
          }
          // Only the request that still owns the expected Run revision may
          // touch SCM. The +1 case is the deterministic response-loss rejoin
          // below and must observe, never repeat, that filesystem effect.
          if (openedAccepted.snapshot.run.revision !== args.input.expectedRevision) {
            throw workflowError('currentness_conflict');
          }
          const restoreWorkspaces = await resolveRestoreWorkspaces(openedAccepted, prior, signal);
          if (prior.progress.reason?.code !== 'workspace_unavailable'
            || restoreWorkspaces.length === 0
            || restoreWorkspaces.some(workspace => workspace.descriptor?.machineId !== openedAccepted.accepted.machineId)) {
            throw workflowError('workflow_workspace_restore_unavailable');
          }
          restoreGraph ??= await readInvocationGraph(args.input.runId, resolvedEncryption, signal, prior);
          const availability = await recoveryAvailability(openedAccepted.snapshot.run, prior, signal, undefined, restoreGraph, restoreWorkspaces, observeCache);
          if (availability.restoreWorkspace.kind !== 'available') throw workflowError('ineligible_state');
          const evidence = await recoveryEvidence(openedAccepted.snapshot.run, prior, signal, observeCache);
          if (prior.progress.execution && choice.acknowledgeUncertainPriorEffects !== true) throw unacknowledgedPriorEffects();
          if (choice.conversation === 'same_conversation' && !evidence.canContinueConversation) throw workflowError('ineligible_state');
          const workspaceTarget = openedAccepted.accepted.workspaceTarget;
          // The next claim opens the Run-owned Sandbox and verifies its recorded workspace there.
          if (workspaceTarget.sessionPlacement?.kind !== 'machine' || !workspaceTarget.sessionPlacement.configuredSandbox) {
            const restoredList = await Promise.all(restoreWorkspaces.map(async workspace =>
              await (workspaceTarget.sessionPlacement?.kind === 'in_place'
                ? deps.restoreWorkspace?.(workspace, { workspaceTarget, executionTargetKind: openedAccepted.accepted.executionTarget.kind,
                  accountId: openedAccepted.snapshot.run.ownerAccountId,
                  ...(signal ? { signal } : {}) })
                : deps.restoreWorkspace?.(workspace))
                ?? { ok: false as const, code: 'workflow_workspace_restore_unavailable' as const }));
            const failedRestore = restoredList.find(restored => !restored.ok);
            if (failedRestore && !failedRestore.ok) throw workflowError(failedRestore.code);
          }
        }
      }
    }
    if (args.input.invocations.every((choice) => choice.kind === 'reattach')) {
      return WorkflowActionOutputSchemasV1['workflow.run.resume'].parse({
        run: (await getSnapshot(args.input.runId, signal)).run,
        intent: 'recovery_required',
      });
    }
    const continuing = args.input.invocations.flatMap((choice, index) => choice.kind === 'reattach'
      ? []
      : [{ choice, choiceIndex: index, prior: priors[index]! }]);
    if (restoresWorkspace) {
      const graph = restoreGraph ?? await readInvocationGraph(args.input.runId, resolvedEncryption, signal);
      const restoreChoices = continuing.filter(item => item.choice.kind === 'restore_workspace');
      const first = restoreChoices[0]!;
      const closure = await deriveRetryCausalSet(graph, first.prior.index.id, openedAccepted.snapshot.run, signal, {
        kind: first.prior.index.lifecycle === 'superseded' ? 'rejoin' : 'admit',
        invocationIds: restoreChoices.map(item => item.prior.index.id),
      }, observeCache);
      if (closure.kind !== 'available') throw workflowError('ineligible_state');
      const explicit = new Map(continuing.map(item => [item.prior.index.id, item]));
      const explicitInvocationCount = args.input.invocations.length;
      const ordered = closure.causalInvocationIds.map((id, index) => {
        const existing = explicit.get(id);
        explicit.delete(id);
        return existing ?? { prior: graph.get(id)!, choiceIndex: explicitInvocationCount + index, choice: {
          kind: 'restore_workspace' as const, invocation: { recordId: id }, conversation: first.choice.conversation,
          input: { kind: 'original' as const },
        } };
      });
      continuing.splice(0, continuing.length, ...ordered, ...explicit.values());
    }
    const replacementId = (priorId: string, choiceIndex: number) => deriveWorkflowReplacementId([
      'workflow.run.resume.recover', args.context.actionRequestId ?? args.input, args.input.runId, priorId, choiceIndex, args.input.expectedRevision,
    ]);
    const replacementByPriorId = new Map(continuing.map(({ prior, choiceIndex }) => [prior.index.id, replacementId(prior.index.id, choiceIndex)]));
    const replacementParent = (prior: PriorInvocationRow) => prior.index.parentRecordId === null
      ? null : replacementByPriorId.get(prior.index.parentRecordId) ?? prior.index.parentRecordId;
    if (continuing.some(({ prior }) => prior.index.lifecycle === 'superseded')) {
      if (!checkpoint
        || continuing.some(({ prior }) => prior.index.lifecycle !== 'superseded')
        || openedAccepted.snapshot.run.revision !== args.input.expectedRevision + 1) {
        throw workflowError('currentness_conflict');
      }
      const replacements = await readRecoveryProgress(args.input.runId,
        continuing.map(({ choiceIndex, prior }) => replacementId(prior.index.id, choiceIndex)),
        openedAccepted.snapshot.run.revision, resolvedEncryption, signal);
      const exact = continuing.every(({ choice, prior }, index) => {
        const replacement = replacements[index]!;
        return replacement.index.parentRecordId === replacementParent(prior)
          && replacement.index.memberOrdinal === prior.index.memberOrdinal
          && replacement.index.attempt === (BigInt(prior.index.attempt) + 1n).toString()
          && replacement.index.lifecycle === 'pending'
          && sameStrictJsonValue(replacement.progress, makeRecoveryProgress(prior, choice, replacement.index.id));
      });
      const lastSequence = replacements.reduce((maximum, replacement) => {
        const sequence = BigInt(replacement.index.sequence);
        return sequence > maximum ? sequence : maximum;
      }, -1n);
      if (!exact || checkpoint.nextSequence !== (lastSequence + 1n).toString()) throw workflowError('currentness_conflict');
      return WorkflowActionOutputSchemasV1['workflow.run.resume'].parse({ run: openedAccepted.snapshot.run, intent: 'resumed' });
    }
    if (!checkpoint) throw workflowError('content_unavailable');
    const start = BigInt(checkpoint.nextSequence);
    const recoveries: Array<{ invocationId: string; newInvocationId: string; contentEnvelope: string }> = [];
    const preparedRecoveries: Array<Readonly<{
      prior: PriorInvocationRow;
      newId: string;
      newSequence: string;
      newAttempt: string;
      parentRecordId: string | null;
      progress: WorkflowProgressEnvelopeV1;
    }>> = [];
    let nextSequence = start;
    for (const { choiceIndex, choice, prior } of continuing) {
      const newAttempt = (BigInt(prior.index.attempt) + 1n).toString();
      const newId = replacementId(prior.index.id, choiceIndex);
      const parentRecordId = replacementParent(prior);
      const newSequenceString = nextSequence.toString();
      nextSequence += 1n;
      const progress = makeRecoveryProgress(prior, choice, newId);
      const contentEnvelope = await sealProgress({
        accountId: openedAccepted.accountId, enc: openedAccepted.enc,
        runId: args.input.runId, recordId: newId, sequence: newSequenceString,
        parentRecordId, memberOrdinal: prior.index.memberOrdinal, attempt: newAttempt,
        progress, ...(signal ? { signal } : {}),
      });
      recoveries.push({ invocationId: prior.index.id, newInvocationId: newId, contentEnvelope });
      preparedRecoveries.push({ prior, newId, newSequence: newSequenceString, newAttempt, parentRecordId, progress });
    }
    const lastNewSequence = nextSequence - 1n;
    const nextCheckpoint = bumpCheckpointForNewSequences(checkpoint, lastNewSequence);
    const checkpointEnvelope = await sealCheckpoint({
      runId: args.input.runId,
      checkpoint: nextCheckpoint,
      ...resolvedEncryption,
      ...(signal ? { signal } : {}),
    });
    let stored: unknown;
    try {
      stored = await deps.storage.execute({
        operation: 'invocations.recover', runId: args.input.runId, expectedRevision: args.input.expectedRevision,
        accountCurrentness: openedAccepted.enc.witness, checkpointEnvelope, recoveries,
      }, signal ? { signal } : {});
    } catch (error) {
      const code = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
      const answerLost = isIndeterminateWrite(error);
      if (answerLost || code === 'conflict' || code === 'currentness_conflict') {
        const fresh = await openAccepted(args.input.runId, signal);
        const freshEncryption = { accountId: fresh.accountId, enc: fresh.enc };
        const rows = await readRecoveryProgress(args.input.runId,
          preparedRecoveries.flatMap(prepared => [prepared.prior.index.id, prepared.newId]),
          fresh.snapshot.run.revision, freshEncryption, signal);
        const freshCheckpoint = await openSnapshotCheckpoint({
          runId: args.input.runId,
          checkpointEnvelope: fresh.snapshot.checkpointEnvelope,
          ...freshEncryption,
          ...(signal ? { signal } : {}),
        });
        const exact = fresh.snapshot.run.revision === args.input.expectedRevision + 1
          && preparedRecoveries.every((prepared, index) => {
            const freshPrior = rows[index * 2]!;
            const replacement = rows[index * 2 + 1]!;
            return freshPrior.index.lifecycle === 'superseded'
              && replacement.index.parentRecordId === prepared.parentRecordId
              && replacement.index.memberOrdinal === prepared.prior.index.memberOrdinal
              && replacement.index.sequence === prepared.newSequence
              && replacement.index.attempt === prepared.newAttempt
              && replacement.index.lifecycle === 'pending'
              && replacement.progress.previousAttemptRecordId === prepared.prior.index.id
              && sameStrictJsonValue(replacement.progress, prepared.progress);
          })
          && freshCheckpoint?.nextSequence === nextSequence.toString();
        if (exact) return WorkflowActionOutputSchemasV1['workflow.run.resume'].parse({
          run: fresh.snapshot.run,
          intent: 'resumed',
          ...(answerLost ? { createdByRequest: true } : {}),
        });
        throw workflowError('currentness_conflict');
      }
      translateStorageError(error);
    }
    const body = record(stored);
    return WorkflowActionOutputSchemasV1['workflow.run.resume'].parse({
      run: WorkflowRunSummaryV1Reader.parse(body.run),
      intent: 'resumed',
      ...(body.disposition === 'accepted' ? { createdByRequest: true } : {}),
    });
  };

  type ReviewArgs = Extract<RunArgs, { actionId: 'workflow.run.invocations.publish_draft' | 'workflow.run.invocations.complete_review' }>;
  type OpenedRun = Awaited<ReturnType<typeof openAccepted>>;
  type OpenedRow = PriorInvocationRow;

  const reviewStructure = async (opened: OpenedRun, row: OpenedRow, signal?: AbortSignal) => {
    const revision = Number(readWorkflowInvocationDefinitionPinV1(row.progress, row.index.lifecycle) ?? 0);
    const checkpoint = openSnapshotCheckpoint({ ...opened, runId: row.index.runId, checkpointEnvelope: opened.snapshot.checkpointEnvelope, signal });
    const through = Math.max(revision, Number(checkpoint?.definitionRevision ?? 0));
    const history = through ? await readDefinitionHistory(opened, through, signal) : undefined;
    const structure = await resolveWorkflowInvocationStructureV1({ definition: opened.accepted.definition,
      revisions: history, structureRevision: revision, rootSequenceCursor: checkpoint?.frontier.sequenceCursor,
      frozenChildren: opened.accepted.frozenChildren, invocation: row,
      keyOfInvocation: invocation => invocation.index.id,
      readInvocation: id => readPriorProgress(row.index.runId, id, opened, signal) });
    if (!structure || structure.leaf.kind === 'workflow' || structure.leaf.kind === 'finish') throw workflowError('ineligible_state');
    return { ...structure, leaf: structure.leaf };
  };

  const reviewResultContract = (opened: OpenedRun, structure: Awaited<ReturnType<typeof reviewStructure>>): ExecutionRunProfileResultContract | undefined => {
    if (structure.leaf.kind === 'code') return resolveWorkflowCodeResultContract(structure.leaf).effective;
    if (structure.leaf.kind !== 'action') return structure.leaf.result;
    const frozen = opened.accepted.materializedLeaves.find(entry => entry.sourceKey === structure.sourceKey
      && entry.blockId === structure.leaf.id && entry.kind === 'action');
    if (!frozen?.actionContract || frozen.actionId !== structure.leaf.actionId) throw workflowError('content_unavailable');
    const schema = PluginJsonSchemaV2Schema.safeParse(readWorkflowActionOutputSchemaV1(frozen.actionContract));
    if (!schema.success) throw workflowError('content_unavailable');
    return { kind: 'json', schema: schema.data };
  };

  const sealReviewProgress = (opened: Pick<OpenedRun, 'accountId' | 'enc'>, index: OpenedRow['index'], progress: WorkflowProgressEnvelopeV1) =>
    serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...sealMode(opened.enc, deps.randomBytes), binding: { v: 1, purpose: 'invocation_progress', accountId: opened.accountId,
        runId: index.runId, recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
        memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress }));

  const reviewActionStep = async (args: ReviewArgs, opened: OpenedRun, prior: OpenedRow) => {
    const { context, input } = args;
    const signal = context.signal;
    if (context.surface !== 'ui' || !isPresentUserHostInvocation(context)
      || context.actionCaller?.kind === 'session' || context.actionCaller?.kind === 'workflowRun'
      || context.externalActionTarget !== undefined
      || await deps.resolveAccountId(signal) !== opened.snapshot.run.ownerAccountId) throw workflowError('run_access_denied');
    if (args.actionId !== 'workflow.run.invocations.complete_review') throw workflowError('ineligible_state');
    if (args.input.mode !== 'use_result' || args.input.note !== undefined
      || args.input.followUp !== undefined || args.input.update !== undefined) throw workflowError('invalid_input');
    const decision = WorkflowActionApprovalDecisionV1Schema.safeParse(args.input.value);
    if (!decision.success) throw workflowError('invalid_input');
    const facts = WorkflowActionApprovalFactsV1Schema.safeParse(prior.progress.result).data;
    if (!facts || facts.actionRecordId !== prior.index.parentRecordId) throw workflowError('content_unavailable');
    const revision = input.expectedContentRevision;
    const output = (run: unknown, invocation: unknown) =>
      WorkflowActionOutputSchemasV1['workflow.run.invocations.complete_review'].parse({ run, invocation, disposition: 'completed' });
    if (prior.index.lifecycle === 'completed' && facts.answer?.decision === decision.data
      && facts.answer.revision === revision) return output(opened.snapshot.run, prior.index);
    if (prior.index.contentRevision !== revision) throw workflowError('currentness_conflict');
    if (prior.index.lifecycle !== 'waiting_for_review' || facts.answer) throw workflowError('ineligible_state');
    const { runId, id: recordId } = prior.index;
    const signature = opened.enc.runCrypto.mode === 'e2ee' ? await deps.signWorkflowActionApproval?.(
      createWorkflowActionApprovalSigningInputV1({ runId, recordId, actionId: facts.actionId,
        inputDigest: digestWorkflowActionApprovalInputV1(facts.input), revision, decision: decision.data }), signal) : undefined;
    if (opened.enc.runCrypto.mode === 'e2ee' && !signature) throw workflowError('automation_rearm_required');
    const progress = applyWorkflowInvocationFactV1({
      ...prior.progress,
      result: { ...facts, answer: { decision: decision.data, revision, ...(signature ? { signature } : {}) } },
      review: { resultSource: { kind: 'human', accountId: opened.snapshot.run.ownerAccountId },
        decision: { kind: 'use_result', requestedFromContentRevision: revision } },
    }, {}, { previousLifecycle: prior.index.lifecycle, lifecycle: 'completed', observedAtMs: Date.now() });
    let stored: unknown;
    try {
      stored = await deps.storage.execute({ operation: 'invocations.complete_review', runId, invocationId: recordId,
        invocationAttempt: prior.index.attempt, expectedContentRevision: revision, accountCurrentness: opened.enc.witness,
        contentEnvelope: sealReviewProgress(opened, prior.index, progress), mode: 'use_result' }, signal ? { signal } : {});
    } catch (error) {
      translateStorageError(error, { unconfirmedWrite: 'workflow_outcome_unresolved' });
    }
    const result = record(stored);
    return output(WorkflowRunSummaryV1Reader.parse(result.run), WorkflowRunInvocationIndexV1Reader.parse(record(result.invocation).index));
  };

  const review = async (args: ReviewArgs, ingressContext?: WorkflowIngressContextV1) => {
    const { input } = args;
    const signal = args.context.signal;
    if (input.invocation.recordId === workflowAdmissionReviewIdV1(input.runId)) {
      if (args.context.actionCaller?.kind === 'session'
        || args.context.actionCaller?.kind === 'workflowRun' || args.context.externalActionTarget !== undefined) {
        throw workflowError('run_access_denied');
      }
      if (args.actionId !== 'workflow.run.invocations.complete_review') throw workflowError('ineligible_state');
      if (args.input.mode !== 'use_result' || args.input.value !== undefined || args.input.note !== undefined
        || args.input.followUp !== undefined || args.input.update !== undefined) throw workflowError('invalid_input');
      const prior = await readAdmissionReview(input.runId, input.invocation.recordId, signal, true);
      const progress = applyWorkflowInvocationFactV1({ ...prior.progress, review: { ...prior.progress.review,
        decision: { kind: 'use_result', requestedFromContentRevision: input.expectedContentRevision } } }, {}, {
        previousLifecycle: prior.index.lifecycle, lifecycle: 'completed', observedAtMs: Date.now(),
      });
      let stored: unknown;
      try {
        stored = await deps.storage.execute({ operation: 'invocations.complete_review', runId: input.runId,
          invocationId: prior.index.id, invocationAttempt: prior.index.attempt, expectedContentRevision: input.expectedContentRevision,
          contentEnvelope: sealReviewProgress(prior, prior.index, progress), accountCurrentness: prior.census.ownerAccountCurrentness,
          mode: 'use_result' }, signal ? { signal } : {});
      } catch (error) {
        translateStorageError(error, { unconfirmedWrite: 'workflow_outcome_unresolved' });
      }
      const result = record(stored);
      return WorkflowActionOutputSchemasV1[args.actionId].parse({ run: WorkflowRunSummaryV1Reader.parse(result.run),
        invocation: WorkflowRunInvocationIndexV1Reader.parse(record(result.invocation).index), disposition: result.disposition });
    }
    const opened = await openAccepted(input.runId, signal, undefined, undefined, { write: true });
    const prior = await readPriorProgress(input.runId, input.invocation.recordId, opened, signal);
    if (prior.index.runId !== input.runId || prior.index.id !== input.invocation.recordId) throw workflowError('content_unavailable');
    if (isWorkflowActionApprovalInvocationV1(prior.index)) return await reviewActionStep(args, opened, prior);
    const completing = args.actionId === 'workflow.run.invocations.complete_review';
    // Use and Generate both admit work on the admitted Run: this decide step is
    // their one authority check (step 2, check once at admission).
    if (completing) await assertControllerDominates(args, opened.accepted, ingressContext, deps.isAcceptedAuthorizationCurrent, deps);
    else assertRunResourceRestriction(args.context, { machineId: opened.accepted.machineId,
      project: opened.accepted.workspaceTarget.project }, deps.normalizeAbsolutePath);
    if (args.actionId === 'workflow.run.invocations.publish_draft' || args.input.mode === 'use_result') {
      assertRunTextFromItsPerson(args.context, opened.accepted);
    }
    const callerAccountId = await deps.resolveAccountId(signal);
    // Execution/approval authority does not identify the author of supplied bytes.
    const author = artifactSavedByFromActionContextV1({ ...args.context, runtimeAccountId: callerAccountId });
    const suppliedResultSource = author?.kind === 'agent'
      ? { kind: 'published', by: 'agent' } as const
      : { kind: 'human', accountId: callerAccountId } as const;
    const structure = await reviewStructure(opened, prior, signal);
    const contract = reviewResultContract(opened, structure);
    const agent = structure.leaf.kind === 'step' ? structure.leaf : undefined;
    const normalizeCodeResult = (value: WorkflowProgressEnvelopeV1['result']) =>
      storeWorkflowCodeResult(structure.leaf, value);
    const readReviewAnswer = (stored: WorkflowProgressEnvelopeV1['result']) => {
      const value = normalizeCodeResult(stored);
      return agent === undefined || value === undefined ? value : readWorkflowStepResult(agent, value).value;
    };
    const recordReviewAnswer = (value: WorkflowProgressEnvelopeV1['result']) => {
      if (agent === undefined || value === undefined) return value;
      const priorResult = prior.progress.result;
      const count = priorResult === undefined ? undefined : readWorkflowStepResult(agent, priorResult).consumedImageCount;
      return storeWorkflowStepResult(agent, value, count);
    };
    const submittedValue = normalizeCodeResult('value' in args.input ? args.input.value : undefined);
    const wait = structure.leaf.kind === 'wait' ? structure.leaf : undefined;
    const fieldless = wait !== undefined && contract === undefined;
    const update = args.actionId === 'workflow.run.invocations.complete_review' && args.input.mode === 'use_result'
      ? args.input.update : undefined;
    if (update && !wait) throw workflowError('invalid_input');
    const note = args.actionId === 'workflow.run.invocations.complete_review' && args.input.mode === 'use_result'
      ? args.input.note?.trim() || undefined : undefined;
    const requireValidValue = (value: WorkflowProgressEnvelopeV1['result']) => {
      if (fieldless) {
        if (value !== undefined) throw workflowError('invalid_input');
        return;
      }
      if (value === undefined) throw workflowError('invalid_input');
      if (structure.leaf.kind === 'code' && readWorkflowCodeResultValueError(value) !== undefined) throw workflowError('invalid_input');
      const decoded = decodeExecutionRunResultObservation({ encoding: 'typed', value }, contract);
      if (!decoded.ok) throw workflowError('invalid_input');
    };
    const completeOutput = (run: WorkflowRunSummaryV1, row: OpenedRow) => WorkflowActionOutputSchemasV1['workflow.run.invocations.complete_review'].parse({
      run, invocation: row.index, disposition: args.actionId === 'workflow.run.invocations.complete_review' && args.input.mode === 'generate' ? 'generation_requested' : 'completed',
    });
    const exactDecision = (row: OpenedRow) => {
      if (args.actionId !== 'workflow.run.invocations.complete_review') return false;
      const decision = row.progress.review?.decision;
      if (!decision || decision.kind !== args.input.mode || decision.requestedFromContentRevision !== input.expectedContentRevision) return false;
      if (args.input.mode === 'generate') return true;
      if (args.input.mode === 'withdraw') return sameStrictJsonValue(row.progress.review?.resultSource, suppliedResultSource);
      const source = row.progress.review?.resultSource;
      const compareSource = args.input.value !== undefined || (wait !== undefined && source !== undefined);
      if (decision.kind !== 'use_result') return false;
      if (update && decision.update) {
        const { revisionRecord } = decision.update;
        const prepared = openWorkflowRunRevisionRecordV1({ ...openMode(opened.enc), accountId: opened.accountId,
          runId: input.runId, selector: { recordId: revisionRecord.id }, revisionRecord });
        if (update.requestId !== decision.update.requestId || prepared.kind !== 'available'
          || prepared.content.requestDigest !== workflowRunUpdateRequestDigestV1(update)) return false;
      } else if (update || decision.update) return false;
      return decision.note === note
        && sameStrictJsonValue(decision.followUp ?? null, args.input.followUp ?? null)
        && (!compareSource || sameStrictJsonValue(source, suppliedResultSource))
        && (submittedValue === undefined || sameStrictJsonValue(readReviewAnswer(row.progress.result), submittedValue));
    };
    const rejoin = async (fresh: OpenedRun, row: OpenedRow) => {
      if (!exactDecision(row) || args.actionId !== 'workflow.run.invocations.complete_review') return undefined;
      if (args.input.mode !== 'generate') {
        return row.index.lifecycle === 'completed' || (args.input.mode === 'use_result' && row.index.lifecycle === 'failed')
          ? completeOutput(fresh.snapshot.run, row) : undefined;
      }
      if (classifyWorkflowHoldV1({ lifecycle: row.index.lifecycle, progress: row.progress, isCurrent: true }) === 'generate') return completeOutput(fresh.snapshot.run, row);
      if (row.index.lifecycle !== 'superseded') return undefined;
      const replacementId = deriveWorkflowReplacementId(['workflow.review.generate', input.runId, row.index.id, input.expectedContentRevision]);
      const replacement = await readPriorProgress(input.runId, replacementId, fresh, signal);
      if (replacement.index.lifecycle === 'superseded' || replacement.index.lifecycle === 'cancelled'
        || replacement.index.runId !== row.index.runId || replacement.index.parentRecordId !== row.index.parentRecordId
        || replacement.index.memberOrdinal !== row.index.memberOrdinal || BigInt(replacement.index.attempt) !== BigInt(row.index.attempt) + 1n
        || replacement.progress.previousAttemptRecordId !== row.index.id
        || replacement.progress.logicalInvocationRecordId !== row.progress.logicalInvocationRecordId
        || replacement.progress.blockKind !== row.progress.blockKind
        || !sameStrictJsonValue(replacement.progress.invocationPath, row.progress.invocationPath)) return undefined;
      return completeOutput(fresh.snapshot.run, replacement);
    };
    if (args.actionId === 'workflow.run.invocations.complete_review' && args.input.mode === 'generate') {
      if (structure.leaf.kind !== 'step' || !await resolveWorkflowRetainedConversationAttemptV1({ invocation: prior,
        readInvocation: id => readPriorProgress(input.runId, id, opened, signal) })) throw workflowError('continuation_unavailable');
      if (prior.progress.uncertainPriorEffects && args.input.acknowledgeUncertainPriorEffects !== true) throw unacknowledgedPriorEffects();
      if (!prior.progress.uncertainPriorEffects && args.input.acknowledgeUncertainPriorEffects === true) throw workflowError('invalid_input');
    }
    const existing = await rejoin(opened, prior);
    if (existing) return existing;
    if (prior.index.contentRevision !== input.expectedContentRevision) throw workflowError('currentness_conflict');
    if (prior.index.waitDateOnly === true) throw workflowError('ineligible_state');
    const held = prior.index.lifecycle === 'waiting_for_review';
    if (completing && !held) throw workflowError('ineligible_state');
    if (!isWorkflowDraftPublicationLifecycleV1(prior.index.lifecycle)
      || (!held && structure.leaf.kind === 'wait')) throw workflowError('ineligible_state');
    const publishesProvisional = !completing
      && agent?.showProvisionalResult === true && !agent.pauseForReview && prior.index.lifecycle === 'running';
    if (structure.leaf.kind !== 'wait' && !structure.leaf.pauseForReview && !publishesProvisional) {
      throw workflowError('ineligible_state');
    }
    if (!held && prior.progress.previousAttemptRecordId) {
      const previous = await readPriorProgress(input.runId, prior.progress.previousAttemptRecordId, opened, signal);
      if (previous.progress.review?.decision?.kind === 'generate') throw workflowError('ineligible_state');
    }
    let progress: WorkflowProgressEnvelopeV1;
    if (args.actionId === 'workflow.run.invocations.publish_draft') {
      requireValidValue(submittedValue);
      progress = WorkflowProgressEnvelopeV1Schema.parse({ ...prior.progress,
        ...(publishesProvisional ? { provisionalResult: submittedValue } : {
          result: recordReviewAnswer(submittedValue),
          review: { ...prior.progress.review, resultSource: { kind: 'published', by: suppliedResultSource.kind === 'human' ? 'user' : 'agent' } },
        }),
      });
    } else if (args.input.mode === 'use_result') {
      const value = submittedValue === undefined ? readReviewAnswer(prior.progress.result) : submittedValue;
      if (wait?.choices) {
        const choice = wait.choices.find(choice => choice.id === value);
        if (!choice || (choice.requireNote && note === undefined)) throw workflowError('invalid_input');
      }
      if (contract !== undefined || !wait?.choices) requireValidValue(value);
      if (!wait && note !== undefined) throw workflowError('invalid_input');
      if (args.input.followUp?.kind === 'run_started') {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) throw workflowError('invalid_input');
        const plan = record(value);
        if (typeof plan.document !== 'string' || plan.proposal === undefined) throw workflowError('invalid_input');
        const child = await openAccepted(args.input.followUp.runId, signal);
        if (!matchesWorkflowAcceptedDefinitionV1(child.accepted.authoredDefinition, plan.proposal,
            ingressContext ? { context: ingressContext } : {})) throw workflowError('invalid_input');
      }
      let preparedUpdate;
      if (update) {
        const prepared = await prepareRunUpdate({ actionId: 'workflow.run.update', context: args.context,
          input: { runId: input.runId, ...update } }, opened, ingressContext, 'review');
        if ('kind' in prepared) throw workflowError(prepared.kind === 'accepted' ? 'currentness_conflict' : prepared.kind);
        preparedUpdate = { requestId: update.requestId, revisionRecord: prepared.revisionRecord };
      }
      progress = WorkflowProgressEnvelopeV1Schema.parse({ ...prior.progress, ...(value === undefined ? {} : { result: recordReviewAnswer(value) }),
        review: { ...prior.progress.review, ...(wait || args.input.value !== undefined ? { resultSource: suppliedResultSource } : {}),
          decision: { kind: 'use_result', requestedFromContentRevision: input.expectedContentRevision,
            ...(note === undefined ? {} : { note }), ...(args.input.followUp ? { followUp: args.input.followUp } : {}),
            ...(preparedUpdate ? { update: preparedUpdate } : {}) } } });
    } else if (args.input.mode === 'withdraw') {
      if (!wait) throw workflowError('ineligible_state');
      if (!workflowWaitAsksForAnswerV1(wait)) throw workflowError('invalid_input', undefined,
        'This step only asks whether to go on, so there is no answer to withdraw. Continue it, or stop the Run.');
      const { result: _unanswered, ...unanswered } = prior.progress;
      progress = WorkflowProgressEnvelopeV1Schema.parse({ ...unanswered, review: { resultSource: suppliedResultSource,
        decision: { kind: 'withdraw', requestedFromContentRevision: input.expectedContentRevision } } });
    } else {
      progress = WorkflowProgressEnvelopeV1Schema.parse({ ...prior.progress, review: { ...prior.progress.review,
        decision: { kind: 'generate', requestedFromContentRevision: input.expectedContentRevision } } });
    }
    const checkFailure = args.actionId === 'workflow.run.invocations.complete_review' && args.input.mode === 'use_result'
      && agent && progress.result !== undefined
      ? readWorkflowTestStepCheckFailureV1(structure.effectivePurpose, agent, progress.result) : undefined;
    if (args.actionId === 'workflow.run.invocations.complete_review' && args.input.mode !== 'generate') {
      // The held reason describes the earlier answer. A failed check is the outcome of the accepted answer.
      const { reason: _heldReason, ...settledProgress } = progress;
      progress = applyWorkflowInvocationFactV1(checkFailure ? settledProgress : progress,
        checkFailure ? { reason: checkFailure.code, reasonMessage: checkFailure.message } : {}, {
          previousLifecycle: prior.index.lifecycle, lifecycle: checkFailure ? 'failed' : 'completed', observedAtMs: Date.now(),
        });
    }
    const contentEnvelope = sealReviewProgress(opened, prior.index, progress);
    let stored: unknown;
    try {
      stored = await deps.storage.execute({ operation: completing ? 'invocations.complete_review' : 'invocations.publish_draft',
        runId: input.runId, invocationId: prior.index.id, invocationAttempt: prior.index.attempt,
        expectedContentRevision: input.expectedContentRevision, accountCurrentness: opened.enc.witness, contentEnvelope,
        ...(args.actionId === 'workflow.run.invocations.complete_review' ? { mode: args.input.mode } : {}),
        ...(checkFailure ? { lifecycle: 'failed' } : {}),
        ...(update ? { updateRequestId: update.requestId } : {}) }, signal ? { signal } : {});
    } catch (error) {
      if (completing && isIndeterminateWrite(error)) {
        const fresh = await openAccepted(input.runId, signal);
        const row = await readPriorProgress(input.runId, prior.index.id, fresh, signal);
        const joined = await rejoin(fresh, row);
        if (joined) return joined;
        throw workflowError('currentness_conflict');
      }
      translateStorageError(error);
    }
    const body = record(stored);
    const invocation = record(body.invocation);
    const index = WorkflowRunInvocationIndexV1Reader.parse(invocation.index);
    if (index.id !== prior.index.id || index.runId !== input.runId || index.attempt !== prior.index.attempt) throw workflowError('content_unavailable');
    const published = openProgress(input.runId, index, invocation.contentEnvelope, opened);
    if (args.actionId === 'workflow.run.invocations.publish_draft') return WorkflowActionOutputSchemasV1[args.actionId].parse({
      invocation: { index, progress: published, parentRevision: body.parentRevision } });
    return WorkflowActionOutputSchemasV1[args.actionId].parse({ run: WorkflowRunSummaryV1Reader.parse(body.run), invocation: index, disposition: body.disposition });
  };

  function readLocatorRepairBrowserBinding(row: PriorInvocationRow): string | undefined {
    const { execution, invocationPath } = row.progress;
    if (execution?.kind !== 'action') return undefined;
    const { browserSessionId, viewId } = execution.input;
    if (typeof browserSessionId !== 'string' || typeof viewId !== 'string') return undefined;
    const callDepth = invocationPath.scope.map(frame => frame.kind).lastIndexOf('workflow') + 1;
    return JSON.stringify([browserSessionId, viewId, invocationPath.scope.slice(0, callDepth)]);
  }

  function readLocatorRepairBrowserCapture(
    failed: PriorInvocationRow,
    browserRows: readonly PriorInvocationRow[],
  ): WorkflowLocatorRepairBrowserCaptureV1 {
    const failedSequence = BigInt(failed.index.sequence);
    let open: { sequence: bigint; request: zodMiniCore0.infer<typeof BrowserOpenViewCommandV1Schema> } | undefined;
    let viewport: { sequence: bigint; request: zodMiniCore0.infer<typeof BrowserSetViewportCommandV1Schema> } | undefined;
    for (const row of browserRows) {
      const sequence = BigInt(row.index.sequence);
      const execution = row.progress.execution;
      if (sequence >= failedSequence || execution?.kind !== 'action') continue;
      const settled = BrowserCommandDispatchResultV1AnswerSchema.safeParse(row.progress.result);
      if (!settled.success || settled.data.status !== 'dispatched' || settled.data.commandId !== execution.input.commandId) continue;
      if (execution.actionId === BROWSER_VIEW_OPEN_ACTION_ID_V1 && (!open || sequence > open.sequence)) {
        const request = BrowserOpenViewCommandV1Schema.safeParse(execution.input);
        if (request.success) open = { sequence, request: request.data };
      }
      if (execution.actionId === BROWSER_VIEW_SET_VIEWPORT_ACTION_ID_V1 && (!viewport || sequence > viewport.sequence)) {
        const request = BrowserSetViewportCommandV1Schema.safeParse(execution.input);
        if (request.success) viewport = { sequence, request: request.data };
      }
    }
    const capture: WorkflowLocatorRepairBrowserCaptureV1 = {};
    if (open?.request.target.kind === 'externalUrl') {
      const { targetId, url } = open.request.target;
      const { username, password } = new URL(url);
      const { profileId } = open.request;
      capture.browserOpen = {
        targetId,
        ...(!username && !password ? { url } : {}),
        ...(profileId === undefined ? {} : { profileId }),
      };
    }
    const emulation = viewport && (!open || viewport.sequence > open.sequence) ? viewport.request.emulation : open?.request.emulation;
    if (emulation) capture.browserViewport = emulation;
    return capture;
  }

  async function readCompletedLocatorRepairSearch(
    search: Awaited<ReturnType<typeof readAccepted>>,
    searchStep: NonNullable<ReturnType<typeof readWorkflowLocatorRepairSearchStepV1>>,
    opened: Awaited<ReturnType<typeof readAccepted>>,
    originalRequester: string,
    repairInput: Pick<typeof searchStep.marker, 'runId' | 'previousSearchRunId' | 'occurrences'>,
    signal?: AbortSignal,
  ) {
    const searchId = search.snapshot.run.id;
    const project = opened.accepted.workspaceTarget.project;
    const searchOrigin = search.accepted.origin?.actionRequestAttributionV1 ?? search.accepted.origin?.authenticatedStarterV1;
    if (search.accountId !== opened.accountId || (searchOrigin?.requester?.accountId ?? search.accountId) !== originalRequester
      || search.accepted.source.kind !== 'inline' || search.accepted.source.sourceArtifactId !== undefined
      || ('executionSeed' in search.accepted && search.accepted.executionSeed !== undefined)
      || search.snapshot.run.id !== workflowLocatorRepairSearchRunIdV1(repairInput.runId, searchStep.marker.previousSearchRunId)
      || search.snapshot.run.state !== 'succeeded' || search.snapshot.run.workflowCustodyState !== 'settled'
      || !sameStrictJsonValue(search.accepted.inputs.repair, { ...repairInput, occurrences: searchStep.marker.occurrences })
      || !sameStrictJsonValue(search.accepted.workspaceTarget.project, project)) throw workflowError('content_unavailable');

    // Confirm the physical child is the fresh Session's result for this exact step.
    const graph = await readInvocationGraph(searchId, search, signal);
    const rows = [...graph.values()].filter(row => row.progress.invocationPath.blockId === WORKFLOW_LOCATOR_REPAIR_STEP_ID_V1
      && row.progress.invocationPath.scope.length === 0);
    const step = rows[0];
    if (rows.length !== 1 || step?.index.lifecycle !== 'completed' || step.progress.execution?.kind !== 'session'
      || step.progress.review !== undefined || step.progress.result === undefined) throw workflowError('content_unavailable');
    const result = WorkflowLocatorRepairResultV1Schema.safeParse(readWorkflowStepResult(searchStep.step, step.progress.result).value);
    if (!result.success) throw workflowError('content_unavailable');

    return result.data;
  }

  function readVerifiedLocatorRepair(
    result: zodMiniCore0.infer<typeof WorkflowLocatorRepairResultV1Schema>,
    marker: NonNullable<ReturnType<typeof readWorkflowLocatorRepairSearchStepV1>>['marker'],
    occurrence: string,
    definitionRef: string,
    target: NonNullable<ReturnType<typeof readWorkflowLocatorRepairTargetV1>>,
  ) {
    const matches = result.repairs.filter(repair => repair.occurrence === occurrence);
    const repair = matches.length === 1 ? matches[0] : undefined;
    const capture = marker.targets.find(entry => entry.occurrence === occurrence);
    return repair?.kind === 'verified' && capture?.definitionRef === definitionRef && capture.leafId === target.leafId
      && sameStrictJsonValue(capture.oldLocator, target.locator)
      && sameStrictJsonValue(repair.source, projectWorkflowLocatorRepairSourceV1(capture)) ? repair : undefined;
  }

  async function readLocatorRepairInputApproval(
    runId: string,
    source: Extract<WorkflowRunStartRequestV1['source'], { kind: 'repo' }>,
    next: WorkflowAcceptedSnapshotV1,
    yaml: string,
    accountId: string,
    context: ActionExecutorContext,
  ) {
    const reference = source.locatorRepair;
    if (!reference || !source.locatorRepairDigests || Object.keys(source.locatorRepairDigests).length !== 1
      || next.source.kind !== 'repo' || source.locatorRepairDigests[source.workflow] !== next.source.digest
      || next.authoredDefinition.purpose !== 'test' || Object.keys(next.frozenChildren).length !== 0
      || runId !== workflowLocatorRepairAcceptedRunIdV1(reference.searchRunId, [reference.occurrence])) return;
    try {
      const [prior, search] = await Promise.all([readAccepted(reference.failedRunId, context.signal),
        readAccepted(reference.searchRunId, context.signal)]);
      const { accepted, snapshot } = prior;
      if (prior.accountId !== accountId || accepted.origin?.authenticatedStarterV1?.requester.accountId !== accountId
        || accepted.origin.authenticatedStarterV1.requester.serverId !== next.origin?.authenticatedStarterV1?.requester.serverId
        || accepted.startedBy !== 'user' || accepted.origin.triggerAsks
        || (accepted.origin.actionPolicy?.surface !== 'ui' && accepted.origin.actionPolicy?.surface !== 'cli')
        || snapshot.run.state !== 'failed' || snapshot.run.workflowCustodyState !== 'settled'
        || accepted.source.kind !== 'repo' || accepted.source.workflow !== source.workflow
        || accepted.source.digest === next.source.digest || accepted.source.versionApproval?.kind !== 'start'
        || accepted.source.versionApproval.accountId !== accountId
        || accepted.repositoryDigests?.[source.workflow] !== accepted.source.digest
        || !sameStrictJsonValue(accepted.workspaceTarget.project, next.workspaceTarget.project)
        || accepted.authoredDefinition.purpose !== 'test' || Object.keys(accepted.frozenChildren).length !== 0) return;
      const searchStep = readWorkflowLocatorRepairSearchStepV1(search.accepted.authoredDefinition);
      const marker = searchStep?.marker;
      if (!searchStep || !marker || marker.runId !== reference.failedRunId || !marker.occurrences.includes(reference.occurrence)) return;
      const capture = marker.targets.find(entry => entry.occurrence === reference.occurrence);
      if (!capture || !('digest' in capture) || capture.digest !== accepted.source.digest) return;
      const result = await readCompletedLocatorRepairSearch(search, searchStep, prior, accountId,
        { runId: marker.runId, occurrences: marker.occurrences,
          ...(marker.previousSearchRunId ? { previousSearchRunId: marker.previousSearchRunId } : {}) }, context.signal);
      const lineage = createInvocationLineageReader(reference.failedRunId, prior, context.signal);
      const row = await lineage.readRowById(reference.occurrence);
      if (row?.index.lifecycle !== 'failed' || !await lineage.readCurrentAncestry(row)) return;
      const target = readWorkflowLocatorRepairTargetV1(accepted.authoredDefinition, accepted.frozenChildren,
        row.progress.invocationPath, row.progress.reason?.code);
      if (!target || target.definitionRef !== null) return;
      const repair = readVerifiedLocatorRepair(result, marker, reference.occurrence, source.workflow, target);
      const definition = repair && replaceWorkflowLocatorV1(target, repair.locator);
      if (!definition || !sameStrictJsonValue(definition, next.authoredDefinition, { omitUndefinedObjectMembers: true })
        || computeSha256HexDigest(yaml) !== next.source.digest) return;
      const previousYaml = await readWorkflowYamlLocatorTokenV1(yaml, definition, target.leafId, reference.previousLocatorYaml);
      if (previousYaml !== null && computeSha256HexDigest(previousYaml) === accepted.source.digest
        && await editWorkflowYamlLocatorsV1(previousYaml, accepted.authoredDefinition, definition, [target.leafId]) === yaml) return prior;
    } catch {
      // Unavailable proof leaves Start's ordinary repair consent in place.
      context.signal?.throwIfAborted();
    }
  }

  async function repairLocator(
    args: Extract<RunArgs, { actionId: typeof WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1 | typeof WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1 }>,
    selected: Awaited<ReturnType<typeof readAccepted>>,
  ) {
    const { occurrences } = args.input;
    const { context } = args;
    const search = args.actionId === WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1 ? selected : undefined;
    const searchStep = search ? readWorkflowLocatorRepairSearchStepV1(search.accepted.authoredDefinition) : undefined;
    if (search && !searchStep) throw workflowError('content_unavailable');
    const runId = searchStep?.marker.runId ?? args.input.runId;
    const opened = search ? await readAccepted(runId, context.signal) : selected;
    const { accepted, snapshot } = opened;
    if (!isTerminalAutomationRunStateV3(snapshot.run.state) || snapshot.run.workflowCustodyState !== 'settled') {
      throw workflowError('invalid_input');
    }
    const originalRequester = (accepted.origin?.actionRequestAttributionV1 ?? accepted.origin?.authenticatedStarterV1)?.requester?.accountId
      ?? opened.accountId;
    const currentRequester = context.actionRequestAttributionV1?.requester?.accountId ?? readActionPrincipalAccountIdV1(context)
      ?? await deps.resolveAccountId(context.signal);
    if (originalRequester !== currentRequester) throw workflowError('run_access_denied');
    const source = accepted.source;
    if (!isWorkflowLocatorRepairSourceEligible(source, 'executionSeed' in accepted && accepted.executionSeed !== undefined)) {
      throw workflowError('source_unavailable');
    }
    const project = accepted.workspaceTarget.project;
    assertRunResourceRestriction(context, { machineId: project.machineId, project }, deps.normalizeAbsolutePath);
    const child = context.executeOrdinaryChildAction;
    if (!child) throw workflowError('source_unavailable');
    // A target names the place; the accepted Run's other workspace facts are its Machine's own to resolve again.
    const placement = { externalActionTarget: { kind: 'machine' as const, machineId: project.machineId,
      project: { machineId: project.machineId, directory: project.directory,
        ...(project.workspaceRefId ? { workspaceRefId: project.workspaceRefId } : {}) } } };

    const previousSearchRunId = args.actionId === WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1
      ? args.input.previousSearchRunId : searchStep?.marker.previousSearchRunId;
    const searchId = search ? args.input.runId : workflowLocatorRepairSearchRunIdV1(runId, previousSearchRunId);
    const lineage = createInvocationLineageReader(runId, opened, context.signal);
    const occurrenceRows = await Promise.all(occurrences.map(async occurrence => {
      const row = await lineage.readRowById(occurrence);
      if (!row) throw workflowError('invocation_not_found');
      if (!await lineage.readCurrentAncestry(row)) throw workflowError('currentness_conflict');
      return row;
    }));
    if (!search) {
      const readMatchingSearch = (candidate: typeof opened) => {
        const { accepted, snapshot, accountId } = candidate;
        const marker = readWorkflowLocatorRepairSearchStepV1(accepted.authoredDefinition)?.marker;
        const requester = (accepted.origin?.actionRequestAttributionV1 ?? accepted.origin?.authenticatedStarterV1)
          ?.requester?.accountId ?? accountId;
        if (requester !== currentRequester || accountId !== opened.accountId || accepted.source.kind !== 'inline'
          || marker?.runId !== runId || !sameStrictJsonValue(accepted.workspaceTarget.project, project)
          || snapshot.run.id !== workflowLocatorRepairSearchRunIdV1(runId, marker.previousSearchRunId)) {
          throw workflowError('currentness_conflict');
        }
        return marker;
      };
      const prior = await readAccepted(searchId, context.signal).catch(error => {
        if (!isNotFound(error)) throw error;
        return undefined;
      });
      if (prior) {
        if (!sameStrictJsonValue(readMatchingSearch(prior).occurrences, occurrences)) throw workflowError('currentness_conflict');
        return WorkflowRunStartResultV1Schema.parse({ run: prior.snapshot.run, admission: 'existing' });
      }
      if (previousSearchRunId !== undefined) readMatchingSearch(await readAccepted(previousSearchRunId, context.signal));
    }
    const repairInput = { runId, occurrences, ...(previousSearchRunId === undefined ? {} : { previousSearchRunId }) };

    const savedId = readWorkflowSourceDefinitionId(source);
    const root = source.kind === 'repo' ? source.workflow : savedId;
    if (!root) throw workflowError('source_unavailable');
    const targets = occurrenceRows.map(row => {
      const occurrence = row.index.id;
      const target = readWorkflowLocatorRepairTargetV1(accepted.authoredDefinition, accepted.frozenChildren,
        row.progress.invocationPath, row.progress.reason?.code);
      if (row.index.lifecycle !== 'failed' || !target) {
        throw workflowError('invalid_input');
      }
      const definitionRef = target.definitionRef ?? root;
      const parsed = parseWorkflowDefinitionRefV1(definitionRef);
      const savedRoot = target.definitionRef === null && savedId !== undefined;
      if (!savedRoot && parsed?.kind !== 'repo' && parsed?.kind !== 'artifact') throw workflowError('source_unavailable');
      const request = !savedRoot && parsed?.kind === 'repo' ? { workflow: definitionRef } : { definitionId: definitionRef };
      const authoredFingerprint = target.definitionRef === null
        ? fingerprintWorkflowLocatorRepairLeafV1(target.leaf)
        : accepted.materializedLeaves.find(leaf => leaf.sourceKey === target.definitionRef && leaf.blockId === target.leafId)
          ?.authoredLocatorLeafFingerprint;
      return { occurrence, definitionRef, target, request, authoredFingerprint, row };
    });

    const failure = (error: unknown) => {
      const typed = parseActionExecuteFailure(error instanceof Error ? error.cause : undefined) ?? parseActionExecuteFailure(error);
      if (typed) return ActionExecuteFailureSchema.parse(typed);
      const failureCause = projectActionFailureCauseV1(error, args.actionId, { allowUnknownErrorCode: true });
      const errorCode = failureCause.errorCode ?? 'action_failed';
      return { ok: false as const, errorCode, error: errorCode, failureCause };
    };
    // Home lets a token's Run read no Workflow once it is settled. The Run holds the version it ran; Accept reads the current one.
    const startBinding = context.externalActionExecutionAuthorization?.binding;
    const keepsAcceptedVersion = startBinding !== undefined && 'credentialId' in startBinding
      && startBinding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1;
    const readDefinition = async (request: typeof targets[number]['request']) => {
      const result = await child(WORKFLOW_DEFINITION_GET_ACTION_ID_V1, request, placement);
      if (!result.ok) throw createActionExecuteFailureError(result);
      const parsed = WorkflowDefinitionGetActionResultV1Schema.safeParse(result.result);
      if (!parsed.success) throw workflowError('content_unavailable');
      return parsed.data;
    };
    if (args.actionId === WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1) {
      const reads = new Map<string, ReturnType<typeof readDefinition>>();
      const bindings = targets.map(item => readLocatorRepairBrowserBinding(item.row));
      const browserRows = new Map<string, PriorInvocationRow[]>();
      for (const binding of bindings) if (binding !== undefined) browserRows.set(binding, []);
      if (browserRows.size > 0) {
        const graph = await readInvocationGraph(runId, opened, context.signal);
        for (const id of graph.currentParents.keys()) {
          const row = graph.get(id)!;
          const execution = row.progress.execution;
          if (row.index.lifecycle !== 'completed' || execution?.kind !== 'action'
            || (execution.actionId !== BROWSER_VIEW_OPEN_ACTION_ID_V1
              && execution.actionId !== BROWSER_VIEW_SET_VIEWPORT_ACTION_ID_V1)) continue;
          const binding = readLocatorRepairBrowserBinding(row);
          if (binding !== undefined) browserRows.get(binding)?.push(row);
        }
      }
      const captures = await Promise.allSettled(targets.map(async (item, index) => {
        const binding = bindings[index];
        const capture = { occurrence: item.occurrence, definitionRef: item.definitionRef, leafId: item.target.leafId,
          oldLocator: item.target.locator,
          ...(binding === undefined ? {} : readLocatorRepairBrowserCapture(item.row, browserRows.get(binding) ?? [])) };
        const originalDigest = accepted.repositoryDigests?.[item.definitionRef]
          ?? (source.kind === 'repo' && item.definitionRef === root ? source.digest : undefined);
        const originalRevision = (source.kind === 'saved' || source.kind === 'automation') && item.definitionRef === root
          ? source.revision : undefined;
        if (keepsAcceptedVersion) {
          if (!item.authoredFingerprint) throw workflowError('content_unavailable');
          return { ...capture, ...(originalDigest !== undefined ? { digest: originalDigest }
            : originalRevision !== undefined ? { revision: originalRevision } : {}) };
        }
        let reading = reads.get(item.definitionRef);
        if (!reading) {
          reading = readDefinition(item.request);
          reads.set(item.definitionRef, reading);
        }
        const definition = await reading;
        const { target } = item;
        const digest = 'digest' in definition ? definition.digest : undefined;
        const revision = 'revision' in definition ? definition.revision : undefined;
        const authored = 'document' in definition ? definition.document.definition : definition.definition;
        const currentTarget = readWorkflowLocatorRepairTargetV1(authored, {}, target.path, 'selector_not_found');
        if (!currentTarget || !item.authoredFingerprint
          || fingerprintWorkflowLocatorRepairLeafV1(currentTarget.leaf) !== item.authoredFingerprint
          || !sameStrictJsonValue(currentTarget.locator, target.locator)
          // An App Run keeps its draft, including start choices. Only the exact saved step may be repaired.
          || (source.kind !== 'inline' && target.definitionRef === null && !sameStrictJsonValue(omitWorkflowSavedFromV1(authored), target.definition))
          || (originalDigest !== undefined && digest !== originalDigest)
          || (originalRevision !== undefined && !sameStrictJsonValue(originalRevision, revision))) {
          throw workflowError('currentness_conflict');
        }
        return { ...capture, ...(digest !== undefined ? { digest } : { revision }) };
      }));
      context.signal?.throwIfAborted();
      const captured = captures.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      if (captured.length === 0) {
        const first = captures.find(result => result.status === 'rejected');
        throw first?.reason ?? workflowError('content_unavailable');
      }
      const refusals = captures.flatMap((result, index) => {
        if (result.status === 'fulfilled') return [];
        const { occurrence, target } = targets[index];
        return [{ kind: 'no_repair' as const, occurrence, oldLocator: target.locator, reason: 'source_refused' as const,
          errorCode: failure(result.reason).errorCode }];
      });
      const currentTargets = targets.filter((_, index) => captures[index].status === 'fulfilled');
      const readChoice = async (definition: WorkflowDefinitionV1, sourceKey: string,
        readInputs: () => Promise<typeof accepted.inputs>, occurrenceBlockId?: string) => {
        const defaults = definition.defaults;
        if (defaults.agentTarget || defaults.engine?.kind === 'input' || defaults.roleId) {
          if (!defaults.roleId) {
            const { selection } = resolveWorkflowStepSelectionV1({ defaults,
              ...(defaults.engine?.kind === 'input' ? { inputs: await readInputs() } : {}) });
            if (selection.agentTarget) return selection;
          } else {
            const inherited = accepted.materializedLeaves.find(leaf => leaf.sourceKey === sourceKey && leaf.role?.roleId === defaults.roleId
              && leaf.selection.agentTarget);
            if (inherited) return inherited.selection;
          }
        }
        for (const block of walkWorkflowBlocks(definition.blocks)) {
          if ((block.kind !== 'step' && block.id !== occurrenceBlockId) || !('execution' in block)
            || !workflowSelectionChoosesEngineV1(block.execution)) continue;
          const leaf = accepted.materializedLeaves.find(entry => entry.sourceKey === sourceKey && entry.blockId === block.id);
          if (!leaf || leaf.engineBindings?.reference.kind === 'item') continue;
          const { selection } = leaf.engineBindings ? resolveWorkflowAcceptedStepSelectionV1(leaf, undefined, await readInputs()) : leaf;
          if (selection.agentTarget) return selection;
        }
        return undefined;
      };
      const rootInputs = async () => accepted.inputs;
      let selection = await readChoice(accepted.authoredDefinition, '$root', rootInputs);
      for (const { target, row } of currentTargets) {
        if (selection) break;
        if (target.definitionRef === null) {
          selection = await readChoice(target.definition, '$root', rootInputs, target.leafId);
        } else {
          const scope = row.progress.invocationPath.scope.find(entry => entry.kind === 'workflow');
          selection = await readChoice(accepted.authoredDefinition, '$root', rootInputs, scope?.blockId)
            ?? await readChoice(target.definition, target.definitionRef, async () => {
              const structure = await resolveWorkflowInvocationStructureV1({ definition: accepted.definition,
                frozenChildren: accepted.frozenChildren, invocation: row, inputs: accepted.inputs,
                keyOfInvocation: invocation => invocation.index.id,
                readInvocation: id => readPriorProgress(runId, id, opened, context.signal) });
              if (!structure) throw workflowError('content_unavailable');
              return structure.inputs;
            }, target.leafId);
        }
      }
      const definition = workflowLocatorRepairDefinitionV1(repairInput, captured, currentTargets.map(({ target }) => target.definition),
        selection, refusals);
      const started = await child(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId: searchId, source: { kind: 'inline', definition }, inputs: { repair: repairInput },
        executionTarget: { kind: 'session' },
      }, placement);
      if (!started.ok) throw createActionExecuteFailureError(started);
      const deferred = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(started.result);
      return deferred.success ? deferred.data : WorkflowRunStartResultV1Schema.parse(started.result);
    }

    if (!search || !searchStep) throw workflowError('content_unavailable');
    const result = await readCompletedLocatorRepairSearch(search, searchStep, opened, originalRequester, repairInput, context.signal);

    type Target = typeof targets[number];
    type ChangeGroup = { first: Target; operations: {
      target: Target['target']; locator: Target['target']['locator'];
      authoredFingerprint: Target['authoredFingerprint'];
    }[] };
    const changes = new Map<string, ChangeGroup>();
    for (const item of targets) {
      const { target, occurrence, definitionRef } = item;
      const repair = readVerifiedLocatorRepair(result, searchStep.marker, occurrence, definitionRef, target);
      if (!repair) throw workflowError('invalid_input');
      const group = changes.get(definitionRef) ?? { first: item, operations: [] };
      const previous = group.operations.find(operation => operation.target.leafId === target.leafId);
      if (previous && !sameStrictJsonValue(previous.locator, repair.locator)) {
        throw workflowError('invalid_input', { code: 'conflicting_locator_proposals', blockId: target.leafId });
      }
      if (!previous) group.operations.push({ target, locator: repair.locator, authoredFingerprint: item.authoredFingerprint });
      changes.set(definitionRef, group);
    }

    let testSelection = accepted.testSelection?.request;
    const testsToCheck = new Map<string, WorkflowSelectedTestV1>();
    if (accepted.definition.purpose === 'suite') {
      const locateTest = createWorkflowEnclosingSuiteTestLocatorV1(accepted.definition);
      let includesSharedSteps = false;
      for (const { row } of targets) {
        const test = locateTest(row.progress.invocationPath);
        if (test) testsToCheck.set(JSON.stringify(test), test);
        else includesSharedSteps = true;
      }
      // Accept uses an order-independent Run ID, so repeated choices must send the same request.
      if (!includesSharedSteps && testsToCheck.size > 0) {
        testSelection = {
          kind: 'exact',
          tests: [...testsToCheck].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, test]) => test),
        };
      } else if (testSelection?.kind === 'exact') {
        for (const test of testSelection.tests) testsToCheck.set(JSON.stringify(test), test);
      }
    }

    const pinnedRoot = testsToCheck.size > 0
      ? await readDefinition(source.kind === 'repo' ? { workflow: root } : { definitionId: root })
      : undefined;
    if (pinnedRoot) {
      const authored = 'document' in pinnedRoot ? pinnedRoot.document.definition : pinnedRoot.definition;
      if (!workflowSuiteTestRowsMatchV1(accepted.definition, authored, [...testsToCheck.values()])) {
        throw workflowError('currentness_conflict');
      }
    }

    const output = WorkflowActionOutputSchemasV1[WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1];
    type Receipt = Extract<zodMiniCore0.infer<typeof output>['writes'][number]['outcome'], { kind: 'updated' | 'already_updated' }>;
    const writes: zodMiniCore0.infer<typeof output>['writes'] = [];
    const approval = context.presentUserApproval;
    const personAccepted = (isPresentUserHostInvocation(context)
      || isHomeAdmittedPresentUserHostInvocation(context, args.actionId))
      && approval?.actionId === args.actionId && approval.requestId === context.actionRequestId
      && approval.decidingAccountId === currentRequester && currentRequester === opened.accountId;
    let previousLocatorYaml: string | null = null;
    const write = async (group: ChangeGroup) => {
      const current = pinnedRoot && group.first.definitionRef === root ? pinnedRoot : await readDefinition(group.first.request);
      const authored = 'document' in current ? current.document.definition : current.definition;
      let definition = authored;
      const locatorEdits: string[] = [];
      for (const { target, locator, authoredFingerprint } of group.operations) {
        const currentTarget = readWorkflowLocatorRepairTargetV1(authored, {}, target.path, 'selector_not_found');
        if (!currentTarget || !authoredFingerprint
          || fingerprintWorkflowLocatorRepairLeafV1(currentTarget.leaf) !== authoredFingerprint) throw workflowError('currentness_conflict');
        if (sameStrictJsonValue(currentTarget.locator, locator)) continue;
        if (!sameStrictJsonValue(currentTarget.locator, target.locator)) throw workflowError('currentness_conflict');
        const edited = replaceWorkflowLocatorV1({ ...currentTarget, definition }, locator);
        if (!edited) throw workflowError('invalid_input');
        definition = edited;
        locatorEdits.push(target.leafId);
      }
      const receipt = (kind: Receipt['kind'], version: typeof current | zodMiniCore0.infer<typeof WorkflowDefinitionUpdateActionResultV1Schema>): Receipt =>
        'digest' in version ? { kind, digest: version.digest } : { kind, revision: version.revision };
      if (definition === authored) return receipt('already_updated', current);
      const request = 'digest' in current
        ? { workflow: current.workflow, expectedHash: current.digest, definition, locatorEdits }
        : { definitionId: current.definitionId, expectedRevision: current.revision, definition, metadata: current.metadata };
      const outcome = await child(WORKFLOW_DEFINITION_UPDATE_ACTION_ID_V1, request, placement);
      if (!outcome.ok) throw createActionExecuteFailureError(outcome);
      const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(outcome.result);
      if (approval.success) return approval.data;
      if (personAccepted && source.kind === 'repo' && 'digest' in current && current.digest === source.digest
        && group.first.definitionRef === root && locatorEdits.length === 1 && accepted.authoredDefinition.purpose === 'test'
        && changes.size === 1 && occurrences.length === 1) {
        previousLocatorYaml = await readWorkflowYamlLocatorTokenV1(current.yaml, authored, group.first.target.leafId);
      }
      return receipt('updated', WorkflowDefinitionUpdateActionResultV1Schema.parse(outcome.result));
    };

    let rootRevision = pinnedRoot && 'revision' in pinnedRoot ? pinnedRoot.revision : undefined;
    for (const [definitionRef, group] of changes) {
      const outcome = await write(group).catch(failure);
      if (definitionRef === root && 'revision' in outcome) rootRevision = outcome.revision;
      writes.push({ definitionRef, outcome });
    }
    if (writes.some(({ outcome }) => !('revision' in outcome) && !('digest' in outcome))) return output.parse({ writes });
    const locatorRepairDigests = {
      ...(pinnedRoot && 'digest' in pinnedRoot ? { [root]: pinnedRoot.digest } : {}),
      ...Object.fromEntries(writes.flatMap(({ definitionRef, outcome }) =>
        'digest' in outcome ? [[definitionRef, outcome.digest]] : [])),
    };
    const startRerun = async () => {
      const retryId = workflowLocatorRepairAcceptedRunIdV1(searchId, occurrences);
      const prior = await readAccepted(retryId, context.signal).catch(error => {
        if (!isNotFound(error)) throw error;
        return undefined;
      });
      if (prior) {
        const { source: priorSource, origin, testSelection } = prior.accepted;
        const requester = (origin?.actionRequestAttributionV1 ?? origin?.authenticatedStarterV1)?.requester?.accountId ?? prior.accountId;
        if (prior.accountId !== opened.accountId || requester !== currentRequester
          || !sameStrictJsonValue(prior.accepted.workspaceTarget.project, project)
          || (source.kind === 'repo' ? priorSource.kind !== 'repo' || priorSource.workflow !== root
            || !matchesRepositoryDigests(prior.accepted, locatorRepairDigests)
            : priorSource.kind !== 'saved' || priorSource.definitionId !== root)) throw workflowError('currentness_conflict');
        return WorkflowRunStartResultV1Schema.parse({ run: { ...prior.snapshot.run,
          origin: projectAcceptedOrigin(origin, prior.snapshot.run.origin) }, admission: 'existing',
          ...(testSelection ? { testSelection } : {}) });
      }

      if (source.kind !== 'repo' && !rootRevision) {
        const current = await readDefinition({ definitionId: root });
        if (!('revision' in current)) throw workflowError('content_unavailable');
        rootRevision = current.revision;
      }
      const locatorRepair = previousLocatorYaml !== null && occurrences[0] !== undefined
        ? { failedRunId: runId, searchRunId: searchId, occurrence: occurrences[0], previousLocatorYaml } : undefined;
      const rerunSource = source.kind === 'repo' ? { kind: 'repo', workflow: source.workflow,
        locatorRepairDigests, ...(locatorRepair ? { locatorRepair } : {}) }
        : { kind: 'saved', definitionId: root, revision: rootRevision };
      const rerun = await child(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId: retryId,
        source: rerunSource, inputs: accepted.inputs, executionTarget: accepted.executionTarget,
        roleOverrides: accepted.roleOverrides, testSelection,
        ...(accepted.keepPassedTestFilms ? { keepPassedTestFilms: true } : {}),
      }, placement);
      if (!rerun.ok) throw createActionExecuteFailureError(rerun);
      const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(rerun.result);
      return approval.success ? approval.data : WorkflowRunStartResultV1Schema.parse(rerun.result);
    };
    return output.parse({ writes, rerun: await startRerun().catch(failure) });
  }

  type RunActionArgs = Parameters<WorkflowRunActionOwner['execute']>[0] & Readonly<{ omitScheduleFileNames?: true }>;
  function execute(args: RunActionArgs,
    ingressContext?: WorkflowIngressContextV1): ReturnType<WorkflowRunActionOwner['execute']>;
  function execute(args: WorkflowActionExecuteArgs<'workflow.run.wait'>,
    ingressContext: WorkflowIngressContextV1 | undefined, combined: WorkflowCombinedRunStartV1): Promise<ReturnType<typeof WorkflowRunWaitSnapshotV1Schema.parse>>;
  function execute(args: WorkflowActionExecuteArgs<'workflow.run.invocations.list'>,
    ingressContext: WorkflowIngressContextV1 | undefined, combined: WorkflowCombinedRunStartV1): ReturnType<WorkflowRunActionOwner['execute']>;
  function execute(args: WorkflowActionExecuteArgs<'workflow.run.wait'>,
    ingressContext: undefined, combined: undefined, automaticCheck: Parameters<ActionAutomationWaitV1>[0]['run']): Promise<ActionAutomationRunObservationV1>;
  function execute(args: WorkflowActionExecuteArgs<'workflow.run.cancel'>,
    ingressContext: undefined, combined: undefined, automaticCheck: Parameters<ActionAutomationWaitV1>[0]['run']): ReturnType<WorkflowRunActionOwner['execute']>;
  async function execute(args: RunActionArgs,
    ingressContext?: WorkflowIngressContextV1, combined?: WorkflowCombinedRunStartV1,
    automaticCheck?: Parameters<ActionAutomationWaitV1>[0]['run']): Promise<Awaited<ReturnType<WorkflowRunActionOwner['execute']>> | ReturnType<typeof WorkflowRunWaitSnapshotV1Schema.parse> | ActionAutomationRunObservationV1> {
    let preopenedSnapshot: ReturnType<typeof parseSnapshot> | undefined;
    const caller = args.context.actionCaller;
    if (args.actionId === WORKFLOW_RUN_HANDOVER_ACTION_ID_V1) {
      const refusal = readAccountChangeRefusalV1(args.context);
      if (refusal) throw createActionExecuteFailureError({ ...refusal, effectAttempted: false });
    }
    if ('runId' in args.input && args.input.runId && args.actionId !== 'workflow.run.start' && args.actionId !== 'workflow.run.list' && !combined && !automaticCheck
      && !(caller?.kind === 'workflowRun' && caller.runId === args.input.runId) && readAccountChangeRefusalV1(args.context)) {
      // Only the Run's own record names the Session it was started in. Other work never pays this read.
      preopenedSnapshot = await getSnapshot(args.input.runId, args.context.signal);
      const refusal = await readOtherPersonRecordRefusal(preopenedSnapshot.run.origin.originSessionId, args.context, { sessionList: deps.sessionList, sessionRead: deps.sessionRead });
      if (refusal) throw createActionExecuteFailureError({ ...refusal, effectAttempted: false });
    }
    if (args.actionId === 'workflow.run.invocations.complete_review' || args.actionId === 'workflow.run.invocations.publish_draft') return await review(args, ingressContext);
    if (args.actionId === 'workflow.run.start') return await start(args, ingressContext);
    // The caller's resource restriction is not the transport relay. Check it
    // before scoped reads or durable intents; unqualified controls stay key-free.
    const target = args.context.externalActionTarget;
    const restrictedRunId = 'runId' in args.input ? args.input.runId : undefined;
    const combinedPlacement = combined && await resolveWorkflowCombinedRunPlacementV1(
      combined, restrictedRunId, deps.readCombinedRunHost, deps.normalizeAbsolutePath);
    let preopenedAccepted: Awaited<ReturnType<typeof openAccepted>> | undefined;
    if (combinedPlacement?.receiverRunId) {
      const { accepted, enc, snapshot } = await readAccepted(combinedPlacement.receiverRunId, args.context.signal);
      const { project } = combinedPlacement;
      if (!sameStrictJsonValue(accepted.approvedOperation?.parent, combined?.parent)
        || accepted.workspaceTarget.sessionPlacement || snapshot.run.machineId !== project.machineId) throw combinedRunPlacementMismatch();
      assertRunResourceRestriction({ externalActionTarget: { kind: 'machine', machineId: project.machineId, project } },
        { machineId: accepted.machineId, project: accepted.workspaceTarget.project }, deps.normalizeAbsolutePath);
      if (args.actionId === 'workflow.run.wait') {
        await prepareRunRecipients(combinedPlacement.receiverRunId, enc, snapshot.keyCensus, () => accepted.visibleTeamId, args.context.signal);
      }
    } else if (!automaticCheck && target !== undefined && typeof restrictedRunId === 'string'
      && args.actionId !== 'workflow.run.list'
      && args.actionId !== 'workflow.run.get'
      && args.actionId !== 'workflow.run.resume'
      && args.actionId !== WORKFLOW_RUN_UPDATE_ACTION_ID_V1
      && args.actionId !== 'workflow.run.invocations.get'
      && args.actionId !== 'workflow.run.invocations.retry') {
      if (target.kind !== 'machine') throw workflowError('target_unavailable');
      if (args.actionId === WORKFLOW_RUN_CANCEL_ACTION_ID_V1 && args.input.machineId !== undefined) {
        assertRunResourceRestriction(args.context, { machineId: args.input.machineId }, deps.normalizeAbsolutePath);
      } else if (target.project) {
        // The search only reads: its Home lets it send nobody a key.
        const opened = await (args.actionId === WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1 ? readAccepted : openAccepted)(restrictedRunId, args.context.signal);
        assertRunResourceRestriction(args.context, { machineId: opened.accepted.machineId, project: opened.accepted.workspaceTarget.project }, deps.normalizeAbsolutePath);
        preopenedAccepted = opened;
      } else {
        const snapshot = await getSnapshot(restrictedRunId, args.context.signal);
        assertRunResourceRestriction(args.context, { machineId: snapshot.run.machineId }, deps.normalizeAbsolutePath);
        preopenedSnapshot = snapshot;
      }
    }
    if (args.actionId === WORKFLOW_LOCATOR_REPAIR_SEARCH_ACTION_ID_V1 || args.actionId === WORKFLOW_LOCATOR_REPAIR_ACCEPT_ACTION_ID_V1) {
      return await repairLocator(args, preopenedAccepted ?? await readAccepted(args.input.runId, args.context.signal, undefined, preopenedSnapshot));
    }
    if (args.actionId === 'workflow.run.summaries') {
      const hostWorkflowRun = args.context.actionCaller?.kind === 'workflowRun'
        && args.context.actionCaller.authorization.principal.kind === 'host'
        && !args.context.externalActionCredential
        && !args.context.externalActionExecutionAuthorization;
      if (target !== undefined && !hostWorkflowRun) throw workflowError('target_unavailable');
      try {
        if ('repositoryWorkflows' in args.input) return await summarizeRepositoryWorkflows(args.input.repositoryWorkflows, args.context);
        const raw = await deps.storage.execute({
          operation: 'summaries', request: args.input, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
        }, args.context.signal ? { signal: args.context.signal } : {});
        if ('runIds' in args.input) return await projectAddressedRunSummaries(raw, args.input.runIds, args.context.signal);
        const result = readWorkflowHomeAction[args.actionId].parse(raw);
        if (('sourceArtifactIds' in args.input) !== ('summaries' in result)
          || ('automationIds' in args.input) !== ('automationSummaries' in result)
          || ('repositoryWorkflowLookupKeys' in args.input) !== ('repositorySummaries' in result)) throw workflowError('content_unavailable');
        return result;
      } catch (error) {
        translateStorageError(error);
      }
    }
    if (args.actionId === 'workflow.run.list') {
      // Listing Runs doesn't include their answers: only the signed-in person's own app asks for those here.
      if ((args.input.includeAnsweredReviews || args.input.includeAssignmentLinks) && !canRequestWorkflowRunRetainedHistoryV1(args.context)) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'present_user_required', error: 'present_user_required', effectAttempted: false });
      }
      if (target !== undefined && (target.kind !== 'machine'
        || (args.input.machineId !== undefined && args.input.machineId !== target.machineId))) {
        throw workflowError('target_unavailable');
      }
      if (args.input.projection !== undefined) {
        WorkflowActionInputSchemasV1[args.actionId].parse(args.input);
        if (target?.kind === 'machine' && target.project) throw workflowError('target_unavailable');
      }
      try {
        if (args.input.includeTriggerDispositions && target?.kind === 'machine' && target.project) throw workflowError('target_unavailable');
        const { subject, includeActiveWaits, repositoryWorkflows, ...selection } = args.input;
        let sourceIndexByLookupKey: ReadonlyMap<string, number> | undefined;
        if (repositoryWorkflows !== undefined) {
          if (repositoryWorkflows.every(source => source.branch === null)) {
            return { projection: 'membership', runs: [], metadataByRunId: {}, repositoryWorkflowIndexByRunId: {} };
          }
          sourceIndexByLookupKey = (await prepareRepositoryWorkflowLookup(repositoryWorkflows, args.context))?.sourceIndexByLookupKey;
          if (!sourceIndexByLookupKey?.size) throw workflowError('content_unavailable');
        }
        const underSessionIds = args.input.underSessionId === undefined ? null
          : deps.sessionList ? await readActionCallerLedSubtreeSessionIds({ sessionList: deps.sessionList }, args.context, args.input.underSessionId) : null;
        if (args.input.underSessionId !== undefined && underSessionIds === null) throw workflowError('target_unavailable');
        const display = args.input.projection === 'machine_control' || args.input.projection === 'membership'
          ? undefined : retainedDisplay(args.context);
        let callerEncryption: Promise<WorkflowRunReadEncryptionV1> | undefined;
        const projectPage = async (raw: unknown) => {
          const storagePage = record(raw);
          if (storagePage.projection !== args.input.projection) throw workflowError('content_unavailable');
          if (args.input.projection === 'machine_control') return WorkflowRunListResultV1Reader.parse(storagePage);
          const page = {
            runs: answerReader(WorkflowRunListResultV1Schema.shape.runs).parse(storagePage.runs)
              .map(({ assignmentEntry: _unopenedEntry, assignmentIssueIdentifier: _unopenedIdentifier, assignmentLink: _unopenedLink, ...run }) => run),
            nextCursor: WorkflowRunListResultV1Schema.shape.nextCursor.parse(storagePage.nextCursor),
          };
          if (args.input.projection === 'membership') {
            const membership = { ...page, projection: 'membership' as const, metadataByRunId: {} };
            const indices = sourceIndexByLookupKey;
            if (indices === undefined) return WorkflowActionOutputSchemasV1[args.actionId].parse(membership);
            const keys = WorkflowRunListRepositoryLookupKeyByRunIdV1Schema.parse(storagePage.repositoryWorkflowLookupKeyByRunId);
            const repositoryWorkflowIndexByRunId = Object.fromEntries(page.runs.map(run => {
              const index = indices.get(keys[run.id]);
              if (index === undefined) throw workflowError('content_unavailable');
              return [run.id, index] as const;
            }));
            return WorkflowActionOutputSchemasV1[args.actionId].parse({ ...membership, repositoryWorkflowIndexByRunId });
          }
          const displayEnvelopesByRunId = record(storagePage.displayEnvelopesByRunId ?? {});
          const activity = args.input.projection === 'activity';
          const keyCensusByRunId = record(storagePage.keyCensusByRunId);
          const isPendingAdmissionReview = (run: WorkflowRunSummaryV1) =>
            run.state === 'waiting_for_review' && run.workflowCustodyState === 'pending';
          const hasContentSlot = (run: WorkflowRunSummaryV1) =>
            Object.hasOwn(displayEnvelopesByRunId, run.id) || isPendingAdmissionReview(run);
          const rows = page.runs.map(run => ({ run, census: WorkflowRunRecipientCensusResponseV1Schema.safeParse(keyCensusByRunId[run.id]) }));
          const needsCurrentEncryption = rows.some(({ run, census }) =>
            (!activity || Object.hasOwn(keyCensusByRunId, run.id)) && hasContentSlot(run)
            && !(display && census.success && display.isHistory(census.data)));
          const currentRead = needsCurrentEncryption
            ? await (callerEncryption ??= readEncryption(args.context.signal)).then(
              value => ({ kind: 'available' as const, value }),
              error => {
                args.context.signal?.throwIfAborted();
                if (!display) throw error;
                return { kind: 'unavailable' as const, error };
              }) : undefined;
          const currentEncryption = currentRead?.kind === 'available' ? currentRead.value : undefined;
          const rootProgressByRunId = record(storagePage.rootProgressByRunId ?? {});
          const heldProgressByRunId = record(storagePage.heldProgressByRunId ?? {});
          const assignmentResultEnvelopesByRunId = args.input.includeAssignmentLinks
            ? record(storagePage.assignmentResultEnvelopesByRunId ?? {}) : {};
          const metadataByRunId: Record<string, WorkflowRunPrivateMetadataV1> = {};
          const supportsAnotherRoundByRunId: Record<string, boolean> = {};
          const callerAccessByRunId: Record<string, ReturnType<typeof projectRunCallerAccess>> = {};
          const invocationProvenance: NonNullable<ReturnType<typeof WorkflowRunListResultV1Schema.parse>['invocationProvenance']> = [];
          const activeWaits: NonNullable<ReturnType<typeof WorkflowRunListResultV1Schema.parse>['activeWaits']> = [];
          const answeredReviews: NonNullable<ReturnType<typeof WorkflowRunListResultV1Schema.parse>['answeredReviews']> = [];
          let answeredReviewsIncomplete = false;
          let pageSubjectServerIdPromise: Promise<string | undefined> | undefined;
          const readPageSubjectServerId = () => (
            pageSubjectServerIdPromise ??= Promise.resolve(deps.resolveSubjectServerId?.(args.context.signal)).then(id => id ?? undefined)
          );
          const projectedRows = await withWorkflowRunOwnerKeyOpenerV1(currentEncryption, async (openOwnerKey) =>
            await Promise.all(rows.map(async ({ run: { sourceWorkflow: _unopenedSourceWorkflow, ...run }, census: parsedCensus }) => {
            if (activity && !Object.hasOwn(keyCensusByRunId, run.id)) {
              return { kind: 'passthrough' as const, run };
            }
            let callerAccess: ReturnType<typeof projectRunCallerAccess> | undefined;
            let supportsAnotherRound: boolean | undefined;
            const rowInvocationProvenance: NonNullable<ReturnType<typeof WorkflowRunListResultV1Schema.parse>['invocationProvenance']> = [];
            const rowActiveWaits: NonNullable<ReturnType<typeof WorkflowRunListResultV1Schema.parse>['activeWaits']> = [];
            const rowAnsweredReviews: typeof answeredReviews = [];
            let rowReviewsIncomplete = false;
            let origin = run.origin;
            let matchesResource = !(target?.kind === 'machine' && target.project);
            let matchesDestination = args.input.targetSessionId === undefined;
            let matchesUnder = underSessionIds === null || (run.origin.originSessionId !== undefined
              && underSessionIds.has(run.origin.originSessionId));
            if (run.workflowCustodyState === null) {
              return matchesResource && matchesDestination && matchesUnder
                ? { kind: 'passthrough' as const, run }
                : { kind: 'filtered' as const, runId: run.id, callerAccess, supportsAnotherRound, rowInvocationProvenance, rowActiveWaits };
            }
            let projected: WorkflowRunPrivateMetadataV1 | null;
            let where: WorkflowRunSummaryV1['where'] = null;
            let startedBy: WorkflowRunSummaryV1['startedBy'] = null;
            let resultFollowsRun: boolean | undefined;
            let sourceSavedBy: WorkflowRunSummaryV1['sourceSavedBy'];
            let sourceWorkflow: WorkflowRunSummaryV1['sourceWorkflow'];
            let assignmentEntry: WorkflowRunSummaryV1['assignmentEntry'];
            let assignmentIssueIdentifier: WorkflowRunSummaryV1['assignmentIssueIdentifier'];
            let assignmentLink: WorkflowRunSummaryV1['assignmentLink'];
            let stepProgress: WorkflowRunSummaryV1['stepProgress'] = null;
            let resultProvenance: WorkflowProgressEnvelopeV1['resultProvenance'];
            let answerRecording: WorkflowRunSummaryV1['answerRecording'] = null;
            let outsideServiceOrigins: WorkflowRunSummaryV1['outsideServiceOrigins'];
            let startWaitReason: WorkflowRunSummaryV1['startWaitReason'] = null;
            let observedAgentTurns: WorkflowRunSummaryV1['observedAgentTurns'];
            let skippedSummary: WorkflowRunSummaryV1['skippedSummary'];
            let stepProgressCurrentness = openRootProgress(run, rootProgressByRunId[run.id], undefined, run.ownerAccountId).stepProgressCurrentness;
            const hasHeldProjection = Object.hasOwn(heldProgressByRunId, run.id);
            let heldStep: WorkflowRunSummaryV1['heldStep'] = hasHeldProjection || args.input.attention === 'required' ? null : undefined;
            try {
              if (!parsedCensus.success) throw parsedCensus.error;
              const census = parsedCensus.data;
              // Control access is admitted by the Home even before the Machine seals the snapshot.
              const historyOnly = display?.isHistory(census) === true;
              callerAccess = projectRunCallerAccess(census, historyOnly);
              if (historyOnly) supportsAnotherRound = false;
              if (!hasContentSlot(run)) {
                projected = null;
              } else {
                const resolved = display && historyOnly
                  ? { kind: 'available' as const, encryption: await display.open(census) }
                  : currentEncryption && await resolveWorkflowRunDataKeyV1({ encryption: currentEncryption, census, openOwnerKey });
                if (!resolved) {
                  if (currentRead?.kind === 'unavailable') throw currentRead.error;
                  throw workflowError('content_unavailable');
                }
                if (resolved.kind !== 'available') throw workflowError(resolved.reason);
                ({ stepProgress, stepProgressCurrentness, resultProvenance, answerRecording, outsideServiceOrigins, startWaitReason, observedAgentTurns, skippedSummary } = openRootProgress(run,
                  rootProgressByRunId[run.id], resolved.encryption, census.ownerAccountId));
                const rawDisplay = displayEnvelopesByRunId[run.id];
                // Commit approval can park a Run before the Machine seals its display summary.
                if (rawDisplay == null && isPendingAdmissionReview(run)) {
                  const hold = hasHeldProjection ? projectHeldStep(heldProgressByRunId[run.id], run.id, census.ownerAccountId, resolved.encryption,
                    () => summarizedStepContext(undefined, { blockId: '$root', scope: [] })) : null;
                  if (!hasHeldProjection || hold?.invocationId === workflowAdmissionReviewIdV1(run.id)) {
                    assertRunResourceRestriction(args.context, { machineId: run.machineId }, deps.normalizeAbsolutePath);
                    if (matchesDestination && matchesUnder) {
                      return {
                        kind: 'row' as const,
                        runId: run.id,
                        callerAccess,
                        supportsAnotherRound,
                        projected: null,
                        rowAnsweredReviews,
                        rowReviewsIncomplete,
                        rowInvocationProvenance,
                        rowActiveWaits,
                        row: activity || !hold ? run : { ...run, heldStep: hold },
                      };
                    }
                    return {
                      kind: 'filtered' as const,
                      runId: run.id,
                      callerAccess,
                      supportsAnotherRound,
                      rowInvocationProvenance,
                      rowActiveWaits,
                    };
                  }
                }
                const summary = readStoredRunDisplaySummary(run.id, census.ownerAccountId, resolved.encryption, rawDisplay);
                if (!historyOnly && !args.input.includeAnsweredReviews) await prepareRunRecipients(run.id, resolved.encryption, census,
                  () => summary.visibleTeamId, args.context.signal, readPageSubjectServerId);
                origin = projectAcceptedOrigin(summary.origin, run.origin) ?? run.origin;
                supportsAnotherRound = !historyOnly && supportsWorkflowAnotherRoundV1(summary.authoredDefinition);
                assertRunResourceRestriction(args.context, { machineId: summary.machineId,
                  project: summary.workspaceTarget?.project }, deps.normalizeAbsolutePath);
                matchesResource = true;
                if (args.input.includeAssignmentLinks && !historyOnly && summary.entryRef && origin.kind === 'automation') {
                  assignmentEntry = summary.entryRef;
                  assignmentIssueIdentifier = summary.entryIdentifier;
                  if (run.state === 'succeeded' && Object.hasOwn(assignmentResultEnvelopesByRunId, run.id)) {
                    assignmentLink = readRunAssignmentLink(run.id, census, resolved.encryption, assignmentEntry,
                      assignmentResultEnvelopesByRunId[run.id]);
                  }
                }
                if (hasHeldProjection) {
                  heldStep = projectHeldStep(heldProgressByRunId[run.id], run.id, census.ownerAccountId, resolved.encryption,
                    path => summarizedStepContext(summary.stepNames, path));
                }
                const requested = args.input.invocationProvenance?.find(ref => ref.runId === run.id);
                const rawFacts = record(storagePage.invocationProgressByRunId ?? {})[run.id];
                rowReviewsIncomplete = args.input.includeAnsweredReviews === true && rawFacts === null;
                if ((requested || args.input.includeActiveWaits || args.input.includeAnsweredReviews) && Array.isArray(rawFacts)) {
                  for (const rawFact of rawFacts) {
                    const fact = record(rawFact);
                    const parsed = WorkflowRunInvocationIndexV1Reader.safeParse(fact.index);
                    if (!parsed.success || parsed.data.runId !== run.id) continue;
                    const index = parsed.data;
                    const isRequested = requested?.invocationRecordIds.includes(index.id);
                    const isActiveReview = !historyOnly && args.input.includeActiveWaits === true && index.lifecycle === 'waiting_for_review';
                    const isSettledReview = args.input.includeAnsweredReviews && index.lifecycle === 'completed';
                    if (!isRequested && !isActiveReview && !isSettledReview) continue;
                    const progress = openWorkflowProgressStoredEnvelopeV1({ ...openMode(resolved.encryption),
                      binding: { v: 1, purpose: 'invocation_progress', accountId: census.ownerAccountId, runId: run.id,
                        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                        memberOrdinal: index.memberOrdinal, attempt: index.attempt },
                      envelope: typeof fact.contentEnvelope === 'string' ? parseWorkflowStoredContentEnvelopeV1(fact.contentEnvelope) : null });
                    if (progress.kind !== 'available') continue;
                    if (isActiveReview && progress.content.blockKind === 'wait') {
                      rowActiveWaits.push({ index, progress: progress.content, parentRevision: run.revision });
                    }
                    const { review, result, timing, input, resultContract, stepOrdinal, wait } = progress.content;
                    if (isSettledReview && progress.content.blockKind === 'wait' && review?.decision?.kind === 'use_result'
                      && review.resultSource?.kind === 'human' && result !== undefined
                      && workflowWaitAsksForAnswerV1({ result: resultContract, choices: wait?.choices })) {
                      const document = isJsonObject(input) ? input.document : undefined;
                      const question = isJsonObject(document) ? document.text : undefined;
                      if (typeof question !== 'string' || !timing?.finishedAt) {
                        rowReviewsIncomplete = true;
                      } else {
                        rowAnsweredReviews.push({
                          runId: run.id, invocationId: index.id, attempt: index.attempt,
                          question, choices: wait?.choices, answer: result,
                          resultSource: review.resultSource, completedAt: timing.finishedAt,
                        });
                      }
                    }
                    if (isRequested && stepOrdinal !== undefined) rowInvocationProvenance.push({ index, stepOrdinal,
                      ...(resultProvenance?.[index.id] ? { notificationCondition: resultProvenance[index.id]!.notificationCondition } : {}) });
                  }
                }
                const { targetSessionIds } = summary;
                matchesDestination = args.input.targetSessionId === undefined || targetSessionIds.includes(args.input.targetSessionId);
                if (underSessionIds !== null) matchesUnder ||= targetSessionIds.some(id => underSessionIds.has(id));
                startedBy = summary.startedBy;
                if (census.access === 'owner') resultFollowsRun = workflowResultFollowsRunV1(summary);
                sourceSavedBy = readWorkflowRunSourceSavedByV1(summary) ?? undefined;
                if (summary.source.kind === 'repo') sourceWorkflow = projectWorkflowListedRepositorySourceV1(summary.source);
                const workspaceTarget = summary.workspaceTarget;
                where = workspaceTarget ? { machineId: workspaceTarget.project.machineId, directory: workspaceTarget.project.directory,
                  ...(workspaceTarget.sessionPlacement === undefined ? {} : { sessionPlacement: workspaceTarget.sessionPlacement }),
                  ...(workspaceTarget.project.workspaceRefId ? { workspaceRefId: workspaceTarget.project.workspaceRefId } : {}) } : undefined;
                const displayMetadata = readWorkflowRunDisplayMetadataV1(summary, () => summary.authoredDefinition);
                projected = displayMetadata
                  ? { kind: 'available', value: displayMetadata }
                  : null;
              }
            } catch (error) {
              // The public row remains useful even when this Account cannot
              // read its sealed summary or progress on the current host.
              args.context.signal?.throwIfAborted();
              const code = (error as { code?: unknown })?.code;
              if (code === 'ERR_CANCELED' || (error instanceof Error && error.name === 'AbortError')) throw error;
              const reason = WorkflowOperationErrorCodeV1Schema.safeParse(code);
              projected = { kind: 'unavailable', reason: reason.success ? reason.data : 'content_unavailable' };
            }
            if (!matchesResource || !matchesDestination || !matchesUnder) return { kind: 'filtered' as const, runId: run.id, callerAccess, supportsAnotherRound, rowInvocationProvenance, rowActiveWaits };
            // Storage/control rows cannot author private facts from the worker's root or accepted source.
            const { observedAgentTurns: _unopenedTurns, skippedSummary: _unopenedSummary, outsideServiceOrigins: _unopenedOrigins, ...activityRun } = run;
            if (!activity) delete activityRun.sourceSavedBy;
            return {
              kind: 'row' as const,
              runId: run.id,
              callerAccess,
              supportsAnotherRound,
              projected,
              rowAnsweredReviews,
              rowReviewsIncomplete,
              rowInvocationProvenance,
              rowActiveWaits,
              row: activity ? activityRun : Object.assign(activityRun, {
                origin, where, startedBy, stepProgress, stepProgressCurrentness, answerRecording, outsideServiceOrigins, startWaitReason, heldStep,
                ...(run.state === 'skipped' && observedAgentTurns !== undefined ? { observedAgentTurns } : {}),
                ...(skippedSummary === undefined ? {} : { skippedSummary }),
                ...(resultFollowsRun === undefined ? {} : { resultFollowsRun }),
                ...(sourceSavedBy ? { sourceSavedBy } : {}),
                ...(sourceWorkflow === undefined ? {} : { sourceWorkflow }),
                ...(projected?.kind !== 'unavailable' && assignmentEntry !== undefined ? { assignmentEntry,
                  ...(assignmentIssueIdentifier === undefined ? {} : { assignmentIssueIdentifier }) } : {}),
                ...(projected?.kind !== 'unavailable' && assignmentLink !== undefined ? { assignmentLink } : {}),
              }),
            };
          }))
          );
          const runs: WorkflowRunSummaryV1[] = [];
          for (const entry of projectedRows) {
            if (entry.kind === 'passthrough') {
              runs.push(entry.run);
              continue;
            }
            if (entry.callerAccess !== undefined) callerAccessByRunId[entry.runId] = entry.callerAccess;
            if (entry.supportsAnotherRound !== undefined) supportsAnotherRoundByRunId[entry.runId] = entry.supportsAnotherRound;
            if (entry.rowActiveWaits.length > 0) activeWaits.push(...entry.rowActiveWaits);
            if (entry.rowInvocationProvenance.length > 0) invocationProvenance.push(...entry.rowInvocationProvenance);
            if (entry.kind === 'filtered') continue;
            if (entry.projected?.kind !== 'unavailable') answeredReviews.push(...entry.rowAnsweredReviews);
            answeredReviewsIncomplete ||= entry.rowReviewsIncomplete;
            if (entry.projected) metadataByRunId[entry.runId] = entry.projected;
            runs.push(entry.row);
          }
          if (!args.omitScheduleFileNames && deps.readScheduledRepositoryFiles && canRequestWorkflowRunRetainedHistoryV1(args.context)) {
            const refused = runs.flatMap(run => {
              const { origin } = run;
              const census = keyCensusByRunId[run.id];
              const cause = origin.kind === 'automation' ? origin.cause : undefined;
              if (run.state !== 'failed' || !isWorkflowRepositorySourceRefusalCodeV1(run.errorCode)
                || hasContentSlot(run) || origin.kind !== 'automation'
                || !(cause?.kind === 'manual' || cause?.kind === 'trigger' && (cause.triggerKind === 'schedule'
                  || cause.triggerKind === 'pluginEvent' && readManagedGithubRepositoryEventV1(cause.evidence.eventRef) === 'pull_request'))
                || !census || callerAccessByRunId[run.id]?.historyOnly) return [];
              const parsed = WorkflowRunRecipientCensusResponseV1Schema.safeParse(census);
              if (!parsed.success || parsed.data.access !== 'owner') return [];
              return [{ runId: run.id, automationId: origin.automationId,
                triggerId: cause.kind === 'manual' ? null : cause.triggerId }];
            });
            if (refused.length > 0) {
              const files = await deps.readScheduledRepositoryFiles(refused.map(({ automationId, triggerId }) => ({ automationId, triggerId })),
                args.context.signal).catch(() => {
                args.context.signal?.throwIfAborted();
                return [];
              });
              const fileByTrigger = new Map(files.map(file => [JSON.stringify([file.automationId, file.triggerId]), file.file]));
              for (const { runId, automationId, triggerId } of refused) {
                metadataByRunId[runId] = { kind: 'repository_source_refusal',
                  file: fileByTrigger.get(JSON.stringify([automationId, triggerId])) ?? null };
              }
            }
          }
          const visibleRunIds = new Set(runs.map(run => run.id));
          return WorkflowActionOutputSchemasV1[args.actionId].parse({
            runs,
            ...(activity ? { projection: 'activity' } : {}),
            metadataByRunId,
            supportsAnotherRoundByRunId: Object.fromEntries(runs.flatMap(run =>
              supportsAnotherRoundByRunId[run.id] === undefined ? [] : [[run.id, supportsAnotherRoundByRunId[run.id]]])),
            callerAccessByRunId: Object.fromEntries(runs.flatMap(run =>
              callerAccessByRunId[run.id] === undefined ? [] : [[run.id, callerAccessByRunId[run.id]]])),
            ...(args.input.includeActiveWaits ? { activeWaits: activeWaits.filter(wait => visibleRunIds.has(wait.index.runId)) } : {}),
            ...(args.input.includeAnsweredReviews ? { answeredReviews: answeredReviews.filter(review => visibleRunIds.has(review.runId)) } : {}),
            ...(answeredReviewsIncomplete ? { answeredReviewsIncomplete: true } : {}),
            ...(args.input.includeTriggerDispositions && storagePage.triggerDispositions !== undefined
              ? { triggerDispositions: storagePage.triggerDispositions } : {}),
            ...(args.input.invocationProvenance ? { invocationProvenance: invocationProvenance.filter(fact => visibleRunIds.has(fact.index.runId)) } : {}),
            ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
          });
        };
        const repositoryWorkflowLookupKeys = sourceIndexByLookupKey === undefined ? undefined : [...sourceIndexByLookupKey.keys()];
        const indexedSubject = subject?.collisionScope === 'personal' && isInternalTaskReferenceV1(subject)
          ? qualifyRunSubject(subject, readActionPrincipalAccountIdV1(args.context) ?? await deps.resolveAccountId(args.context.signal))
          : subject;
        const subjectIndex = await readSubjectIndex(indexedSubject, args.context);
        let cursor = selection.cursor;
        for (;;) {
          args.context.signal?.throwIfAborted();
          const request = { ...selection, ...(target?.kind === 'machine' ? { machineId: target.machineId } : {}),
            ...(includeActiveWaits && !subjectIndex ? { includeActiveWaits } : {}),
            ...(cursor === undefined ? {} : { cursor }),
            ...(repositoryWorkflowLookupKeys === undefined ? {} : { repositoryWorkflowLookupKeys }) };
          const page = await projectPage(await deps.storage.execute({ operation: 'list', request,
            ...(display ? { retainedHistory: true } : {}),
            ...(subjectIndex === undefined ? {} : { subjectIndex, ...(includeActiveWaits ? { includeSubjectActiveWaits: true } : {}) }),
            pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
          }, args.context.signal ? { signal: args.context.signal } : {}));
          if ((args.input.targetSessionId === undefined && args.input.underSessionId === undefined && !(target?.kind === 'machine' && target.project))
            || page.runs.length > 0 || !page.nextCursor) return page;
          cursor = page.nextCursor;
        }
      } catch (error) {
        translateStorageError(error);
      }
    }
    if (args.actionId === WORKFLOW_RUN_HANDOVER_ACTION_ID_V1) {
      try {
        const { accountId, enc, accepted } = preopenedAccepted ?? await readAccepted(args.input.runId, args.context.signal, undefined, preopenedSnapshot);
        if (workflowResultFollowsRunV1(accepted)) throw workflowError('ineligible_state');
        const { runId, recipientSessionId } = args.input;
        const recipientEnvelope = recipientSessionId === accepted.origin?.originSessionId ? null
          : serializeWorkflowStoredContentEnvelopeV1(sealWorkflowResultRecipientStoredEnvelopeV1({
            ...sealMode(enc, deps.randomBytes), binding: { v: 1, purpose: 'result_recipient', accountId, runId },
            recipientSessionId,
          }));
        const result = await deps.storage.execute({ operation: 'delivery.handover', ...args.input, recipientEnvelope },
          args.context.signal ? { signal: args.context.signal } : {});
        return readWorkflowHomeAction[WORKFLOW_RUN_HANDOVER_ACTION_ID_V1].parse(result);
      } catch (error) {
        translateStorageError(error);
      }
    }
    if (args.actionId === WORKFLOW_RUN_EDIT_ACTION_ID_V1) {
      const opened = preopenedAccepted ?? await readAccepted(args.input.runId, args.context.signal, undefined, preopenedSnapshot);
      const accountId = await deps.resolveAccountId(args.context.signal);
      const originSessionId = opened.snapshot.run.origin.originSessionId;
      if (opened.snapshot.run.ownerAccountId !== accountId || !originSessionId)
        throw workflowError('run_access_denied');
      await assertControllerDominates(args, opened.accepted, ingressContext, deps.isAcceptedAuthorizationCurrent, deps);
      if (!deps.editWorkCapacityShare) throw workflowError('target_unavailable');
      const workCapacityShare = await deps.editWorkCapacityShare({ ...args.input, accountId, originSessionId, context: args.context });
      return WorkflowActionOutputSchemasV1[WORKFLOW_RUN_EDIT_ACTION_ID_V1].parse({ runId: args.input.runId, originSessionId, workCapacityShare });
    }
    if (args.actionId === 'workflow.run.pause' || args.actionId === 'workflow.run.cancel' || args.actionId === 'workflow.run.delete'
      || args.actionId === 'workflow.run.read_state.set') {
      try {
        const operation = { 'workflow.run.pause': 'pause', 'workflow.run.cancel': 'cancel',
          'workflow.run.delete': 'delete', 'workflow.run.read_state.set': 'read_state.set' } as const;
        return readWorkflowHomeAction[args.actionId].parse(await deps.storage.execute({ operation: operation[args.actionId], ...args.input }, {
          ...(args.context.signal ? { signal: args.context.signal } : {}),
          ...(args.actionId === 'workflow.run.delete' && args.context.onTransportIssued
            ? { onTransportIssued: args.context.onTransportIssued } : {}),
        }));
      } catch (error) {
        translateStorageError(error);
      }
    }
    if (args.actionId === WORKFLOW_RUN_UPDATE_ACTION_ID_V1) {
      const opened = await readAccepted(args.input.runId, args.context.signal, undefined, preopenedSnapshot, { write: true })
        .catch(error => translateStorageError(error));
      assertRunTextFromItsPerson(args.context, opened.accepted, RUN_STEPS_CHANGE_REFUSAL_V1);
      try {
        return await updateRun(args, opened, ingressContext);
      } catch (error) {
        translateStorageError(error);
      }
    }
    if (args.actionId === 'workflow.run.resume') {
      if (args.input.mode === 'boundary') {
        if (args.context.authority !== 'present_user') {
          const opened = await openAccepted(args.input.runId, args.context.signal);
          // The actual controller is available only at Action admission. The
          // marked worker claim checks the original source's currentness once.
          await assertControllerDominates(args, opened.accepted, ingressContext, () => true, deps);
        } else if (target !== undefined) {
          if (target.kind !== 'machine') throw workflowError('target_unavailable');
          if (target.project) {
            const { accepted } = await openAccepted(args.input.runId, args.context.signal);
            assertRunResourceRestriction(args.context, {
              machineId: accepted.machineId, project: accepted.workspaceTarget.project,
            }, deps.normalizeAbsolutePath);
          } else {
            const snapshot = await getSnapshot(args.input.runId, args.context.signal);
            assertRunResourceRestriction(args.context, { machineId: snapshot.run.machineId }, deps.normalizeAbsolutePath);
          }
        }
        try {
          return readWorkflowHomeAction[args.actionId].parse(await deps.storage.execute({ operation: 'resume', runId: args.input.runId, expectedRevision: args.input.expectedRevision }, args.context.signal ? { signal: args.context.signal } : {}));
        } catch (error) {
          translateStorageError(error);
        }
      }
      const restorePublisherMachineId = args.input.mode === 'recover'
        && args.input.invocations.some((choice) => choice.kind === 'restore_workspace')
        && args.context.externalActionTarget?.kind === 'machine'
        ? args.context.externalActionTarget.machineId
        : undefined;
      const opened = await openAccepted(args.input.runId, args.context.signal, restorePublisherMachineId, undefined, { write: true });
      if (args.input.mode === 'recover') {
        return await recoverContinuations(args, opened, ingressContext);
      }
      throw workflowError('continuation_unavailable');
    }
    if (args.actionId === 'workflow.run.get') {
      const wantsUsage = args.input.includeUsage !== false;
      const opened = await readAcceptedContent(
        args.input.runId,
        args.context.signal,
        undefined,
        undefined,
        { projectionOnly: true, includeUsage: wantsUsage, display: retainedDisplay(args.context),
          ...(args.context.accountMadeRunContentOnly ? { accountMadeOnly: true } : {}) },
      );
      const { accountId, enc, snapshot, accepted, historyOnly } = opened;
      assertRunResourceRestriction(args.context, { machineId: accepted.machineId, project: accepted.workspaceTarget?.project }, deps.normalizeAbsolutePath);
      if (!historyOnly) await prepareRunRecipients(args.input.runId, enc, snapshot.keyCensus, () => accepted.visibleTeamId, args.context.signal);
      const checkpoint = openSnapshotCheckpoint({ runId: args.input.runId, accountId, enc,
        checkpointEnvelope: snapshot.checkpointEnvelope });
      const repeatSettings = readWorkflowRunRepeatSettings(checkpoint);
      const callerAccess = projectRunCallerAccess(snapshot.keyCensus, historyOnly);
      const wantsEditor = args.input.includeEditableSteps === true;
      const revision = Number(checkpoint?.definitionRevision ?? 0);
      const history = !historyOnly && (revision > 0 || wantsEditor)
        ? await readDefinitionHistory(opened, revision, args.context.signal).catch(() => {
          args.context.signal?.throwIfAborted();
          return undefined;
        }) : undefined;
      let editRead: { editor: WorkflowRunEditorV1;
        definitionRevisionHistory?: ReturnType<Awaited<ReturnType<typeof readDefinitionHistory>>['projectHistory']> } | undefined;
      if (wantsEditor) {
        if (historyOnly) {
          editRead = { editor: { kind: 'unavailable', reason: 'run_access_denied' } };
        } else if (history) {
          const definitionRevisionHistory = history.projectHistory(revision, accepted.authoredDefinition);
          const editor = await readRunEditor(opened, callerAccess, args, checkpoint, revision, history, definitionRevisionHistory);
          editRead = { editor, definitionRevisionHistory };
        }
      }
      const revisedDefinition = history && (history.readStructures(revision).some(sequence => sequence.inserted?.length)
        || history.hasReorderedStructure(revision, accepted.authoredDefinition) || history.hasChangedSettings(revision))
        ? history.projectDefinition(revision, accepted.definition) : undefined;
      const readEditedLeaf = (leaf: WorkflowMaterializedLeafV1) => {
        const edit = history?.readChanges(revision, leaf.sourceKey, leaf.blockId).leaf;
        return edit && projectWorkflowRunEditedLeafV1(leaf, edit);
      };
      const insertedStepLeaves = revisedDefinition && history
        ? [...accepted.materializedLeaves.flatMap(leaf => readEditedLeaf(leaf) ?? []),
          ...[...history.readInsertedLeaves(revision)].map(leaf => readEditedLeaf(leaf) ?? leaf)]
          .filter(leaf => leaf.kind === 'step').map(projectInsertedStepLeaf)
        : [];
      let result: unknown;
      let finalProducer: ReturnType<typeof projectWorkflowFinalResultProducerV1> | undefined;
      if (snapshot.resultEnvelope) {
        const opened = readStoredFinalResult(args.input.runId, accountId, enc, snapshot.resultEnvelope);
        result = opened.result.value;
        finalProducer = projectWorkflowFinalResultProducerV1(opened, args.input.runId);
      }
      const displayMetadata = args.input.includeDisplayMetadata && snapshot.displayEnvelope != null
        ? readStoredRunDisplaySummary(args.input.runId, accountId, enc, snapshot.displayEnvelope).metadata
        : null;
      const usage = !wantsUsage
        ? undefined
        : snapshot.run.usageSummary !== undefined
          ? snapshot.run.usageSummary
          : args.context.workflowRunUsageMode === 'summary_only'
            ? undefined
            : await readRunUsage(args.input.runId, { accountId, enc }, args.context.signal, historyOnly ? true : undefined);
      const { stepProgress, stepProgressCurrentness, answerRecording, outsideServiceOrigins, startWaitReason, observedAgentTurns, skippedSummary, failureCause } = openRootProgress(
        { id: args.input.runId, state: snapshot.run.state }, snapshot.rootProgress, enc, accountId, snapshot.run.errorCode);
      const heldStep = snapshot.heldProgress === undefined ? undefined
        : projectHeldStep(snapshot.heldProgress, args.input.runId, accountId, enc, path => authoredStepContext(accepted, path));
      const executionSeed = 'executionSeed' in accepted ? accepted.executionSeed : undefined;
      const replaySeed = executionSeed?.kind === 'replay' ? executionSeed : undefined;
      const testStep = executionSeed?.kind === 'test_step' ? executionSeed : undefined;
      const testSource = testStep?.source;
      const seedRefused = snapshot.run.errorCode === 'workflow_seed_cut_invalid'
        || snapshot.run.errorCode === 'workflow_seed_input_changed';
      const replaySource = seedRefused ? undefined : replaySeed?.source;
      const locateReplay = replaySource && createWorkflowAuthoredOccurrenceLocatorV1(replaySource.definition, replaySource.frozenChildren);
      const replayCut = replaySeed && locateReplay?.(replaySeed.fromOccurrencePath);
      const completedFrames = new Set(replaySource?.facts.filter(fact => fact.index.lifecycle === 'completed'
        && fact.progress.frame !== undefined).map(fact => JSON.stringify(fact.progress.invocationPath)));
      const reused: WorkflowInvocationPathV1[] = [];
      const reusedFailures: WorkflowInvocationPathV1[] = [];
      if (replaySeed && replaySource && locateReplay && replayCut) {
        for (const { index, progress } of replaySource.facts) {
          if (index.lifecycle !== 'completed' && index.lifecycle !== 'failed') continue;
          const path = progress.invocationPath;
          const occurrence = locateReplay(path);
          if (!occurrence || compareWorkflowReplayOccurrenceV1({
            path, occurrence, cut: replaySeed.fromOccurrencePath, cutOccurrence: replayCut, locate: locateReplay,
            wasFrameCompleted: frame => completedFrames.has(JSON.stringify(frame)),
          }) !== 'before') continue;
          (index.lifecycle === 'failed' ? reusedFailures : reused).push(path);
        }
      }
      const acceptedOrigin = 'origin' in accepted ? accepted.origin : undefined;
      // Review admission stamps the generated Improve loop's correction steps.
      const improve = acceptedOrigin?.reviewCorrectionStepIds?.length ? accepted.definition.blocks[0] : undefined;
      let reviewImproveWithoutRoundLimit: true | undefined;
      if (improve?.kind === 'loop' && improve.repetition.kind === 'evaluate') {
        const { REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1, reviewImproveEvaluationCountV1 } =
          await import('../../workflows/builtins/reviewAndConverge.js');
        if (improve.repetition.maxIterations === reviewImproveEvaluationCountV1({ automaticFixRounds: REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1 })) {
          reviewImproveWithoutRoundLimit = true;
        }
      }
      return WorkflowActionOutputSchemasV1[args.actionId].parse({
        ...(reviewImproveWithoutRoundLimit === undefined ? {} : { reviewImproveWithoutRoundLimit }),
        ...(replaySeed === undefined ? {} : { replay: {
          sourceRunId: replaySeed.source.seededFromRunId, reused,
          ...(reusedFailures.length === 0 ? {} : { reusedFailures }),
        } }),
        ...(testStep === undefined ? {} : { testStep: {
          fromOccurrencePath: testStep.fromOccurrencePath,
          ...(testSource === undefined ? {} : { seed: {
            seededFromRunId: testSource.seededFromRunId, sourceAttemptId: testSource.sourceAttemptId,
          } }),
        } }),
        run: { ...snapshot.run, origin: projectAcceptedOrigin(acceptedOrigin, snapshot.run.origin), stepProgress, stepProgressCurrentness, answerRecording, outsideServiceOrigins, startWaitReason,
          observedAgentTurns: snapshot.run.state === 'skipped' ? observedAgentTurns : undefined,
          skippedSummary,
          ...(heldStep === undefined ? {} : { heldStep }) },
        callerAccess,
        ...editRead,
        ...(failureCause === undefined ? {} : { failureCause }),
        definition: accepted.definition,
        ...(revisedDefinition === undefined ? {} : { revisedDefinition }),
        ...(insertedStepLeaves.length === 0 ? {} : { insertedStepLeaves }),
        authoredDefinition: accepted.authoredDefinition,
        acceptedContext: {
          ...projectAcceptedContext(accepted, accountId),
          ...(repeatSettings === undefined ? {} : { repeatSettings }),
          ...(checkpoint?.pullRequestPublication === undefined ? {} : { pullRequestPublication: checkpoint.pullRequestPublication }),
          ...(checkpoint?.locatorRepairSearch === undefined ? {} : { locatorRepairSearch: checkpoint.locatorRepairSearch }),
        },
        ...(args.input.includeTriggerEventValues && accepted.triggerEventValues?.length
          ? { triggerEventValues: accepted.triggerEventValues } : {}),
        ...(displayMetadata ? { displayMetadata } : {}),
        checkpoint,
        ...(result === undefined ? {} : { result }),
        ...(finalProducer?.kind === 'same_run' ? { finalOutputInvocationId: finalProducer.recordId } : {}),
        ...(finalProducer?.kind === 'source_run' ? { finalOutputSource: { runId: finalProducer.runId, recordId: finalProducer.recordId } } : {}),
        ...(usage === undefined ? {} : { usage }),
      });
    }
    if (args.actionId === 'workflow.run.wait') {
      const waitArgs = args;
      if (combined && !combinedPlacement?.receiverRunId) {
        const opened = preopenedAccepted ?? await openAccepted(args.input.runId, args.context.signal, undefined, preopenedSnapshot);
        preopenedAccepted = opened;
        if (!sameStrictJsonValue(opened.accepted.approvedOperation?.parent, combined.parent)) throw workflowError('run_access_denied');
      }
      const deadline = args.input.timeoutSeconds === undefined
        ? undefined
        : Date.now() + args.input.timeoutSeconds * 1_000;
      const unboundedCallingSession = !automaticCheck && combined === undefined && deadline === undefined
        && (args.context.surface === 'agent' || args.context.surface === 'mcp')
        && Boolean(args.context.defaultSessionId);
      let stored: unknown;
      let revision = 0;
      let wake: (() => void) | undefined;
      let failure: unknown;
      let lastSnapshot: ReturnType<typeof WorkflowRunWaitSnapshotV1Schema.parse> | undefined;
      const armDeadline = (finish: () => void) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const schedule = () => {
          if (deadline === undefined) return;
          const remaining = deadline - Date.now();
          if (remaining <= 0) finish();
          // Re-arm at JavaScript's signed timer boundary against the same
          // authored budget, whether waiting for output or a feed change.
          else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
        };
        schedule();
        return () => { if (timer !== undefined) clearTimeout(timer); };
      };
      args.context.signal?.throwIfAborted();
      const onSnapshot = automaticCheck ? undefined : args.context.onWaitSnapshot;
      const combinedResultOnly = combined !== undefined && !onSnapshot;
      const suppressProgressOnly = !onSnapshot
        && !(args.context.defaultSessionId && (args.context.surface === 'agent' || args.context.surface === 'mcp'));
      const observation = deps.storage.observeChanges?.(args.input.runId,
        () => { revision += 1; wake?.(); },
        (error) => { failure = error; wake?.(); },
        suppressProgressOnly ? { suppressProgressOnly: true } : undefined);
      try { for (;;) {
        args.context.signal?.throwIfAborted();
        if (failure !== undefined && !combinedResultOnly) throw failure;
        const observedRevision = revision;
        const initialAccepted = preopenedAccepted;
        const initialSnapshot = preopenedSnapshot;
        preopenedAccepted = undefined;
        preopenedSnapshot = undefined;
        const preWaitCheck = unboundedCallingSession || automaticCheck
          ? undefined
          : await assertWaitDoesNotOccupyTargetConversation(waitArgs, initialAccepted, initialSnapshot);
        const afterRevision = preWaitCheck?.afterRevision;
        let issuedAtRevision = observedRevision;
        try {
          stored = await deps.storage.execute({
            operation: 'wait', runId: args.input.runId,
            ...(args.input.conditions === undefined ? {} : { conditions: args.input.conditions }),
            ...(deadline !== undefined && Date.now() >= deadline ? { timeoutSeconds: 0 } : {}),
            ...(afterRevision === undefined ? {} : { afterRevision }),
          }, {
            ...(args.context.signal ? { signal: args.context.signal } : {}),
            ...(observation ? { onTransportIssued: () => { issuedAtRevision = revision; } } : {}),
          });
        } catch (error) {
          if (args.context.signal?.aborted) throw args.context.signal.reason;
          translateStorageError(error);
        }
        const raw = record(stored);
        if (unboundedCallingSession) {
          // The storage wait is one exact read. A settled terminal observation
          // cannot occupy this Session waiting on a future workflow branch.
          // Active work and passive sinks still require the caller's deadline.
          if (args.context.onWaitSnapshot || record(raw.run).workflowCustodyState !== 'settled'
            || (raw.observation !== 'terminal' && raw.observation !== 'not_matched_terminal')) {
            throw workflowError('invalid_input');
          }
        } else if (!automaticCheck) {
          const runObj = raw.run && typeof raw.run === 'object' && !Array.isArray(raw.run) ? record(raw.run) : undefined;
          const waitUnchanged = preWaitCheck !== undefined && runObj?.revision === preWaitCheck.runRevision && revision === observedRevision;
          const skipPostWaitCheck = raw.observation === 'changed'
            || raw.observation === 'terminal'
            || raw.observation === 'not_matched_terminal'
            || waitUnchanged;
          if (!skipPostWaitCheck) await assertWaitDoesNotOccupyTargetConversation(waitArgs);
        }
        args.context.signal?.throwIfAborted();
        if (failure !== undefined && !combinedResultOnly) throw failure;
        if (onSnapshot) {
          const snapshot = { run: WorkflowRunSummaryV1Reader.parse(raw.run) };
          if (!lastSnapshot || !sameStrictJsonValue(lastSnapshot, snapshot)) {
            // Output backpressure preserves order, but must not retain an
            // observer after the caller cancels or its deadline expires.
            await new Promise<void>((resolve, reject) => {
              const signal = args.context.signal;
              let cancelDeadline = () => {};
              const cleanup = () => { cancelDeadline(); signal?.removeEventListener('abort', abort); wake = undefined; };
              const finish = () => { cleanup(); resolve(); };
              const fail = (error: unknown) => { cleanup(); reject(error); };
              const abort = () => fail(signal?.reason);
              wake = () => { if (failure !== undefined) fail(failure); };
              signal?.addEventListener('abort', abort, { once: true });
              if (signal?.aborted) { abort(); return; }
              cancelDeadline = armDeadline(finish);
              void Promise.resolve().then(() => {
                signal?.throwIfAborted();
                if (deadline === undefined || Date.now() < deadline) return onSnapshot(snapshot);
              }).then(finish, fail);
            });
            lastSnapshot = snapshot;
          }
          args.context.signal?.throwIfAborted();
          if (failure !== undefined) throw failure;
        }
        if (raw.observation === 'changed') continue;
        const automaticRun = automaticCheck ? WorkflowRunSummaryV1Reader.parse(raw.run) : undefined;
        const run = automaticRun ?? record(raw.run);
        const pendingCombinedSettlement = combined !== undefined && run.state !== 'interrupted' && run.state !== 'outcome_uncertain'
          && (run.workflowCustodyState !== 'settled'
            || !(typeof run.state === 'string' && isTerminalAutomationRunStateV3(run.state)));
        // The Run owner decides failure; interrupted checks remain unavailable.
        const automaticCheckTerminal = automaticCheck !== undefined
          && (run.state === 'interrupted' || typeof run.state === 'string' && isTerminalAutomationRunStateV3(run.state));
        // A passive observer does not settle when a condition or terminal state
        // is seen. Keep the same feed until its cancellation/authored deadline.
        if (!onSnapshot && (combined !== undefined && (run.state === 'interrupted' || run.state === 'outcome_uncertain')
          || automaticCheckTerminal
          || raw.observation !== 'waiting' && !pendingCombinedSettlement)) break;
        // A combined producer can use the exact settlement read even if the change feed ended.
        // Without a settled result, the lost feed still prevents further waiting.
        if (failure !== undefined) throw failure;
        if (deadline !== undefined && Date.now() >= deadline) {
          stored = { observation: 'timeout', run: raw.run };
          break;
        }
        if (!observation) throw workflowError('target_unavailable');
        // A wake before the exact request was sent is covered by that read.
        // A wake after dispatch still needs catch-up, including on reconnect.
        await new Promise<void>((resolve) => {
          let cancelDeadline = () => {};
          const finish = () => {
            cancelDeadline();
            args.context.signal?.removeEventListener('abort', finish);
            wake = undefined;
            resolve();
          };
          wake = finish;
          args.context.signal?.addEventListener('abort', finish, { once: true });
          cancelDeadline = armDeadline(finish);
          if (revision !== issuedAtRevision || failure !== undefined || args.context.signal?.aborted) finish();
        });
      } } finally { await observation?.dispose(); }
      const raw = record(stored);
      // Combined producers consume the same private snapshot at settlement or
      // an interrupted recovery boundary. Public wait conditions stay unchanged.
      if (combined) {
        return { run: WorkflowRunSummaryV1Reader.parse(raw.run) };
      }
      const { resultEnvelope: _ignored, keyCensus: _keyCensus, ...base } = raw;
      const automaticRun = automaticCheck ? WorkflowRunSummaryV1Reader.parse(raw.run) : undefined;
      const automaticObservation = automaticRun && { state: automaticRun.state,
        ...(automaticRun.errorCode === undefined ? {} : { errorCode: automaticRun.errorCode }) };
      if (typeof raw.resultEnvelope !== 'string') return automaticObservation ?? readWorkflowHomeAction[args.actionId].parse(base);
      const census = WorkflowRunRecipientCensusResponseV1Schema.parse(raw.keyCensus);
      const resolved = await resolveWorkflowRunDataKeyV1({ encryption: await encryption(args.context.signal), census,
        ...(args.context.accountMadeRunContentOnly ? { accountMadeOnly: true } : {}) });
      if (resolved.kind !== 'available') {
        // The row alone decides a check. Only its explanation stays closed to a computer without the check's key.
        if (automaticObservation) return automaticObservation;
        throw workflowError(resolved.reason);
      }
      await prepareRunRecipients(args.input.runId, resolved.encryption, census,
        () => readSealedTeamId(args.input.runId, resolved.encryption, census.ownerAccountId, args.context.signal), args.context.signal);
      const opened = readStoredFinalResult(args.input.runId, census.ownerAccountId, resolved.encryption, raw.resultEnvelope);
      if (automaticObservation) {
        const producer = projectWorkflowFinalResultProducerV1(opened, args.input.runId);
        return { ...automaticObservation, finalResult: opened,
          ...(producer.kind === 'same_run' ? { resultId: producer.recordId } : {}) };
      }
      return readWorkflowHomeAction[args.actionId].parse({ ...base, result: opened.result.value });
    }
    if (args.actionId === 'workflow.run.invocations.list') {
      try {
        const { includeContent, includeDefinitionRevisions, knownProgressRevisions, ...input } = args.input;
        const display = retainedDisplay(args.context);
        const page = record(await deps.storage.execute({
          operation: 'invocations.list',
          ...input,
          ...(display ? { retainedHistory: true } : {}),
          ...(includeContent === true ? { progressEnvelopes: true } : {}),
          ...(knownProgressRevisions === undefined ? {} : { knownProgressRevisions }),
          pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
        }, args.context.signal ? { signal: args.context.signal } : {}));
        let definitionRevisionHistory: ReturnType<Awaited<ReturnType<typeof readDefinitionHistory>>['projectHistory']> | undefined;
        if (includeDefinitionRevisions === true) {
          const opened = await readAcceptedContent(input.runId, args.context.signal, undefined, preopenedSnapshot, {
            projectionOnly: true, includeUsage: false, display,
            ...(args.context.accountMadeRunContentOnly ? { accountMadeOnly: true } : {}),
          });
          if (!opened.historyOnly) {
            const checkpoint = openSnapshotCheckpoint({ runId: input.runId, accountId: opened.accountId, enc: opened.enc,
              checkpointEnvelope: opened.snapshot.checkpointEnvelope });
            const revision = Number(checkpoint?.definitionRevision ?? 0);
            definitionRevisionHistory = (await readDefinitionHistory(opened, revision, args.context.signal)).projectHistory(revision, opened.accepted.authoredDefinition);
          }
        }
        const result = readWorkflowHomeAction[args.actionId].parse({
          invocations: page.invocations,
          parentRevision: page.parentRevision,
          ...(definitionRevisionHistory === undefined ? {} : { definitionRevisionHistory }),
          ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
        });
        if (includeContent !== true) return result;
        // An empty authorized page has no private content to open.
        if (result.invocations.length === 0) return { ...result, invocationDetails: [] };
        const census = WorkflowRunRecipientCensusResponseV1Schema.parse(page.keyCensus);
        if (census.runId !== input.runId) throw workflowError('content_unavailable');
        let enc: WorkflowRunEncryptionV1;
        if (display?.isHistory(census)) {
          enc = await display.open(census);
        } else {
          const resolved = await resolveWorkflowRunDataKeyV1({ encryption: await readEncryption(args.context.signal), census,
            ...(args.context.accountMadeRunContentOnly ? { accountMadeOnly: true } : {}) });
          if (resolved.kind !== 'available') throw workflowError(resolved.reason);
          enc = resolved.encryption;
          await prepareRunRecipients(input.runId, enc, census,
            () => readSealedTeamId(input.runId, enc, census.ownerAccountId, args.context.signal), args.context.signal);
        }
        const envelopes = record(page.progressEnvelopesByInvocationId);
        // `result` and every opened `progress` were already schema-validated at
        // the storage/decrypt trust boundaries above; avoid re-parsing the page.
        return {
          ...result,
          invocationDetails: result.invocations.flatMap(index => {
            if (index.runId !== input.runId) throw workflowError('content_unavailable');
            if (!Object.hasOwn(envelopes, index.id) && knownProgressRevisions?.[index.id] === index.contentRevision) return [];
            return [{ index, parentRevision: result.parentRevision,
              progress: projectProgressForCaller(openProgress(input.runId, index, envelopes[index.id], {
                accountId: census.ownerAccountId, enc,
              }), args.context) }];
          }),
        };
      } catch (error) {
        await rethrowPreExecutionFailure(error, args.input.runId, args.context.signal);
        translateStorageError(error);
      }
    }
    if (args.actionId === 'workflow.run.invocations.get') {
      if (target !== undefined && target.kind !== 'machine') throw workflowError('target_unavailable');
      if (args.input.invocationId === workflowAdmissionReviewIdV1(args.input.runId)) {
        if (target !== undefined) throw workflowError('target_unavailable');
        const { index, progress, parentRevision } = await readAdmissionReview(args.input.runId, args.input.invocationId, args.context.signal);
        return WorkflowActionOutputSchemasV1[args.actionId].parse({ invocation: { index, progress, parentRevision } });
      }
      const display = retainedDisplay(args.context);
      const rawInvocationPromise = deps.storage.execute(
        { operation: 'invocations.get', runId: args.input.runId, invocationId: args.input.invocationId,
          ...(display ? { retainedHistory: true } : {}) },
        args.context.signal ? { signal: args.context.signal } : {},
      );
      void rawInvocationPromise.catch(() => undefined);
      const acceptedRun = await openAccepted(args.input.runId, args.context.signal, undefined, undefined,
        { display, ...(args.context.accountMadeRunContentOnly ? { accountMadeOnly: true } : {}) });
      if (target !== undefined) {
        assertRunResourceRestriction(
          args.context,
          target.project
            ? { machineId: acceptedRun.accepted.machineId, project: acceptedRun.accepted.workspaceTarget.project }
            : { machineId: acceptedRun.snapshot.run.machineId },
          deps.normalizeAbsolutePath,
        );
      }
      const { accountId, enc, snapshot } = acceptedRun;
      const opened = await readPriorProgress(
        args.input.runId,
        args.input.invocationId,
        { accountId, enc },
        args.context.signal,
        rawInvocationPromise,
      );
      const progressForCaller = projectProgressForCaller(opened.progress, args.context);
      const openedFilm = opened.filmEnvelope == null ? undefined : openWorkflowInvocationFilmStoredEnvelopeV1({
        envelope: parseWorkflowStoredContentEnvelopeV1(opened.filmEnvelope),
        ...openMode(enc), binding: { v: 1, purpose: 'invocation_film',
          accountId, runId: args.input.runId, recordId: args.input.invocationId },
      });
      const attachment = openedFilm?.kind === 'available' ? openedFilm.content : undefined;
      const film = attachment?.status === 'suite_answers'
        ? args.context.surface === 'ui' && args.context.actionCaller?.kind !== 'session' ? { suiteAnswerRecording: attachment.recording } : {}
        : openedFilm === undefined ? {} : { film: attachment ?? { status: 'not_kept' as const, reason: 'storage_unavailable' as const } };
      if (acceptedRun.historyOnly) return WorkflowActionOutputSchemasV1[args.actionId].parse({
        ...film,
        invocation: { index: opened.index, progress: progressForCaller, parentRevision: opened.parentRevision },
      });
      const run = snapshot.run;
      const observeCache = new Map<string, Promise<WorkflowInvocationRecoveryEvidence>>();
      const reason = progressForCaller.reason;
      const cause = reason?.failureCause;
      const origin = 'origin' in acceptedRun.accepted ? acceptedRun.accepted.origin : undefined;
      const readsRequesterCause = progressForCaller.execution?.kind === 'detached_run'
        && cause && 'nativeErrorCode' in cause && cause.nativeErrorCode === 'provider_endpoint_unauthorized'
        && await readRunEditorAccountId(args.context) === readWorkflowRunStarterAccountIdV1(origin, accountId);
      const [evidence, restoreWorkspaces] = await Promise.all([
        recoveryEvidence(run, opened, args.context.signal, observeCache, acceptedRun, readsRequesterCause ? true : undefined),
        opened.progress.reason?.code === 'workspace_unavailable'
          ? resolveRestoreWorkspaces(acceptedRun, opened, args.context.signal)
          : Promise.resolve<readonly WorkflowWorkspaceProgressV1[]>([]),
      ]);
      const initialAvailability = deriveExactInvocationRecoveryAvailability({ run, index: opened.index, progress: opened.progress, evidence, restoreWorkspaces });
      const graph = initialAvailability.retry.kind === 'available' || initialAvailability.reattach.kind === 'available' || initialAvailability.restoreWorkspace.kind === 'available'
        ? await readInvocationRecoveryLineage(args.input.runId, { accountId, enc }, opened, args.context.signal) : undefined;
      const retryCausalSet = initialAvailability.retry.kind === 'available' && graph
        ? await deriveRetryCausalSet(graph, opened.index.id, run, args.context.signal, undefined, observeCache)
        : initialAvailability.retry;
      return WorkflowActionOutputSchemasV1[args.actionId].parse({
        ...(acceptedRun.accepted.resultDelivery?.kind === 'originating_discussion'
          ? { discussionResultDelivery: acceptedRun.accepted.resultDelivery } : {}),
        ...film,
        invocation: {
          index: opened.index,
          progress: readsRequesterCause && reason && evidence.requesterFailureCause
            ? { ...progressForCaller, reason: { ...reason, failureCause: evidence.requesterFailureCause } }
            : progressForCaller,
          parentRevision: opened.parentRevision,
          recoveryAvailability: graph
            ? await recoveryAvailability(run, opened, args.context.signal, retryCausalSet, graph, restoreWorkspaces, observeCache)
            : deriveExactInvocationRecoveryAvailability({ run, index: opened.index, progress: opened.progress,
              evidence, current: opened.index.lifecycle !== 'superseded', retryCausalSet, restoreWorkspaces }),
        },
      });
    }
    if (args.actionId === 'workflow.run.invocations.retry') {
      const opened = await openAccepted(args.input.runId, args.context.signal, undefined, undefined, { write: true });
      return await retryInvocation(
        args,
        opened,
        ingressContext,
      );
    }
    throw workflowError('continuation_unavailable');
  }
  /**
   * A Run that ended before anything was sealed for it has no content to open. Its listed row already tells every
   * reader of the Run how it ended, so the refusal repeats that row and nothing else.
   */
  const explainEndedBeforeStart = async (error: unknown, args: Parameters<WorkflowRunActionOwner['execute']>[0]): Promise<never> => {
    if ((args.actionId !== 'workflow.run.get' && args.actionId !== 'workflow.run.wait')
      || (error as { code?: unknown } | null)?.code !== 'content_unavailable') throw error;
    const { runId } = args.input;
    const listed = await execute({ actionId: 'workflow.run.list', input: { runId }, context: args.context, omitScheduleFileNames: true }).catch(() => null);
    const page = WorkflowRunListResultV1Schema.safeParse(listed);
    const run = page.success ? page.data.runs.find(row => row.id === runId) : undefined;
    if (!page.success || !run || page.data.metadataByRunId[runId]
      || (run.state !== 'failed' && run.state !== 'cancelled' && run.state !== 'skipped')) throw error;
    const { state, errorCode } = run;
    throw createActionExecuteFailureError({ ok: false, errorCode: 'content_unavailable',
      error: `This Run ${state === 'skipped' ? 'was skipped' : state === 'failed' ? 'failed before it started' : 'was cancelled before it started'}${errorCode ? `: ${errorCode}` : ''}.`,
      details: { reason: 'ended_before_start', state, ...(errorCode ? { errorCode } : {}) } });
  };

  const fetchCheckHistory = async (triggerIds: string[], signal?: AbortSignal, page?: { cursor?: string }) => {
    const request = WorkflowRunReadingsRequestV1Schema.parse({ operation: 'readings', triggerIds, ...(page && { page }) });
    const result = WorkflowRunReadingsResultV1Schema.parse(await deps.storage.execute(request, signal ? { signal } : {}));
    signal?.throwIfAborted();
    deps.assertCurrent?.();
    const sealedChecks = new Map<string, { triggerId: string; automationId: string }>();
    for (const triggerId of triggerIds) {
      const sealed = result.readingsByTriggerId[triggerId]?.find(entry => 'sealedReading' in entry);
      if (sealed) sealedChecks.set(triggerId, { triggerId, automationId: sealed.automationId });
    }
    const hosted = deps.readHostedDataViewReadingGrants && sealedChecks.size > 0
      ? await Promise.all([
        deps.resolveAccountId(signal),
        deps.readHostedDataViewReadingGrants([...sealedChecks.values()], signal),
      ]).catch(() => {
        signal?.throwIfAborted();
        deps.assertCurrent?.();
        return undefined;
      })
      : undefined;
    let accountEncryption: Promise<Awaited<ReturnType<typeof readEncryption>> | undefined> | undefined;
    const retained = openRetainedHistory(signal);
    const history = new Map<string, readonly WorkflowCheckHistoryReading[]>();
    let hasUnreadableReadings = false;
    for (const triggerId of triggerIds) {
      const entries = result.readingsByTriggerId[triggerId];
      if (!entries) continue;
      const readings: WorkflowCheckHistoryReading[] = [];
      for (const entry of entries) {
        signal?.throwIfAborted();
        if ('reading' in entry) {
          const sealed = 'sealedReading' in entry && entry.automationId === sealedChecks.get(triggerId)?.automationId
            ? entry.sealedReading
            : undefined;
          const grant = sealed && hosted?.[1].get(triggerId)?.get(sealed.permissionId);
          const opened = sealed && hosted && grant ? openHostedCheckReading(sealed, grant, hosted[0], triggerId) : undefined;
          // The Broker seals the measurement before the Home settles the Inbox write.
          const reading = opened ? { ...opened, told: entry.reading.told } : entry.reading;
          readings.push({ ...reading, runId: entry.runId });
          continue;
        }
        const { runId, keyCensus, rootProgress } = entry;
        let encryption: WorkflowRunEncryptionV1 | undefined;
        if (keyCensus.runId === runId && retained?.isHistory(keyCensus)) {
          encryption = await retained.open(keyCensus).catch(() => {
            signal?.throwIfAborted();
            deps.assertCurrent?.();
            return undefined;
          });
        } else if (keyCensus.runId === runId) {
          const caller = await (accountEncryption ??= readEncryption(signal).catch(() => undefined));
          const resolved = caller && await resolveRunContentKey(keyCensus, caller, signal);
          if (resolved?.kind === 'available') encryption = resolved.encryption;
        }
        if (!encryption) {
          hasUnreadableReadings = true;
          continue;
        }
        // Readings carry the bound root envelope alone. The destinations belong to the full Run snapshot.
        const { checkReading, rootContentAvailable } = openRootProgress(
          { id: runId }, rootProgress, encryption, keyCensus.ownerAccountId, undefined, openWorkflowProgressStoredEnvelopeV1,
        );
        if (!rootContentAvailable) hasUnreadableReadings = true;
        if (checkReading) readings.push({ ...checkReading, runId });
      }
      if (readings.length) history.set(triggerId, readings);
    }
    signal?.throwIfAborted();
    deps.assertCurrent?.();
    return { history, page: result.page, hasUnreadableReadings };
  };

  const readCheckHistory = async (triggerIds: string[], signal?: AbortSignal) =>
    (await fetchCheckHistory(triggerIds, signal)).history;

  const readCheckHistoryPage = async (triggerId: string, cursor?: string, signal?: AbortSignal) => {
    const result = await fetchCheckHistory([triggerId], signal, cursor === undefined ? {} : { cursor });
    const nextCursor = result.page?.nextCursor;
    return { readings: result.history.get(triggerId) ?? [],
      ...(nextCursor ? { nextCursor } : {}),
      ...(result.hasUnreadableReadings ? { hasUnreadableReadings: true as const } : {}) };
  };

  return { readCheckHistory, readCheckHistoryPage, waitAutomaticCheck: async ({ run, context }) => {
    deps.assertCurrent?.();
    try {
      // The pending approval owns these exact recorded refs. Its operand scope
      // and conversation sink belong to the parent Action, not its check Run.
      return await execute({ actionId: 'workflow.run.wait', input: { runId: run.runId, conditions: ['terminal'] }, context },
        undefined, undefined, run);
    } finally { deps.assertCurrent?.(); }
  }, cancelAutomaticCheck: async ({ run, context }) => {
    deps.assertCurrent?.();
    try {
      // Stop targets this admitted Run across progress revisions, including
      // queued checks whose accepted content custody is not available yet.
      await execute({ actionId: 'workflow.run.cancel', input: { runId: run.runId, expectedRevision: 0 }, context },
        undefined, undefined, run);
    } finally { deps.assertCurrent?.(); }
  }, startCombined: async (request, ingressContext) => {
    deps.assertCurrent?.();
    try {
      return await start({ actionId: 'workflow.run.start', input: request.start, context: request.context }, ingressContext, request);
    } finally {
      deps.assertCurrent?.();
    }
  }, waitCombined: async (request, ingressContext, runId = request.start.runId) => {
    deps.assertCurrent?.();
    try {
      return await execute({ actionId: 'workflow.run.wait', input: { runId, conditions: ['terminal', 'attention'] },
        context: request.context }, ingressContext, request);
    } finally {
      deps.assertCurrent?.();
    }
  }, readCombinedInvocations: async (request, args, ingressContext) => {
    deps.assertCurrent?.();
    try {
      return await execute(args, ingressContext, request);
    } finally {
      deps.assertCurrent?.();
    }
  }, checkRetryApproval: async ({ input, context }: WorkflowActionExecuteArgs<'workflow.run.invocations.retry'>) => {
    // The Run state can rule out an approval without opening the invocation
    // graph. The revision-checked recovery transaction still owns the effect.
    deps.assertCurrent?.();
    try {
      const stored = record(await deps.storage.execute({ operation: 'get', projection: 'revision', runId: input.runId },
        context.signal ? { signal: context.signal } : {}));
      const state = WorkflowRunSummaryV1Schema.shape.state.parse(record(stored.run).state);
      if (!allowsInvocationRecovery(state)) throw workflowError('ineligible_state');
    } catch (error) {
      translateStorageError(error);
    } finally {
      deps.assertCurrent?.();
    }
  }, prepareRunUpdateApproval: async (args, ingressContext) => {
    deps.assertCurrent?.();
    try {
      return await prepareRunUpdate(args, await readAccepted(args.input.runId, args.context.signal,
        undefined, undefined, { write: true }), ingressContext);
    } catch (error) {
      translateStorageError(error);
    } finally {
      deps.assertCurrent?.();
    }
  }, prepareStartApproval: async (args, presentationDeps, ingressContext) => {
    deps.assertCurrent?.();
    const prepared = await prepareStart(args, ingressContext, undefined, true, presentationDeps)
      .catch((error: unknown) => readStartPreparationFailure(args, error));
    if ('ok' in prepared) return prepared;
    if ('cloudApproval' in prepared) return prepared.cloudApproval;
    const credentialPreview = await prepareWorkflowRunApprovalPreview(prepared.snapshot, presentationDeps, args.context);
    const replay = readWorkflowFullReplayRequestV1(args.input.source);
    let replayReviewInput: JsonValue | undefined;
    if (replay && replay.intent === undefined && usesAgentApprovalDefault(args.context)) {
      const { inputs, workspaceTarget, executionTarget, metadata } = prepared.snapshot;
      // The submitted definition is only a carrier for the replay. Review the
      // materialized operands, leaving the host's previous-round context private.
      const { [WORKFLOW_PREVIOUS_ROUND_CONTEXT_INPUT_V1]: _previousRoundContext, ...reviewedInputs } = inputs;
      const { machineId, directory } = workspaceTarget.project;
      replayReviewInput = projectTargetActionApprovalInput({
        runId: args.input.runId,
        // The chosen steps can hold edits of other people, so the card shows them.
        source: { kind: 'inline', ...(replay.steps === undefined ? {} : { definition: prepared.snapshot.authoredDefinition }), replay },
        inputs: reviewedInputs,
        workspaceTarget: { project: { machineId, directory } },
        executionTarget,
        ...(metadata ? { metadata } : {}),
        ...(args.input.onComplete ? { onComplete: args.input.onComplete } : {}),
      }, [])?.input;
    }
    const workflowRunWorkCapacityShareV1 = prepared.repositoryReview ? undefined : prepared.snapshot.workCapacityShareV1;
    const approvalPreview = prepared.repositoryReview || replayReviewInput !== undefined || workflowRunWorkCapacityShareV1 !== undefined
      ? { ...credentialPreview,
        ...(prepared.repositoryReview ? { repositoryWorkflowReview: StrictJsonValueSchema.parse(prepared.repositoryReview) } : {}),
        ...(workflowRunWorkCapacityShareV1 === undefined ? {} : { workflowRunWorkCapacityShareV1 }),
        ...(replayReviewInput === undefined ? {} : { actionArgs: replayReviewInput }),
      } : credentialPreview;
    const children = readWorkflowApprovedOperationLeaves(prepared.snapshot).flatMap(({ leaf, step }) => {
      const action = ActionIdSchema.safeParse(step.actionId);
      return action.success && !step.binding && hasDurableWorkflowApprovalInput(step)
        ? [{ action: action.data, role: leaf.blockId, input: step.input }] : [];
    });
    // An encrypted guest's own device sent their folders. It keeps their yes and starts the Run, so it asks them.
    const asksRequesterDevice = args.context.externalActionExecutionAuthorization?.requesterAccountProjection?.projectRequestRows?.sent !== undefined
      && isHomeAdmittedPresentUserHostInvocation(args.context, args.actionId);
    return { children, ...(approvalPreview ? { approvalPreview } : {}),
    ...(prepared.suppliedShellCommandNeedsApproval ? { requiredByPolicy: true, deciderRequirement: 'person' } as const
      : prepared.repositoryReview ? { requiredByPolicy: true,
        ...(asksRequesterDevice ? { answeredByRequesterDevice: true } : { deciderRequirement: 'person' }) } as const : {}),
    executeAdmittedAction: async request => {
      deps.assertCurrent?.();
      try {
        const result = await prepared.execute(request.context);
        const failure = ActionExecuteFailureSchema.safeParse(result);
        return failure.success ? failure.data : { ok: true, result };
      } finally {
        deps.assertCurrent?.();
      }
    } };
  }, execute: async (args, ingressContext) => {
    deps.assertCurrent?.();
    try {
      return await execute(args, ingressContext).catch(error => explainEndedBeforeStart(error, args));
    } finally {
      deps.assertCurrent?.();
    }
  } };
}
