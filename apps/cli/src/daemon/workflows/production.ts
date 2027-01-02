import { matchesCommittedWorkflowSessionCopySource, resolveWorkflowSessionProjectCopyPlacement, workflowRequesterMayCopyProject } from './workflowSessionProjectCopy';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { WorkflowBrowserSecretFillInputV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { readBrowserSurfaceSessionAccountIdV1 } from '@happier-dev/protocol/browser/session/surfaceId';
import type { DaemonAdmissionDrain } from '../lifecycle/admissionDrain';
import { WORKFLOW_STEP_STOPPED_BY_PERSON } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealScopedWorkflowOriginReport } from './sealScopedWorkflowOriginReport';
import { PromptDocReadResultV1Schema } from '@happier-dev/protocol/prompts/library/promptDocV2';
import { projectSharedActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { readSessionPlacementProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { DISCUSSION_READ_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/actionIds';
import { resolveWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import { WORK_SPENDING_LIMIT_REACHED_V1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { resolveWorkSpendingLimitPeriodV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';
import { scheduledWorkSpendingLimitUsageActions } from '@/api/checkScheduledWorkSpendingLimit';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec, readWorkflowRunEditableLiteralInputNamesV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { workflowRetryNeedsConsentV1 } from '@happier-dev/protocol/workflows/workflowRetryV1';
import { projectSessionSpawnNewRefusalFailureV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readAutomationCalendarInputTime } from '@happier-dev/protocol/automations/automationSchedule';
import type { WorkflowRunReviewEntry } from '@/notifications/activity/dispatchWorkflowRunUpdateNotification';
import { readWorkflowLocatorRepairTargetV1 } from '@happier-dev/protocol/workflows/workflowLocatorRepairV1';
import { WorkflowSkippedReasonV1Schema } from '@happier-dev/protocol/workflows/workflowSkippedReasonV1';
import { readAdmittedWorkflowRunVisibleTeamIdV1 } from '@happier-dev/protocol/workflows/workflowRunVisibilityV1';
import { readWorkflowTestOutcomeV1, WORKFLOW_PR_HEAD_UNAVAILABLE_V1, WORKFLOW_TESTS_FAILED, workflowWaitDateSettlementReasonV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { ReportsBoardDigestDeliveryInputV1Schema } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { isDiscussionInviteActionIdV1 } from '@happier-dev/protocol/discussions/actionIds';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions';
import type { WorkflowInvocationDetailV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { readSessionModelRefProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import { readAuthoredSessionModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { canReplaceWorkflowRunLeafEngineV1, compareWorkflowRunDefinitionRevisionV1, createWorkflowRunHeldEngineChoicesV1, createWorkflowRunRevisionHistoryV1, projectWorkflowRunStructureV1, projectWorkflowRunStepLimitsV1, projectWorkflowRunStepSettingsV1, projectWorkflowRunEditedLeafV1, readWorkflowRunEditedLeafV1, readWorkflowRunStarterAccountIdV1, readWorkflowRunStepSettingsV1, type WorkflowRunEditedLeafV1, type WorkflowRunRevisionV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import { WorkflowPaidWorkMonthV1Schema, workflowRunRevisionRecordIdV1, type WorkflowRunRevisionAdmittedSubmissionV1, type WorkflowRunRevisionRecordV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { AnalyticsViewReadInputV1Schema, AnalyticsViewSeriesInputV1Schema, AnalyticsViewSourceEstimateV1Schema, DatabaseStatementReadSavedQueryInputV1Schema,
  type DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import {
  ACTION_INVOKE_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, isSessionMessageApprovalActionV1, REVIEW_START_ACTION_ID_V1,
  SESSION_INPUT_HANDOFF_ACTION_ID_V1, SESSION_PENDING_SEND_NOW_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { SESSION_AGENT_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import { MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { SessionProjectFilesV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { prepareWorkflowRunRepository, workflowRunRepositoryFiles, type EnrolledWorkflowRepositoryClone } from './workflowRunRepository';
import { deserializeUsageCostUsd, remainingUsageCostUsd, subtractUsageMoney, usageMoneyFromNumber, usageMoneyToNumber } from '@happier-dev/protocol/usage/usageMoney';
import { DatabaseOperationResultV1Schema, DatabaseStatementCostV1ProtocolSchema, type DatabaseStatementCostV1 } from '@happier-dev/plugin-sdk/database';
import type { AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';
import { projectNativeStartupFailureCauseMessage } from '@/agent/runtime/session/errors/nativeStartupFailureDetail';
import { readTriggerApprovedOperationForRun } from './workflowApprovedOperation';
import { readServerHttpRequestBodyUtf8ByteLengthV1, SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import type { WorkflowTriggerEventIdentityV1 } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { AutomationIdV1Schema } from '@happier-dev/protocol/automations/automationIdV1';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import {
  WORKFLOW_ADMISSION_REVIEW_SLOT_V1, WORKFLOW_PR_ADMISSION_REVIEW_BLOCK_V1,
  isWorkflowActionApprovalInvocationV1, isWorkflowAdmissionReviewInvocationV1, WorkflowPrAdmissionReviewFactsV1Schema, workflowAdmissionReviewIdV1, WorkflowRunObservationReservationResponseV1Schema,
} from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { workflowActionClearsOnStop, workflowActionOnStop } from './workflowActionOnStop';
import { WorkflowInvocationSettlementFailure } from './invocationSettlementFailure';
import { WorkflowStepProgress, type WorkflowStepProgressPreview } from './stepProgress';

import { WorkflowTargetUnavailableDiagnosticV1Schema, type WorkflowTargetUnavailableDiagnosticV1 } from '@happier-dev/protocol/workflows/workflowTargetUnavailableReasonV1';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { listWorkflowActionInputIssueFieldsV1, type WorkflowValidationIssueCode } from '@happier-dev/protocol/workflows/workflowValidationIssueV1';
import { WorkflowPaidWorkSourceOutputV1Schema, applyWorkflowInvocationFactV1, classifyWorkflowHoldV1, isTerminalWorkflowInvocationLifecycleV1, isWorkflowHoldAnsweredV1, WorkflowAuthoredInputV1Schema, WorkflowCheckpointEnvelopeV1Schema, WorkflowProgressEnvelopeV1Schema, WorkflowInvocationFactV1Schema, WorkflowInvocationFactResultV1Reader, WorkflowRunInvocationIndexV1Reader, WorkflowRunSummaryV1Schema, WorkflowRunSummaryV1Reader, WorkflowOperationErrorCodeV1Schema, WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1, WORKFLOW_INVOCATION_LIFECYCLES_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WORKFLOW_RUN_BASE_DEFINITION_REVISION_V1, encodeWorkflowRunDefinitionRevisionV1, WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1, WORKFLOW_SESSION_QUOTA_WAIT_REASON } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sameStrictJsonValue, StrictJsonValueSchema, type JsonObject, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowArtifactRevisionV1 } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { getWorkflowActionOutputKindV1, WorkflowMachineCommandOutputV1Schema } from '@happier-dev/protocol/workflows/stepActionsV1';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { WORKFLOW_WORK_CAPACITY_RAISE_REFUSED_V1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { createActionExecuteFailureError, parseActionExecuteFailure, readActionErrorCodeV1, SAVED_CONTENT_AUTHORSHIP_REQUIRED, type ActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  ApprovalProfileIdV1Schema,
  getBuiltInApprovalProfileV1,
  parseApprovalProfileIdV1,
  resolveWorkflowApprovalProfileSelectionV1,
  workflowStepWritesIntoExistingSessionV1,
} from '@happier-dev/protocol/actions/approvalProfiles';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import type { WorkflowMaterializationLaunchFacts } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { AutomationRunExecutionInputV1Schema, toAutomationRunExecutionInputV1Origin } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationRunPluginEventTriggerEvidenceV1Schema, matchesCauseEvidence } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION, DatabaseFindingEventPayloadV1Schema, DatabaseFindingEventSourceV1Schema,
  databaseFindingEventOccurrenceId, databaseFindingEventSourceInstanceId } from '@happier-dev/database-protocol';
import { AutomationEventAdmitDefinitionSelectorV1Schema, AutomationEventTriggerDefinitionStoredPayloadV1Schema, evaluateAutomationEventFilterResultV1, type AutomationEventAdmitDefinitionSelectorV1 } from '@happier-dev/protocol/automations/automationEventV1';
import { AutomationSessionLifecycleTriggerSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { readAutomationTriggerDefinitionStoredPayloadV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { isHomeMonitorEventV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { HOME_VIEW_CHECK_BINDING_MISMATCH_V1, HomeViewCheckReachedEvidenceV1Schema,
  isHomeViewCheckReachedEventV1, openHomeViewCheckInvestigationV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { readAdmittedEventTriageEntryV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { AutomationPullRequestTriggerSchema } from '@happier-dev/protocol/automations/pullRequestTrigger';
import { AutomationConversationOccurrenceEvidenceV1Schema, AutomationPluginEventOccurrenceEvidenceV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { ScmHostingPullRequestLifecycleV1Schema, type ScmHostingPullRequestLifecycleV1 } from '@happier-dev/protocol/scm/pullRequestLifecycleV1';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity, type ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { GITHUB_EVENT_SETUP_ACTIONS_V1, GITLAB_DEPLOYMENT_PUSH_EVENT_REF_V1, isGithubChecksEventV1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { convertLegacyAutomationRecipeToInlineWorkflowV1 } from '@happier-dev/protocol/automations/automationLegacyWorkflowV1';
import { isWorkflowRunStartedByOriginAgentV1, WorkflowAcceptedSnapshotV1Schema, WorkflowResolvedInputsV1Schema, type WorkflowAcceptedSnapshotV1, type WorkflowDefinitionMetadataV1, type WorkflowDefinitionSavedByV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { materializeWorkflowAcceptedSnapshotV1, materializeWorkflowRunActionLiteralEditV1, workflowRequiresMachineStartCapacityV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { projectWorkflowActionTriggerEventOccurrenceV1, projectWorkflowSessionAttentionEventOccurrenceV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import type { WorkflowTargetUnavailableReasonV1 } from '@happier-dev/protocol/workflows/workflowTargetUnavailableReasonV1';
import { isMorningDigestWorkflowV1, readWorkflowInvocationMembersV1, readWorkflowInvocationRootV1, readWorkflowRunRemainingPiecesV1 } from '@happier-dev/protocol/workflows';
import { deriveAdmittedRepositoryWorkflowLookupKeyV1, projectRepositoryWorkflowLookupSourceV1 } from '@happier-dev/protocol/workflows/repositoryWorkflowLookupV1';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';
import { ScmCommitOidSchema } from '@happier-dev/protocol/scm/commitPublication';
import { TriagePullRequestReviewTargetV1Schema } from '@happier-dev/triage-protocol/v1';
import { projectWorkflowRepositoryDefinitionV1, resolveWorkflowDefinitionRefV1, type WorkflowResolvedRepositoryDefinitionV1 } from '@happier-dev/protocol/workflows/workflowDefinitionResolverV1';
import type { WorkflowRepositoryDefinitionGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { bindReviewWorkflowTurnScopeV1, readAdmittedReviewWorkflowDocumentV1, REVIEW_AND_CONVERGE_BUILTIN_ID } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { deriveWorkflowDestinationsV1 } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import { resolveWorkflowRetainedConversationAttemptV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { readFailedWorkflowSessionStartup, readWorkflowSessionTargetUnavailable, WorkflowSessionTargetUnavailable } from './workflowSessionStartupFailure';
import { placeWorkflowPoolRunV1, readWorkflowStepSessionCreationKey, prepareWorkflowReplacementWorkspaceV1, WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, WORKFLOW_API_TOKEN_REMOTE_SESSION_REQUIRES_LEAD_V1,
  WORKFLOW_ENCRYPTED_REMOTE_SESSION_REQUIRES_OWN_LEAD_V1, WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1, WorkflowWorkspaceResolutionV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { countWorkflowStepsV1, rewriteWorkflowBlockReferences } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowTriggerDisplayNameV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import { resolveWorkflowRunStartInputsV1, resolveWorkflowRunTestSelectionV1, WorkflowInputErrorV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowTestSelectionRequestV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';
import { matchesWorkflowChangedPaths } from './deploymentPushFilter';
import type { ArmedWorkflowCopyV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { formatWorkflowDefinitionRefV1, parseWorkflowDefinitionRefV1, WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1, WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { readDeploymentEnvironmentOperandV1, readDeploymentPromotionSourceEnvironmentOperandV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readRepositoryWorkflowTriggerKindRefusalV1, readTriggerTargetV1, resolveScheduledRepositoryWorkflowCheckoutV1, usesExistingRepositoryWorkflowCheckoutV1, WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import { readPreviewEnrollmentSourceV1 } from '@happier-dev/protocol/deployments/deploymentPreviewTemplateV1';
import { readWorkflowReviewUpdateAttributionV1, openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowRunAcceptedContentStoredEnvelopeV1, workflowStoredContentReadErrorCodeV1, type WorkflowStoredContentOpenFailureV1, openWorkflowCheckpointStoredEnvelopeV1, openWorkflowFinalResultStoredEnvelopeV1, openWorkflowProgressStoredEnvelopeV1, openWorkflowProgressSnapshotV1, openWorkflowInvocationFilmStoredEnvelopeV1, prepareWorkflowDestinationPublicationV1, parseWorkflowStoredContentEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowRunAcceptedEnvelopesV1, sealWorkflowFinalResultStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, sealWorkflowInvocationFilmStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, openWorkflowRunRevisionRangeV1, openWorkflowRunRevisionRecordV1, sealWorkflowRunRevisionStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { projectUsageLimitRecoveryAdmissionV1, USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID } from '@happier-dev/protocol/teams/managedDefaults';
import { TeamSessionCreationPolicyV1Schema, type TeamSessionCreationPolicyV1 } from '@happier-dev/protocol/teams/team';
import { WorkflowRunRecipientCensusResponseV1Schema, WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { confirmWorkflowRunTeamV1, prepareWorkflowRunDataKeyV1, resolveWorkflowRunDataKeyV1, runWorkflowRecipientKeyPreparationV1, type WorkflowRunAccountEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ReviewStartTerminalValueV1Schema } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { isWorkflowLocatorRepairSourceEligible, readMorningDigestAdmissionSpanV1, WorkflowRunListResultV1Reader, WorkflowInvocationListResultV1Reader } from '@happier-dev/protocol/workflows/actionsV1';
import { listWorkflowAcceptedLeafSelectionsV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { readWorkflowPullRequestPolicyV1, workflowChildLists, workflowDefinitionInvocationBlocksV1, walkWorkflowBlocks, type WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';
import { isWorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { sameAutomationAccountContentIdentityV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import type { WorkflowRunEncryptionV1, WorkflowRunRecipientCensusResponseV1, WorkflowCheckpointEnvelopeV1, WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1, WorkflowRunSummaryV1, WorkflowRunStepProgressV1, TriggerTargetV1, WorkflowDefinitionV1, MaterializeWorkflowAcceptedSnapshotV1Input } from '@happier-dev/protocol';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import type { CliReviewServices } from '@/session/actions/createCliActionExecutor';
import { resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { createWorkflowInteractionCapacityError } from '@/agent/permissions/interactionPersistenceError';
import { runWithWorkspaceSourceDemand } from '@/workspaces/source/workspaceSource';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { ManagedMachineControllerError } from '@/machines/managed/controllerErrors';
import { readWorktreeChangeFingerprint } from '@/scm/readWorktreeChangeFingerprint';
import { withRepositoryAccountSelection } from '@/scm/withRepositoryAccountSelection';
import { fetchWorkspacePullRequestHead } from '@/scm/workspace/workspaceCommitExport';
import { carryServerRetryAfter, classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus, NOT_AUTHENTICATED_MESSAGE, readServerRefusalCode } from '@/api/client/httpStatusError';
import { readWorkflowRunStorageFailure } from './workflowRunStorageClient';
import { createAutomationStoredContentReader } from './openAutomationStoredContent';
import { readWorkflowDiscussionRoundBindingV1, WorkflowDiscussionRoundProjectResultV1Schema,
  type WorkflowDiscussionRoundBindingV1, type WorkflowDiscussionRoundProgressV1 } from '@happier-dev/protocol/workflows';

import { getRandomBytes } from '@/api/encryption';
import { isAxiosError } from 'axios';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import axios from '@/api/client/credentialAxios';
import { REMOTE_HOME_ENROLLMENT_POLL_INTERVAL_MS, retryHomeOperation, waitForHomeRetry } from '@/api/client/retryHomeOperation';
import { machinePoolActionEndpointPathV1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { listCurrentAccountMachines } from '@/api/machine/resolveCurrentAccountMachineTarget';
import { deriveWorkflowSessionCreationTag } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import {
  MachinePoolErrorV1Schema, MachinePoolResolveResultV1Schema,
  MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1, MachinePoolWorkflowPlacementResultV1Schema,
  type MachinePoolCapacityWaitV1, type MachinePoolWorkflowPlacementInputV1,
} from '@happier-dev/protocol/machines/pools/v1';
import { createWorkflowPoolPlacement } from './workflowPoolPlacement';
import { readMachineReachDenialDetailsV1 } from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { createManagedPresetHydrator } from '@/machines/managed/presetHydration';
import { readManagedMachineReads } from '@/machines/managed/readManagedMachine';
import { isManagedOpaquePresetReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { readWorkflowContextConsumerV1 } from '@happier-dev/protocol/workflows/workflowSessionContentPlacementV1';
import { canCopyWorkflowProjectFilesForCauseV1, readWorkflowOperationProblemCopyV1 } from '@happier-dev/protocol/workflows/workflowCopyV1';
import { createSessionRunReportPolicyReader } from '@/api/sessionFollowCreationPreferences';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readSessionWorkSuggestionRecipeV1, readSessionWorkSuggestionSelectionV1 } from '@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion';
import {
  publishWorkSuggestion, readConnectedWorkSuggestionActionId, readJoinedWorkSuggestionSessionInvocation, readWorkSuggestionEvidence,
} from './sessionWorkSuggestion';
import { withSharedUserScopedSocket } from '@/session/transport/rpc/withUserScopedRpcSocket';
import { fetchServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createWorkflowDefinitionActions } from '@/session/actions/workflowDefinitions';
import { PushNotificationClient } from '@/api/pushNotifications';
import { redactDoctorDiagnosticText } from '@/ui/doctorRedaction';
import { logger } from '@/ui/logger';
import { createAutomationClaimClient } from '../automation/automationClaimClient';
import { AUTOMATION_CHECK_NOW_SUBJECT_KIND } from '@happier-dev/protocol/automations/automationSubjectV1';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import {
  canPublishPendingWorkflowPullRequestStatus, type WorkflowPullRequestPublication, type WorkflowPullRequestPublicationHandle,
} from './workflowPullRequestPublisher';
import { resolveWorkspaceRefById, resolveWorkspaceRefForMachineRoot } from '@/workspaces/workspaceRefsV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import {
  isAvailableE2eeAutomationAccountEncryptionV1,
} from '@/plugins/runtime/automations/automationAccountCurrentness';
import {
  classifyWorkflowAbort,
  createWorkflowCoordinator,
  selectWorkflowMetricCheckNow,
  currentWorkflowRows,
  hasCurrentWorkflowFailure,
  WorkflowControlBoundary,
  WorkflowRuntimeInterruption,
  assertWorkflowAdmissionSignal,
  WorkflowStepRevisionChanged,
  readPinnedWorkflowStepRevision,
  workflowInvocationKey,
  type WorkflowActionExecutor,
  type WorkflowCoordinatorInvocation,
  type WorkflowCoordinatorResult,
  type WorkflowCoordinatorStore,
  type WorkflowAcceptedAuthorizationCurrentness,
  type WorkflowStepExecutor,
  type WorkflowStepPreparer,
} from './coordinator';
import { SESSION_GOAL_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { publishWorkflowTestFilm, takeWorkflowTestStill } from './workflowRunFilms';
import { createWorkflowHomeOriginInput, createWorkflowRunStorageClient, readWorkflowRunStorageAfterReconnect } from './workflowRunStorageClient';
import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { materializeAuthorizedWorkflowSessionReview } from './reviewSessionStep';
import { readWorkflowReviewEndOutcome, settleWorkflowReviewRound } from './reviewRoundSettlement';
import { createCoordinatorWorkspaceResolver, prepareWorkflowAcceptedWorkspaceTarget, selectManagedWorkflowWorkspaceSource } from './resolveWorkflowWorkspace';
import { bindAutomationWorkflowInputsWithProvenance, isWorkflowJsonObject, readBoundPluginEventTrigger, resolveAutomationWorkflowOccurrenceInputSources, WorkflowInputResolutionError } from './input';
import { resolveDeploymentTriggerOccurrence, admitDeploymentTriggerOccurrence } from './deploymentTrigger';
import { shouldPublishWorkflowSharedConversation, type WorkflowConversationBinding } from './workflowConversation';
import type { WorkflowProducerBinding, WorkflowInvocationBindingRow } from './workflowScopeBinding';
import { materializeWorkflowContainerResult } from './workflowContainerResult';
import type { WorkflowClaimForCoordination, WorkflowStepActivity } from './worker';
import { createWorkflowPaidWorkSettlement, readAutomaticPaidWorkOrigin, readWorkflowPaidWorkAction,
  workflowMayHaveRetainedPaidWork } from './paidWorkAction';
import type { sendSessionMessage } from '@/session/services/sendSessionMessage';
import type { StoredCredentials } from '@/persistence';
import type { AgentState } from '@/api/types';
import { createProductionWorkflowSessionContextReader } from './workflowSessionContext';
import { createWorkflowGoalCheckSettlement, createWorkflowGoalReviewReader, isWorkflowGoalAccount, nameWorkflowGoalAccount, readWorkflowGoalCheckBatchForTrigger } from './workflowGoalChecks';
import { createDeclaredWorkflowStepReportPublication, createWorkflowFinalActionReportSettlement, createWorkflowStepReportPublication, createWorkflowStepReportSettlement } from './workflowStepReports';
import { getAutomationDefinition } from '@/api/automations';
import { publishWorkflowGoalCheck } from '@/session/goalControls/publishWorkflowGoalCheck';
import { createProductionWorkflowDiscussionContextReader, resolveWorkflowDiscussionOrigin } from './workflowDiscussion';
import { createDiscussionActionDeps } from '@/discussions/discussionActionDeps';
import { createWorkflowDiscussionResultPublisher, WorkflowDiscussionPublicationUnavailable } from './workflowDiscussionPublication';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createDiscussionReplyReturnPublisher } from '@/discussions/discussionReplyReturnPublisher';
import { buildWorkflowActionContext } from './workflowActionContext';
import { renderWorkflowRoleInstructions } from './workflowStepInstructions';
import { createWorkflowStepAdmissionWitness, readWorkflowSessionStartVisibleTeamId, workflowActionUsesStepAdmissionWitness, workflowRunHasConsent } from './workflowActionAdmission';
import { deriveWorkflowDiscussionReplyLocalIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import {
  AgentStateRequestStore,
  type AgentStateRequestPersistenceTarget,
} from '@/agent/permissions/agentStateRequestStore';
import {
  createProductionWorkflowConversationOwner,
  createProductionFreshWorkflowSessionConversation,
  createProductionWorkflowSessionStepExecutor,
  createWorkflowSessionStepExecutor,
  WorkflowSessionCompositionError,
  workflowConversationUnavailable,
  type WorkflowSessionConversation,
} from './sessionStepExecutor';
import { readSavedAppFeatures } from './savedAppFeatures';
import { isSessionNamedByHeldWorkflowStart, readAcceptedWorkflowStep } from './heldWorkflowStepSession';
import {
  classifyWorkflowSessionInputResult, observeWorkflowSessionInputResult, WORKFLOW_STEP_STOPPED_WITH_DAEMON,
} from './stepExecution';
import { createWorkflowRunSessionStartupScope } from './workflowSessionStartup';
import {
  createWorkflowDetachedExecutionRunStepExecutor,
  createWorkflowStepExecutorDispatcher,
  prepareWorkflowDetachedExecutionRunStep,
  WorkflowExecutionRunCompositionError,
  type WorkflowDetachedExecutionRunStepExecutorDeps,
} from './executionRunStepExecutor';

type WorkflowRunStorageClient = ReturnType<typeof createWorkflowRunStorageClient>;
type OptionalFileStorageMethods = 'writeFilm' | 'supportsTestFilms' | 'writeReport';
type StorageClient = Omit<WorkflowRunStorageClient, OptionalFileStorageMethods> & Partial<Pick<WorkflowRunStorageClient, OptionalFileStorageMethods>>;

/** Durable correspondence failures keep their original generic-error routing. */
function workflowConversationResolverUnavailable(...args: Parameters<typeof workflowConversationUnavailable>) {
  const refusal = workflowConversationUnavailable(...args);
  return Object.assign(new Error(refusal.message), { details: refusal.details });
}
type SealMode =
  | Readonly<{ mode: 'plain' }>
  | Readonly<{ mode: 'e2ee'; runDataKey: Uint8Array; randomBytes: typeof getRandomBytes }>;

export type OpenWorkflowRunSandboxRequest = Readonly<{
  runId: string;
  managedCreationId?: string;
  selection: NonNullable<Extract<import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionPlacementSelectionV1,
    { kind: 'machine' }>['configuredSandbox']>;
  project: import('@happier-dev/protocol/workflows/workflowWorkspaceV1').WorkflowProjectTargetV1;
  projectFiles?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionProjectFilesV1;
  settledProjectFiles?: WorkflowCheckpointEnvelopeV1['runSandboxProjectFiles'];
  retainProjectFiles(projectFiles: NonNullable<WorkflowCheckpointEnvelopeV1['runSandboxProjectFiles']>): Promise<void>;
  signal: AbortSignal;
}>;

type OpenWorkflowRunSandbox = (request: OpenWorkflowRunSandboxRequest) => Promise<Readonly<{
  managedId: string;
  rootPath: string;
  directory: string;
  source: import('@/workspaces/source/workspaceSource').WorkspaceSource;
}>>;

export type RunStorageSnapshot = Readonly<{
  managedCreationId?: string;
  compareObservation?: true;
  run: WorkflowRunSummaryV1;
  acceptedEnvelope: string;
  checkpointEnvelope: string | null;
  resultEnvelope: string | null;
  keyCensus: WorkflowRunRecipientCensusResponseV1;
  rootProgress?: unknown;
  pressedTeamPolicy?: TeamSessionCreationPolicyV1 | null;
}>;

export function projectWorkflowRootSettlementLifecycle(
  resultState: WorkflowCoordinatorResult['state'],
  currentLifecycle: WorkflowRunInvocationIndexV1['lifecycle'],
): WorkflowRunInvocationIndexV1['lifecycle'] {
  if (resultState === 'succeeded') return 'completed';
  if (resultState === 'skipped') return 'skipped';
  if (resultState === 'cancelled') return 'cancelled';
  if (resultState === 'outcome_uncertain') return 'outcome_uncertain';
  if (resultState === 'failed') return 'failed';
  return currentLifecycle;
}

export function projectWorkflowTerminalCustodySettlement(
  resultState: WorkflowCoordinatorResult['state'],
): 'settled' | undefined {
  if (resultState === 'paused' || resultState === 'interrupted' || resultState === 'waiting_for_review') return undefined;
  return 'settled';
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('workflow_storage_response_invalid');
  return value as Readonly<Record<string, unknown>>;
}

export function parseRunSnapshot(value: unknown): RunStorageSnapshot {
  const record = asRecord(value);
  const run = WorkflowRunSummaryV1Reader.parse(record.run);
  if (typeof record.acceptedEnvelope !== 'string'
    || (record.checkpointEnvelope !== null && typeof record.checkpointEnvelope !== 'string')
    || (record.resultEnvelope !== null && typeof record.resultEnvelope !== 'string')) {
    throw new Error('workflow_storage_response_invalid');
  }
  return {
    run,
    ...(typeof record.managedCreationId === 'string' ? { managedCreationId: record.managedCreationId } : {}),
    ...(record.compareObservation === true ? { compareObservation: true } : {}),
    acceptedEnvelope: record.acceptedEnvelope,
    checkpointEnvelope: record.checkpointEnvelope,
    resultEnvelope: record.resultEnvelope,
    keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse(record.keyCensus),
    rootProgress: record.rootProgress,
    ...(record.pressedTeamPolicy === undefined ? {} : {
      pressedTeamPolicy: record.pressedTeamPolicy === null ? null : TeamSessionCreationPolicyV1Schema.parse(record.pressedTeamPolicy),
    }),
  };
}

function readWorkflowStorageErrorResponse(error: unknown): unknown {
  return error !== null && typeof error === 'object' && 'response' in error ? error.response : undefined;
}

function isWorkflowParentCurrentnessConflict(error: unknown): boolean {
  const failure = readWorkflowStorageErrorResponse(error);
  const data = failure !== null && typeof failure === 'object' && 'data' in failure ? failure.data : undefined;
  return data !== null && typeof data === 'object' && 'error' in data && data.error === 'currentness_conflict';
}

function parseRunControl(value: unknown) {
  const record = asRecord(value);
  const run = asRecord(record.run);
  return { run: {
    state: WorkflowRunSummaryV1Schema.shape.state.parse(run.state),
    revision: WorkflowRunSummaryV1Schema.shape.revision.parse(run.revision),
  }, rootProgress: record.rootProgress };
}

function sealMode(encryption: WorkflowRunEncryptionV1): SealMode {
  return encryption.runCrypto.mode === 'plain' ? encryption.runCrypto : { ...encryption.runCrypto, randomBytes: getRandomBytes };
}

function openMode(encryption: WorkflowRunEncryptionV1) {
  return encryption.runCrypto;
}

type PersistedInvocation = Readonly<{
  index: WorkflowRunInvocationIndexV1;
  progress: WorkflowProgressEnvelopeV1;
  reviewUpdateAttribution?: ReturnType<typeof readWorkflowReviewUpdateAttributionV1>;
}>;

type WorkflowInvocationIntent = Parameters<WorkflowCoordinatorStore['ensureIntent']>[0];

/** Internal durable row owner, exported only so its persistence concurrency contract can be tested at the real boundary. */
/** Canonical Workflow runtime-issue projection shared by live commits and durable recovery. */
export function projectWorkflowRuntimeIssueFact(
  runtimeIssueV1: Parameters<typeof projectRuntimeIssueForServer>[0],
  reasonMessage?: string,
): Readonly<{ runtimeIssueV1: ReturnType<typeof projectRuntimeIssueForServer>; reasonMessage?: string }> {
  const projected = projectRuntimeIssueForServer(runtimeIssueV1);
  return {
    runtimeIssueV1: projected,
    ...(reasonMessage === undefined ? {} : {
      reasonMessage: projectNativeStartupFailureCauseMessage(runtimeIssueV1.failureCause)
        ?? projected.sanitizedPreview ?? 'Agent runtime failed.',
    }),
  };
}

export class DurableWorkflowCoordinatorStore implements WorkflowCoordinatorStore {
  private lastDiscussionRoundProgress: WorkflowDiscussionRoundProgressV1 | undefined;
  private cachedDiscussionRoundProgress: WorkflowDiscussionRoundProgressV1 | undefined;
  private discussionRoundDirty: boolean;
  private pendingDiscussionRoundPublication = false;
  private pendingStepProgressSync = false;
  readonly definitionRevisions: ReturnType<typeof createWorkflowRunRevisionHistoryV1>;
  private readonly records = new Map<string, WorkflowCoordinatorInvocation>();
  private readonly recordsById = new Map<string, WorkflowCoordinatorInvocation>();
  private readonly currentSlots = new Map<string, WorkflowCoordinatorInvocation>();
  private readonly persisted = new Map<string, PersistedInvocation>();
  private readonly stepProgress: WorkflowStepProgress;
  private stepProgressReconstructed = false;
  private readonly materializedContainers = new Map<string, import('./input').WorkflowJsonValue>();
  private readonly loadedParentSlots = new Set<string>();
  private readonly locallyCreatedParents = new Set<string>();
  private readonly progressMembers = new Map<string, {
    members: Map<string, WorkflowRunInvocationIndexV1>; completed: number;
  }>();
  private readonly dirtyLoopProgressKeys = new Set<string>();
  private mutationTail: Promise<void> = Promise.resolve();
  private checkpointUnconfirmed = false;
  private handedOver = false;
  private checkpointRevision: number;
  private pendingFrameAdmission?: {
    intents: Map<string, WorkflowInvocationIntent>;
    result: Promise<ReadonlyMap<string, WorkflowCoordinatorInvocation>>;
  };
  private readonly invocationMutationTails = new Map<string, Promise<void>>();
  private stepProgressRefresh?: { promise: Promise<void>; dirty: boolean };
  private readonly loopProgressRefreshes = new Map<string, { promise: Promise<void>; dirty: boolean }>();
  private hasLocalFailure = false;
  private readonly occupyingAgentSteps = new Set<string>();
  private readonly capacityWaiters = new Set<() => void>();
  private capacityReconstructed = false;
  private readonly workingSteps = new Set<string>();
  private readonly stepsWaitingForPerson = new Set<string>();
  private stepActivity: WorkflowStepActivity = 'idle';
  private onStepActivity: WorkflowClaimForCoordination['onStepActivity'];
  cancelCleanup?: true;
  private runningFrontierRevision: number | undefined;

  constructor(
    private readonly params: {
      accountId: string;
      runId: string;
      parentAttempt: number;
      machineId?: string;
      canReportWorkflowOnStop?: boolean;
      originSessionId?: string;
      storage: Pick<StorageClient, 'execute'>;
      encryption: WorkflowRunEncryptionV1;
      rootRecordId: string;
      checkpoint: WorkflowCheckpointEnvelopeV1;
      revision: number;
      authoredDefinition?: WorkflowDefinitionV1;
      definition?: WorkflowDefinitionV1;
      frozenChildren?: Readonly<Record<string, WorkflowDefinitionV1>>;
      destinations?: NonNullable<WorkflowRunStepProgressV1['destinations']>;
      projectionExpectedRevision?: number;
      definitionRevisions?: ReturnType<typeof createWorkflowRunRevisionHistoryV1>;
      materializeInsertion?: (definition: WorkflowDefinitionV1,
        insertion: NonNullable<MaterializeWorkflowAcceptedSnapshotV1Input['insertion']>, signal?: AbortSignal,
      ) => ReturnType<typeof materializeWorkflowAcceptedSnapshotV1>;
      discussionRound?: WorkflowDiscussionRoundBindingV1;
      /** The root row this executor just created: opened as the starting row; it has no members yet. */
      createdRoot?:
        | Readonly<{ index: unknown; progress: WorkflowProgressEnvelopeV1; parentRevision: number }>
        | Readonly<{ index: unknown; contentEnvelope: unknown; parentRevision: number; destinationEnvelopes?: unknown }>;
      /** Already-opened root row (e.g. from recovery projection) to avoid a redundant invocations.get. */
      openedRoot?: Readonly<{ index: WorkflowRunInvocationIndexV1; progress: WorkflowProgressEnvelopeV1 }>;
    },
  ) {
    this.checkpointRevision = params.revision;
    this.definitionRevisions = params.definitionRevisions ?? createWorkflowRunRevisionHistoryV1(async range => {
      const { revisionRecords } = asRecord(await params.storage.execute({
        operation: 'run-revisions.read', runId: params.runId, selector: range,
      }));
      const opened = openWorkflowRunRevisionRangeV1({ ...openMode(params.encryption),
        accountId: params.accountId, runId: params.runId, range, revisionRecords });
      if (opened.kind !== 'available') throw new Error('workflow_storage_response_invalid');
      return opened.contents;
    });
    this.stepProgress = new WorkflowStepProgress({ definition: params.authoredDefinition,
      frozenChildren: params.frozenChildren, destinations: params.destinations });
    if (params.discussionRound && params.createdRoot) {
      this.cachedDiscussionRoundProgress = {
        discussionId: params.discussionRound.discussionId,
        answerCount: 0,
        synthesized: false,
      };
      this.discussionRoundDirty = false;
    } else {
      this.discussionRoundDirty = params.discussionRound !== undefined;
    }
  }

  static async load(params: ConstructorParameters<typeof DurableWorkflowCoordinatorStore>[0]): Promise<DurableWorkflowCoordinatorStore> {
    const store = new DurableWorkflowCoordinatorStore(params);
    if (params.createdRoot && 'progress' in params.createdRoot) {
      const index = WorkflowRunInvocationIndexV1Reader.parse(asRecord(params.createdRoot.index));
      if (index.id !== params.rootRecordId || index.runId !== params.runId) throw new Error('workflow_storage_response_invalid');
      store.remember(index, params.createdRoot.progress);
      params.revision = Math.max(params.revision, WorkflowRunSummaryV1Schema.shape.revision.parse(params.createdRoot.parentRevision));
    } else if (params.openedRoot) {
      if (params.openedRoot.index.id !== params.rootRecordId || params.openedRoot.index.runId !== params.runId) {
        throw new Error('workflow_storage_response_invalid');
      }
      store.remember(params.openedRoot.index, params.openedRoot.progress);
    } else {
      await store.loadInvocation(params.rootRecordId, params.createdRoot);
    }
    if (params.createdRoot) {
      store.locallyCreatedParents.add(params.rootRecordId);
      store.stepProgressReconstructed = true;
      store.capacityReconstructed = true;
    }
    const original = await store.readInvocationBindingRow(params.rootRecordId);
    if (!original) throw new Error('workflow_root_invocation_missing');
    const root = await readWorkflowInvocationRootV1({ root: original, readInvocation: store.readInvocationBindingRow,
      readCurrentRoot: async () => {
        const page = asRecord(await params.storage.execute({ operation: 'invocations.list', runId: params.runId,
          parentRecordId: null, memberOrdinal: '0', pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES }));
        if (!Array.isArray(page.invocations) || page.invocations.length !== 1 || page.nextCursor !== undefined) {
          throw new Error('workflow_storage_response_invalid');
        }
        const index = WorkflowRunInvocationIndexV1Reader.parse(page.invocations[0]);
        if (index.parentRecordId !== null || index.memberOrdinal !== '0') throw new Error('workflow_storage_response_invalid');
        // Exact root detail supplies the sealed body and its ordered destination snapshot.
        await store.loadInvocation(index.id);
        return store.readInvocationBindingRow(index.id);
      } });
    if (!root) throw new Error('workflow_root_invocation_missing');
    params.rootRecordId = root.index.id;
    params.checkpoint = { ...params.checkpoint, rootRecordId: root.index.id };
    await store.loadDefinitionRevisions();
    return store;
  }

  private async loadInvocation(invocationId: string, snapshotRow?: unknown): Promise<unknown> {
    const detailResponse: Readonly<Record<string, unknown>> = snapshotRow === undefined
      ? asRecord(await this.params.storage.execute({ operation: 'invocations.get', runId: this.params.runId, invocationId }))
      : { invocation: snapshotRow };
    const invocation = asRecord(detailResponse.invocation);
    const detailIndex = asRecord(invocation.index);
    const index = WorkflowRunInvocationIndexV1Reader.parse(detailIndex);
    if (index.id !== invocationId || index.runId !== this.params.runId) throw new Error('workflow_storage_response_invalid');
    const contentEnvelope = invocation.contentEnvelope;
    if (typeof contentEnvelope !== 'string') throw new Error('workflow_storage_response_invalid');
    const opened = openWorkflowProgressSnapshotV1({
      destinationEnvelopes: invocation.destinationEnvelopes,
      ...openMode(this.params.encryption),
      binding: {
        v: 1, purpose: 'invocation_progress', accountId: this.params.accountId, runId: this.params.runId,
        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
        memberOrdinal: index.memberOrdinal, attempt: index.attempt,
      },
      envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
    });
    if (opened.kind !== 'available') throw this.invocationContentUnavailable(index);
    if (index.parentRecordId && !this.recordsById.has(index.parentRecordId)) {
      await this.loadInvocation(index.parentRecordId);
    }
    this.remember(index, opened.content, false, undefined, contentEnvelope);
    if (invocation.parentRevision !== undefined) {
      this.params.revision = Math.max(this.params.revision, WorkflowRunSummaryV1Schema.shape.revision.parse(invocation.parentRevision));
    }
    return invocation.filmEnvelope;
  }

  private async loadParentSlot(parentRecordId: string, memberOrdinal: string): Promise<void> {
    const slotKey = `${parentRecordId}:${memberOrdinal}`;
    // The Home fences every admission and this store remembers every admitted
    // child of a parent it created. Reclaimed parents still resolve on Home.
    if (this.loadedParentSlots.has(slotKey) || this.locallyCreatedParents.has(parentRecordId)) return;
    const response = asRecord(await this.params.storage.execute({
      operation: 'invocations.current', runId: this.params.runId, parentRecordId, memberOrdinal,
    }));
    if (response.invocation !== null && response.invocation !== undefined) {
      const invocation = asRecord(response.invocation);
      const index = WorkflowRunInvocationIndexV1Reader.parse(asRecord(invocation.index));
      if (index.runId !== this.params.runId
        || index.parentRecordId !== parentRecordId
        || index.memberOrdinal !== memberOrdinal) {
        throw new Error('workflow_storage_response_invalid');
      }
      const contentEnvelope = invocation.contentEnvelope;
      if (typeof contentEnvelope !== 'string') throw new Error('workflow_storage_response_invalid');
      const opened = openWorkflowProgressStoredEnvelopeV1({
        ...openMode(this.params.encryption),
        binding: {
          v: 1, purpose: 'invocation_progress', accountId: this.params.accountId, runId: this.params.runId,
          recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
          memberOrdinal: index.memberOrdinal, attempt: index.attempt,
        },
        envelope: parseWorkflowStoredContentEnvelopeV1(contentEnvelope),
      });
      if (opened.kind !== 'available') throw this.invocationContentUnavailable(index);
      this.remember(index, opened.content, false, undefined, contentEnvelope);
    }
    // An exact empty read is reusable for the lifetime of this claimed store:
    // admission remains CAS-owned by the server and this process records every
    // successful admission below before another local read can observe it.
    this.loadedParentSlots.add(slotKey);
  }

  private invocationContentUnavailable(index: WorkflowRunInvocationIndexV1): Error {
    if (index.lifecycle === 'completed' && isWorkflowActionApprovalInvocationV1(index)) {
      return new WorkflowInvocationSettlementFailure('approval_rejected', 'approval_rejected', true);
    }
    return new Error('workflow_invocation_content_unavailable');
  }

  /** An open review isn't counted: with nothing else to do the Run parks and leaves this Machine. */
  private reportStepActivity(record: WorkflowCoordinatorInvocation): void {
    const { recordId, blockKind, lifecycle } = record;
    if (blockKind !== 'step' && blockKind !== 'action' && blockKind !== 'code' && blockKind !== 'wait') return;
    const keep = (steps: Set<string>, holds: boolean) => { if (holds) steps.add(recordId); else steps.delete(recordId); };
    keep(this.workingSteps, lifecycle === 'admitting' || lifecycle === 'running' || lifecycle === 'cancel_requested');
    keep(this.stepsWaitingForPerson, lifecycle === 'waiting_for_approval');
    const activity = this.workingSteps.size > 0 ? 'working' : this.stepsWaitingForPerson.size > 0 ? 'waits_for_person' : 'idle';
    if (activity === this.stepActivity) return;
    this.stepActivity = activity;
    this.onStepActivity?.(activity);
  }

  /** Reports what the loaded steps do now and each later change. */
  observeStepActivity(listener: NonNullable<WorkflowClaimForCoordination['onStepActivity']>): void {
    this.onStepActivity = listener;
    listener(this.stepActivity);
  }

  private remember(
    index: WorkflowRunInvocationIndexV1,
    progress: WorkflowProgressEnvelopeV1,
    localWrite = false,
    acknowledgedPreview?: WorkflowStepProgressPreview,
    storedEnvelope?: string,
  ): WorkflowCoordinatorInvocation {
    const cached = this.recordsById.get(index.id);
    if (cached?.contentRevision !== undefined && BigInt(cached.contentRevision) > BigInt(index.contentRevision)) return cached;
    const attempt = Number(index.attempt);
    const key = workflowInvocationKey({ runId: this.params.runId, blockId: progress.invocationPath.blockId, scope: progress.invocationPath.scope, attempt });
    const reason = workflowWaitDateSettlementReasonV1(index.lifecycle, progress.wait) ?? progress.reason?.code;
    const record: WorkflowCoordinatorInvocation = {
      key, recordId: index.id, sequence: index.sequence, contentRevision: index.contentRevision, blockKind: progress.blockKind,
      ...(progress.review ? { review: progress.review } : {}), logicalInvocationRecordId: progress.logicalInvocationRecordId,
      ...(progress.resultProvenance ? { resultProvenance: progress.resultProvenance } : {}),
      ...(progress.answerRecording ? { answerRecording: progress.answerRecording } : {}),
      ...(progress.outsideServiceOrigins ? { outsideServiceOrigins: progress.outsideServiceOrigins } : {}),
      ...(progress.alertHistoryUnknown ? { alertHistoryUnknown: progress.alertHistoryUnknown } : {}),
      ...(progress.alertConditionStates ? { alertConditionStates: progress.alertConditionStates } : {}),
      ...(progress.checkReading === undefined ? {} : { checkReading: progress.checkReading }),
      runId: index.runId, blockId: progress.invocationPath.blockId,
      memberOrdinal: index.memberOrdinal,
      ...(index.parentRecordId ? { parentKey: this.recordsById.get(index.parentRecordId)?.key } : {}),
      path: progress.invocationPath, attempt, acceptedAtMs: Date.parse(index.createdAt), lifecycle: index.lifecycle,
      ...(progress.definitionRevision ? { definitionRevision: progress.definitionRevision } : {}),
      ...(progress.result === undefined ? {} : { result: progress.result }),
      ...(progress.reading === undefined ? {} : { reading: progress.reading }),
      ...(progress.replyOutcome ? { replyOutcome: progress.replyOutcome } : {}),
      ...(progress.resultContract === undefined ? {} : { resultContract: progress.resultContract }),
      ...(progress.wait ? { wait: progress.wait } : {}),
      ...(progress.poolCapacityWait ? { poolCapacityWait: progress.poolCapacityWait } : {}),
      ...(progress.usage === undefined ? {} : { usage: progress.usage }),
      ...(reason ? { reason } : {}),
      ...(progress.reason?.message !== undefined ? { reasonMessage: progress.reason.message } : {}),
      ...(progress.reason?.details ? { reasonDetails: progress.reason.details } : {}),
      ...(progress.reason?.failureCause ? { failureCause: progress.reason.failureCause } : {}),
      ...(progress.reason?.runtimeIssueV1 ? { runtimeIssueV1: progress.reason.runtimeIssueV1 } : {}),
      ...(progress.validationIssues ? { validationIssues: progress.validationIssues } : {}),
      ...(progress.execution ? { execution: progress.execution } : {}),
      ...(progress.sessionPermissionPending ? { sessionPermissionPending: true } : {}),
      ...(progress.sharedConversationInvocationRecordId ? { sharedConversationInvocationRecordId: progress.sharedConversationInvocationRecordId } : {}),
      ...(progress.observationDeadline ? { observationDeadline: progress.observationDeadline } : {}),
      // Admission evidence stays on the stored row and is not an authored step input.
      ...(progress.input === undefined || isWorkflowAdmissionReviewInvocationV1(index)
        ? {} : { input: WorkflowAuthoredInputV1Schema.parse(progress.input) }),
      ...(progress.discussionReplyTo ? { discussionReplyTo: progress.discussionReplyTo } : {}),
      ...(progress.previousAttemptRecordId ? { previousAttemptRecordId: progress.previousAttemptRecordId } : {}),
      ...(progress.recovery ? { recovery: progress.recovery } : {}),
      ...(progress.workspace ? { workspace: progress.workspace } : {}),
      ...(progress.frame ? { frame: progress.frame } : {}),
      ...(progress.container ? { container: progress.container } : {}),
      ...(progress.containerResult ? { containerResult: progress.containerResult } : {}),
    };
    this.records.set(key, record);
    this.recordsById.set(index.id, record);
    this.reportStepActivity(record);
    if (this.params.checkpoint.workCapacityShareV1 !== undefined) this.updateAgentStepCapacity(record);
    const slot = `${index.parentRecordId}:${index.memberOrdinal}`;
    const current = this.currentSlots.get(slot);
    if (!current || current.recordId === record.recordId || record.attempt > current.attempt) this.currentSlots.set(slot, record);
    const decision = progress.review?.decision;
    const reviewUpdateAttribution = storedEnvelope && decision?.kind === 'use_result' && decision.update
      ? readWorkflowReviewUpdateAttributionV1(storedEnvelope) : undefined;
    this.persisted.set(key, { index, progress, reviewUpdateAttribution });
    const prevStepVersion = this.stepProgress.version;
    let loopCompletedDelta = false;
    if (index.parentRecordId) {
      const parent = this.recordsById.get(index.parentRecordId);
      for (const [parentKey, projection] of this.progressMembers) {
        const previous = projection.members.get(index.memberOrdinal);
        const ownSlot = parent?.key === parentKey && (!previous || previous.parentRecordId !== index.parentRecordId
          || BigInt(index.attempt) >= BigInt(previous.attempt));
        const inheritedRow = previous?.id === index.id
          && BigInt(index.contentRevision) >= BigInt(previous.contentRevision);
        if (ownSlot || inheritedRow) {
          const delta = Number(index.lifecycle === 'completed') - Number(previous?.lifecycle === 'completed');
          projection.completed += delta;
          projection.members.set(index.memberOrdinal, index);
          if (localWrite && delta !== 0) {
            this.dirtyLoopProgressKeys.add(parentKey);
            loopCompletedDelta = true;
            if (this.persisted.get(parentKey)?.index.parentRecordId === this.params.rootRecordId) {
              this.pendingStepProgressSync = true;
            }
          }
        }
      }
      if (localWrite && !loopCompletedDelta && parent?.container?.kind === 'loop'
        && !this.progressMembers.has(parent.key) && index.lifecycle === 'completed') {
        this.dirtyLoopProgressKeys.add(parent.key);
        if (this.persisted.get(parent.key)?.index.parentRecordId === this.params.rootRecordId) {
          this.pendingStepProgressSync = true;
        }
      }
    }
    if (index.lifecycle === 'failed') this.hasLocalFailure = true;
    const parent = index.parentRecordId ? this.recordsById.get(index.parentRecordId) : undefined;
    if (!acknowledgedPreview || !this.stepProgress.commitPreview(acknowledgedPreview)) {
      this.stepProgress.remember(index, progress, record, parent?.blockKind === 'root'
        && this.currentSlots.get(slot)?.recordId === record.recordId, !cached);
    }
    if (localWrite && this.stepProgress.version !== prevStepVersion) {
      this.pendingStepProgressSync = true;
    }
    const discussion = this.params.discussionRound;
    if (localWrite && discussion && progress.blockKind !== 'root' && progress.invocationPath.scope.length === 0) {
      const blockId = progress.invocationPath.blockId;
      const affectsRound = discussion.pattern === 'answer_and_review'
        ? blockId === 'answer' && (index.lifecycle === 'completed' || current?.lifecycle === 'completed')
        : ((blockId === 'outcomes' || blockId === 'selected-synthesis' || blockId === 'synthesis')
            && (index.lifecycle === 'completed' || current?.lifecycle === 'completed'))
          || ((blockId === 'synthesize' || blockId === 'choose-synthesizer')
            && current !== undefined && (current.recordId !== record.recordId
              || (current.container?.kind === 'if' && progress.container?.kind === 'if'
                && current.container.selected !== progress.container.selected)));
      if (affectsRound) {
        this.discussionRoundDirty = true;
        this.pendingDiscussionRoundPublication = true;
      }
    }
    return record;
  }

  hasRecordedFailure = (): boolean | undefined => (
    this.locallyCreatedParents.has(this.params.rootRecordId) && !this.hasLocalFailure ? false : undefined
  );

  read = (key: string) => this.records.get(key);
  readByLogicalInvocation = async (id: string) => {
    const cached = this.recordsById.get(id);
    if (cached) return cached;
    await this.loadInvocation(id);
    return this.recordsById.get(id);
  };
  readInvocationBindingRow = async (id: string): Promise<WorkflowInvocationBindingRow | undefined> => {
    const record = await this.readByLogicalInvocation(id);
    return record ? this.persisted.get(record.key) : undefined;
  };
  readCommittedBindingRow = (id: string): WorkflowInvocationBindingRow | undefined => {
    const record = this.recordsById.get(id);
    return record ? this.persisted.get(record.key) : undefined;
  };
  openInvocationBindingRow = (value: unknown): WorkflowInvocationBindingRow | undefined => {
    const detail = asRecord(value);
    const index = WorkflowRunInvocationIndexV1Reader.safeParse(detail.index);
    if (!index.success || index.data.runId !== this.params.runId || typeof detail.contentEnvelope !== 'string') return undefined;
    const opened = openWorkflowProgressStoredEnvelopeV1({
      ...openMode(this.params.encryption),
      binding: {
        v: 1, purpose: 'invocation_progress', accountId: this.params.accountId, runId: this.params.runId,
        recordId: index.data.id, sequence: index.data.sequence, parentRecordId: index.data.parentRecordId,
        memberOrdinal: index.data.memberOrdinal, attempt: index.data.attempt,
      },
      envelope: parseWorkflowStoredContentEnvelopeV1(detail.contentEnvelope),
    });
    return opened.kind === 'available' && opened.content.attempt === index.data.attempt
      ? { index: index.data, progress: opened.content } : undefined;
  };
  readCurrent = async ({ runId, blockId, parentKey, memberOrdinal }: Parameters<WorkflowCoordinatorStore['readCurrent']>[0]) => {
    const parent = parentKey ? this.records.get(parentKey) : undefined;
    if ((parentKey && !parent) || memberOrdinal === undefined) return undefined;
    const parentRecordId = parent?.recordId ?? this.params.rootRecordId;
    const members = await readWorkflowInvocationMembersV1({ parentRecordIds: [parentRecordId], memberOrdinal,
      readParent: this.readInvocationBindingRow,
      readChildren: async parents => {
        await Promise.all(parents.map(id => this.loadParentSlot(id, memberOrdinal)));
        return parents.flatMap(id => {
          const selected = this.currentSlots.get(`${id}:${memberOrdinal}`);
          const index = selected && this.persisted.get(selected.key)?.index;
          return index ? [index] : [];
        });
      }, indexOf: index => index });
    const index = members.get(parentRecordId)![0];
    const selected = index ? await this.readByLogicalInvocation(index.id) : undefined;
    const resolved = selected?.runId === runId && selected.blockId === blockId ? selected : undefined;
    if (resolved && parent?.blockKind === 'root') this.stepProgress.rememberTopLevel(resolved);
    return resolved;
  };

  listCurrentMembers = (parentKey: string, openContent = false): Promise<readonly WorkflowRunInvocationIndexV1[]> => this.readCurrentMembers(parentKey, openContent);

  private async readCurrentMembers(parentKey: string, openProgress = false): Promise<readonly WorkflowRunInvocationIndexV1[]> {
    // Loop progress already owns these admitted indices for this claimed
    // store. remember() updates their slots on every local frame mutation;
    // a fresh claim constructs a new store and acquires its own projection.
    const projection = this.progressMembers.get(parentKey);
    if (projection && openProgress) {
      const unopened = [...projection.members.values()].filter(index => !this.recordsById.has(index.id)).map(index => index.id);
      if (unopened.length > 0) await this.loadInvocationsBatch(unopened);
    }
    if (projection) return [...projection.members.values()].sort((left, right) => BigInt(left.memberOrdinal) < BigInt(right.memberOrdinal) ? -1
      : BigInt(left.memberOrdinal) > BigInt(right.memberOrdinal) ? 1 : 0);
    const owner = this.records.get(parentKey);
    if (!owner) throw new Error('workflow_parent_invocation_missing');
    const progressRows = new Map<string, { index: WorkflowRunInvocationIndexV1; contentEnvelope: unknown; parentRevision: unknown }>();
    const selected = await readWorkflowInvocationMembersV1({ parentRecordIds: [owner.recordId],
      readParent: this.readInvocationBindingRow,
      readChildren: async parents => (await Promise.all(parents.map(async parentRecordId => {
        if (this.locallyCreatedParents.has(parentRecordId)) {
          return [...this.currentSlots.values()].flatMap(row => {
            const index = this.persisted.get(row.key)?.index;
            return index?.parentRecordId === parentRecordId ? [index] : [];
          });
        }
        const indices: WorkflowRunInvocationIndexV1[] = [];
        let cursor: string | undefined;
        do {
          const page = asRecord(await this.params.storage.execute({ operation: 'invocations.list', runId: this.params.runId,
            parentRecordId, ...(cursor ? { cursor } : {}), ...(openProgress ? { progressEnvelopes: true } : {}),
            pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES }));
          if (!Array.isArray(page.invocations)) throw new Error('workflow_storage_response_invalid');
          const pageIndices = page.invocations.map(value => WorkflowRunInvocationIndexV1Reader.parse(value));
          if (openProgress) {
            const envelopes = asRecord(page.progressEnvelopesByInvocationId);
            for (const index of pageIndices) {
              progressRows.set(index.id, { index, contentEnvelope: envelopes[index.id], parentRevision: page.parentRevision });
            }
          }
          indices.push(...pageIndices);
          cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
        } while (cursor);
        return indices;
      }))).flat(), indexOf: index => index });
    const members = new Map(selected.get(owner.recordId)!.map(index => [index.memberOrdinal, index]));
    const staleMissingIds: string[] = [];
    for (const index of members.values()) {
      const progressRow = progressRows.get(index.id);
      if (this.recordsById.get(index.id)?.contentRevision === index.contentRevision) continue;
      if (progressRow && typeof progressRow.contentEnvelope === 'string') {
        await this.loadInvocation(index.id, progressRow);
      } else if (openProgress || progressRow) {
        staleMissingIds.push(index.id);
      }
    }
    if (staleMissingIds.length > 0) {
      await this.loadInvocationsBatch(staleMissingIds);
    }
    if (owner.container?.kind === 'loop') {
      // A local parallel frame may commit while the initial page is in flight.
      // Reconcile once where the membership projection is admitted, whichever
      // consumer (scheduling or progress) requested it first.
      for (const row of this.currentSlots.values()) {
        const index = this.persisted.get(row.key)?.index;
        if (index?.parentRecordId === owner.recordId) {
          const prior = members.get(index.memberOrdinal);
          if (!prior || prior.parentRecordId !== index.parentRecordId
            || BigInt(index.attempt) > BigInt(prior.attempt)
            || (index.attempt === prior.attempt && BigInt(index.contentRevision) >= BigInt(prior.contentRevision))) members.set(index.memberOrdinal, index);
        }
      }
      this.progressMembers.set(parentKey, { members,
        completed: [...members.values()].filter(index => index.lifecycle === 'completed').length });
    }
    return [...members.values()].sort((left, right) => BigInt(left.memberOrdinal) < BigInt(right.memberOrdinal) ? -1
      : BigInt(left.memberOrdinal) > BigInt(right.memberOrdinal) ? 1 : 0);
  };

  private serializeProgress(binding: Parameters<typeof sealWorkflowProgressStoredEnvelopeV1>[0]['binding'], progress: WorkflowProgressEnvelopeV1): string {
    return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...sealMode(this.params.encryption), binding, progress,
    }));
  }

  private trySerializeProgress(binding: Parameters<typeof sealWorkflowProgressStoredEnvelopeV1>[0]['binding'], progress: WorkflowProgressEnvelopeV1): string | undefined {
    try { return this.serializeProgress(binding, progress); }
    catch (error) {
      const issues = error !== null && typeof error === 'object' && 'issues' in error && Array.isArray(error.issues) ? error.issues : [];
      if (issues.some(issue => issue !== null && typeof issue === 'object' && 'message' in issue
        && issue.message === 'Stored Automation envelope exceeds its UTF-8 byte limit')) return undefined;
      throw error;
    }
  }

  private fitCommandOutput(binding: Parameters<typeof sealWorkflowProgressStoredEnvelopeV1>[0]['binding'], progress: WorkflowProgressEnvelopeV1):
      { progress: WorkflowProgressEnvelopeV1; contentEnvelope: string } {
    const execution = progress.execution;
    const output = WorkflowMachineCommandOutputV1Schema.safeParse(progress.result);
    const complete = this.trySerializeProgress(binding, progress);
    if (complete !== undefined) return { progress, contentEnvelope: complete };
    const truncateReading = () => progress.reading && progress.reading.reading.kind !== 'unavailable'
      ? this.fitCommandOutput(binding, { ...progress, reading: { ...progress.reading,
        reading: { kind: 'unavailable', reason: 'truncated_report' } } }) : undefined;
    if (execution?.kind !== 'action' || getWorkflowActionOutputKindV1(execution.actionId) !== 'command' || !output.success) {
      // Only command output is a suffix projection. Inputs, identities and other
      // result contracts remain governed by the incumbent envelope rejection.
      return truncateReading() ?? { progress, contentEnvelope: this.serializeProgress(binding, progress) };
    }
    const suffix = (value: string, count: number) => {
      let start = Math.max(0, value.length - count);
      if (start > 0 && value.charCodeAt(start) >= 0xdc00 && value.charCodeAt(start) <= 0xdfff
        && value.charCodeAt(start - 1) >= 0xd800 && value.charCodeAt(start - 1) <= 0xdbff) start++;
      return value.slice(start);
    };
    const candidate = (count: number): WorkflowProgressEnvelopeV1 => {
      const stdout = suffix(output.data.stdout, count);
      const stderr = suffix(output.data.stderr, count);
      const result = { ...output.data, stdout, stderr,
        stdoutTruncated: output.data.stdoutTruncated === true || stdout.length < output.data.stdout.length,
        stderrTruncated: output.data.stderrTruncated === true || stderr.length < output.data.stderr.length };
      return { ...progress, result,
        execution: { ...execution, ...(execution.output === undefined ? {} : { output: result }) } };
    };
    let retained = candidate(0);
    let contentEnvelope = this.trySerializeProgress(binding, retained);
    if (contentEnvelope === undefined) {
      // No valid suffix can fit. Preserve the existing storage failure; this is
      // post-effect and must never be classified as a definitive input refusal.
      return truncateReading() ?? { progress, contentEnvelope: this.serializeProgress(binding, retained) };
    }
    let low = 0;
    let high = Math.max(output.data.stdout.length, output.data.stderr.length);
    // A common maximum retained length leaves short streams whole and gives
    // their unused allocation to the longer stream. The actual sealed envelope,
    // including E2EE/base64 framing and duplicate Stop output, owns capacity.
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      const next = candidate(middle);
      const serialized = this.trySerializeProgress(binding, next);
      if (serialized === undefined) high = middle;
      else { low = middle; retained = next; contentEnvelope = serialized; }
    }
    return { progress: retained, contentEnvelope };
  }

  private serializeCheckpoint(checkpoint: WorkflowCheckpointEnvelopeV1): string {
    return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      ...sealMode(this.params.encryption),
      binding: { v: 1, purpose: 'checkpoint', accountId: this.params.accountId, runId: this.params.runId },
      checkpoint,
    }));
  }

  serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationTail.then(async () => {
      if (this.checkpointUnconfirmed) {
        const snapshot = parseRunSnapshot(await this.params.storage.execute({ operation: 'get', runId: this.params.runId }));
        await this.adoptCheckpointSnapshot(snapshot);
        this.checkpointUnconfirmed = false;
      }
      return await operation();
    });
    this.mutationTail = result.then(() => undefined, () => undefined);
    return result;
  }

  /** The end steps continue on a store of their own, so this one takes no further edits. */
  handOver(): Promise<RunStorageSnapshot> {
    return this.serialized(async () => {
      const snapshot = parseRunSnapshot(await this.params.storage.execute({ operation: 'get', runId: this.params.runId }));
      this.handedOver = true;
      return snapshot;
    });
  }

  private serializedInvocation<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.invocationMutationTails.get(key) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const tail = result.then(() => undefined, () => undefined);
    this.invocationMutationTails.set(key, tail);
    void tail.finally(() => {
      if (this.invocationMutationTails.get(key) === tail) this.invocationMutationTails.delete(key);
    });
    return result;
  }

  ensureIntent = async (invocation: WorkflowInvocationIntent): Promise<WorkflowCoordinatorInvocation> => {
    const parentRecordId = invocation.parentKey
      ? this.records.get(invocation.parentKey)?.recordId
      : this.params.rootRecordId;
    if (!parentRecordId) throw new Error('workflow_parent_invocation_missing');
    if (invocation.lifecycle === 'running' && invocation.frame && this.locallyCreatedParents.has(parentRecordId)) {
      // The coordinator has already granted these body frames capacity. Only
      // group work that actually reached this boundary, never queued frames.
      let batch = this.pendingFrameAdmission;
      if (!batch) {
        const intents = new Map<string, WorkflowInvocationIntent>();
        const result = this.serialized(async () => {
          this.pendingFrameAdmission = undefined;
          return await this.admitNewIntents([...intents.values()]);
        });
        batch = { intents, result };
        this.pendingFrameAdmission = batch;
      }
      if (!batch.intents.has(invocation.key)) batch.intents.set(invocation.key, invocation);
      const admitted = (await batch.result).get(invocation.key);
      if (!admitted) throw new Error('workflow_storage_response_invalid');
      if (admitted.lifecycle !== 'pending') return admitted;
      return await this.commitFact({ key: admitted.key, lifecycle: invocation.lifecycle });
    }
    return await this.serialized(async () => {
      await this.loadParentSlot(parentRecordId, invocation.memberOrdinal ?? '0');
      const existing = this.records.get(invocation.key);
      if (existing) {
        if (invocation.definitionRevision === undefined || readPinnedWorkflowStepRevision(existing) !== undefined) return existing;
        this.assertSelectedDefinitionRevision(invocation.expectedDefinitionRevision ?? invocation.definitionRevision);
        return await this.commitFirstAdmissionFact({ key: existing.key, lifecycle: existing.lifecycle,
          definitionRevision: invocation.definitionRevision,
          ...(invocation.expectedDefinitionRevision === undefined ? {}
            : { expectedDefinitionRevision: invocation.expectedDefinitionRevision }),
          ...(invocation.input !== undefined ? { input: invocation.input } : {}),
          ...(invocation.resultContract !== undefined ? { resultContract: invocation.resultContract } : {}),
        });
      }
      const pending = (await this.admitNewIntents([invocation]).catch((error) => {
        this.loadedParentSlots.delete(`${parentRecordId}:${invocation.memberOrdinal ?? '0'}`);
        this.locallyCreatedParents.delete(parentRecordId);
        throw error;
      })).get(invocation.key)!;
      if (invocation.lifecycle === pending.lifecycle) return pending;
      return await this.commitFact({ key: pending.key, lifecycle: invocation.lifecycle });
    });
  };

  private async admitNewIntents(intents: readonly WorkflowInvocationIntent[]): Promise<ReadonlyMap<string, WorkflowCoordinatorInvocation>> {
    const records = new Map<string, WorkflowCoordinatorInvocation>();
    const fresh = intents.filter(intent => {
      const existing = this.records.get(intent.key);
      if (!existing) return true;
      records.set(intent.key, existing);
      return false;
    });
    if (fresh.length === 0) return records;
    const firstSequence = BigInt(this.params.checkpoint.nextSequence);
    const prepared = fresh.map((invocation, offset) => {
      this.assertSelectedDefinitionRevision(invocation.expectedDefinitionRevision ?? invocation.definitionRevision);
      const sequence = (firstSequence + BigInt(offset)).toString();
      const parentRecordId = invocation.parentKey
        ? this.records.get(invocation.parentKey)?.recordId
        : this.params.rootRecordId;
      if (!parentRecordId) throw new Error('workflow_parent_invocation_missing');
      if (invocation.memberOrdinal === undefined) throw new Error('workflow_member_ordinal_missing');
      const memberOrdinal = invocation.memberOrdinal;
      const stepOrdinal = this.stepProgress.readStepOrdinal(invocation.path);
      const progress: WorkflowProgressEnvelopeV1 = {
        kind: 'happier.workflow-progress.v1', invocationPath: invocation.path,
        blockKind: invocation.blockKind, attempt: '0',
        ...(stepOrdinal === undefined ? {} : { stepOrdinal }),
        ...(invocation.definitionRevision && invocation.definitionRevision !== WORKFLOW_RUN_BASE_DEFINITION_REVISION_V1
          ? { definitionRevision: invocation.definitionRevision } : {}),
        logicalInvocationRecordId: invocation.logicalInvocationRecordId ?? invocation.recordId,
        ...(invocation.reason ? { reason: { code: invocation.reason } } : {}),
        ...(invocation.execution ? { execution: invocation.execution } : {}),
        ...(invocation.observationDeadline ? { observationDeadline: invocation.observationDeadline } : {}),
        ...(invocation.input ? { input: StrictJsonValueSchema.parse(invocation.input) } : {}),
        ...(invocation.resultContract === undefined ? {} : { resultContract: invocation.resultContract }),
        ...(invocation.workspace ? { workspace: invocation.workspace } : {}),
        ...(invocation.frame ? { frame: invocation.frame } : {}),
        ...(invocation.container ? { container: invocation.container } : {}),
        ...(invocation.containerResult ? { containerResult: invocation.containerResult } : {}),
      };
      const binding = {
        v: 1 as const, purpose: 'invocation_progress' as const, accountId: this.params.accountId, runId: this.params.runId,
        recordId: invocation.recordId, sequence, parentRecordId, memberOrdinal, attempt: '0',
      };
      // A fresh structural frame already has capacity, a skipped block settles
      // in one write, and an Action leaf fences `admitting` atomically before dispatch.
      const lifecycle = invocation.lifecycle === 'waiting_for_capacity'
        || invocation.lifecycle === 'admitting'
        || invocation.lifecycle === 'skipped'
        || (invocation.lifecycle === 'running' && invocation.container && !invocation.execution)
        ? invocation.lifecycle : undefined;
      if (lifecycle === 'admitting' && progress.execution?.kind === 'action'
        && getWorkflowActionOutputKindV1(progress.execution.actionId) === 'command') {
        const minimalReply = { exitCode: -0x80000000, stdout: '', stderr: '', stdoutTruncated: false, stderrTruncated: false };
        const minimalTerminal = { ...progress, reason: progress.reason ?? { code: 'command_cancelled' }, result: minimalReply,
          execution: { ...progress.execution, output: minimalReply } };
        if (this.trySerializeProgress(binding, minimalTerminal) === undefined) {
          throw new WorkflowInputResolutionError('workflow_input_too_large');
        }
      }
      const initialLoopProgress = lifecycle === 'running' && invocation.container?.kind === 'loop'
        ? invocation.container.mode === 'items'
          ? { completed: 0, total: Number(invocation.container.itemCount) }
          : invocation.container.mode === 'count'
            ? { completed: 0, total: Number(invocation.container.count) }
            : undefined
        : undefined;
      const rowProgress: WorkflowProgressEnvelopeV1 = initialLoopProgress
        ? { ...progress, loopProgress: initialLoopProgress }
        : progress;
      const row = { id: invocation.recordId, sequence, parentRecordId, memberOrdinal,
        ...(lifecycle ? { lifecycle } : {}), contentEnvelope: this.serializeProgress(binding, rowProgress) };
      return { invocation, row, progress: rowProgress };
    });
    const singleSkipped = fresh.length === 1 && fresh[0]!.lifecycle === 'skipped'
      && fresh[0]!.advanceFrontierTo !== undefined
      && prepared[0]!.row.parentRecordId === this.params.rootRecordId
      && !this.params.checkpoint.frontier.sequenceCursor
      && this.params.checkpoint.frontier.nextBlockOrdinal === fresh[0]!.advanceFrontierTo - 1
      && !this.params.checkpoint.frontier.paused
      ? fresh[0]!.advanceFrontierTo : undefined;
    const checkpoint = WorkflowCheckpointEnvelopeV1Schema.parse({
      ...this.params.checkpoint,
      nextSequence: (firstSequence + BigInt(fresh.length)).toString(),
      ...(singleSkipped !== undefined
        ? { frontier: { ...this.params.checkpoint.frontier, nextBlockOrdinal: singleSkipped } }
        : {}),
    });
    const admission = {
      operation: 'invocations.admit', runId: this.params.runId, parentAttempt: this.params.parentAttempt,
      ...(this.cancelCleanup ? { cancelCleanup: true } : {}),
      accountCurrentness: this.params.encryption.witness,
      checkpointEnvelope: this.serializeCheckpoint(checkpoint),
      invocations: prepared.map(item => item.row),
    } as const;
    if (prepared.length > 1 && readServerHttpRequestBodyUtf8ByteLengthV1({ ...admission,
      publisherMachineId: this.params.machineId, expectedRevision: Number.MAX_SAFE_INTEGER,
    }) > SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1) {
      for (const intent of fresh) {
        const record = (await this.admitNewIntents([intent])).get(intent.key)!;
        records.set(intent.key, record);
      }
      return records;
    }
    let response: Readonly<Record<string, unknown>>;
    for (;;) {
      const expectedRevision = this.params.revision;
      try {
        response = asRecord(await this.params.storage.execute({ ...admission, expectedRevision }));
        break;
      } catch (error) {
        if (!isWorkflowParentCurrentnessConflict(error)) throw error;
        const snapshot = parseRunSnapshot(await this.params.storage.execute({ operation: 'get', runId: this.params.runId }));
        if (snapshot.run.state === 'cancelled') throw new WorkflowControlBoundary('cancelled');
        if (snapshot.run.state === 'pause_requested' || snapshot.run.state === 'paused') throw new WorkflowControlBoundary('paused');
        if ((snapshot.run.state !== 'running' && snapshot.run.state !== 'claimed') || snapshot.run.revision <= expectedRevision) throw error;
        const before = this.params.checkpoint;
        await this.adoptCheckpointSnapshot(snapshot);
        for (const invocation of fresh) this.assertSelectedDefinitionRevision(invocation.expectedDefinitionRevision ?? invocation.definitionRevision);
        if (!sameStrictJsonValue(before, this.params.checkpoint)) {
          return await this.admitNewIntents(intents);
        }
        // A sibling hold can advance the parent token before its acknowledgement
        // without changing the checkpoint. Reuse the same prepared bytes in that case.
      }
    }
    if (!Array.isArray(response.invocations) || response.invocations.length !== prepared.length
      || typeof response.parentRevision !== 'number') throw new Error('workflow_storage_response_invalid');
    if (response.disposition === 'existing' && prepared.some(item => item.row.lifecycle === 'admitting')) {
      // Never authorize side-effect dispatch on an idempotent replay of an admitting row.
      throw new Error('workflow_admission_ack_uncertain');
    }
    const rows = response.invocations.map((value, index) => {
      const admitted = WorkflowRunInvocationIndexV1Reader.parse(value);
      const { row } = prepared[index]!;
      if (admitted.id !== row.id || admitted.runId !== this.params.runId || admitted.sequence !== row.sequence
        || admitted.parentRecordId !== row.parentRecordId || admitted.memberOrdinal !== row.memberOrdinal
        || admitted.attempt !== '0' || admitted.contentRevision !== '0'
        || admitted.lifecycle !== (row.lifecycle ?? 'pending')) throw new Error('workflow_storage_response_invalid');
      return admitted;
    });
    this.adoptCheckpoint(response.parentRevision, checkpoint);
    const refreshTargets: WorkflowCoordinatorInvocation[] = [];
    rows.forEach((admitted, index) => {
      const { invocation, progress } = prepared[index]!;
      if (response.disposition === 'created') {
        this.locallyCreatedParents.add(admitted.id);
        if (invocation.container?.kind === 'loop' && !this.progressMembers.has(invocation.key)) {
          this.progressMembers.set(invocation.key, { members: new Map(), completed: 0 });
        }
      }
      const record = this.remember(admitted, progress, true);
      records.set(invocation.key, record);
      if (admitted.lifecycle === 'running' || admitted.lifecycle === 'skipped') refreshTargets.push(record);
      this.loadedParentSlots.add(`${admitted.parentRecordId}:${admitted.memberOrdinal}`);
    });
    if (refreshTargets.length > 0) await this.refreshInvocationProgress(refreshTargets);
    return records;
  }

  /** Publication observers share the root fact writer and never clear another root hold. */
  reconcilePublicationApprovalAttention = async (hasPending: () => boolean): Promise<void> => {
    const rootKey = this.recordsById.get(this.params.rootRecordId)?.key;
    if (!rootKey) throw new Error('workflow_root_invocation_missing');
    await this.serializedInvocation(rootKey, async () => {
      if (await this.readControl() !== 'running') return;
      const root = this.recordsById.get(this.params.rootRecordId);
      if (!root || (root.lifecycle !== 'running' && root.lifecycle !== 'needs_attention')
        || root.reason !== undefined && root.reason !== 'approval_required') return;
      const pending = hasPending();
      if (pending) {
        if (root.lifecycle !== 'needs_attention' || root.reason !== 'approval_required') {
          await this.commitFactNow({ key: root.key, lifecycle: 'needs_attention', reason: 'approval_required' });
        }
      } else if (root.reason === 'approval_required') {
        await this.commitFactNow({ key: root.key, lifecycle: 'running' });
      }
    });
  };

  async resumeDaemonStoppedSessions(
    credentials: Parameters<typeof observeWorkflowSessionInputResult>[0]['credentials'],
    signal?: AbortSignal,
    drain?: DaemonAdmissionDrain,
  ): Promise<WorkflowCoordinatorResult | undefined> {
    const rows = (await this.listByLifecycle({ runId: this.params.runId,
      lifecycles: ['admitting', 'running', 'waiting_for_approval', 'needs_attention'] }))
      .filter(row => row.blockKind === 'step' && row.reason === WORKFLOW_STEP_STOPPED_WITH_DAEMON
        && row.execution?.kind === 'session' && !drain?.wasPreparedWorkflowStop(row.recordId));
    if (rows.length === 0 || await this.readControl() !== 'running') return;
    let interrupted = false;
    for (const row of rows) {
      if (row.execution?.kind !== 'session') continue;
      const observed = await observeWorkflowSessionInputResult({
        credentials, sessionId: row.execution.sessionId,
        localId: row.execution.localInputId, snapshotAtMs: Date.now(), observePublisherLoss: true, followSuccessor: true,
        ...(signal ? { signal } : {}),
      });
      if (!observed.ok) throw new WorkflowRuntimeInterruption();
      const outcome = classifyWorkflowSessionInputResult(observed.result, observed.replyOutcome);
      const hostLost = outcome.kind === 'failed' && outcome.code === SESSION_HOST_LOST_TURN_ISSUE_CODE;
      const hostCancelled = outcome.kind === 'cancelled' && outcome.code !== WORKFLOW_STEP_STOPPED_BY_PERSON;
      if (!hostLost && !hostCancelled) continue;
      await this.commitFact({ key: row.key, lifecycle: 'needs_attention', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON });
      interrupted = true;
    }
    return interrupted ? { state: 'interrupted', reason: WORKFLOW_STEP_STOPPED_WITH_DAEMON } : undefined;
  }

  writeDaemonStopFacts(
    sessionIds: ReadonlySet<string>,
    starts: ReadonlyMap<string, { dispatched: boolean }>,
    storage: Pick<StorageClient, 'execute'>,
    signal: AbortSignal,
    onSelected: (recordId: string, parentAttempt: number) => void,
  ): Promise<void> | undefined {
    const open = (lifecycle: WorkflowRunInvocationIndexV1['lifecycle']) =>
      lifecycle === 'admitting' || lifecycle === 'running' || lifecycle === 'waiting_for_approval';
    const stopped = [...this.persisted].filter(([, { index, progress }]) => {
      if (progress.blockKind !== 'step') return false;
      const execution = progress.execution;
      if (execution?.kind === 'session') return open(index.lifecycle) && sessionIds.has(execution.sessionId);
      const start = starts.get(readWorkflowStepSessionCreationKey(this.params.runId, index.id));
      return start !== undefined && !start.dispatched
        && (open(index.lifecycle) || index.lifecycle === 'pending' || index.lifecycle === 'waiting_for_capacity');
    });
    if (stopped.length === 0) return undefined;
    for (const [, { index }] of stopped) onSelected(index.id, this.params.parentAttempt);
    return Promise.allSettled(stopped.map(async ([key, selected]) => {
      // Only a mutation already admitted before the drain can still finish
      // here. Use its acknowledged revision if this is still the same turn.
      const pending = this.invocationMutationTails.get(key);
      if (pending) await pending;
      const item = this.persisted.get(key);
      if (!item || item.index.id !== selected.index.id || item.index.attempt !== selected.index.attempt
        || !(open(item.index.lifecycle) || item.index.lifecycle === selected.index.lifecycle)) return;
      const before = selected.progress.execution;
      const after = item.progress.execution;
      if (before?.kind === 'session') {
        if (after?.kind !== 'session' || after.sessionId !== before.sessionId || after.localInputId !== before.localInputId
          || before.turnId !== undefined && before.turnId !== after.turnId) return;
      } else {
        const creationKey = readWorkflowStepSessionCreationKey(this.params.runId, item.index.id);
        if (after && (after.kind !== 'action' || after.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1
          || after.actionRequestId !== creationKey)) return;
      }
      signal.throwIfAborted();
      const { index, progress } = item;
      const contentEnvelope = this.trySerializeProgress({
        v: 1, purpose: 'invocation_progress', accountId: this.params.accountId, runId: this.params.runId,
        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
        memberOrdinal: index.memberOrdinal, attempt: index.attempt,
      }, { ...progress, reason: { code: WORKFLOW_STEP_STOPPED_WITH_DAEMON } });
      if (contentEnvelope === undefined) return;
      await storage.execute({
        operation: 'invocations.fact', runId: this.params.runId, parentAttempt: this.params.parentAttempt,
        accountCurrentness: this.params.encryption.witness,
        invocationId: index.id, invocationAttempt: index.attempt, expectedLifecycle: index.lifecycle,
        expectedContentRevision: index.contentRevision, lifecycle: index.lifecycle, contentEnvelope,
      }, { signal });
    })).then(results => {
      for (const result of results) {
        if (result.status === 'rejected' && !signal.aborted) {
          logger.debug('[WORKFLOW] Orderly stop fact was not acknowledged', result.reason);
        }
      }
    });
  }

  private async commitFactNow(
    fact: Parameters<WorkflowCoordinatorStore['commitFact']>[0],
    stepProgress?: WorkflowRunStepProgressV1,
    loopProgress?: WorkflowProgressEnvelopeV1['loopProgress'],
    discussionRound?: WorkflowDiscussionRoundProgressV1,
    presealed?: Readonly<{ progress: WorkflowProgressEnvelopeV1; contentEnvelope: string }>,
  ): Promise<WorkflowCoordinatorInvocation> {
    const current = this.records.get(fact.key);
    const persisted = this.persisted.get(fact.key);
    if (!current || !persisted) throw new Error('workflow_invocation_intent_missing');
    if (current.lifecycle === 'waiting_for_review' && fact.interaction !== undefined) return current;
    // These root facts own metadata only. Their caller may have captured a
    // lifecycle before entering this queue; only a lifecycle owner may change
    // the current state or retire its reason.
    const { suiteAnswerRecording } = fact;
    const inlineAnswers = current.recordId === this.params.rootRecordId ? suiteAnswerRecording : undefined;
    if (suiteAnswerRecording && (!inlineAnswers || current.lifecycle !== 'completed')) throw new Error('workflow_invocation_intent_missing');
    const preservesRootLifecycle = current.recordId === this.params.rootRecordId
      && (inlineAnswers || stepProgress !== undefined || loopProgress !== undefined
        || (fact.resultProvenance !== undefined || fact.workspace !== undefined || fact.sharedConversationInvocationRecordId !== undefined)
          && Object.keys(fact).every(key => key === 'key' || key === 'lifecycle' || key === 'resultProvenance'
            || key === 'workspace' || key === 'sharedConversationInvocationRecordId')
        || (fact.answerRecording !== undefined && Object.keys(fact).every(key => key === 'key'
          || key === 'lifecycle' || key === 'answerRecording'))
        || (fact.outsideServiceOrigins !== undefined && Object.keys(fact).every(key => key === 'key'
          || key === 'lifecycle' || key === 'outsideServiceOrigins'))
        || (fact.alertConditionStates !== undefined || fact.checkReading !== undefined)
          && Object.keys(fact).every(key => key === 'key' || key === 'lifecycle'
            || key === 'alertConditionStates' || key === 'checkReading'));
    if (preservesRootLifecycle) fact = { ...fact, lifecycle: current.lifecycle };
    const publishedAnswers = persisted.progress.answerRecording;
    if ((fact.answerRecording || inlineAnswers) && publishedAnswers && publishedAnswers.status !== 'recording') return current;
    const terminalAnswerRecording = preservesRootLifecycle && current.lifecycle === 'completed'
      && (inlineAnswers || (fact.answerRecording !== undefined && fact.answerRecording.status !== 'recording'));
    const updatesInteraction = fact.interaction !== undefined;
    const observesDetachedExecution = fact.lifecycle === 'running' && (fact.execution?.kind === 'detached_run'
      || (fact.execution?.kind === 'action' && fact.execution.actionId === REVIEW_START_ACTION_ID_V1 && fact.execution.awaitedRuns?.length));
    if ((updatesInteraction || observesDetachedExecution)
      && (current.lifecycle === 'admitting' || current.lifecycle === 'running' || current.lifecycle === 'waiting_for_approval')) {
      // A detached execution can report acceptance or usage while its tool request is still open.
      const interaction = updatesInteraction ? fact.interaction : persisted.progress.interaction;
      const requests = interaction && typeof interaction === 'object' && 'requests' in interaction
        ? interaction.requests : undefined;
      const hasOutstandingRequests = requests && typeof requests === 'object' && !Array.isArray(requests)
        && Object.keys(requests).length > 0;
      const lifecycle = hasOutstandingRequests ? 'waiting_for_approval'
        : updatesInteraction && current.lifecycle === 'waiting_for_approval' ? 'running' : fact.lifecycle;
      if (fact.lifecycle !== lifecycle) fact = { ...fact, lifecycle };
    }
    if (fact.runtimeIssueV1) {
      fact = { ...fact, ...projectWorkflowRuntimeIssueFact(fact.runtimeIssueV1, fact.reasonMessage) };
    }
    const { key: _key, lifecycle: _lifecycle, review, advanceFrontierTo, retainStoppedActionSettlement,
      definitionRevision, expectedDefinitionRevision: _expectedDefinitionRevision, suiteAnswerRecording: _suiteAnswerRecording, retireRefusedPoolStartup, ...ownedFact } = fact;
    const { reason: _reason, reasonMessage: _reasonMessage, reasonDetails: _reasonDetails, failureCause: _failureCause, runtimeIssueV1: _runtimeIssueV1, ...withoutInvalidResultReason } = ownedFact;
    const publishedResultWins = fact.lifecycle === 'waiting_for_review' && fact.reason === 'invalid_result_contract'
      && persisted.progress.review?.resultSource?.kind === 'published' && persisted.progress.result !== undefined;
    // The structural root reports the current orchestration failure, rather
    // than a leaf's immutable observation/review history. A newly admitted
    // running boundary retires its old failure; a new refusal replaces it.
    // Aggregate refreshes alone cannot authorize either transition.
    const updatesRootReason = current.recordId === this.params.rootRecordId && !preservesRootLifecycle
      && (fact.reason !== undefined || (fact.lifecycle === 'running' && !stepProgress && !loopProgress));
    const { reason: _previousRootReason, ...withoutRootReason } = persisted.progress;
    const retiresDaemonStop = _previousRootReason?.code === WORKFLOW_STEP_STOPPED_WITH_DAEMON
      && fact.reason !== WORKFLOW_STEP_STOPPED_WITH_DAEMON
      && (fact.reason !== undefined || fact.lifecycle === 'completed' || fact.lifecycle === 'waiting_for_review'
        || (fact.execution?.kind === 'session' && (fact.lifecycle === 'running' || fact.lifecycle === 'waiting_for_approval'))
        || (fact.execution !== undefined && !sameStrictJsonValue(persisted.progress.execution, fact.execution)));
    let priorProgress = updatesRootReason || retiresDaemonStop ? withoutRootReason : persisted.progress;
    if (retireRefusedPoolStartup) {
      const { workspace, execution, poolCapacityWait: _wait, ...rest } = priorProgress;
      if (!WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1.some(lifecycle => lifecycle === current.lifecycle)
        || current.lifecycle === 'cancel_requested' || workspace?.descriptor?.machineId !== retireRefusedPoolStartup || !workspace.poolWorkerStart
        || workspace.creationIntent || (execution && (execution.kind !== 'action'
          || execution.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1
          || execution.awaitedOperations?.some(operation => operation.machineId !== retireRefusedPoolStartup)))) {
        throw new Error('workflow_invocation_fact_conflict');
      }
      priorProgress = rest;
    }
    let progress = WorkflowProgressEnvelopeV1Schema.parse({ ...applyWorkflowInvocationFactV1(priorProgress,
      WorkflowInvocationFactV1Schema.parse(publishedResultWins ? withoutInvalidResultReason : ownedFact),
      { previousLifecycle: current.lifecycle, lifecycle: fact.lifecycle, observedAtMs: Date.now() }),
      ...(review ? { review: { ...review, ...(persisted.progress.review?.resultSource ? { resultSource: persisted.progress.review.resultSource } : {}) } } : {}),
      ...(definitionRevision && definitionRevision !== WORKFLOW_RUN_BASE_DEFINITION_REVISION_V1 ? { definitionRevision } : {}),
      ...(stepProgress ? { stepProgress } : {}),
      ...(fact.lifecycle === 'needs_attention' && fact.reason === WORKFLOW_STEP_STOPPED_WITH_DAEMON
        ? { uncertainPriorEffects: { activity: 'stopped' as const } } : {}) });
    if (loopProgress) progress = WorkflowProgressEnvelopeV1Schema.parse({ ...progress, loopProgress });
    if (inlineAnswers) {
      const { answerRecording: _completedRecording, ...completed } = progress;
      progress = completed;
    }
    // A native answer is applied before its durable completion write, so the
    // turn can settle this row first. The server refuses later content writes
    // to a settled row, so a request still listed here would stay offered forever.
    const settles = (lifecycle: WorkflowCoordinatorInvocation['lifecycle']) => !WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1
      .some(unsettled => unsettled === lifecycle);
    const settledInteraction = progress.interaction;
    if (settles(fact.lifecycle) && !settles(current.lifecycle) && settledInteraction && typeof settledInteraction === 'object'
      && !Array.isArray(settledInteraction) && 'requests' in settledInteraction) {
      const { requests: _outstanding, ...interaction } = settledInteraction;
      progress = WorkflowProgressEnvelopeV1Schema.parse({ ...progress, interaction });
    }
    // Compare before sealing: E2EE ciphertext changes even for an equal fact.
    // An unchanged row is not a write (each write is a server CAS and Run
    // publication). Admitting still reaches the final parent/control predicate
    // on every input.
    if (current.lifecycle === fact.lifecycle && fact.lifecycle !== 'admitting'
      && !inlineAnswers && discussionRound === undefined && sameStrictJsonValue(progress, persisted.progress)) return current;
    const index = persisted.index;
    const binding = {
      v: 1 as const, purpose: 'invocation_progress' as const, accountId: this.params.accountId, runId: this.params.runId,
      recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
      memberOrdinal: index.memberOrdinal, attempt: index.attempt,
    };
    if (fact.lifecycle === 'admitting' && progress.execution?.kind === 'action'
      && getWorkflowActionOutputKindV1(progress.execution.actionId) === 'command') {
      // Windows process status is a 32-bit DWORD. Reserve the longer signed
      // interpretation as well as unsigned Node/Bun-compatible producers;
      // POSIX statuses and BASH's -1 sentinel are shorter. This is serialized
      // field width, not a numeric restriction on the public output schema.
      const minimalReply = { exitCode: -0x80000000, stdout: '', stderr: '', stdoutTruncated: false, stderrTruncated: false };
      const minimalTerminal = { ...progress, reason: progress.reason ?? { code: 'command_cancelled' }, result: minimalReply,
        execution: { ...progress.execution, output: minimalReply } };
      if (this.trySerializeProgress(binding, minimalTerminal) === undefined) {
        // This check precedes the transport call: no command input was released.
        throw new WorkflowInputResolutionError('workflow_input_too_large');
      }
    }
    const usePresealed = presealed !== undefined
      && !progress.stepProgress?.destinations
      && sameStrictJsonValue(progress, presealed.progress);
    const publication = usePresealed
      ? { progress, destinationWrites: [] as ReturnType<typeof prepareWorkflowDestinationPublicationV1>['destinationWrites'] }
      : prepareWorkflowDestinationPublicationV1({
        accountId: this.params.accountId, runId: this.params.runId,
        ...sealMode(this.params.encryption), progress, previous: persisted.progress,
        ...(progress.stepProgress?.destinations !== undefined
          && persisted.progress.stepProgress?.destinations === progress.stepProgress.destinations
          ? { changedDestinationOrdinals: [] }
          : {}),
      });
    const fitted = usePresealed
      ? { progress: presealed.progress, contentEnvelope: presealed.contentEnvelope }
      : this.fitCommandOutput(binding, publication.progress);
    progress = progress.stepProgress?.destinations
      ? { ...fitted.progress, stepProgress: progress.stepProgress }
      : fitted.progress;
    // Compare the exact persisted projection, not raw output that cannot fit.
    const effectiveFact = { ...fact,
      ...(fact.result === undefined ? {} : { result: progress.result }),
      ...(fact.reading === undefined ? {} : { reading: progress.reading }),
      ...(fact.checkReading === undefined ? {} : { checkReading: progress.checkReading }),
      ...(fact.execution === undefined ? {} : { execution: progress.execution }) };
    let updatedIndex: WorkflowRunInvocationIndexV1;
    let committedRootProgress: WorkflowRunInvocationIndexV1 | undefined;
    let foldedRoot: Readonly<{
      key: string;
      record: WorkflowCoordinatorInvocation;
      progress: WorkflowProgressEnvelopeV1;
      versionBeforeRequest: number;
    }> | undefined;
    let previewedStepProgress: Readonly<{
      expectedIndex: WorkflowRunInvocationIndexV1;
      preview: WorkflowStepProgressPreview;
    }> | undefined;
    try {
      const frontierCheckpoint = !this.checkpointUnconfirmed && advanceFrontierTo !== undefined
        && (fact.lifecycle === 'completed' || fact.lifecycle === 'skipped')
        && index.parentRecordId === this.params.rootRecordId
        && !this.params.checkpoint.frontier.sequenceCursor
        && this.params.checkpoint.frontier.nextBlockOrdinal === advanceFrontierTo - 1 && !this.params.checkpoint.frontier.paused
        ? WorkflowCheckpointEnvelopeV1Schema.parse({ ...this.params.checkpoint,
          frontier: { ...this.params.checkpoint.frontier, nextBlockOrdinal: advanceFrontierTo } })
        : undefined;
      let rootProgressPayload: Readonly<{
        invocationId: string;
        invocationAttempt: string;
        expectedContentRevision: string;
        expectedLifecycle: WorkflowRunInvocationIndexV1['lifecycle'];
        contentEnvelope: string;
        destinationWrites?: ReturnType<typeof prepareWorkflowDestinationPublicationV1>['destinationWrites'];
      }> | undefined;
      if (current.recordId !== this.params.rootRecordId
        && this.params.authoredDefinition
        && this.stepProgressReconstructed
        && !this.stepProgressRefresh
        && !this.params.discussionRound
        && this.params.projectionExpectedRevision === undefined) {
        const rootRecord = this.recordsById.get(this.params.rootRecordId);
        const rootPersisted = rootRecord ? this.persisted.get(rootRecord.key) : undefined;
        const activeLoops = this.stepProgress.currentLoops();
        const canFoldLoop = activeLoops.length === 0
          || (loopProgress !== undefined && index.parentRecordId === this.params.rootRecordId
            && activeLoops.length === 1 && activeLoops[0]?.key === fact.key);
        if (rootRecord && rootPersisted && !isTerminalWorkflowInvocationLifecycleV1(rootPersisted.index.lifecycle) && canFoldLoop) {
          const nextIndex: WorkflowRunInvocationIndexV1 = {
            ...index,
            lifecycle: fact.lifecycle,
            contentRevision: (BigInt(index.contentRevision) + 1n).toString(),
          };
          const nextRecord: WorkflowCoordinatorInvocation = {
            ...current,
            lifecycle: fact.lifecycle,
            contentRevision: nextIndex.contentRevision,
            ...(progress.container ? { container: progress.container } : {}),
          };
          const slot = `${index.parentRecordId}:${index.memberOrdinal}`;
          const topLevel = index.parentRecordId === this.params.rootRecordId
            && (this.currentSlots.get(slot)?.recordId ?? current.recordId) === current.recordId;
          const preview = this.stepProgress.preview(nextIndex, progress, nextRecord, topLevel, loopProgress);
          if (preview.changed) {
            previewedStepProgress = { expectedIndex: nextIndex, preview };
            const rootStepProgress = rootPersisted.progress.stepProgress;
            const sameDestinationsBasis = preview.basisDestinations !== undefined
              && rootStepProgress?.destinations === preview.basisDestinations;
            const rootStepProgressChanged = sameDestinationsBasis
              ? (preview.changedDestinationOrdinals.length > 0
                || rootStepProgress.completed !== preview.stepProgress.completed
                || rootStepProgress.skipped !== preview.stepProgress.skipped
                || rootStepProgress.total !== preview.stepProgress.total
                || !sameStrictJsonValue(rootStepProgress.currentLoop, preview.stepProgress.currentLoop))
              : !sameStrictJsonValue(rootStepProgress, preview.stepProgress);
            if (rootStepProgressChanged) {
              const nextRootProgress = WorkflowProgressEnvelopeV1Schema.parse({
                ...rootPersisted.progress,
                stepProgress: preview.stepProgress,
              });
              const rootPub = prepareWorkflowDestinationPublicationV1({
                accountId: this.params.accountId, runId: this.params.runId,
                ...sealMode(this.params.encryption), progress: nextRootProgress, previous: rootPersisted.progress,
                ...(sameDestinationsBasis ? { changedDestinationOrdinals: preview.changedDestinationOrdinals } : {}),
              });
              const rootBinding = {
                v: 1 as const, purpose: 'invocation_progress' as const, accountId: this.params.accountId, runId: this.params.runId,
                recordId: rootPersisted.index.id, sequence: rootPersisted.index.sequence, parentRecordId: null,
                memberOrdinal: rootPersisted.index.memberOrdinal, attempt: rootPersisted.index.attempt,
              };
              const rootEnvelope = this.trySerializeProgress(rootBinding, rootPub.progress);
              if (rootEnvelope !== undefined) {
                foldedRoot = {
                  key: rootRecord.key,
                  record: rootRecord,
                  progress: nextRootProgress.stepProgress?.destinations
                    ? { ...rootPub.progress, stepProgress: preview.stepProgress }
                    : rootPub.progress,
                  versionBeforeRequest: this.stepProgress.version,
                };
                rootProgressPayload = {
                  invocationId: rootPersisted.index.id,
                  invocationAttempt: rootPersisted.index.attempt,
                  expectedContentRevision: rootPersisted.index.contentRevision,
                  expectedLifecycle: rootPersisted.index.lifecycle,
                  contentEnvelope: rootEnvelope,
                  ...(rootPub.destinationWrites.length ? { destinationWrites: rootPub.destinationWrites } : {}),
                };
              }
            }
          }
        }
      }
      const execution = fact.execution ?? current.execution;
      const onStop = !this.params.canReportWorkflowOnStop || this.cancelCleanup || execution?.kind !== 'action' ? undefined
        : fact.lifecycle === 'admitting' ? workflowActionOnStop(execution.actionId, execution.input)
          : fact.lifecycle === 'completed' && workflowActionClearsOnStop(execution.actionId, fact.result) ? null : undefined;
      const { parentRevision, frontierCommitted, rootProgressCommitted, ...updated } = WorkflowInvocationFactResultV1Reader.parse(await this.params.storage.execute({
        operation: 'invocations.fact', runId: this.params.runId,
        ...(definitionRevision !== undefined ? { firstAdmissionParentRevision: this.params.revision } : {}),
        ...(this.cancelCleanup && fact.lifecycle === 'admitting' ? { cancelCleanup: true } : {}),
        ...(terminalAnswerRecording ? { expectedRevision: this.params.revision, resolution: 'root_answer_recording' }
          : stepProgress && this.params.projectionExpectedRevision !== undefined
            ? { expectedRevision: this.params.projectionExpectedRevision, resolution: 'root_list_progress' }
            : { parentAttempt: this.params.parentAttempt }),
        accountCurrentness: this.params.encryption.witness,
        invocationId: index.id, invocationAttempt: index.attempt, expectedLifecycle: index.lifecycle, expectedContentRevision: index.contentRevision,
        lifecycle: fact.lifecycle, contentEnvelope: fitted.contentEnvelope,
        ...(inlineAnswers ? { suiteAnswerRecordingEnvelope: serializeWorkflowStoredContentEnvelopeV1(
          sealWorkflowInvocationFilmStoredEnvelopeV1({
            ...sealMode(this.params.encryption),
            binding: { v: 1, purpose: 'invocation_film', accountId: this.params.accountId, runId: this.params.runId, recordId: index.id },
            film: { status: 'suite_answers', recording: inlineAnswers },
          })) } : {}),
        ...(onStop === undefined ? {} : { onStop }),
        ...(index.lifecycle === 'pending' && fact.lifecycle === 'waiting_for_review' && fact.wait?.waitEndsAt
          ? { waitEndsAt: fact.wait.waitEndsAt, ...(fact.wait.dateOnly ? { waitDateOnly: true as const } : {}) } : {}),
        ...(publication.destinationWrites.length ? { destinationWrites: publication.destinationWrites } : {}),
        ...(discussionRound ? { discussionRound } : {}),
        ...(frontierCheckpoint ? { frontier: { expectedParentRevision: this.params.revision,
          checkpointEnvelope: this.serializeCheckpoint(frontierCheckpoint) } } : {}),
        ...(rootProgressPayload ? { rootProgress: rootProgressPayload } : {}),
      }));
      this.params.revision = Math.max(this.params.revision, parentRevision);
      if (frontierCommitted && frontierCheckpoint) {
        this.adoptCheckpoint(parentRevision, frontierCheckpoint);
        // Home only folds a frontier while the Run is running. This token is
        // usable by the closing CAS, which also fences the current root row.
        this.runningFrontierRevision = parentRevision;
      }
      committedRootProgress = rootProgressCommitted;
      updatedIndex = updated;
    } catch (error) {
      if (definitionRevision !== undefined && isWorkflowParentCurrentnessConflict(error)) throw error;
      // Cancellation changes the exact row lifecycle at the server. Reload the
      // row once so that this CAS loser cannot overwrite or hide that control.
      if (fact.lifecycle === 'admitting') {
        // A lost admission acknowledgement is ambiguous, and a repeated
        // admitting fact may have lost its exact parent/control predicate.
        // Reloading the same row cannot authorize either input release.
        try { await this.loadInvocation(index.id); }
        catch (reloadError) {
          throw reloadError instanceof WorkflowInputResolutionError
            ? new Error('workflow_admission_ack_uncertain', { cause: reloadError }) : reloadError;
        }
        throw error instanceof WorkflowInputResolutionError ? new Error('workflow_admission_ack_uncertain', { cause: error }) : error;
      }
      try {
        const storedAttachment = await this.loadInvocation(index.id);
        if (inlineAnswers) {
          if (typeof storedAttachment !== 'string') throw error;
          const opened = openWorkflowInvocationFilmStoredEnvelopeV1({
            ...openMode(this.params.encryption),
            binding: { v: 1, purpose: 'invocation_film', accountId: this.params.accountId, runId: this.params.runId, recordId: index.id },
            envelope: parseWorkflowStoredContentEnvelopeV1(storedAttachment),
          });
          if (opened.kind !== 'available' || opened.content.status !== 'suite_answers'
            || !sameStrictJsonValue(opened.content.recording, inlineAnswers)) throw error;
        }
      } catch (reloadError) {
        if (terminalAnswerRecording) throw error;
        throw reloadError;
      }
      const refreshed = this.records.get(fact.key);
      const workspaceMatches = fact.workspace === undefined
        || ((fact.workspace.creationIntent === undefined
          || sameStrictJsonValue(refreshed?.workspace?.creationIntent, fact.workspace.creationIntent))
          && (fact.workspace.descriptor === undefined
            || sameStrictJsonValue(refreshed?.workspace?.descriptor, fact.workspace.descriptor)));
      const sharedConversation = fact.sharedConversationInvocationRecordId;
      const sharedConversationMatches = sharedConversation === undefined
        || (['session', 'detached_run'] as const).every((targetClass) => (
          sharedConversation[targetClass] === undefined
          || refreshed?.sharedConversationInvocationRecordId?.[targetClass] === sharedConversation[targetClass]
        ));
      const acknowledgedLifecycle = refreshed?.lifecycle === fact.lifecycle
        || (fact.lifecycle === 'waiting_for_review' && refreshed !== undefined
          && workflowWaitDateSettlementReasonV1(refreshed.lifecycle, refreshed.wait) !== undefined);
      if (refreshed && acknowledgedLifecycle
        && (effectiveFact.result === undefined || sameStrictJsonValue(refreshed.result, effectiveFact.result))
        && (fact.resultContract === undefined || sameStrictJsonValue(refreshed.resultContract, fact.resultContract))
        && (fact.wait === undefined || sameStrictJsonValue(refreshed.wait, fact.wait))
        && (fact.replyOutcome === undefined || sameStrictJsonValue(refreshed.replyOutcome, fact.replyOutcome))
        // A terminal row already retired its interaction; late interaction updates are inert.
        && (!updatesInteraction || isTerminalWorkflowInvocationLifecycleV1(refreshed.lifecycle)
          || sameStrictJsonValue(this.persisted.get(fact.key)?.progress.interaction, progress.interaction))
        && (fact.usage === undefined || sameStrictJsonValue(refreshed.usage, fact.usage))
        && (fact.reason === undefined || refreshed.reason === fact.reason)
        && (fact.reasonMessage === undefined || refreshed.reasonMessage === fact.reasonMessage)
        && (fact.reasonDetails === undefined || sameStrictJsonValue(refreshed.reasonDetails, fact.reasonDetails))
        && (fact.failureCause === undefined || sameStrictJsonValue(refreshed.failureCause, projectSharedActionFailureCauseV1(fact.failureCause)))
        && (fact.runtimeIssueV1 === undefined || sameStrictJsonValue(refreshed.runtimeIssueV1, fact.runtimeIssueV1))
        && (!(updatesRootReason || retiresDaemonStop) || sameStrictJsonValue(this.persisted.get(fact.key)?.progress.reason, progress.reason))
        && (effectiveFact.reading === undefined || sameStrictJsonValue(refreshed.reading, effectiveFact.reading))
        && (effectiveFact.checkReading === undefined || sameStrictJsonValue(refreshed.checkReading, effectiveFact.checkReading))
        && (effectiveFact.execution === undefined || sameStrictJsonValue(refreshed.execution, effectiveFact.execution))
        && (!retireRefusedPoolStartup || (refreshed.workspace === undefined && refreshed.execution === undefined
          && refreshed.poolCapacityWait === undefined))
        && (fact.observationDeadline === undefined || sameStrictJsonValue(refreshed.observationDeadline, fact.observationDeadline))
        && (fact.input === undefined || sameStrictJsonValue(refreshed.input, fact.input))
        && (fact.discussionReplyTo === undefined || sameStrictJsonValue(refreshed.discussionReplyTo, fact.discussionReplyTo))
        && (fact.container === undefined || sameStrictJsonValue(refreshed.container, fact.container))
        && (fact.containerResult === undefined || sameStrictJsonValue(refreshed.containerResult, fact.containerResult))
        && (fact.resultProvenance === undefined || Object.entries(fact.resultProvenance).every(([id, provenance]) =>
          refreshed.resultProvenance?.[id]?.notificationCondition === 'matched'
          || refreshed.resultProvenance?.[id]?.notificationCondition === provenance.notificationCondition))
        && (fact.answerRecording === undefined || sameStrictJsonValue(refreshed.answerRecording, fact.answerRecording))
        && (fact.outsideServiceOrigins === undefined || sameStrictJsonValue(refreshed.outsideServiceOrigins, fact.outsideServiceOrigins))
        && (stepProgress === undefined || sameStrictJsonValue(this.persisted.get(fact.key)?.progress.stepProgress, stepProgress))
        && (loopProgress === undefined || sameStrictJsonValue(this.persisted.get(fact.key)?.progress.loopProgress, loopProgress))
        && workspaceMatches
        && sharedConversationMatches) {
        return refreshed;
      }
      const actionLaunch = fact.execution?.kind === 'action' ? fact.execution : undefined;
      const matchesActionRequest = (execution: WorkflowCoordinatorInvocation['execution']) => actionLaunch
        && execution?.kind === 'action' && execution.actionId === actionLaunch.actionId
        && execution.actionRequestId === actionLaunch.actionRequestId && execution.localInputId === actionLaunch.localInputId
        && sameStrictJsonValue(execution.input, actionLaunch.input);
      const exactAcceptance = fact.execution?.kind === 'session' || fact.execution?.kind === 'session_ready'
        ? sameStrictJsonValue(current.execution, fact.execution) && sameStrictJsonValue(refreshed?.execution, fact.execution)
        : actionLaunch?.output !== undefined && (actionLaunch.awaitedRuns !== undefined || actionLaunch.awaitedOperations !== undefined || actionLaunch.awaitedWorkflows !== undefined)
          && matchesActionRequest(current.execution) && matchesActionRequest(refreshed?.execution);
      if (current.lifecycle === 'admitting' && fact.lifecycle === 'running'
        && refreshed?.lifecycle === 'cancel_requested' && exactAcceptance) {
        // A positive host acceptance or exact Action launch response arrived
        // while Cancel swept the row. Preserve it in the refreshed content,
        // without releasing input or reopening cancellation custody.
        return await this.commitFactNow({ ...fact, lifecycle: 'cancel_requested' });
      }
      const exactImmediateOutput = actionLaunch?.output !== undefined
        && actionLaunch.awaitedRuns === undefined && actionLaunch.awaitedOperations === undefined && actionLaunch.awaitedWorkflows === undefined
        && matchesActionRequest(current.execution) && matchesActionRequest(refreshed?.execution)
        && ((fact.result !== undefined && sameStrictJsonValue(fact.result, actionLaunch.output))
          // An accepted paid Action can keep a private bill even if Stop
          // prevents it from producing a public result.
          || (readWorkflowPaidWorkAction(actionLaunch.actionId, actionLaunch.input) !== undefined
            && WorkflowPaidWorkSourceOutputV1Schema.safeParse(actionLaunch.output).success));
      const exactCancelledCommand = fact.execution === undefined && fact.reason === 'command_cancelled'
        && fact.result !== undefined && current.execution?.kind === 'action'
        && getWorkflowActionOutputKindV1(current.execution.actionId) === 'command'
        && WorkflowMachineCommandOutputV1Schema.safeParse(fact.result).success;
      const exactStoppedActionSettlement = retainStoppedActionSettlement === true
        && matchesActionRequest(current.execution) && matchesActionRequest(refreshed?.execution);
      if (current.lifecycle === 'admitting' && fact.lifecycle === 'cancelled'
        && refreshed?.lifecycle === 'cancel_requested'
        && refreshed.recordId === current.recordId && refreshed.attempt === current.attempt
        && sameStrictJsonValue(refreshed.execution, current.execution)
        && (exactImmediateOutput || exactCancelledCommand || exactStoppedActionSettlement)) {
        // Retain the definitive reply for the exact stopped row and attempt,
        // merging into its refreshed content under the existing custody CAS.
        return await this.commitFactNow(fact);
      }
      const exactStoppedInput = current.execution?.kind === 'session' && fact.lifecycle === 'cancelled'
        && (fact.reason === 'workflow_origin_input_withdrawn' || fact.replyOutcome?.kind === 'cancelled');
      // An already dispatched Action can finish while Stop sweeps its admitting row.
      const exactCompletedAction = fact.lifecycle === 'completed' && current.execution?.kind === 'action'
        && refreshed?.recordId === current.recordId && refreshed.attempt === current.attempt;
      const startupStopFailed = fact.lifecycle === 'cancel_requested'
        && current.execution?.kind === 'action' && current.execution.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
        && fact.failureCause?.phase === 'workflow.session_startup_stop';
      if ((fact.lifecycle === 'cancelled' || fact.lifecycle === 'completed' || fact.lifecycle === 'failed' || startupStopFailed)
        && refreshed?.lifecycle === 'cancel_requested'
        && (current.lifecycle !== 'admitting' || exactStoppedInput || exactCompletedAction || startupStopFailed)
        && refreshed.contentRevision !== current.contentRevision
        && sameStrictJsonValue(current.execution, refreshed.execution)
        && (fact.execution === undefined || sameStrictJsonValue(fact.execution, current.execution))) {
        // Stop may sweep the row before its executor can record settlement or a failed startup stop.
        // Preserve the fact on the exact swept row while respecting its current custody.
        return await this.commitFactNow(fact);
      }
      if (refreshed && refreshed.contentRevision !== current.contentRevision && (stepProgress || loopProgress)
        && (refreshed.lifecycle === current.lifecycle || refreshed.lifecycle === 'cancel_requested')) {
        // Aggregates carry observed progress, not lifecycle authority. Rebase
        // after a competing publication or Stop without reopening its control
        // state or losing a member that completed before cancellation.
        this.loadedParentSlots.clear();
        this.locallyCreatedParents.clear();
        this.progressMembers.clear();
        return await this.commitFactNow({ ...fact, lifecycle: refreshed.lifecycle }, stepProgress ? await this.projectStepProgress() : undefined,
          loopProgress ? await this.projectLoopProgress(refreshed) : undefined,
          discussionRound ? await this.readDiscussionRoundProgress() : undefined);
      }
      if (refreshed?.lifecycle === 'cancel_requested' || refreshed?.lifecycle === 'cancelled') {
        throw new WorkflowControlBoundary('cancelled');
      }
      if (refreshed?.lifecycle === 'superseded') throw error;
      if (refreshed?.contentRevision !== current.contentRevision && refreshed?.lifecycle === current.lifecycle) {
        return await this.commitFactNow(fact);
      }
      throw error;
    }
    if (discussionRound) this.lastDiscussionRoundProgress = discussionRound;
    const versionBeforeRemember = this.stepProgress.version;
    const acknowledgedPreview = previewedStepProgress
      && updatedIndex.id === previewedStepProgress.expectedIndex.id
      && updatedIndex.sequence === previewedStepProgress.expectedIndex.sequence
      && updatedIndex.attempt === previewedStepProgress.expectedIndex.attempt
      && updatedIndex.contentRevision === previewedStepProgress.expectedIndex.contentRevision
      && updatedIndex.lifecycle === previewedStepProgress.expectedIndex.lifecycle
      ? previewedStepProgress.preview : undefined;
    const remembered = this.remember(updatedIndex, progress, true, acknowledgedPreview);
    if (committedRootProgress && foldedRoot) {
      if (!this.rootIndex || BigInt(committedRootProgress.contentRevision) > BigInt(this.rootIndex.contentRevision)) {
        this.persisted.set(foldedRoot.key, { index: committedRootProgress, progress: foldedRoot.progress });
        const updatedRoot = { ...foldedRoot.record, contentRevision: committedRootProgress.contentRevision, lifecycle: committedRootProgress.lifecycle };
        this.records.set(foldedRoot.key, updatedRoot);
        this.recordsById.set(committedRootProgress.id, updatedRoot);
      }
      if (versionBeforeRemember === foldedRoot.versionBeforeRequest) {
        this.pendingStepProgressSync = false;
      }
    }
    return remembered;
  }

  get hasAgentStepWorkCapacity(): boolean {
    return this.params.checkpoint.workCapacityShareV1 !== undefined;
  }

  private updateAgentStepCapacity(record: WorkflowCoordinatorInvocation): void {
    if (record.blockKind !== 'step') return;
    const { execution, lifecycle, reason } = record;
    const origin = (execution?.kind === 'session' || execution?.kind === 'session_ready')
      && execution.sessionId === this.params.originSessionId;
    const startup = execution?.kind === 'action' && (execution.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      || execution.actionId === EXECUTION_RUN_START_ACTION_ID_V1 || isDiscussionInviteActionIdV1(execution.actionId));
    if (!origin && reason !== WORKFLOW_SESSION_QUOTA_WAIT_REASON
      && (lifecycle === 'admitting' || lifecycle === 'cancel_requested'
        || lifecycle === 'running' && (execution?.kind !== 'action' || startup)
        || startup && (lifecycle === 'waiting_for_approval' || lifecycle === 'waiting_for_capacity' && record.poolCapacityWait))) {
      this.occupyingAgentSteps.add(record.key);
    } else if (this.occupyingAgentSteps.delete(record.key)) {
      this.wakeAgentStepCapacityWaiters();
    }
  }

  private wakeAgentStepCapacityWaiters(): void {
    const share = this.params.checkpoint.workCapacityShareV1;
    if (share !== undefined && this.occupyingAgentSteps.size >= share) return;
    for (const wake of this.capacityWaiters) wake();
  }

  admitAgentStep: NonNullable<WorkflowCoordinatorStore['admitAgentStep']> = async (fact, signal) => {
    const admission = { ...fact, lifecycle: 'admitting' as const };
    if (this.params.checkpoint.workCapacityShareV1 === undefined) return await this.commitFact(admission);
    for (;;) {
      assertWorkflowAdmissionSignal(signal);
      const decision = await this.serialized(async () => {
        assertWorkflowAdmissionSignal(signal);
        if (!this.capacityReconstructed) {
          // A reclaimed Run can have live siblings the frontier has yet to open.
          for (const cached of this.records.values()) this.updateAgentStepCapacity(cached);
          await this.listByLifecycle({ runId: this.params.runId,
            lifecycles: ['admitting', 'running', 'cancel_requested', 'waiting_for_approval', 'waiting_for_capacity'] });
          this.capacityReconstructed = true;
        }
        const share = this.params.checkpoint.workCapacityShareV1;
        if (share === undefined || this.occupyingAgentSteps.has(fact.key) || this.occupyingAgentSteps.size < share) {
          return { admitted: await this.commitFact(admission) };
        }
        const current = this.records.get(fact.key);
        if (current?.lifecycle === 'pending') {
          await this.commitFact({ key: fact.key, lifecycle: 'waiting_for_capacity' });
        }
        assertWorkflowAdmissionSignal(signal);
        const waiting = Promise.withResolvers<void>();
        const wake = () => waiting.resolve();
        this.capacityWaiters.add(wake);
        signal?.addEventListener('abort', wake, { once: true });
        this.wakeAgentStepCapacityWaiters();
        return { waiting: waiting.promise, detach: () => {
          this.capacityWaiters.delete(wake);
          signal?.removeEventListener('abort', wake);
        } };
      });
      if (decision.admitted) return decision.admitted;
      try {
        await decision.waiting;
      } finally {
        decision.detach?.();
      }
    }
  };

  private async commitFirstAdmissionFact(fact: Parameters<WorkflowCoordinatorStore['commitFact']>[0]) {
    const current = this.records.get(fact.key);
    if (!current) throw new Error('workflow_invocation_intent_missing');
    while (true) {
      this.assertSelectedDefinitionRevision(fact.expectedDefinitionRevision ?? fact.definitionRevision);
      const revision = this.params.revision;
      try {
        return await this.serializedInvocation(fact.key, () => this.commitFactNow(fact));
      } catch (error) {
        if (!isWorkflowParentCurrentnessConflict(error)) throw error;
        const snapshot = parseRunSnapshot(await this.params.storage.execute({ operation: 'get', runId: this.params.runId }));
        if (snapshot.run.revision <= revision || (snapshot.run.state !== 'running' && snapshot.run.state !== 'claimed')) throw error;
        await this.adoptCheckpointSnapshot(snapshot);
      }
    }
  }

  commitFact = async (
    fact: Parameters<WorkflowCoordinatorStore['commitFact']>[0],
  ): Promise<WorkflowCoordinatorInvocation> => {
    if (fact.definitionRevision !== undefined) {
      const result = await this.serialized(() => this.commitFirstAdmissionFact(fact));
      await this.refreshInvocationProgress([result]);
      return result;
    }
    let changed = false;
    const result = await this.serializedInvocation(fact.key, async () => {
      const previous = this.persisted.get(fact.key);
      const updated = await this.commitFactNow(fact);
      const current = this.persisted.get(fact.key);
      changed = !previous || !current
        || previous.index.id !== current.index.id
        || previous.index.contentRevision !== current.index.contentRevision
        || previous.index.lifecycle !== current.index.lifecycle;
      return updated;
    });
    if (changed) await this.refreshInvocationProgress([result]);
    return result;
  };

  private async refreshInvocationProgress(records: readonly WorkflowCoordinatorInvocation[]): Promise<void> {
    const loops = new Set<string>();
    const needsLoopRefresh = (loop: WorkflowCoordinatorInvocation) => {
      if (isTerminalWorkflowInvocationLifecycleV1(loop.lifecycle)) return false;
      const mode = loop.container?.kind === 'loop' ? loop.container.mode : undefined;
      if (mode !== 'items' && mode !== 'count') return false;
      return this.persisted.get(loop.key)?.progress.loopProgress === undefined
        || !this.progressMembers.has(loop.key)
        || this.dirtyLoopProgressKeys.has(loop.key);
    };
    for (const record of records) {
      if (record.recordId === this.params.rootRecordId) continue;
      const persisted = this.persisted.get(record.key);
      const parentId = persisted?.index.parentRecordId;
      const parent = parentId ? this.recordsById.get(parentId) : undefined;
      const parentIndex = parent ? this.persisted.get(parent.key)?.index : undefined;
      const currentParent = parentIndex ? this.currentSlots.get(`${parentIndex.parentRecordId}:${parentIndex.memberOrdinal}`) ?? parent : parent;
      if (record.container?.kind === 'loop' && needsLoopRefresh(record)) loops.add(record.key);
      if (currentParent?.container?.kind === 'loop' && needsLoopRefresh(currentParent)) loops.add(currentParent.key);
    }
    const rootChanged = this.pendingStepProgressSync || this.pendingDiscussionRoundPublication;
    if (loops.size > 0) await Promise.all([...loops].map(key => this.refreshLoopProgress(key)));
    if (rootChanged) await this.refreshStepProgress();
  }

  private async projectLoopProgress(invocation: WorkflowCoordinatorInvocation, authoredTotal?: number): Promise<WorkflowProgressEnvelopeV1['loopProgress']> {
    const loop = invocation.container;
    if (loop?.kind !== 'loop') return undefined;
    const total = loop.mode === 'items' ? Number(loop.itemCount) : loop.mode === 'count' ? Number(loop.count) : authoredTotal;
    if (total === undefined) return undefined;
    let projection = this.progressMembers.get(invocation.key);
    if (!projection) {
      await this.listCurrentMembers(invocation.key);
      projection = this.progressMembers.get(invocation.key);
      if (!projection) throw new Error('workflow_loop_projection_missing');
    }
    // nextMemberIndex is the admission frontier, never a completion count.
    // Lowered until limits apply to new admissions. Completed members stay in the display.
    return { completed: projection.completed, total: loop.mode === 'until' ? Math.max(total, projection.completed) : total };
  }

  private async refreshLoopProgress(key: string): Promise<void> {
    const existing = this.loopProgressRefreshes.get(key);
    if (existing) {
      existing.dirty = true;
      await existing.promise;
      return;
    }
    const entry = { dirty: false, promise: Promise.resolve() };
    entry.promise = (async () => {
      try {
        do {
          entry.dirty = false;
          await this.serializedInvocation(key, async () => {
            this.dirtyLoopProgressKeys.delete(key);
            const invocation = this.records.get(key);
            if (!invocation || isTerminalWorkflowInvocationLifecycleV1(invocation.lifecycle)) return;
            const loopProgress = await this.projectLoopProgress(invocation);
            if (!loopProgress || sameStrictJsonValue(this.persisted.get(key)?.progress.loopProgress, loopProgress)) return;
            await this.commitFactNow({ key, lifecycle: invocation.lifecycle }, undefined, loopProgress);
          });
        } while (entry.dirty);
      } finally {
        if (this.loopProgressRefreshes.get(key) === entry) this.loopProgressRefreshes.delete(key);
      }
    })();
    this.loopProgressRefreshes.set(key, entry);
    await entry.promise;
  }

  private async projectStepProgress(): Promise<WorkflowRunStepProgressV1> {
    const definition = this.params.authoredDefinition;
    const root = this.recordsById.get(this.params.rootRecordId);
    if (!definition || !root) throw new Error('workflow_root_invocation_missing');
    if (!this.stepProgressReconstructed) {
      // Recovery opens admitted rows, never future authored slots. Subsequent
      // local admissions and facts update the aggregate in remember().
      for (const index of await this.readCurrentMembers(root.key, true)) {
        const invocation = this.recordsById.get(index.id) ?? await this.readByLogicalInvocation(index.id);
        const current = this.currentSlots.get(`${root.recordId}:${index.memberOrdinal}`)
          ?? this.currentSlots.get(`${index.parentRecordId}:${index.memberOrdinal}`) ?? invocation;
        if (current) this.stepProgress.rememberTopLevel(current);
      }
      this.stepProgressReconstructed = true;
    }
    let currentLoop: WorkflowRunStepProgressV1['currentLoop'];
    const frozenBlocks = workflowDefinitionInvocationBlocksV1(this.params.definition ?? definition);
    for (const invocation of this.stepProgress.currentLoops()) {
      const ordinal = Number(invocation.memberOrdinal);
      const loop = invocation.container;
      if (loop?.kind !== 'loop') continue;
      const frozenBlock = frozenBlocks[ordinal];
      const settings = loop.mode === 'until'
        ? this.definitionRevisions.readChanges(Number(this.definitionRevision), '$root', invocation.blockId).settings
        : undefined;
      const block = frozenBlock?.kind === 'loop' && settings
        ? projectWorkflowRunStepSettingsV1(frozenBlock, settings) : frozenBlock;
      const total = loop.mode === 'items' ? Number(loop.itemCount) : loop.mode === 'count' ? Number(loop.count)
        : block?.kind === 'loop' && block.id === invocation.blockId && 'maxIterations' in block.repetition
          ? block.repetition.maxIterations : undefined;
      if (typeof total !== 'number') continue;
      currentLoop = await this.projectLoopProgress(invocation, total);
    }
    return this.stepProgress.project(currentLoop);
  }

  /** Reuse the built-in's durable outcome aggregate and exact current slots, never scan private list rows. */
  readDiscussionRoundProgress = async (): Promise<WorkflowDiscussionRoundProgressV1 | undefined> => {
    const binding = this.params.discussionRound;
    const root = this.recordsById.get(this.params.rootRecordId);
    if (!binding || !root) return undefined;
    if (!this.discussionRoundDirty && this.cachedDiscussionRoundProgress !== undefined) {
      return this.cachedDiscussionRoundProgress;
    }
    const child = (parent: WorkflowCoordinatorInvocation, blockId: string, ordinal: number) => this.readCurrent({
      runId: this.params.runId, blockId, scope: [], parentKey: parent.key, memberOrdinal: String(ordinal),
    });
    const answered = (row: WorkflowCoordinatorInvocation | undefined) => row?.lifecycle === 'completed'
      && (row.replyOutcome ? row.replyOutcome.kind === 'answer' : typeof row.result === 'string' && row.result.trim().length > 0);
    let progress: WorkflowDiscussionRoundProgressV1;
    if (binding.pattern === 'answer_and_review') {
      progress = { discussionId: binding.discussionId, answerCount: Number(answered(await child(root, 'answer', 0))), synthesized: false };
    } else {
      const [outcomes, synthesis] = await Promise.all([
        child(root, 'outcomes', 1),
        child(root, 'synthesize', 2),
      ]);
      const parsed = outcomes?.lifecycle === 'completed' ? WorkflowDiscussionRoundProjectResultV1Schema.safeParse(outcomes.result) : undefined;
      const choice = synthesis ? await child(synthesis, 'choose-synthesizer', 0) : undefined;
      const selected = choice?.container?.kind === 'if' ? choice.container.selected : undefined;
      const result = choice && selected ? await child(choice, selected === 'then' ? 'selected-synthesis' : 'synthesis', 0) : undefined;
      progress = { discussionId: binding.discussionId,
        answerCount: parsed?.success ? parsed.data.outcomeReferences.filter(outcome => outcome.kind === 'answer').length : 0,
        synthesized: answered(result) };
    }
    this.cachedDiscussionRoundProgress = progress;
    this.discussionRoundDirty = false;
    return progress;
  };

  /** The executing/recovery owner publishes counts; list readers never reconstruct private structure. */
  refreshStepProgress = async (): Promise<void> => {
    const root = this.recordsById.get(this.params.rootRecordId);
    if (!this.params.authoredDefinition || !root) return;
    if (this.stepProgressRefresh) {
      this.stepProgressRefresh.dirty = true;
      await this.stepProgressRefresh.promise;
      return;
    }
    const entry = { dirty: false, promise: Promise.resolve() };
    entry.promise = (async () => {
      try {
        do {
          entry.dirty = false;
          await this.serializedInvocation(root.key, async () => {
            const currentRoot = this.recordsById.get(this.params.rootRecordId);
            if (!currentRoot) throw new Error('workflow_root_invocation_missing');
            // Aggregate writes cannot resolve an uncertain execution outcome.
            if (isTerminalWorkflowInvocationLifecycleV1(currentRoot.lifecycle)) return;
            this.pendingStepProgressSync = false;
            this.pendingDiscussionRoundPublication = false;
            const stepProgress = await this.projectStepProgress();
            const discussionRound = await this.readDiscussionRoundProgress();
            const roundChanged = !sameStrictJsonValue(this.lastDiscussionRoundProgress, discussionRound);
            const persisted = this.persisted.get(root.key);
            if (sameStrictJsonValue(persisted?.progress.stepProgress, stepProgress) && !roundChanged) return;
            await this.commitFactNow({ key: root.key, lifecycle: currentRoot.lifecycle }, stepProgress, undefined,
              roundChanged ? discussionRound : undefined);
          });
        } while (entry.dirty);
      } finally {
        if (this.stepProgressRefresh === entry) this.stepProgressRefresh = undefined;
      }
    })();
    this.stepProgressRefresh = entry;
    await entry.promise;
  };

  createInteractionPersistenceTarget(key: string): AgentStateRequestPersistenceTarget {
    const persisted = this.persisted.get(key);
    if (!persisted) throw new Error('workflow_invocation_intent_missing');
    return Object.freeze({
      scopeId: `${this.params.runId}:${persisted.index.id}`,
      readState: () => {
        const interaction = this.persisted.get(key)?.progress.interaction;
        return interaction && typeof interaction === 'object' && !Array.isArray(interaction)
          ? interaction as AgentState
          : null;
      },
      updateState: async (updater: (state: AgentState) => AgentState) => {
        await this.serializedInvocation(key, async () => {
          const current = this.persisted.get(key);
          if (!current) throw new Error('workflow_invocation_intent_missing');
          const interaction = current.progress.interaction;
          const currentState = interaction && typeof interaction === 'object' && !Array.isArray(interaction)
            ? interaction as AgentState
            : {};
          const updated = updater(currentState);
          const nextInteraction = StrictJsonValueSchema.parse(updated);
          const binding = {
            v: 1 as const,
            purpose: 'invocation_progress' as const,
            accountId: this.params.accountId,
            runId: this.params.runId,
            recordId: current.index.id,
            sequence: current.index.sequence,
            parentRecordId: current.index.parentRecordId,
            memberOrdinal: current.index.memberOrdinal,
            attempt: current.index.attempt,
          };
          const candidate = WorkflowProgressEnvelopeV1Schema.parse({
            ...current.progress,
            interaction: nextInteraction,
          });
          const presealedEnvelope = this.trySerializeProgress(binding, candidate);
          if (presealedEnvelope === undefined) {
            throw createWorkflowInteractionCapacityError();
          }
          await this.commitFactNow({
            key,
            lifecycle: current.index.lifecycle,
            interaction: nextInteraction,
          }, undefined, undefined, undefined, { progress: candidate, contentEnvelope: presealedEnvelope });
        });
      },
    });
  }

  readContainerResult: WorkflowCoordinatorStore['readContainerResult'] = async (record, resolveWorkflowOutput) => {
    const cached = this.materializedContainers.get(record.key);
    if (cached !== undefined) return cached;
    const result = await materializeWorkflowContainerResult(record, this, resolveWorkflowOutput);
    if (result !== undefined) this.materializedContainers.set(record.key, result);
    return result;
  };

  commitContainerResult: WorkflowCoordinatorStore['commitContainerResult'] = async ({ key, container, result, advanceFrontierTo }) => {
    const current = this.records.get(key);
    if (!current) throw new Error('workflow_invocation_intent_missing');
    return await this.commitFact({
      key,
      lifecycle: 'completed',
      ...(container ? { container } : {}),
      ...(advanceFrontierTo === undefined ? {} : { advanceFrontierTo }),
      ...(result === undefined ? { containerResult: { kind: 'container', containerRecordId: current.recordId } } : { result }),
    });
  };

  commitSharedConversation = async (params: Parameters<NonNullable<WorkflowCoordinatorStore['commitSharedConversation']>>[0]): Promise<void> => {
    const scopeOwner = await this.readByLogicalInvocation(params.scopeOwnerKey);
    if (!scopeOwner) throw new Error('workflow_conversation_scope_missing');
    await this.serializedInvocation(scopeOwner.key, async () => {
      const owner = this.records.get(scopeOwner.key);
      if (!owner) throw new Error('workflow_conversation_scope_missing');
      const leaf = await this.readByLogicalInvocation(params.invocationRecordId);
      if (!leaf?.execution || (leaf.execution.kind !== params.targetClass
        && !(params.targetClass === 'session' && leaf.execution.kind === 'session_ready'))) {
        throw workflowConversationResolverUnavailable(leaf?.execution ? 'target_kind_mismatch' : 'session_unavailable',
          { kind: params.targetClass, ids: [params.invocationRecordId] },
          leaf?.execution ? { kind: leaf.execution.kind } : { kind: 'unset' });
      }
      const previousId = owner.sharedConversationInvocationRecordId?.[params.targetClass];
      const previous = previousId ? await this.readByLogicalInvocation(previousId) : undefined;
      if (previousId && !previous?.execution) throw workflowConversationResolverUnavailable('recovery_execution_missing',
        { kind: params.targetClass, ids: [previousId] }, { kind: 'unset' });
      if (!shouldPublishWorkflowSharedConversation({ current: previous?.execution, next: leaf.execution,
        replacesExecution: params.replacesExecution, currentSequence: previous?.sequence, nextSequence: leaf.sequence })) return;
      await this.commitFactNow({
        key: owner.key, lifecycle: owner.lifecycle,
        sharedConversationInvocationRecordId: { [params.targetClass]: params.invocationRecordId },
      });
    });
  };

  listByLifecycle = async ({ lifecycles }: Readonly<{
    runId: string;
    lifecycles: readonly WorkflowRunInvocationIndexV1['lifecycle'][];
  }>) => {
    const selected: WorkflowCoordinatorInvocation[] = [];
    const knownProgressRevisions: Record<string, string> = {};
    for (const [id, cached] of this.recordsById) {
      if (cached.contentRevision !== undefined) knownProgressRevisions[id] = cached.contentRevision;
    }
    const hasKnown = Object.keys(knownProgressRevisions).length > 0;
    let cursor: string | undefined;
    do {
      const baseRequest = {
        operation: 'invocations.list' as const, runId: this.params.runId, lifecycles,
        progressEnvelopes: true as const,
        ...(cursor ? { cursor } : {}),
        pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
      };
      const withKnown = hasKnown ? { ...baseRequest, knownProgressRevisions } : baseRequest;
      const request = hasKnown && readServerHttpRequestBodyUtf8ByteLengthV1({
        ...withKnown, publisherMachineId: this.params.machineId,
      }) <= SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 ? withKnown : baseRequest;
      const page = asRecord(await this.params.storage.execute(request));
      const indices = Array.isArray(page.invocations)
        ? page.invocations.map((value) => WorkflowRunInvocationIndexV1Reader.parse(value)) : [];
      const envelopes = page.progressEnvelopesByInvocationId !== null
        && typeof page.progressEnvelopesByInvocationId === 'object'
        && !Array.isArray(page.progressEnvelopesByInvocationId)
        ? page.progressEnvelopesByInvocationId as Record<string, unknown>
        : undefined;
      const staleIndices = indices.filter(index => {
        const cached = this.recordsById.get(index.id);
        return !(cached && cached.contentRevision === index.contentRevision && cached.lifecycle === index.lifecycle);
      });
      const inlineById = new Map<string, { index: WorkflowRunInvocationIndexV1; contentEnvelope: string }>();
      const missingIds = new Set<string>();
      for (const index of staleIndices) {
        const contentEnvelope = index.parentRecordId !== null ? envelopes?.[index.id] : undefined;
        if (typeof contentEnvelope === 'string') {
          inlineById.set(index.id, { index, contentEnvelope });
        } else {
          missingIds.add(index.id);
        }
      }
      for (const { index } of inlineById.values()) {
        if (index.parentRecordId && !this.recordsById.has(index.parentRecordId) && !inlineById.has(index.parentRecordId)) {
          missingIds.add(index.parentRecordId);
        }
      }
      if (missingIds.size > 0) {
        await this.loadInvocationsBatch([...missingIds]);
      }
      const visiting = new Set<string>();
      const hydrateInline = async (id: string): Promise<void> => {
        const entry = inlineById.get(id);
        if (!entry || visiting.has(id)) return;
        visiting.add(id);
        const { index, contentEnvelope } = entry;
        if (index.parentRecordId && !this.recordsById.has(index.parentRecordId) && inlineById.has(index.parentRecordId)) {
          await hydrateInline(index.parentRecordId);
        }
        await this.loadInvocation(index.id, { index, contentEnvelope, parentRevision: page.parentRevision });
      };
      for (const index of staleIndices) {
        if (inlineById.has(index.id)) await hydrateInline(index.id);
      }
      for (const index of indices) {
        const record = this.recordsById.get(index.id);
        if (record) selected.push(record);
      }
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
    } while (cursor);
    return selected;
  };

  async readFinalReviewFingerprint(reviewBlockIds: ReadonlySet<string>): Promise<string | undefined> {
    if (reviewBlockIds.size === 0) return undefined;
    const records = await this.listByLifecycle({ runId: this.params.runId,
      lifecycles: ['completed', 'failed', 'cancelled', 'skipped', 'outcome_uncertain', 'needs_attention'] });
    const reviews = records.filter((record) => record.execution?.kind === 'action'
      ? record.execution.actionId === 'review.start'
      : record.blockKind === 'action' && reviewBlockIds.has(record.blockId));
    const latest = reviews.reduce<WorkflowCoordinatorInvocation | undefined>((current, record) =>
      !current || BigInt(record.sequence!) > BigInt(current.sequence!) ? record : current, undefined);
    if (!latest) return undefined;
    // Each engine is an item body under the same persisted panel container.
    // A standalone fan-out Action is already one typed panel value.
    const panelOf = (record: WorkflowCoordinatorInvocation): string => {
      let parent = record.parentKey ? this.read(record.parentKey) : undefined;
      while (parent) {
        if (parent.frame?.source.kind === 'item') return parent.parentKey ?? parent.key;
        parent = parent.parentKey ? this.read(parent.parentKey) : undefined;
      }
      return record.key;
    };
    const panel = panelOf(latest);
    let fingerprint: string | undefined;
    for (const record of reviews) {
      if (record.blockId !== latest.blockId || panelOf(record) !== panel) continue;
      if (record.lifecycle !== 'completed') return undefined;
      const result = createStoredReadSchema(ReviewStartTerminalValueV1Schema).safeParse(record.result);
      if (!result.success || !result.data.reviewedFingerprint || result.data.perEngineOutcome.length === 0
        || result.data.perEngineOutcome.some((engine) => engine.outcome !== 'completed'
          || engine.materialization?.kind !== 'complete')) return undefined;
      if (fingerprint !== undefined && fingerprint !== result.data.reviewedFingerprint) return undefined;
      fingerprint = result.data.reviewedFingerprint;
    }
    return fingerprint;
  }

  readFrontier = () => this.params.checkpoint.frontier;

  commitFrontier: WorkflowCoordinatorStore['commitFrontier'] = async ({ nextBlockOrdinal, ordered, sequenceCursor }) => {
    const reached = (frontier: WorkflowCheckpointEnvelopeV1['frontier']) =>
      sameStrictJsonValue(frontier.sequenceCursor, sequenceCursor)
      && (sequenceCursor !== undefined || frontier.nextBlockOrdinal === nextBlockOrdinal
        || !ordered && frontier.nextBlockOrdinal > nextBlockOrdinal);
    if (reached(this.params.checkpoint.frontier)) return;
    await this.serialized(async () => {
      if (reached(this.params.checkpoint.frontier)) return;
      // A completed leaf may have advanced our parent token after Pause was
      // requested. That fresh token authorizes checkpoint progress, not Resume.
      const control = await this.readControl();
      if (control === 'cancel_requested') throw new WorkflowControlBoundary('cancelled');
      const checkpoint = WorkflowCheckpointEnvelopeV1Schema.parse({
        ...this.params.checkpoint,
        frontier: { ...this.params.checkpoint.frontier, nextBlockOrdinal,
          ...(sequenceCursor && { sequenceCursor }),
          ...(control === 'pause_requested' ? { paused: true } : {}) },
      });
      const checkpointEnvelope = this.serializeCheckpoint(checkpoint);
      try {
        const run = WorkflowRunSummaryV1Reader.parse(await this.params.storage.execute({
          operation: 'transition', runId: this.params.runId, parentAttempt: this.params.parentAttempt,
          accountCurrentness: this.params.encryption.witness,
          expectedRevision: this.params.revision,
          state: control === 'pause_requested' ? 'pause_requested' : 'running', checkpointEnvelope,
        }));
        this.adoptCheckpoint(run.revision, checkpoint);
      } catch (error) {
        const confirmed = await this.readCurrentCheckpoint().catch(() => null);
        if (!confirmed) throw error;
        const { snapshot, checkpoint: current } = confirmed;
        await this.adoptCheckpointSnapshot(snapshot);
        if (reached(current.frontier)) return;
        if (snapshot.run.state === 'cancelled') throw new WorkflowControlBoundary('cancelled');
        if (snapshot.run.state !== 'pause_requested') throw error;
        const pausedCheckpoint = WorkflowCheckpointEnvelopeV1Schema.parse({
          ...current,
          frontier: { ...current.frontier, nextBlockOrdinal, paused: true, ...(sequenceCursor && { sequenceCursor }) },
        });
        const run = WorkflowRunSummaryV1Reader.parse(await this.params.storage.execute({
          operation: 'transition', runId: this.params.runId, parentAttempt: this.params.parentAttempt,
          accountCurrentness: this.params.encryption.witness,
          expectedRevision: snapshot.run.revision,
          state: 'pause_requested', checkpointEnvelope: this.serializeCheckpoint(pausedCheckpoint),
        }));
        this.adoptCheckpoint(run.revision, pausedCheckpoint);
      }
    });
  };

  readControl = async () => this.applyControlSnapshot(parseRunControl(await this.params.storage.execute({
    operation: 'get', runId: this.params.runId, projection: 'control',
  })));

  async applyControlSnapshot(
    snapshot: Readonly<{ run: ReturnType<typeof parseRunControl>['run']; rootProgress?: unknown }>,
    fullRoot = false,
  ) {
    this.params.revision = Math.max(this.params.revision, snapshot.run.revision);
    // The Run snapshot projects the original root for list progress. Recovery
    // selects its current physical root through the authenticated checkpoint.
    const projectedRootId = snapshot.rootProgress === undefined || snapshot.rootProgress === null
      ? undefined : asRecord(asRecord(snapshot.rootProgress).index).id;
    if (projectedRootId === this.params.rootRecordId) {
      const projected = WorkflowRunInvocationIndexV1Reader.parse(asRecord(snapshot.rootProgress).index);
      if (projected.runId !== this.params.runId) throw new Error('workflow_storage_response_invalid');
      const cached = this.rootIndex;
      // The control projection carries current lifecycle and revision, without destination rows.
      // Reload the exact snapshot only when the authoritative root differs from our opened row.
      if (projected.contentRevision !== cached?.contentRevision || projected.lifecycle !== cached.lifecycle) {
        if (fullRoot) await this.loadInvocation(projected.id, snapshot.rootProgress);
        else await this.refreshRootIndex();
      }
    } else {
      const root = this.recordsById.get(this.params.rootRecordId);
      if (projectedRootId !== undefined && projectedRootId !== root?.logicalInvocationRecordId) {
        throw new Error('workflow_storage_response_invalid');
      }
      // A snapshot without the root projection still uses the exact row
      // reader; a prior in-memory root is never fresh control evidence.
      await this.refreshRootIndex();
    }
    const root = this.rootIndex;
    if (root?.lifecycle === 'cancel_requested' && this.cancelCleanup
      && (snapshot.run.state === 'claimed' || snapshot.run.state === 'running' || snapshot.run.state === 'pause_requested')) return 'running' as const;
    if (root?.lifecycle === 'cancel_requested' || root?.lifecycle === 'cancelled') {
      return 'cancel_requested' as const;
    }
    if (snapshot.run.state === 'cancelled') return 'cancel_requested' as const;
    if (snapshot.run.state === 'pause_requested' || snapshot.run.state === 'paused') return 'pause_requested' as const;
    return 'running' as const;
  }

  private async loadInvocationsBatch(ids: readonly string[], strictMissing = false): Promise<void> {
    const pending = new Set(ids.filter(id => !this.recordsById.has(id) || strictMissing));
    const fetchedById = new Map<string, { index: WorkflowRunInvocationIndexV1; contentEnvelope: string; parentRevision: unknown }>();
    const missingExact: string[] = [];
    if (pending.size > 1) {
      const request = { operation: 'invocations.list', runId: this.params.runId,
        invocationIds: [...pending], progressEnvelopes: true, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } as const;
      let cursor: string | undefined;
      do {
        const operation = cursor ? { ...request, cursor } : request;
        if (readServerHttpRequestBodyUtf8ByteLengthV1({ ...operation, publisherMachineId: this.params.machineId })
          > SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1) break;
        const page = asRecord(await this.params.storage.execute(operation));
        if (!Array.isArray(page.invocations)) throw new Error('workflow_storage_response_invalid');
        const envelopes = asRecord(page.progressEnvelopesByInvocationId);
        for (const value of page.invocations) {
          const index = WorkflowRunInvocationIndexV1Reader.parse(value);
          if (strictMissing && !pending.has(index.id)) throw new Error('workflow_storage_response_invalid');
          const contentEnvelope = envelopes[index.id];
          if (typeof contentEnvelope === 'string') {
            pending.delete(index.id);
            fetchedById.set(index.id, { index, contentEnvelope, parentRevision: page.parentRevision });
          } else if (strictMissing) {
            pending.delete(index.id);
            missingExact.push(index.id);
          }
        }
        cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
        if (strictMissing && !cursor && pending.size > 0) throw new Error('workflow_invocation_intent_missing');
      } while (cursor);
    }
    // Batch any uncached parent records before hydrating fetched rows so loadInvocation never falls back to serial parent gets.
    const missingParents = new Set<string>();
    for (const { index } of fetchedById.values()) {
      if (index.parentRecordId && !this.recordsById.has(index.parentRecordId)
        && !fetchedById.has(index.parentRecordId) && !pending.has(index.parentRecordId)) {
        missingParents.add(index.parentRecordId);
      }
    }
    if (missingParents.size > 0) {
      await this.loadInvocationsBatch([...missingParents], false);
    }
    if (pending.size > 0 || missingExact.length > 0) {
      const exactIds = [...pending, ...missingExact];
      await Promise.all(exactIds.map(id => this.loadInvocation(id)));
    }
    const visiting = new Set<string>();
    const hydrateFetched = async (id: string): Promise<void> => {
      const entry = fetchedById.get(id);
      if (!entry || visiting.has(id)) return;
      visiting.add(id);
      if (entry.index.parentRecordId && !this.recordsById.has(entry.index.parentRecordId) && fetchedById.has(entry.index.parentRecordId)) {
        await hydrateFetched(entry.index.parentRecordId);
      }
      await this.loadInvocation(entry.index.id, entry);
    };
    for (const id of fetchedById.keys()) {
      await hydrateFetched(id);
    }
  }

  confirmReviewHolds: WorkflowCoordinatorStore['confirmReviewHolds'] = async ({ recordIds }) => {
    // The parent token precedes every exact row read. Never replace this token
    // with the mutable store revision after confirming the holds.
    const snapshot = parseRunControl(await this.params.storage.execute({ operation: 'get', runId: this.params.runId, projection: 'revision' }));
    const revision = snapshot.run.revision;
    this.params.revision = Math.max(this.params.revision, revision);
    const pending = new Set(recordIds);
    await this.loadInvocationsBatch([...pending], true);
    const selected = recordIds.map(id => {
      const record = this.recordsById.get(id);
      if (!record) throw new Error('workflow_invocation_intent_missing');
      return record;
    });
    const control = snapshot.run.state === 'cancelled' ? 'cancel_requested'
      : snapshot.run.state === 'pause_requested' || snapshot.run.state === 'paused' ? 'pause_requested' : 'running';
    return { revision, control, rows: selected };
  };

  admitReplacement: WorkflowCoordinatorStore['admitReplacement'] = async (replacement) => await this.serialized(async () => {
    const { prior, recordId } = replacement;
    if (replacement.kind === 'review') await this.loadInvocation(prior.recordId);
    for (;;) {
      const current = this.recordsById.get(prior.recordId);
      if (!current) throw new Error('workflow_invocation_intent_missing');
      const persisted = this.persisted.get(current.key)!;
      const index = persisted.index;
      if (!index.parentRecordId) throw new Error('workflow_parent_invocation_missing');
      if (current.lifecycle === 'superseded') {
        this.loadedParentSlots.delete(`${index.parentRecordId}:${index.memberOrdinal}`);
        this.locallyCreatedParents.delete(index.parentRecordId);
        await this.loadParentSlot(index.parentRecordId, index.memberOrdinal);
        const admitted = this.recordsById.get(recordId);
        if (!admitted?.sequence || admitted.previousAttemptRecordId !== prior.recordId) throw new Error('workflow_invocation_fact_conflict');
        // A lost response leaves the store's checkpoint one admission behind.
        // Only the confirmed replacement advances it.
        if (admitted.sequence === this.params.checkpoint.nextSequence) {
          this.params.checkpoint = { ...this.params.checkpoint, nextSequence: (BigInt(admitted.sequence) + 1n).toString() };
        }
        return admitted;
      }
      if (replacement.kind === 'review') {
        if (current.lifecycle === 'completed') return current;
        if (classifyWorkflowHoldV1({ isCurrent: true, lifecycle: current.lifecycle, progress: persisted.progress }) !== 'generate') {
          throw new Error('workflow_review_intent_conflict');
        }
        if (current.review?.decision?.requestedFromContentRevision !== prior.review?.decision?.requestedFromContentRevision) return current;
      } else if (current.lifecycle !== 'failed' || current.contentRevision !== prior.contentRevision) {
        throw new Error('workflow_invocation_fact_conflict');
      }
      const sequence = this.params.checkpoint.nextSequence;
      const attempt = (BigInt(index.attempt) + 1n).toString();
      const { review: _review, result: _result, reason: _reason, execution: _execution,
        timing: _timing, loopProgress: _loopProgress, replyOutcome: _reply, reportOutcome: _report, validationIssues: _validationIssues,
        observationDeadline: _deadline, usage: _usage, interaction: _interaction, sessionPermissionPending: _sessionPermissionPending,
        poolCapacityWait: _poolCapacityWait, ...retained } = persisted.progress;
      const workspace = prepareWorkflowReplacementWorkspaceV1(retained.workspace, this.params.machineId, this.params.runId, recordId);
      // A refused remote launch can be retried on its recorded computer even
      // when the previous attempt never acquired a conversation.
      const freshStart = replacement.kind === 'retry' && workspace?.sessionCreationKey !== retained.workspace?.sessionCreationKey
        && (!_execution || readFailedWorkflowSessionStartup(_execution))
        && !await resolveWorkflowRetainedConversationAttemptV1({
          invocation: persisted, readInvocation: this.readInvocationBindingRow,
        });
      const progress = WorkflowProgressEnvelopeV1Schema.parse({ ...retained, ...(workspace ? { workspace } : {}),
        attempt, previousAttemptRecordId: index.id,
        ...(replacement.kind === 'review' ? { input: StrictJsonValueSchema.parse(replacement.input) } : {}),
        recovery: { conversation: freshStart ? 'fresh_agent' : 'same_conversation', input: replacement.kind === 'review'
          ? { kind: 'replacement', value: replacement.input } : { kind: 'original' } } });
      const binding = { v: 1 as const, purpose: 'invocation_progress' as const,
        accountId: this.params.accountId, runId: this.params.runId, recordId, sequence,
        parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt };
      const checkpoint = WorkflowCheckpointEnvelopeV1Schema.parse({ ...this.params.checkpoint,
        nextSequence: (BigInt(sequence) + 1n).toString() });
      let response: Readonly<Record<string, unknown>>;
      try {
        response = asRecord(await this.params.storage.execute({ operation: 'invocations.admit',
          runId: this.params.runId, parentAttempt: this.params.parentAttempt, accountCurrentness: this.params.encryption.witness,
          ...(this.cancelCleanup ? { cancelCleanup: true } : {}),
          expectedRevision: this.params.revision, checkpointEnvelope: this.serializeCheckpoint(checkpoint),
          invocations: [{ id: recordId, sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal,
            replaces: { id: index.id, attempt: index.attempt, contentRevision: index.contentRevision },
            contentEnvelope: this.serializeProgress(binding, progress) }] }));
      } catch (error) {
        const before = this.params.revision;
        const control = await this.readControl();
        if (control !== 'running') throw new WorkflowControlBoundary(control === 'cancel_requested' ? 'cancelled' : 'paused');
        await this.loadInvocation(index.id);
        const refreshed = this.persisted.get(current.key)!;
        if (refreshed.index.contentRevision !== index.contentRevision || this.params.revision !== before) continue;
        throw error;
      }
      const admitted = Array.isArray(response.invocations) ? WorkflowRunInvocationIndexV1Reader.parse(response.invocations[0]) : null;
      if (!admitted || typeof response.parentRevision !== 'number') throw new Error('workflow_storage_response_invalid');
      this.adoptCheckpoint(response.parentRevision, checkpoint);
      this.remember({
        ...index,
        lifecycle: 'superseded',
        contentRevision: (BigInt(index.contentRevision) + 1n).toString(),
      }, persisted.progress);
      return this.remember(admitted, progress);
    }
  });

  retainRunSandboxProjectFiles(projectFiles: NonNullable<WorkflowCheckpointEnvelopeV1['runSandboxProjectFiles']>) {
    return this.serialized(() => this.retainCheckpoint({ ...this.params.checkpoint, runSandboxProjectFiles: projectFiles }));
  }

  retainWorkCapacityShare(share: number | null, options?: { decreaseOnly: true; canLift?: () => Promise<boolean>; stageDecrease?: () => Promise<void> }): Promise<number | null> {
    return this.serialized(async () => {
      const current = this.params.checkpoint.workCapacityShareV1;
      const workCapacityShareV1 = share ?? undefined;
      if (options?.decreaseOnly && share !== null && (current === undefined || share > current)) {
        throw createActionExecuteFailureError({
          ok: false, errorCode: 'ineligible_state', effectAttempted: false,
          error: 'The number of a running Workflow can only be lowered or lifted.',
          details: { reason: WORKFLOW_WORK_CAPACITY_RAISE_REFUSED_V1 },
        });
      }
      if (share === null && !await options?.canLift?.()) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'run_access_denied', error: 'run_access_denied', effectAttempted: false });
      }
      await options?.stageDecrease?.();
      if (workCapacityShareV1 === current) return share;
      const control = await this.readControl();
      if (control !== 'running') throw new WorkflowControlBoundary(control === 'cancel_requested' ? 'cancelled' : 'paused');
      const updatedCheckpoint = { ...this.params.checkpoint };
      if (workCapacityShareV1 === undefined) delete updatedCheckpoint.workCapacityShareV1;
      else updatedCheckpoint.workCapacityShareV1 = workCapacityShareV1;
      const checkpoint = WorkflowCheckpointEnvelopeV1Schema.parse(updatedCheckpoint);
      const previouslyUnlimited = this.params.checkpoint.workCapacityShareV1 === undefined;
      try {
        await this.retainCheckpoint(checkpoint);
      } catch (error) {
        const confirmed = await this.readCurrentCheckpoint().catch(() => null);
        if (!confirmed || confirmed.checkpoint.workCapacityShareV1 !== workCapacityShareV1) throw error;
        await this.adoptCheckpointSnapshot(confirmed.snapshot);
      }
      if (previouslyUnlimited) this.capacityReconstructed = false;
      this.wakeAgentStepCapacityWaiters();
      return share;
    });
  }

  private async readCurrentCheckpoint() {
    const snapshot = parseRunSnapshot(await this.params.storage.execute({ operation: 'get', runId: this.params.runId }));
    const envelope = snapshot.checkpointEnvelope && parseWorkflowStoredContentEnvelopeV1(snapshot.checkpointEnvelope);
    if (!envelope) return null;
    const opened = openWorkflowCheckpointStoredEnvelopeV1({
      ...openMode(this.params.encryption),
      binding: { v: 1, purpose: 'checkpoint', accountId: this.params.accountId, runId: this.params.runId },
      envelope,
    });
    return opened.kind === 'available' ? { snapshot, checkpoint: opened.content } : null;
  }

  private async retainCheckpoint(checkpoint: WorkflowCheckpointEnvelopeV1, edit?: Readonly<{
    record: WorkflowRunRevisionRecordV1; content: WorkflowRunRevisionV1;
  }>) {
    const run = WorkflowRunSummaryV1Reader.parse(await this.params.storage.execute({
      operation: 'transition', runId: this.params.runId, parentAttempt: this.params.parentAttempt,
      accountCurrentness: this.params.encryption.witness, expectedRevision: this.params.revision,
      state: 'running', checkpointEnvelope: this.serializeCheckpoint(checkpoint),
      ...(edit ? { revisionRecord: edit.record } : {}),
    }));
    if (edit) this.definitionRevisions.remember(edit.record.revision, edit.content);
    this.adoptCheckpoint(run.revision, checkpoint);
    return run;
  }

  private get definitionRevision() {
    return this.params.checkpoint.definitionRevision ?? WORKFLOW_RUN_BASE_DEFINITION_REVISION_V1;
  }

  private assertSelectedDefinitionRevision(revision: WorkflowProgressEnvelopeV1['definitionRevision']): void {
    if (revision !== undefined && revision !== this.definitionRevision) throw new WorkflowStepRevisionChanged();
  }

  private adoptCheckpoint(revision: number, checkpoint: WorkflowCheckpointEnvelopeV1): void {
    this.params.revision = Math.max(this.params.revision, revision);
    if (revision < this.checkpointRevision) return;
    const previousDefinitionRevision = Number(this.definitionRevision);
    this.checkpointRevision = revision;
    this.params.checkpoint = checkpoint;
    this.checkpointUnconfirmed = false;
    this.updateStepProgressStructure(previousDefinitionRevision);
  }

  private async adoptCheckpointSnapshot(snapshot: RunStorageSnapshot): Promise<void> {
    if (!snapshot.checkpointEnvelope) throw new Error('workflow_storage_response_invalid');
    const opened = openWorkflowCheckpointStoredEnvelopeV1({
      ...openMode(this.params.encryption),
      binding: { v: 1, purpose: 'checkpoint', accountId: this.params.accountId, runId: this.params.runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(snapshot.checkpointEnvelope),
    });
    if (opened.kind !== 'available') throw new Error('workflow_storage_response_invalid');
    if (!await this.definitionRevisions.loadThrough(Number(opened.content.definitionRevision ?? 0))) {
      throw new Error('workflow_storage_response_invalid');
    }
    this.adoptCheckpoint(snapshot.run.revision, opened.content);
  }

  private async readDefinitionRevisionRecord(selector: { recordId: string }) {
    const { revisionRecord } = asRecord(await this.params.storage.execute({
      operation: 'run-revisions.read', runId: this.params.runId, selector,
    }));
    const opened = openWorkflowRunRevisionRecordV1({ ...openMode(this.params.encryption),
      accountId: this.params.accountId, runId: this.params.runId, selector, revisionRecord });
    if (opened.kind === 'missing') return undefined;
    if (opened.kind !== 'available') throw new Error('workflow_storage_response_invalid');
    return opened;
  }

  private async loadDefinitionRevisions(): Promise<void> {
    if (!await this.definitionRevisions.loadThrough(Number(this.definitionRevision))) {
      throw new Error('workflow_storage_response_invalid');
    }
    this.updateStepProgressStructure(0);
  }

  private updateStepProgressStructure(previousRevision: number): void {
    const revision = Number(this.definitionRevision);
    const definition = this.params.authoredDefinition;
    if (!definition || revision === previousRevision) return;
    if (this.definitionRevisions.readStructures(revision).length === this.definitionRevisions.readStructures(previousRevision).length) return;
    this.stepProgress.setDefinition(this.definitionRevisions.projectDefinition(revision, definition));
    this.pendingStepProgressSync = true;
  }

  readEditedSequence: NonNullable<WorkflowCoordinatorStore['readEditedSequence']> = (key, blocks, offset) =>
    this.definitionRevisions.readEditedSequence(Number(this.definitionRevision), key, blocks, offset);

  selectDefinitionRevision: NonNullable<WorkflowCoordinatorStore['selectDefinitionRevision']> = async ({
    sourceKey, blockId, invocation, sequenceRevision, expectedDefinitionRevision,
  }) => {
    const pinned = readPinnedWorkflowStepRevision(invocation);
    if (pinned === undefined) this.assertSelectedDefinitionRevision(expectedDefinitionRevision);
    const revision = pinned ?? sequenceRevision ?? this.definitionRevision;
    return { revision, ...this.definitionRevisions.readChanges(Number(revision), sourceKey, blockId),
      omitted: sourceKey === '$root' && this.definitionRevisions.readOmissions(Number(revision)).has(blockId) };
  };

  resolveAdmittedStep = (accepted: Parameters<typeof readAcceptedWorkflowStep>[0]['accepted'], creationKey: string, actionId?: string) =>
    readAcceptedWorkflowStep({ runId: this.params.runId, creationKey, actionId, accepted,
      revisions: this.definitionRevisions, rootSequenceCursor: this.params.checkpoint.frontier.sequenceCursor,
      readRecordedStep: this.readCommittedBindingRow,
      readInvocation: this.readInvocationBindingRow });

  acceptDefinitionRevision = async (
    input: WorkflowRunRevisionAdmittedSubmissionV1,
    accepted: WorkflowAcceptedSnapshotV1,
    isAcceptedAuthorizationCurrent: WorkflowAcceptedAuthorizationCurrentness | undefined,
    signal?: AbortSignal,
  ): Promise<WorkflowRunUpdateResultV1> => {
    const result = await this.retainDefinitionRevision(input, accepted, isAcceptedAuthorizationCurrent, signal);
    if (result.kind === 'accepted' && (this.pendingStepProgressSync || this.stepProgressRefresh)) {
      try {
        await this.refreshStepProgress();
      } catch {
        this.pendingStepProgressSync = true;
        logger.warnLocalFile('[WORKFLOW] Step progress could not be published after a Run edit', { runId: this.params.runId });
      }
    }
    return result;
  };

  private retainDefinitionRevision = (
    input: WorkflowRunRevisionAdmittedSubmissionV1,
    accepted: WorkflowAcceptedSnapshotV1,
    isAcceptedAuthorizationCurrent: WorkflowAcceptedAuthorizationCurrentness | undefined,
    signal?: AbortSignal,
  ): Promise<WorkflowRunUpdateResultV1> => this.serialized(async () => {
    if (this.handedOver) return { kind: 'coordinator_unavailable' };
    let checkedSourceAuthority = false;
    let insertedLeaves: WorkflowRunRevisionV1['insertedLeaves'];
    for (;;) {
      const { revisionRecord } = input;
      const { id: recordId, revision } = revisionRecord;
      const opened = openWorkflowRunRevisionRecordV1({ ...openMode(this.params.encryption),
        accountId: this.params.accountId, runId: this.params.runId, selector: { recordId }, revisionRecord });
      if (opened.kind !== 'available') return { kind: 'invalid_input' };
      const content = opened.content;
      const replay = await this.readDefinitionRevisionRecord({ recordId });
      if (replay) {
        await this.adoptCheckpointSnapshot(parseRunSnapshot(await this.params.storage.execute({ operation: 'get', runId: this.params.runId })));
        return replay.content.requestDigest === content.requestDigest
          ? { kind: 'accepted', revision: replay.row.revision }
          : { kind: 'unsupported_change' };
      }
      const current = Number(this.definitionRevision);
      if (revision !== current + 1) return { kind: 'stale_revision', revision: current };
      if (!checkedSourceAuthority && isAcceptedAuthorizationCurrent) {
        let credentialNotCurrent = false;
        if (!await isAcceptedAuthorizationCurrent({ authorization: accepted.authorization, signal,
          onCredentialNotCurrent: () => { credentialNotCurrent = true; } })) {
          return { kind: 'run_access_denied', ...(credentialNotCurrent ? { reason: 'credential_not_current' } : {}) };
        }
        checkedSourceAuthority = true;
      }
      if (content.insertedLeaves !== undefined) return { kind: 'unsupported_change' };
      const structures = this.definitionRevisions.readStructures(current);
      let insertion: Readonly<{ definition: WorkflowDefinitionV1; previous: WorkflowDefinitionV1;
        blocks: readonly WorkflowBlock[] }> | undefined;
      const starter = readWorkflowRunStarterAccountIdV1(accepted.origin, this.params.accountId);
      const mayBringLaunchChoices = input.editorAccountId === starter && starter === this.params.accountId;
      if (content.structure) {
        const before = this.definitionRevisions.projectDefinition(current, accepted.authoredDefinition);
        let after: WorkflowDefinitionV1;
        try {
          after = projectWorkflowRunStructureV1(before, content.structure);
        } catch {
          return { kind: 'unsupported_change' };
        }
        const delta = compareWorkflowRunDefinitionRevisionV1(before, after,
          structures, accepted.authoredDefinition);
        if (delta.kind !== 'settings' || !sameStrictJsonValue(delta.structure, content.structure)) {
          return { kind: 'unsupported_change' };
        }
        const validated = validateWorkflowDefinition(after, {
          allowOutsideServiceRecording: accepted.source.kind === 'inline' && accepted.source.sourceArtifactId !== undefined,
        });
        if (!validated.valid) return { kind: 'invalid_input', issues: [...validated.issues] };
        const inserted = content.structure.flatMap(sequence => sequence.inserted ?? []);
        if (!mayBringLaunchChoices) {
          // These are fetched with the starter's sign-in. Another editor's added step names only what this Run already holds.
          const added = { blocks: inserted, defaults: after.defaults };
          const blockId = readWorkflowContextConsumerV1(added, 'session') ?? readWorkflowContextConsumerV1(added, 'session_content')
            ?? readWorkflowContextConsumerV1(added, 'discussion')
            ?? inserted.find(block => (block.kind === 'step' && (block.promptArtifactId !== undefined
                || block.reviewVerification !== undefined || (block.imageInputs?.length ?? 0) > 0 || block.document.attachments.length > 0
                || block.document.references.some(({ kind }) => kind !== MENTION_KIND_V1.workflowInput
                  && kind !== MENTION_KIND_V1.file && kind !== MENTION_KIND_V1.session)))
              || ((block.kind === 'step' || block.kind === 'wait') && block.input?.some(({ kind }) => kind === 'metric_series_range')))?.id;
          if (blockId !== undefined) return { kind: 'needs_new_start', blockId };
        }
        const blocks = inserted.filter(block => block.kind !== 'wait');
        if (blocks.length > 0) insertion = { definition: after, previous: before, blocks };
      }
      const proposed = new Map(content.materializedLeaves.map(leaf => [leaf.blockId, leaf]));
      if (proposed.size !== content.materializedLeaves.length
        || content.materializedLeaves.some(leaf => leaf.sourceKey !== '$root')) return { kind: 'unsupported_change' };
      const materializedLeaves: WorkflowRunEditedLeafV1[] = [];
      let heldEngineChoices: ReturnType<typeof createWorkflowRunHeldEngineChoicesV1> | undefined;
      const insertedBlocks = structures.flatMap(sequence => sequence.inserted ?? []);
      const blocks = new Map([...walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(accepted.authoredDefinition)), ...insertedBlocks]
        .map(block => [block.id, block]));
      const remaining = content.settings.length === 0 ? undefined : await readWorkflowRunRemainingPiecesV1({
        definition: accepted.definition,
        readEditedSequence: this.definitionRevisions.readEditedSequence,
        structureRevision: current,
        insertedIds: new Set(insertedBlocks.map(block => block.id)),
        inputs: accepted.inputs,
        checkpoint: this.params.checkpoint,
        readInvocation: this.readInvocationBindingRow,
        readMember: async (parentId, blockId, memberOrdinal) => {
          const parent = this.recordsById.get(parentId);
          if (!parent && parentId !== this.params.rootRecordId) throw new Error('workflow_parent_invocation_missing');
          const row = await this.readCurrent({
            runId: this.params.runId, blockId, scope: parent?.path.scope ?? [], parentKey: parent?.key, memberOrdinal,
          });
          return row && this.readInvocationBindingRow(row.recordId);
        },
        listMembers: async parentId => {
          const parent = this.recordsById.get(parentId);
          if (!parent) throw new Error('workflow_parent_invocation_missing');
          return await this.readCurrentMembers(parent.key);
        },
      });
      const seen = new Set<string>();
      for (const settings of content.settings) {
        if (seen.has(settings.blockId)) return { kind: 'unsupported_change' };
        seen.add(settings.blockId);
        const block = blocks.get(settings.blockId);
        if (!block || block.kind !== settings.kind) return { kind: 'unsupported_change' };
        if (remaining?.get(block.id) === 0) return { kind: 'needs_new_start', blockId: block.id };
        if (settings.kind === 'loop') {
          if (block.kind !== 'loop' || block.repetition.kind !== 'until'
            || (settings.maxElapsedMs !== undefined && block.repetition.maxElapsedMs === undefined)) {
            return { kind: 'unsupported_change' };
          }
          continue;
        }
        if (block.kind !== 'step' && block.kind !== 'action') return { kind: 'unsupported_change' };
        const { retry } = projectWorkflowRunStepLimitsV1(block, settings);
        const action = block.kind === 'action' ? ActionIdSchema.safeParse(block.actionId) : undefined;
        if (workflowRetryNeedsConsentV1(retry, action?.success === true && getActionSpec(action.data).retrySafe === true)) {
          return { kind: 'needs_new_start' };
        }
        if (settings.kind === 'action' && block.kind === 'action' && settings.literalInputs !== undefined) {
          const fields = Object.keys(settings.literalInputs);
          if (fields.some(field => !Object.hasOwn(block.input, field) || block.input[field]?.kind !== 'literal')) {
            return { kind: 'unsupported_change' };
          }
          if (fields.length > 0) {
            const editableFields = readWorkflowRunEditableLiteralInputNamesV1(block, input.editorAccountId === starter);
            if (fields.some(field => !editableFields.includes(field))) {
              return { kind: 'needs_new_start' };
            }
            const prior = this.definitionRevisions.readChanges(current, '$root', settings.blockId).settings;
            const candidate = projectWorkflowRunStepSettingsV1(block, {
              ...settings, literalInputs: { ...(prior?.kind === 'action' ? prior.literalInputs : {}), ...settings.literalInputs },
            });
            if (candidate.kind !== 'action') return { kind: 'unsupported_change' };
            if (materializeWorkflowRunActionLiteralEditV1(accepted.authoredDefinition, candidate)) {
              return { kind: 'invalid_input' };
            }
          }
        }
        if (settings.kind !== 'step') continue;
        const before = this.definitionRevisions.readChanges(current, '$root', settings.blockId).settings
          ?? readWorkflowRunStepSettingsV1(block);
        if (before?.kind !== 'step' || sameStrictJsonValue(before.engine, settings.engine, { omitUndefinedObjectMembers: true })) {
          continue;
        }
        const original = accepted.materializedLeaves.find(leaf => leaf.sourceKey === '$root' && leaf.blockId === settings.blockId);
        if (!canReplaceWorkflowRunLeafEngineV1(original)) {
          return { kind: 'needs_new_start' };
        }
        const offered = proposed.get(settings.blockId);
        proposed.delete(settings.blockId);
        if (mayBringLaunchChoices) {
          if (!offered) return { kind: 'needs_new_start' };
          const model = readAuthoredSessionModelSelection(offered.selection)?.ref;
          const connection = model && readSessionModelRefProviderConnectionId(model);
          const accounts = Object.entries(offered.selection.connectedServices?.bindingsByServiceId ?? {})
            .filter(([, binding]) => binding.source !== 'native');
          const teamBindings = offered.selection.teamCredentialBindings?.filter(binding => binding.resourceId !== null) ?? [];
          const preset = offered.admittedPresetSecretBindingsV1;
          const secretBindings = Object.entries(preset?.bindings ?? offered.selection.secretReferenceOverlay?.bindings ?? {});
          const requiredSecrets = preset?.requirements.filter(requirement => requirement.required) ?? [];
          if (connection || accounts.length || teamBindings.length || secretBindings.length || requiredSecrets.length) {
            const held = accepted.materializedLeaves.flatMap(listWorkflowAcceptedLeafSelectionsV1);
            const comparable = { omitUndefinedObjectMembers: true } as const;
            const hasHeldCredentialChoice = held.some(choice => {
              if (!sameStrictJsonValue(choice.executionTarget, original.executionTarget)) return false;
              const heldModel = readAuthoredSessionModelSelection(choice.selection)?.ref;
              const heldPreset = choice.admittedPresetSecretBindingsV1;
              const heldSecrets = heldPreset?.bindings ?? choice.selection.secretReferenceOverlay?.bindings;
              return (!connection || (heldModel && connection === readSessionModelRefProviderConnectionId(heldModel)))
                && accounts.every(([id, binding]) => sameStrictJsonValue(
                  choice.selection.connectedServices?.bindingsByServiceId[id], binding, comparable))
                && teamBindings.every(binding => choice.selection.teamCredentialBindings?.some(
                  saved => sameStrictJsonValue(saved, binding, comparable)))
                && secretBindings.every(([name, binding]) => sameStrictJsonValue(heldSecrets?.[name], binding, comparable))
                && requiredSecrets.every(requirement => heldPreset?.requirements.some(
                  saved => saved.name === requirement.name && saved.required));
            });
            if (!hasHeldCredentialChoice) return { kind: 'needs_new_start' };
          }
          materializedLeaves.push(offered);
          continue;
        }

        // Adopt the whole held choice the editor's authored operand selects.
        const edited = projectWorkflowRunStepSettingsV1(block, settings);
        if (edited.kind !== 'step') return { kind: 'unsupported_change' };
        const prior = this.definitionRevisions.readChanges(current, '$root', settings.blockId).leaf;
        heldEngineChoices ??= createWorkflowRunHeldEngineChoicesV1(accepted.materializedLeaves,
          this.definitionRevisions.readMaterializedChoices(), accepted.authoredDefinition.defaults);
        const held = heldEngineChoices(original, prior).resolve(edited.execution, offered);
        if (!held) return { kind: 'needs_new_start' };
        materializedLeaves.push(held);
      }
      for (const leaf of proposed.values()) {
        const previous = this.definitionRevisions.readChanges(current, leaf.sourceKey, leaf.blockId).leaf;
        const birth = accepted.materializedLeaves.find(candidate =>
          candidate.sourceKey === leaf.sourceKey && candidate.blockId === leaf.blockId);
        const held = previous ?? (birth && readWorkflowRunEditedLeafV1(birth));
        if (!sameStrictJsonValue(held, leaf, { omitUndefinedObjectMembers: true })) return { kind: 'needs_new_start' };
      }
      if (insertion && !insertedLeaves) {
        const priorLeaves = [...accepted.materializedLeaves, ...this.definitionRevisions.readInsertedLeaves(current)]
          .map(leaf => {
            const edit = this.definitionRevisions.readChanges(current, leaf.sourceKey, leaf.blockId).leaf;
            return edit ? projectWorkflowRunEditedLeafV1(leaf, edit) : leaf;
          });
        if (mayBringLaunchChoices) {
          if (!this.params.materializeInsertion) return { kind: 'needs_new_start' };
          const result = await this.params.materializeInsertion(insertion.definition, {
            blockIds: new Set(insertion.blocks.map(block => block.id)), priorLeaves,
            permissionCeiling: accepted.authorization.admittedPermissionCeiling,
          }, signal);
          if (!result.ok) {
            if (result.error.code === 'invalid_input') {
              return { kind: 'invalid_input', ...('issues' in result.error && result.error.issues ? { issues: [...result.error.issues] } : {}) };
            }
            return { kind: 'needs_new_start', ...(result.error.blockId === undefined ? {} : { blockId: result.error.blockId }) };
          }
          insertedLeaves = result.snapshot.materializedLeaves;
        } else {
          const heldChoices = createWorkflowRunHeldEngineChoicesV1(priorLeaves, [], accepted.authoredDefinition.defaults);
          const leaves: NonNullable<WorkflowRunRevisionV1['insertedLeaves']> = [];
          for (const block of insertion.blocks) {
            const leaf = block.kind === 'step' ? heldChoices.resolveInsertion(block, insertion.previous) : undefined;
            if (!leaf) return { kind: 'needs_new_start', blockId: block.id };
            leaves.push(leaf);
          }
          insertedLeaves = leaves;
        }
      }
      const admittedContent = { ...content, materializedLeaves, ...(insertedLeaves ? { insertedLeaves } : {}),
        attribution: { editorAccountId: input.editorAccountId, editedAtMs: input.editedAtMs } };
      const admittedRecord = { ...revisionRecord, contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(
          sealWorkflowRunRevisionStoredEnvelopeV1({
            ...sealMode(this.params.encryption),
            binding: { v: 1, purpose: 'run_revision', accountId: this.params.accountId, runId: this.params.runId, recordId, revision },
            revision: admittedContent,
          }),
        ) };
      this.checkpointUnconfirmed = true;
      const checkpoint: WorkflowCheckpointEnvelopeV1 = { ...this.params.checkpoint,
        definitionRevision: encodeWorkflowRunDefinitionRevisionV1(revision),
        nextSequence: (BigInt(this.params.checkpoint.nextSequence) + 1n).toString() };
      const attemptedParentRevision = this.params.revision;
      try {
        await this.retainCheckpoint(checkpoint, { record: admittedRecord, content: admittedContent });
      } catch (error) {
        const snapshot = await this.params.storage.execute({ operation: 'get', runId: this.params.runId })
          .then(parseRunSnapshot).catch(() => {
            this.checkpointUnconfirmed = true;
            throw error;
          });
        if (snapshot.run.revision <= attemptedParentRevision) {
          if (readWorkflowStorageErrorResponse(error) != null || signal?.aborted) throw error;
          continue;
        }
        await this.adoptCheckpointSnapshot(snapshot);
        if (Number(this.definitionRevision) < revision && snapshot.run.state !== 'running' && snapshot.run.state !== 'claimed') {
          throw error;
        }
        continue;
      }
      return { kind: 'accepted', revision };
    }
  });

  async settleReviewUpdate(
    row: WorkflowCoordinatorInvocation,
    accepted: WorkflowAcceptedSnapshotV1,
    signal?: AbortSignal,
  ): Promise<void> {
    const persisted = this.persisted.get(row.key);
    const decision = persisted?.progress.review?.decision;
    if (!persisted || decision?.kind !== 'use_result' || !decision.update || persisted.progress.reason?.reviewUpdateRefused) return;
    const { index, progress, reviewUpdateAttribution } = persisted;
    const { requestId, revisionRecord } = decision.update;
    signal?.throwIfAborted();
    try {
      const result = reviewUpdateAttribution?.requestId === requestId
        && revisionRecord.id === workflowRunRevisionRecordIdV1(this.params.runId, reviewUpdateAttribution.editorAccountId, requestId)
        ? await this.acceptDefinitionRevision({ runId: this.params.runId,
          requestId, editorAccountId: reviewUpdateAttribution.editorAccountId, editedAtMs: reviewUpdateAttribution.editedAtMs, revisionRecord },
          accepted, undefined, signal)
        : { kind: 'run_access_denied' } as const;
      if (result.kind === 'accepted') return;
      if (result.kind === 'coordinator_unavailable') throw new WorkflowRuntimeInterruption();
      const reason = { code: result.kind, reviewUpdateRefused: true as const,
        ...('reason' in result && result.reason ? { message: result.reason } : {}) };
      const refusedProgress = { ...progress, reason };
      const contentEnvelope = this.serializeProgress({
        v: 1, purpose: 'invocation_progress', accountId: this.params.accountId, runId: this.params.runId,
        recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
        memberOrdinal: index.memberOrdinal, attempt: index.attempt,
      }, refusedProgress);
      const { parentRevision, ...updated } = WorkflowInvocationFactResultV1Reader.parse(await this.params.storage.execute({
        operation: 'invocations.fact', runId: this.params.runId, parentAttempt: this.params.parentAttempt,
        accountCurrentness: this.params.encryption.witness, resolution: 'review_update_refusal',
        invocationId: index.id, invocationAttempt: index.attempt, expectedContentRevision: index.contentRevision,
        expectedLifecycle: 'completed', lifecycle: 'completed', contentEnvelope,
      }, { signal }));
      this.params.revision = Math.max(this.params.revision, parentRevision);
      this.remember(updated, refusedProgress, true);
    } catch (error) {
      signal?.throwIfAborted();
      if (isWorkflowParentCurrentnessConflict(error)) {
        const control = await this.readControl();
        if (control !== 'running') throw new WorkflowControlBoundary(control === 'cancel_requested' ? 'cancelled' : 'paused');
      }
      if (classifyServerEndpointError(error).retryable) throw new WorkflowRuntimeInterruption();
      throw error;
    }
  }

  get checkpoint() { return this.params.checkpoint; }
  get revision() { return this.params.revision; }
  get hasRunningFrontierReceipt() {
    return this.runningFrontierRevision === this.params.revision && this.rootIndex?.lifecycle === 'running';
  }
  get rootIndex() {
    const root = this.recordsById.get(this.params.rootRecordId);
    return root ? this.persisted.get(root.key)?.index : undefined;
  }
  refreshRootIndex = async (): Promise<WorkflowRunInvocationIndexV1 | undefined> => {
    await this.loadInvocation(this.params.rootRecordId);
    return this.rootIndex;
  };
  applyParentTransition(run: WorkflowRunSummaryV1, rootLifecycle: WorkflowRunInvocationIndexV1['lifecycle']): void {
    this.params.revision = Math.max(this.params.revision, run.revision);
    const root = this.recordsById.get(this.params.rootRecordId);
    const item = root ? this.persisted.get(root.key) : undefined;
    if (!root || !item) throw new Error('workflow_root_invocation_missing');
    const key = root.key;
    const contentRevision = item.index.lifecycle === rootLifecycle ? item.index.contentRevision
      : (BigInt(item.index.contentRevision) + 1n).toString();
    const index = { ...item.index, lifecycle: rootLifecycle, contentRevision };
    this.remember(index, item.progress);
  }

  async resolveSharedInvocation(binding: WorkflowConversationBinding | undefined): Promise<WorkflowCoordinatorInvocation | null> {
    if (binding?.kind !== 'shared') throw new Error('workflow_conversation_binding_missing');
    const owner = await this.readByLogicalInvocation(binding.scopeOwnerKey);
    const pointer = owner?.sharedConversationInvocationRecordId?.[binding.targetClass];
    if (!pointer) return null;
    const leaf = await this.readByLogicalInvocation(pointer);
    if (!leaf?.execution || (leaf.execution.kind !== binding.targetClass
      && !(binding.targetClass === 'session' && leaf.execution.kind === 'session_ready'))) {
      throw workflowConversationResolverUnavailable(leaf?.execution ? 'target_kind_mismatch' : 'session_unavailable',
        { kind: binding.targetClass, ids: [pointer] }, leaf?.execution ? { kind: leaf.execution.kind } : { kind: 'unset' });
    }
    return leaf;
  }
}

export type WorkflowProductionExecutionDeps = Readonly<{
  admitWorkflowCheckout?: import('@/session/actions/cliActionDeps/types').CliActionDepsParams['admitRequesterArtifactCheckout'];
  credentials: StoredCredentials;
  readTryItView?: import('./reviewTryItReport').ReadReviewTryItViewFacts;
  readBrowserCredentialTarget?: NonNullable<import('@/daemon/browser/automation/routes').BrowserAutomationRoutes['readCredentialTarget']>;
  sessionStartup?: import('./sessionStepExecutor').WorkflowSessionStartup;
  remoteSessionStartup?: import('./sessionStepExecutor').WorkflowRemoteSessionStartup;
  prepareFreshSessionTarget?: import('@/session/creation/prepareSessionSpawnTarget').PrepareSessionSpawnTarget;
  /** Stable Home identity used by Account-scoped domain rows. */
  serverIdentityId?: string;
  /** Device-local profile/routing key used by Session and Action transports. */
  serverId: string;
  machineAdmissionTransport: NonNullable<Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']>;
  resolveExistingSessionConversation: Parameters<typeof createProductionWorkflowSessionStepExecutor>[0]['resolveExistingSessionConversation'];
  /** Canonical Session I/O boundary adapter; production uses the incumbent default owner. */
  sessionInput?: Parameters<typeof createProductionWorkflowSessionStepExecutor>[0]['sessionInput'];
  postWorkflowMessage?: Parameters<typeof createDiscussionReplyReturnPublisher>[0]['postWorkflowMessage'];
  installationIdentity?: Parameters<typeof createDiscussionReplyReturnPublisher>[0]['installationIdentity'];
  enrolledRunAdmission?: import('./heldWorkflowAction').EnrolledRunAdmission;
  originSessionInput?: Parameters<typeof createWorkflowSessionStepExecutor>[0]['originSessionInput'];
  readInputContinuation?: Parameters<typeof createWorkflowSessionStepExecutor>[0]['readInputContinuation'];
  detachedRun: Omit<WorkflowDetachedExecutionRunStepExecutorDeps, 'resolveSharedRunConversation' | 'resolveProducerConversation' | 'workDepth' | 'resolveRoleInstructions'> & Readonly<{
    actionExecutor: WorkflowDetachedExecutionRunStepExecutorDeps['actionExecutor'] & Readonly<{
      resolveReviewServices?: (context?: ActionExecutorContext) => Promise<CliReviewServices>;
      quoteBoardDigest?: NonNullable<NonNullable<ActionExecutorDeps['reportsBoardDigest']>['quote']>;
    }>;
  }>;
  action?: WorkflowActionExecutor;
}>;

type PriorWorkflowHistoryParams = Readonly<{
  automationId: string;
  triggerId: string;
  actionExecutor: Pick<WorkflowProductionExecutionDeps['detachedRun']['actionExecutor'], 'execute'>;
  context: ActionExecutorContext;
  before?: Readonly<{ runId: string; occurredAt: number; includeUnstamped: boolean }>;
}>;

function createPriorWorkflowHistoryReader({ automationId, triggerId, actionExecutor, context, before }: PriorWorkflowHistoryParams) {
  const openInvocation = (runId: string, parentRecordId: string | null, memberOrdinal: string) =>
    actionExecutor.execute('workflow.run.invocations.list', {
      runId, parentRecordId, memberOrdinal, includeContent: true, limit: 1,
    }, context);
  async function* readPreviousRoots() {
    let cursor: string | undefined;
    do {
      const listed = await actionExecutor.execute('workflow.run.list', {
        origin: 'automation', automationId, triggerId,
        states: ['succeeded', 'failed', 'cancelled', 'interrupted', 'skipped'], projection: 'membership', limit: 20,
        ...(cursor ? { cursor } : {}),
      }, context);
      if (!listed.ok) throw createActionExecuteFailureError(listed);
      const page = WorkflowRunListResultV1Reader.parse(listed.result);
      if (page.runs.length === 0) return;
      for (const priorRun of page.runs) {
        if (priorRun.id === before?.runId || !priorRun.availability.inspectExecution) continue;
        const cause = priorRun.origin.kind === 'automation' ? priorRun.origin.cause : undefined;
        const earlierOccurrence = !before || (cause?.kind === 'trigger' && cause.triggerId === triggerId
          && cause.occurredAt < before.occurredAt);
        if (before && !earlierOccurrence && (cause?.kind === 'trigger' || !before.includeUnstamped)) continue;
        const opened = await openInvocation(priorRun.id, null, '0');
        if (!opened.ok) {
          context.signal?.throwIfAborted();
          if (opened.errorCode === 'run_not_found') continue;
          if (opened.errorCode !== 'history_not_readable') {
            yield { kind: 'open_failed' as const, failure: opened };
            continue;
          }
        }
        const root = opened.ok ? WorkflowInvocationListResultV1Reader.parse(opened.result).invocationDetails?.find(detail =>
          detail.progress.blockKind === 'root') : undefined;
        if (root) yield { kind: 'available' as const, runId: priorRun.id, recordId: root.index.id,
          alertConditionStates: root.progress.alertConditionStates, alertHistoryUnknown: root.progress.alertHistoryUnknown,
          checkReading: root.progress.checkReading, earlierOccurrence };
        else yield { kind: 'unreadable' as const };
      }
      cursor = page.nextCursor;
    } while (cursor);
  }
  // The fresh cooldown lookup and the first-use Action reads reuse opened roots.
  const previousRoots = readPreviousRoots();
  const rootReads: ReturnType<typeof previousRoots.next>[] = [];
  async function* readRoots() {
    for (let index = 0; ; index++) {
      const next = await (rootReads[index] ??= previousRoots.next());
      if (next.done) return;
      yield next.value;
    }
  }
  return { openInvocation, readRoots };
}

export async function readPriorWorkflowAlertHistory(
  params: PriorWorkflowHistoryParams,
  history = createPriorWorkflowHistoryReader(params),
): Promise<
  | { kind: 'found'; states: NonNullable<WorkflowProgressEnvelopeV1['alertConditionStates']> }
  | { kind: 'empty' }
  | { kind: 'comparison_unknown' }
  | { kind: 'unavailable'; reason: string }
> {
  let comparisonUnknown = false;
  for await (const prior of history.readRoots()) {
    // Unavailable content means the Run's stored progress could not be opened.
    if (prior.kind === 'unreadable' || (prior.kind === 'open_failed' && prior.failure.errorCode === 'content_unavailable')) {
      comparisonUnknown = true;
      continue;
    }
    if (prior.kind === 'open_failed') return { kind: 'unavailable', reason: prior.failure.errorCode };
    const states = prior.alertConditionStates;
    if (!states || Object.keys(states).length === 0) {
      comparisonUnknown ||= prior.alertHistoryUnknown === true;
      continue;
    }
    if (!comparisonUnknown && prior.checkReading?.outcome !== 'failed') return { kind: 'found', states };
    return { kind: 'found', states: Object.fromEntries(Object.entries(states).map(([key, state]) => [key, {
      ...state,
      // After unreadable progress, start at the newest period. A readable failure keeps the last judged period.
      ...(comparisonUnknown ? { lastObservedPeriodTo: 0 } : {}),
      ...(state.reaction ? { reaction: { ...state.reaction, comparable: false } } : {}),
    }])) };
  }
  return comparisonUnknown ? { kind: 'comparison_unknown' } : { kind: 'empty' };
}

export function createWorkflowRunPushNotificationClient(credentials: Pick<StoredCredentials, 'token' | 'encryption'>): PushNotificationClient {
  return new PushNotificationClient(credentials.token, { encryption: credentials.encryption });
}

export type WorkflowTriggerClaimSource =
  | Readonly<{ kind: 'inline'; definition: WorkflowDefinitionV1 }>
  | WorkflowResolvedRepositoryDefinitionV1
  | Readonly<{ kind: 'catalog'; definition: WorkflowDefinitionV1; ref: string; version: number | string;
    metadata?: WorkflowDefinitionMetadataV1 }>
  | Readonly<{ kind: 'saved' } & Pick<Awaited<ReturnType<ReturnType<typeof createWorkflowDefinitionActions>['get']>>,
    'definitionId' | 'revision' | 'definition' | 'metadata' | 'savedBy'>>;

export type WorkflowTriggerAdmissionRefusal = Readonly<{
  state: 'failed' | 'skipped';
  reason: string;
  blockId?: string;
  message?: string;
  targetUnavailableReason?: WorkflowTargetUnavailableReasonV1;
  targetUnavailablePlatformReason?: WorkflowTargetUnavailableDiagnosticV1['platformReason'];
  targetUnavailableAgentId?: WorkflowTargetUnavailableDiagnosticV1['agentId'];
  /** Why this computer's installer could not add the missing Agent. */
  agentInstallErrorCode?: string;
  targetUnavailableSettingSource?: WorkflowTargetUnavailableDiagnosticV1['settingSource'];
  targetUnavailableSettingId?: WorkflowTargetUnavailableDiagnosticV1['settingId'];
  workflowInputReason?: WorkflowValidationIssueCode;
  workflowActionInputFields?: readonly string[];
  /** The Trigger belongs to an Environment's Previews settings, where the person saves it again. */
  stage?: 'preview_source';
  /** No accepted snapshot or coordinator effects were committed by this claim. */
  admission: 'refused';
  failureCause?: ActionFailureCauseV1;
}>;
type WorkflowSpendingLimitAdmissionRefusal = WorkflowTriggerAdmissionRefusal & Readonly<{
  state: 'skipped';
  reason: typeof WORK_SPENDING_LIMIT_REACHED_V1;
  spendingLimitPausedUntil: number;
}>;
type UnreadableWorkflowContentReason = ReturnType<typeof workflowStoredContentReadErrorCodeV1>;

export type WorkflowClaimFollowUps = Readonly<{ followUps?: Promise<void> }>;

export type WorkflowClaimCoordinationResult = (WorkflowCoordinatorResult | WorkflowTriggerAdmissionRefusal | WorkflowSpendingLimitAdmissionRefusal
  | Readonly<{ state: 'failed'; reason: string; preInitializationFailure: true }>
  | Readonly<{ state: 'failed'; reason: UnreadableWorkflowContentReason; unreadableStoredContent: true }>
  | Readonly<{ state: 'failed'; reason: 'recipient_key_unavailable'; preInitializationFailure: true;
      recipientReason: AccountRecipientKeyUnavailableError['reason'] }>) & WorkflowClaimFollowUps & Readonly<{
  /** Home acknowledged this claim's terminal transition with Workflow custody settled. */
  settledTerminalCustody?: true;
}>;

function refuseWorkflowTriggerAdmission(reason: string, blockId?: string): WorkflowTriggerAdmissionRefusal {
  return { state: 'failed', reason, ...(blockId === undefined ? {} : { blockId }), admission: 'refused' };
}

const openTriggerArtifactStore = (credentials: StoredCredentials, encryption: WorkflowRunAccountEncryptionV1) => createAccountArtifactStore({
  credentials,
  resolveServerFeaturesSnapshot: () => fetchServerFeaturesSnapshot({ serverUrl: resolveServerHttpBaseUrl() }),
  getAccountEncryptionMode: async () => encryption.witness.mode,
});

/** On a computer that can't open the person's Library: the version their device put into the sealed start, and no other. */
function readArmedWorkflowClaimSource(target: TriggerTargetV1, copy: ArmedWorkflowCopyV1 | undefined): WorkflowTriggerClaimSource | null {
  if (target.kind === 'inline') return { kind: 'inline', definition: target.definition };
  if (copy?.target?.ref !== target.ref) return null;
  const { definition, metadata, revision, savedBy, version } = copy.target;
  const ref = parseWorkflowDefinitionRefV1(target.ref);
  if (ref?.kind === 'artifact') return revision && metadata
    ? { kind: 'saved', definitionId: ref.artifactId, revision, definition, metadata, ...(savedBy ? { savedBy } : {}) } : null;
  return version === undefined ? null
    : { kind: 'catalog', ref: target.ref, version, definition, ...(metadata ? { metadata } : {}) };
}

/** Resolves current source bytes through the existing Artifact/definition owner; E7 owns materialization. */
export async function resolveWorkflowTriggerClaimSource(params: Readonly<{
  target: TriggerTargetV1;
  expectedOwner?: import('@happier-dev/protocol/artifacts/artifactOwnerV1').ArtifactOwnerV1;
  credentials: StoredCredentials;
  encryption: WorkflowRunAccountEncryptionV1;
  event?: WorkflowTriggerEventIdentityV1;
  signal?: AbortSignal;
}>): Promise<WorkflowTriggerClaimSource | null> {
  params.signal?.throwIfAborted();
  if (params.target.kind === 'inline') return { kind: 'inline', definition: params.target.definition };
  const artifactStore = openTriggerArtifactStore(params.credentials, params.encryption);
  const accountId = readAccountIdFromToken(params.credentials.token);
  const definitions = createWorkflowDefinitionActions({
    artifactStore: {
      ...artifactStore,
      readListScope: () => accountId ? { accountId, homeId: resolveServerHttpBaseUrl() } : null,
      // Trigger execution reads saved content. Artifact sharing owns recipient delivery.
      read: (id, options) => artifactStore.read(id, { ...options, prepareRecipients: false, allowHostedDeploymentRead: false,
        ownerAuthorshipRecovery: 'workflow', expectedOwner: params.expectedOwner }),
    },
  });
  return resolveWorkflowDefinitionRefV1(params.target.ref, {
    ...(params.event ? { event: params.event } : {}),
    readPluginWorkflows: definitions.readPluginWorkflows,
    readArtifact: (definitionId, signal) => definitions.get({ definitionId, ...(signal ? { signal } : {}) }),
    ...(params.signal ? { signal: params.signal } : {}),
  });
}

/**
 * Production Automation-claim composition. The server remains ciphertext-blind;
 * this daemon opens the admitted snapshot/evidence, owns root/checkpoint and
 * row sealing, and delegates every leaf effect to the Session executor.
 */
async function readTriggerGithubAccount(trigger: ReturnType<typeof readBoundPluginEventTrigger>) {
  if (trigger?.kind !== 'available' || !isWorkflowJsonObject(trigger.definition)) return undefined;
  const { readGithubCredentialRef } = await import('@happier-dev/plugins-scm-github/daemon');
  const credential = readGithubCredentialRef(asRecord(trigger.definition.sourceConfig).credentialRef);
  return credential && 'service' in credential ? credential : undefined;
}

async function readAutomaticLocatorRepairOccurrences(
  runId: string,
  accepted: WorkflowAcceptedSnapshotV1,
  store: WorkflowCoordinatorStore,
): Promise<string[]> {
  const occurrences: string[] = [];
  for await (const { occurrence, insideFailedSetup, outerWorkflow } of currentWorkflowRows({ runId, deps: { store } }, 'failed')) {
    if (insideFailedSetup || !outerWorkflow || readWorkflowTestOutcomeV1([{
      index: outerWorkflow, progress: outerWorkflow.reason ? { reason: { code: outerWorkflow.reason } } : {},
    }]) !== 'failed') continue;
    if (readWorkflowLocatorRepairTargetV1(accepted.authoredDefinition, accepted.frozenChildren, occurrence.path, occurrence.reason)) {
      occurrences.push(occurrence.recordId);
    }
  }
  return occurrences;
}

type WorkflowWorkCapacityScope = Readonly<{ serverId: string; accountId: string; originSessionId: string; runId: string }>;
const liveWorkCapacityOwners = new Map<string, DurableWorkflowCoordinatorStore>();

function workCapacityOwnerKey(scope: WorkflowWorkCapacityScope): string {
  return JSON.stringify([scope.serverId, scope.accountId, scope.originSessionId, scope.runId]);
}

export function registerWorkflowWorkCapacityOwner(scope: WorkflowWorkCapacityScope, owner: DurableWorkflowCoordinatorStore): () => void {
  const key = workCapacityOwnerKey(scope);
  liveWorkCapacityOwners.set(key, owner);
  return () => {
    if (liveWorkCapacityOwners.get(key) === owner) liveWorkCapacityOwners.delete(key);
  };
}

export async function editLiveWorkflowWorkCapacityShare(
  scope: WorkflowWorkCapacityScope, share: number | null, canLift?: () => Promise<boolean>, stageDecrease?: () => Promise<void>,
): Promise<number | null> {
  const owner = liveWorkCapacityOwners.get(workCapacityOwnerKey(scope));
  if (!owner) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
  return await owner.retainWorkCapacityShare(share, { decreaseOnly: true, canLift, stageDecrease });
}

/** The incumbent may finish observing after Stop, but cannot publish its observation. */
export function createWorkflowClaimStopBoundary(
  storage: Pick<StorageClient, 'execute'>,
  drain: DaemonAdmissionDrain | undefined,
  parentSignal: AbortSignal | undefined,
  getStore: () => DurableWorkflowCoordinatorStore | undefined,
): Readonly<{
  detachForStop: AbortController;
  starts: Map<string, { dispatched: boolean }>;
  execute: StorageClient['execute'];
  signal: AbortSignal;
  dispose: () => void;
}> {
  const detachForStop = new AbortController();
  const starts = new Map<string, { dispatched: boolean }>();
  const unregisterStop = drain?.registerWorkflowStop((sessionIds, signal, endsSessions) => {
    if (detachForStop.signal.aborted || parentSignal?.aborted) return;
    const write = getStore()?.writeDaemonStopFacts(sessionIds, starts, storage, signal, drain.registerPreparedWorkflowStop);
    if (endsSessions || write) detachForStop.abort(new WorkflowRuntimeInterruption());
    return write;
  });
  const unregisterOnAbort = () => unregisterStop?.();
  parentSignal?.addEventListener('abort', unregisterOnAbort, { once: true });
  const execute: StorageClient['execute'] = (operation, options = {}) => {
    detachForStop.signal.throwIfAborted();
    return storage.execute(operation, { ...options, onTransportIssued: () => {
      detachForStop.signal.throwIfAborted();
      options.onTransportIssued?.();
    } });
  };
  return {
    detachForStop, starts, execute,
    signal: parentSignal ? AbortSignal.any([parentSignal, detachForStop.signal]) : detachForStop.signal,
    dispose: () => {
      parentSignal?.removeEventListener('abort', unregisterOnAbort);
      unregisterStop?.();
    },
  };
}


export function createProductionWorkflowRunCoordinator(params: Readonly<{
  requesterWorkAttributionV1?: import('@/daemon/lifecycle/requesterWorkAttribution').RequesterWorkAttributionV1;
  token: string;
  accountId: string;
  machineId: string;
  machineOwnRuntime?: boolean;
  canReportWorkflowOnStop?: boolean;
  scopedReportHome?: Parameters<typeof sealScopedWorkflowOriginReport>[0]['home'];
  resolveAccountEncryption: (signal?: AbortSignal) => Promise<WorkflowRunAccountEncryptionV1>;
  isAcceptedAuthorizationCurrent: WorkflowAcceptedAuthorizationCurrentness;
  waitForNewWorkAdmission?: (signal?: AbortSignal) => Promise<void>;
  /** Fresh host policy for trigger admission; Resume consumes its actual Action caller. */
  resolveControllerContext: (input: Readonly<{
    runId: string; accepted: ReturnType<typeof WorkflowAcceptedSnapshotV1Schema.parse>; signal?: AbortSignal;
    automation?: Readonly<{ id: string; cause: WorkflowClaimForCoordination['automationCause'] }>;
  }>) => Promise<ActionExecutorContext & Readonly<{ paidAutomaticWorkV1?: AccountSettings['paidAutomaticWorkV1'] }>>;
  execution: WorkflowProductionExecutionDeps;
  resolveMaterializationHost?: (input: Readonly<{
    runId: string; workDepth: number; directory: string; originSessionId?: string;
    placementOrigin?: WorkflowSessionConversation;
    restrictedLaunchFacts?: WorkflowMaterializationLaunchFacts;
    machineDriveReach?: import('@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1').MachineReachV1;
    machineDriveReachCallerMachineId?: string;
    signal?: AbortSignal;
  }>) => Promise<Pick<MaterializeWorkflowAcceptedSnapshotV1Input, 'roleSelection' | 'effects'> & Readonly<{
    admitLeaf: Extract<MaterializeWorkflowAcceptedSnapshotV1Input['admission'], { kind: 'trigger' }>['admitLeaf'];
  }>>;
  prepareAcceptedWorkspaceTarget?: typeof prepareWorkflowAcceptedWorkspaceTarget;
  copyScheduledProjectFiles?: (claim: WorkflowClaimForCoordination,
    copy: Parameters<import('./resolveWorkflowWorkspace').CopyScheduledProjectFiles>[0]) => ReturnType<import('./resolveWorkflowWorkspace').CopyScheduledProjectFiles>;
  cloneEnrolledRepository?: EnrolledWorkflowRepositoryClone;
  /** Project Open on this computer, for the claimed Run's requester. */
  openTriggeredRepository?: ReturnType<typeof import('./workflowMachineTransport').createWorkflowRunMachineTransport>['invokeProjectFilesSource'];
  restoreManagedWorkspaceSource?: import('./resolveWorkflowWorkspace').RestoreManagedWorkflowWorkspaceSource;
  openRunSandbox?: OpenWorkflowRunSandbox;
  resolveRequesterFolder?: import('./resolveWorkflowWorkspace').ResolveWorkflowRequesterFolder;
  /** Whether people the Account never let in can write this event's text, as its plugin declares. True when the plugin isn't here to say. */
  mayStrangersWriteEvent?: (eventRef: Readonly<{ pluginId: string; localId: string }>) => Promise<boolean>;
  /**
   * The SCM/worktree boundary reached through the daemon-applied plugin
   * runtime. Production omits it and uses the canonical owners; composed tests
   * that run outside a loaded daemon supply it, exactly as
   * `prepareAcceptedWorkspaceTarget` already allows for accepted targets.
   */
  workspaceScm?: Parameters<typeof createCoordinatorWorkspaceResolver>[0]['scm'];
  resolveCurrentWorkspaceRefs?: (signal?: AbortSignal) => Promise<readonly import('@happier-dev/protocol').WorkspaceRefV1[]>;
  readRepositoryWorkflow?: (input: Readonly<{ workflow: string; commit?: string;
    project: import('@happier-dev/protocol/workflows/workflowWorkspaceV1').WorkflowProjectTargetV1; signal?: AbortSignal }>) =>
      Promise<WorkflowRepositoryDefinitionGetResultV1>;
  readGithubPullRequestForAdmission?: typeof import('@/scm/hostingProviders/readGithubPullRequestForAdmission').readGithubPullRequestForAdmission;
  readGithubPullRequestChangedFilesForAdmission?: typeof import('@/scm/hostingProviders/readGithubPullRequestForAdmission').readGithubPullRequestChangedFilesForAdmission;
  /** The preview owner derives this occurrence's Workflow from current private template intent. */
  resolveDeploymentPreviewWorkflow?: (input: Readonly<{
    templateRef: Readonly<{ serverId: string; environmentId: string }>;
    expectedOwner?: import('@happier-dev/protocol/artifacts/artifactOwnerV1').ArtifactOwnerV1;
    event: ScmHostingPullRequestLifecycleV1; sourceEnrollment: AutomationEventAdmitDefinitionSelectorV1;
    expectedHeadSha?: string;
    runId: string; signal?: AbortSignal;
  }>) => Promise<Readonly<{ kind: 'available'; definition: WorkflowDefinitionV1 }>
    | Readonly<{ kind: 'skipped' | 'refused'; reason: string }>>;
  preparePullRequestPublication?: (publication: WorkflowPullRequestPublication, sendPending: boolean) => WorkflowPullRequestPublicationHandle;
  onCommittedTransition?: (transition: Readonly<{
    run: WorkflowRunSummaryV1;
    result: WorkflowCoordinatorResult;
    publishPullRequest?: () => Promise<void>;
    locatorRepair?: Readonly<{
      accepted: WorkflowAcceptedSnapshotV1;
      readOccurrences: () => Promise<string[]>;
      signal?: AbortSignal;
    }>;
    publicationRecovery?: true;
  }>) => Promise<WorkflowClaimFollowUps | void> | WorkflowClaimFollowUps | void;
  /** Why this Run's search for a moved control can't start, where that is known before the Run is settled. */
  readLocatorRepairSearchRefusal?: (accepted: WorkflowAcceptedSnapshotV1) => string | undefined;
  onReviewEntered?: (entry: WorkflowRunReviewEntry) => Promise<void> | void;
  storage?: StorageClient;
  homeReadConnection?: HomeReadConnection;
  admissionDrain?: DaemonAdmissionDrain;
}>): (claim: WorkflowClaimForCoordination) => Promise<WorkflowClaimCoordinationResult> {
  const baseStorage = params.storage ?? createWorkflowRunStorageClient({
    token: params.token, machineId: params.machineId, pressedRunId: params.execution.enrolledRunAdmission?.pressed?.runId,
  });
  const readRunReportPolicy = createSessionRunReportPolicyReader({
    serverId: params.execution.serverId, serverHttpBaseUrl: resolveServerHttpBaseUrl(), accountId: params.accountId,
    readCredentials: async () => params.execution.credentials,
    // This coordinator captures one admitted Account credential; it never follows ambient Account changes.
    isCurrent: () => params.execution.credentials.token === params.token,
  });
  // Scoped Workflow execution has no Continue path.
  const cannotBeContinued = params.execution.enrolledRunAdmission?.pressed !== undefined
    || readRestrictedMachineCredentialScope(params.token) !== undefined;
  const coordinate = async (claim: WorkflowClaimForCoordination, films: Set<Promise<void>>, cancellation?: Readonly<{
    snapshot: RunStorageSnapshot;
    originalFailure?: Pick<WorkflowCoordinatorResult, 'reason' | 'reasonMessage'>;
    pullRequestPublication?: WorkflowPullRequestPublicationHandle;
  }>): Promise<WorkflowClaimCoordinationResult> => {
    // Stop cancels leaf execution; the worker lifetime keeps storage available
    // until the coordinator has recorded the Run's terminal outcome.
    let durableStopStore: DurableWorkflowCoordinatorStore | undefined;
    const drain = params.admissionDrain;
    const stop = createWorkflowClaimStopBoundary(baseStorage, drain, claim.signal, () => durableStopStore);
    const { detachForStop } = stop;
    if (drain) claim = { ...claim, signal: stop.signal };
    try {
    const storage: StorageClient = { ...baseStorage, execute: (operation, options = {}) => {
      const signal = claim.storageSignal && options.signal
        ? AbortSignal.any([claim.storageSignal, options.signal]) : claim.storageSignal ?? options.signal;
      const send = () => stop.execute(operation, { ...options, ...(signal ? { signal } : {}) });
      // A terminal fact is an exact CAS over the settled outcome. Reconnect
      // resumes publication here, after the Action has returned its answer.
      return operation.operation === 'invocations.fact' && typeof operation.lifecycle === 'string'
        && isTerminalWorkflowInvocationLifecycleV1(operation.lifecycle)
        ? exchangeAfterHomeReconnect(params.homeReadConnection, signal, send)
        : readWorkflowRunStorageAfterReconnect(params.homeReadConnection, signal, operation, send);
    } };
    const restricted = claim.restrictedFirstStart;
    let admittedPullRequest: WorkflowPullRequestPublication['target'] | undefined;
    if (restricted && (restricted.runId !== claim.runId
      || restricted.automationRunId !== claim.runId || restricted.automationId !== claim.automationId
      || restricted.accountId !== params.accountId || !sameAutomationAccountContentIdentityV1(restricted.accountCurrentness, claim.accountCurrentness)
      || (claim.scopeSessionId != null && !isSessionNamedByHeldWorkflowStart(params.execution.credentials, claim.scopeSessionId))
      || claim.definitionEnvelope === undefined || claim.workflowResumeRequestedRevision !== undefined
      || claim.acceptedEnvelope !== undefined || claim.workflowSnapshot !== undefined || claim.loadedSnapshot !== undefined)) {
      return refuseWorkflowTriggerAdmission('content_unavailable');
    }
    const startAuthorization = restricted?.grant ? { restrictedRunGrant: restricted.grant }
      : claim.restrictedRunGrant ? { restrictedRunGrant: claim.restrictedRunGrant } : {};
    const initializeFreshRoot = async ({ accepted, encryption, revision, destinations, startsRunning,
      priorAlertProgress }: Readonly<{
        accepted: WorkflowAcceptedSnapshotV1;
        encryption: WorkflowRunEncryptionV1;
        revision: number;
        destinations: ReturnType<typeof deriveWorkflowDestinationsV1>['leaves'];
        startsRunning: boolean;
        priorAlertProgress?: Pick<WorkflowProgressEnvelopeV1, 'alertConditionStates' | 'alertHistoryUnknown'>;
      }>) => {
      const rootRecordId = randomUUID();
      const checkpoint = WorkflowCheckpointEnvelopeV1Schema.parse({
        kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence: '1',
        frontier: { nextBlockOrdinal: 0, paused: false },
        ...(accepted.workCapacityShareV1 === undefined ? {} : { workCapacityShareV1: accepted.workCapacityShareV1 }),
      });
      const rootProgress = WorkflowProgressEnvelopeV1Schema.parse({
        stepProgress: { completed: 0, skipped: 0, total: countWorkflowStepsV1(workflowDefinitionInvocationBlocksV1(accepted.authoredDefinition)), destinations },
        kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
        blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootRecordId,
        ...priorAlertProgress,
      });
      const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        ...sealMode(encryption), binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: claim.runId }, checkpoint,
      }));
      const publication = prepareWorkflowDestinationPublicationV1({
        ...sealMode(encryption), accountId: params.accountId, runId: claim.runId, progress: rootProgress,
      });
      const rootEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        ...sealMode(encryption),
        binding: { v: 1, purpose: 'invocation_progress', accountId: params.accountId, runId: claim.runId,
          recordId: rootRecordId, sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0' },
        progress: publication.progress,
      }));
      const initialized = asRecord(await storage.execute({ operation: 'initialize', runId: claim.runId,
        parentAttempt: claim.attempt, accountCurrentness: encryption.witness,
        expectedRevision: revision, checkpointEnvelope,
        rootInvocation: { id: rootRecordId, contentEnvelope: rootEnvelope, destinationWrites: publication.destinationWrites },
        ...startAuthorization,
        ...(startsRunning ? { rootLifecycle: 'running' } : {}),
      }, restricted && claim.signal ? { signal: claim.signal } : undefined));
      const run = WorkflowRunSummaryV1Reader.parse(initialized.run);
      const root = initialized.initialization === 'created' && initialized.rootInvocation !== undefined
        ? asRecord(initialized.rootInvocation) : undefined;
      const createdRoot = root ? {
        index: root.index,
        progress: rootProgress.stepProgress?.destinations
          ? { ...publication.progress, stepProgress: rootProgress.stepProgress }
          : publication.progress,
        parentRevision: run.revision,
      } : undefined;
      return { checkpoint, rootRecordId, run, createdRoot };
    };
    const claimEncryption = restricted ? undefined : await params.resolveAccountEncryption(claim.signal);
    // A held Run key opens its own Run, never the Account's saved definitions or triggers.
    const accountEncryption = claimEncryption && !('heldRun' in claimEncryption) ? claimEncryption : undefined;
    const accountWitness = restricted?.accountCurrentness ?? claimEncryption?.witness;
    if (!accountWitness) return refuseWorkflowTriggerAdmission('content_unavailable');
    // The claim owns this Run/attempt, not the Account-wide change cursor.
    // Unrelated publications can advance that cursor before we open content;
    // mode/key identity plus the storage and accepted-authority fences govern it.
    if (!sameAutomationAccountContentIdentityV1(accountWitness, claim.accountCurrentness)) {
      logger.debug('[WORKFLOW] Claim content identity unavailable before initialization', {
        runId: claim.runId, attempt: claim.attempt, stage: 'claim_content_identity', reason: 'content_unavailable',
        claimVersion: claim.accountCurrentness.version, currentVersion: accountWitness.version,
        modeMatches: accountWitness.mode === claim.accountCurrentness.mode,
        contentKeyMatches: accountWitness.contentKeyFingerprint === claim.accountCurrentness.contentKeyFingerprint,
      });
      return claim.definitionEnvelope === undefined
        ? { state: 'failed', reason: 'content_unavailable' }
        : refuseWorkflowTriggerAdmission('content_unavailable');
    }
    let resolvedAcceptedEnvelope = cancellation?.snapshot.acceptedEnvelope ?? claim.acceptedEnvelope;
    // A freshly resolved Automation snapshot already carries the Run's key
    // projection; its checkpoint, result and root do not exist yet.
    let resolvedSnapshot: RunStorageSnapshot | undefined;
    let createdAcceptedSnapshot: WorkflowAcceptedSnapshotV1 | undefined;
    let workspaceSource: import('@/workspaces/source/workspaceSource').WorkspaceSource | undefined;
    // Admission happens once. A reclaim/Continue uses the same immutable
    // snapshot and recipient key custody as a direct Run, not the live source.
    if (claim.definitionEnvelope !== undefined && resolvedAcceptedEnvelope === undefined) {
      const refuse = (stage: string, reason: string, blockId?: string, ownerDetails?: unknown, failure?: ActionExecuteFailure | null): WorkflowTriggerAdmissionRefusal => {
        const details = ownerDetails && typeof ownerDetails === 'object' && !Array.isArray(ownerDetails) ? asRecord(ownerDetails) : {};
        const nested = details.diagnostic && typeof details.diagnostic === 'object' && !Array.isArray(details.diagnostic)
          ? asRecord(details.diagnostic) : {};
        const platformReason = nested.platformReason ?? details.platformReason;
        const agentId = nested.agentId ?? details.agentId;
        const diagnostic = reason === 'target_unavailable'
          ? WorkflowTargetUnavailableDiagnosticV1Schema.safeParse({
            reason: nested.reason ?? details.reason,
            ...(platformReason === 'os' || platformReason === 'arch' ? { platformReason } : {}),
            ...(typeof agentId === 'string' && agentId ? { agentId } : {}),
            settingSource: nested.settingSource ?? details.settingSource,
            settingId: nested.settingId ?? details.settingId,
          }).data : undefined;
        const { settingSource, settingId, ...logDiagnostic } = diagnostic ?? {};
        logger.debug('[WORKFLOW] Trigger admission refused before initialization', {
          runId: claim.runId, automationId: claim.automationId, machineId: params.machineId,
          attempt: claim.attempt, stage, reason, ...(diagnostic === undefined ? {} : { diagnostic: logDiagnostic }),
        });
        return {
          ...refuseWorkflowTriggerAdmission(reason, blockId),
          ...(stage === 'preview_source' ? { stage } : {}),
          ...(diagnostic === undefined ? {} : { targetUnavailableReason: diagnostic.reason }),
          ...(diagnostic?.platformReason === undefined ? {} : { targetUnavailablePlatformReason: diagnostic.platformReason }),
          ...(diagnostic?.agentId === undefined ? {} : { targetUnavailableAgentId: diagnostic.agentId }),
          ...(diagnostic?.reason === 'agent_not_installed' && typeof details.errorCode === 'string'
            ? { agentInstallErrorCode: details.errorCode } : {}),
          ...(settingSource === undefined ? {} : { targetUnavailableSettingSource: settingSource }),
          ...(settingId === undefined ? {} : { targetUnavailableSettingId: settingId }),
          ...(failure?.errorCode === SAVED_CONTENT_AUTHORSHIP_REQUIRED || (failure?.errorCode === 'target_unavailable' && failure.error !== failure.errorCode) ? {
            message: failure.error,
            ...(failure.failureCause === undefined ? {} : { failureCause: failure.failureCause }),
          } : {}),
        };
      };
      const refuseSourceRead = (stage: string, error: unknown) => {
        claim.signal?.throwIfAborted();
        const thrown = error && typeof error === 'object' && !Array.isArray(error) ? asRecord(error) : {};
        const code = thrown.code;
        const known = code === 'source_unavailable' || code === 'content_unavailable' || code === 'target_unavailable'
          || code === SAVED_CONTENT_AUTHORSHIP_REQUIRED;
        const cause = known ? thrown.cause : error;
        if (cause !== undefined) logger.warnLocalFile('[WORKFLOW] A Run could not start', { runId: claim.runId, stage,
          cause: redactDoctorDiagnosticText(cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause)) });
        // Only a failed read of the Workflow itself says that the Workflow is unavailable.
        return refuse(stage, known ? code : stage === 'source' ? 'source_unavailable' : 'admission_unavailable',
          undefined, thrown.details, known ? parseActionExecuteFailure(error) : undefined);
      };
      if (!claim.automationId || !claim.automationCause) return refuse('claim', 'content_unavailable');
      const checkNowRequested = claim.subject?.subjectKind === AUTOMATION_CHECK_NOW_SUBJECT_KIND;
      const definitionEnvelope = claim.definitionEnvelope;
      let storedInput: unknown;
      try { storedInput = JSON.parse(definitionEnvelope); } catch { storedInput = null; }
      const frozen = createStoredReadSchema(AutomationRunExecutionInputV1Schema).safeParse(storedInput);
      if (!restricted && frozen.success && !sameStrictJsonValue(frozen.data.origin, toAutomationRunExecutionInputV1Origin(claim.automationCause))) {
        return refuse('definition_payload', 'content_unavailable');
      }
      const openedContent = await (async () => {
        if (restricted && restricted.mode !== 'plain') return { definition: restricted.definition, legacyTemplate: null,
          triggerEvidence: restricted.triggerEvidence, triggerDefinition: restricted.triggerDefinition };
        const contentEncryption = restricted?.mode === 'plain' && accountWitness.mode === 'plain' && accountWitness.contentKeyFingerprint === null
          ? { kind: 'available' as const, witness: { ...accountWitness, mode: 'plain' as const, contentKeyFingerprint: null } }
          : accountEncryption;
        if (!contentEncryption) return null;
        const inlineAction = claim.inlineAutomationAction;
        if (inlineAction) return {
          definition: {
            workspace: { directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 },
            executionTarget: { kind: 'session' },
            inlineDefinition: {
              version: 1, blocks: [{ kind: 'action', id: 'action', actionId: inlineAction.actionId,
                input: Object.fromEntries(Object.entries(inlineAction.input).map(([field, value]) =>
                  [field, { kind: 'literal', value }])) }],
            },
          },
          legacyTemplate: null,
          triggerEvidence: inlineAction.triggerEvidence,
          triggerDefinition: null,
        };
        const reader = createAutomationStoredContentReader(contentEncryption, claim.signal);
        try {
          const cause = claim.automationCause;
          const serviceFinding = cause?.kind === 'trigger' && cause.triggerKind === 'pluginEvent'
            && cause.evidence.eventRef.pluginId === DATABASE_FINDING_EVENT_REF.pluginId
            && cause.evidence.eventRef.localId === DATABASE_FINDING_EVENT_REF.localId
            && claim.automationEvidenceEnvelope != null
            ? await reader.openServiceDatabaseFinding(claim.automationEvidenceEnvelope, {
              accountId: params.accountId, triggerId: cause.triggerId, triggerRevision: cause.triggerRevision,
            }) : undefined;
          return {
            serviceFinding,
            definition: restricted?.definition ?? (frozen.success ? null : await reader.open(definitionEnvelope, 'automation_template_payload')),
            legacyTemplate: !restricted && frozen.success ? await reader.openLegacyTemplate(frozen.data.templateCiphertext) : null,
            triggerEvidence: serviceFinding !== undefined ? serviceFinding?.payload ?? null
              : claim.automationEvidenceEnvelope == null ? null
                : await reader.open(claim.automationEvidenceEnvelope, 'automation_trigger_evidence'),
            triggerDefinition: claim.triggerDefinitionEnvelope == null ? null
              : await reader.open(claim.triggerDefinitionEnvelope, 'automation_trigger_definition'),
          };
        } finally {
          reader.dispose();
        }
      })();
      claim.signal?.throwIfAborted();
      if (!openedContent) return refuse('definition_payload', 'content_unavailable');
      let definitionContent = openedContent.definition;
      if (frozen.success && !restricted) {
        // Unattended admission has Account custody only. In particular, a later
        // device Save cannot grant consent to open this Run's retained ciphertext.
        const template = openedContent.legacyTemplate;
        if (!template) return refuse('definition_payload', 'content_unavailable');
        const session = frozen.data.targetType === 'existing_session' && template.existingSessionId
          ? await params.execution.resolveExistingSessionConversation({ sessionId: template.existingSessionId,
            machineId: params.machineId, ...(claim.signal ? { signal: claim.signal } : {}) }) : null;
        const converted = convertLegacyAutomationRecipeToInlineWorkflowV1({
          legacyTemplate: { template, targetType: frozen.data.targetType }, machineId: params.machineId,
          ...(session ? { session: { project: { machineId: session.machineId, directory: session.directory },
            executionSelection: { ...session.runtimeSelection, ...(session.agentTarget ? { agentTarget: session.agentTarget } : {}) } } } : {}),
        });
        if (converted.kind !== 'available') return refuse('legacy_source', 'source_unavailable');
        const { machineId: _machineId, ...workspace } = converted.project;
        definitionContent = { workspace, executionTarget: converted.executionTarget, inlineDefinition: converted.definition };
      }
      // A frozen predecessor owns its exact source and has no mutable scope/ref.
      const scopeSessionId = frozen.success ? null : claim.scopeSessionId;
      // An admitted lifecycle occurrence owns its source independently of the habit's lifetime scope.
      const lifecycleCause = claim.automationCause.kind === 'trigger' && claim.automationCause.triggerKind === 'sessionLifecycle'
        ? claim.automationCause : undefined;
      const sourceSessionId = lifecycleCause?.evidence.sourceSessionId;
      if (lifecycleCause && !frozen.success && accountEncryption?.witness.mode === 'e2ee') {
        const openedTrigger = readAutomationTriggerDefinitionStoredPayloadV1({
          binding: { v: 1, automationId: claim.automationId, triggerId: lifecycleCause.triggerId,
            triggerRevision: lifecycleCause.triggerRevision, triggerKind: lifecycleCause.triggerKind },
          payload: openedContent.triggerDefinition,
        });
        if (openedTrigger.kind !== 'available') return refuse('trigger_definition', 'content_unavailable');
        const definition = AutomationSessionLifecycleTriggerSchema.safeParse(openedTrigger.definition);
        if (!definition.success || (definition.data.subject?.kind === 'session'
          && definition.data.subject.sessionId !== sourceSessionId)) {
          return refuse('trigger_definition', 'content_unavailable');
        }
      }
      const originSessionId = sourceSessionId ?? scopeSessionId ?? undefined;
      const storedDefinition = AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(definitionContent);
      const target = readTriggerTargetV1({ workflowDefinitionId: frozen.success ? null : claim.workflowDefinitionId,
        scopeSessionId }, definitionContent);
      if (target.kind !== 'available') return refuse('definition_payload', target.code);
      if (!storedDefinition.success) return refuse('definition_payload', 'source_unavailable');
      if (claim.requiresSealedReportOnly && storedDefinition.data.reportOnly !== true) {
        return refuse('definition_payload', 'session_trigger_project_mismatch');
      }
      const checkNow = checkNowRequested && !restricted && claim.automationCause.kind === 'manual'
        && target.target.kind === 'inline' && !storedDefinition.data.deploymentPreview
        ? selectWorkflowMetricCheckNow(target.target.definition) : undefined;
      if (checkNowRequested && !checkNow) return refuse('source', 'check_now_unsupported');
      const savedTestSelection = checkNow ? undefined : target.target.testSelection;
      let testSelectionRequest: WorkflowTestSelectionRequestV1 | undefined = savedTestSelection?.kind === 'exact'
        ? savedTestSelection : savedTestSelection?.kind === 'changed_files' ? { kind: 'changed_files', complete: false } : undefined;
      const actionEvidence = claim.automationCause.kind === 'trigger' && claim.automationCause.triggerKind === 'action'
        ? claim.automationCause.evidence : undefined;
      const workflowRef = target.target.kind === 'workflow' ? target.target.ref : null;
      if (claim.automationCause.kind === 'trigger') {
        const { triggerKind, evidence } = claim.automationCause;
        const refusal = readRepositoryWorkflowTriggerKindRefusalV1(workflowRef, {
          kind: triggerKind, eventRef: triggerKind === 'pluginEvent' && 'eventRef' in evidence ? evidence.eventRef : undefined,
        });
        if (refusal) return refuse('source', refusal);
      }
      const repositoryWorkflow = parseWorkflowDefinitionRefV1(workflowRef)?.kind === 'repo' ? workflowRef : null;
      if (repositoryWorkflow && restricted) return refuse('source', WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1);
      const workspaceServerId = params.execution.serverIdentityId ?? params.execution.serverId;
      const scheduled = claim.automationCause.kind === 'trigger' && claim.automationCause.triggerKind === 'schedule';
      const selectedSessionId = scheduled ? claim.admittedSelectedSessionId : undefined;
      if (scheduled && selectedSessionId !== storedDefinition.data.selectedSessionId) {
        return refuse('source', 'workflow_conversation_unavailable');
      }
      const checkoutRequiredMessage = 'This computer needs an unambiguous checkout of the Workflow’s Project. Open the Project on this computer and retry, or move the occurrence to another computer.';
      let storedWorkspace = storedDefinition.data.workspace;
      let repositoryWorkspaceRefs: Awaited<ReturnType<NonNullable<typeof params.resolveCurrentWorkspaceRefs>>> | undefined;
      if (repositoryWorkflow && scheduled) {
        try {
          repositoryWorkspaceRefs = await params.resolveCurrentWorkspaceRefs?.(claim.signal) ?? [];
        } catch {
          claim.signal?.throwIfAborted();
          return refuse('source', 'workspace_unavailable');
        }
        const checkout = resolveScheduledRepositoryWorkflowCheckoutV1(repositoryWorkspaceRefs, storedWorkspace, {
          serverId: workspaceServerId, machineId: params.machineId,
        });
        if (!checkout) return {
          ...refuse('source', WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1),
          message: checkoutRequiredMessage,
        };
        storedWorkspace = checkout;
      }
      const repositoryProject = repositoryWorkflow && storedWorkspace ? { ...storedWorkspace, machineId: params.machineId } : undefined;
      if (repositoryWorkflow && !usesExistingRepositoryWorkflowCheckoutV1(repositoryProject)) {
        return refuse('source', WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1);
      }
      let placementOrigin: WorkflowSessionConversation | undefined;
      if (selectedSessionId !== undefined) {
        if (restricted || !scopeSessionId || scopeSessionId === selectedSessionId || target.target.kind !== 'inline') {
          return refuse('source', 'workflow_conversation_unavailable');
        }
        try {
          placementOrigin = await params.execution.resolveExistingSessionConversation({
            sessionId: selectedSessionId, machineId: params.machineId, ...(claim.signal ? { signal: claim.signal } : {}),
          }) ?? undefined;
        } catch {
          claim.signal?.throwIfAborted();
          return refuse('source', 'workflow_conversation_unavailable');
        }
        claim.signal?.throwIfAborted();
        if (!placementOrigin) return refuse('source', 'workflow_conversation_unavailable');
        storedWorkspace = { directory: placementOrigin.directory };
      // The Home assigns a workspace-less Account lifecycle claim to the asking Session's Machine.
      } else if (!storedWorkspace && !restricted && !frozen.success && target.target.kind === 'workflow'
        && !scopeSessionId && lifecycleCause) {
        const { evidence } = lifecycleCause;
        let session: WorkflowSessionConversation | null;
        try {
          session = await params.execution.resolveExistingSessionConversation({
            sessionId: evidence.sourceSessionId, machineId: params.machineId,
            ...(claim.signal ? { signal: claim.signal } : {}),
          });
        } catch (error) {
          return refuseSourceRead('source', error);
        }
        claim.signal?.throwIfAborted();
        if (!session) return refuse('source', 'source_unavailable');
        if (evidence.event === 'userActionRequired' && evidence.sourceProjectId !== undefined
          && session.projectKey !== evidence.sourceProjectId) {
          return refuse('workspace', 'workspace_conflict');
        }
        placementOrigin = session;
      }
      const claimWorkspace: typeof storedDefinition.data.workspace = storedWorkspace ?? (
        placementOrigin ? { directory: placementOrigin.directory }
          : target.target.kind === 'workflow' && !scopeSessionId && actionEvidence?.machineId === params.machineId
            ? { directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } : undefined
      );
      if (!claimWorkspace) return refuse('definition_payload', 'source_unavailable');
      const confirmTeam = async (census: WorkflowRunRecipientCensusResponseV1 | undefined, workflowId: string | null) => {
        const visibleTeamId = await confirmWorkflowRunTeamV1({ census, workflowId, named: storedDefinition.data.visibleTeamId,
          ...(accountEncryption ? { isSharedWithTeam: openTriggerArtifactStore(params.execution.credentials, accountEncryption).isSharedWithTeam } : {}),
          ...(claim.signal ? { signal: claim.signal } : {}) });
        return visibleTeamId ? { visibleTeamId } : {};
      };
      const evidenceContent = openedContent.triggerEvidence;
      const pluginEvent = claim.automationCause.kind === 'trigger' && claim.automationCause.triggerKind === 'pluginEvent'
        ? AutomationRunPluginEventTriggerEvidenceV1Schema.safeParse(evidenceContent) : undefined;
      const occurrence = pluginEvent?.success === false
        ? AutomationPluginEventOccurrenceEvidenceV1Schema.safeParse(evidenceContent) : pluginEvent;
      const matchedOccurrence = occurrence?.success && matchesCauseEvidence(claim.automationCause, occurrence.data)
        ? occurrence.data : undefined;
      const cause = claim.automationCause;
      const savedTriggerPayload = openedContent.triggerDefinition;
      const openedPluginTrigger = !restricted || (savedTriggerPayload !== null && typeof savedTriggerPayload === 'object' && 'binding' in savedTriggerPayload)
        ? readBoundPluginEventTrigger(claim.automationId, cause, savedTriggerPayload) : undefined;
      const serviceFinding = 'serviceFinding' in openedContent ? openedContent.serviceFinding : undefined;
      let verifiedFindingTrigger: unknown;
      if (serviceFinding !== undefined && cause.kind === 'trigger' && cause.triggerKind === 'pluginEvent') {
        if (!serviceFinding || !pluginEvent?.success || !matchedOccurrence
          || matchedOccurrence.occurrenceId !== serviceFinding.findingId) {
          return refuse('trigger_evidence', 'database_finding_unreadable');
        }
        const trigger = openedPluginTrigger ?? readBoundPluginEventTrigger(claim.automationId, cause, savedTriggerPayload);
        if (trigger?.kind === 'bindingMismatch') return refuse('trigger_definition', 'database_finding_trigger_changed');
        const definition = trigger?.kind === 'available' ? AutomationEventTriggerDefinitionStoredPayloadV1Schema.safeParse(trigger.definition) : null;
        if (!definition?.success || definition.data.sourceInstanceId !== pluginEvent.data.sourceInstanceId) {
          return refuse('trigger_definition', 'database_finding_unreadable');
        }
        const payload = DatabaseFindingEventPayloadV1Schema.safeParse(matchedOccurrence.payload);
        const savedSource = DatabaseFindingEventSourceV1Schema.safeParse(definition.data.sourceConfig);
        if (!savedSource.success || !payload.success || pluginEvent.data.sourceContractVersion !== DATABASE_FINDING_SOURCE_CONTRACT_VERSION
          || databaseFindingEventOccurrenceId(payload.data.observation) !== serviceFinding.findingId
          || databaseFindingEventSourceInstanceId({ v: 1, ...(savedSource.data.subject ? { subject: payload.data.subject } : {}),
            sourceScope: payload.data.observation.sourceScope }) !== definition.data.sourceInstanceId) {
          return refuse('trigger_evidence', 'database_finding_unreadable');
        }
        if (!evaluateAutomationEventFilterResultV1(definition.data.filter, payload.data).matched) {
          return refuse('trigger_evidence', 'database_finding_filtered');
        }
        verifiedFindingTrigger = definition.data;
      }
      const isHomeMonitor = cause.kind === 'trigger' && cause.triggerKind === 'pluginEvent'
        && isHomeMonitorEventV1(cause.evidence.eventRef);
      const isHomeViewCheck = cause.kind === 'trigger' && cause.triggerKind === 'pluginEvent'
        && isHomeViewCheckReachedEventV1(cause.evidence.eventRef);
      // A Home event starts with the saved approvals and requires the Home's matched occurrence.
      const isHomeEvent = isHomeMonitor || isHomeViewCheck;
      if (isHomeEvent && !matchedOccurrence) return refuse('trigger_evidence', 'content_unavailable');
      const homeViewCrossing = isHomeViewCheck
        ? HomeViewCheckReachedEvidenceV1Schema.safeParse(matchedOccurrence?.payload) : undefined;
      if (homeViewCrossing?.success === false) return refuse('trigger_evidence', 'content_unavailable');
      let approvedRunCrypto: WorkflowRunEncryptionV1['runCrypto'] | undefined;
      let expectedHeadSha: string | undefined;
      let repositoryBaseCommit: string | undefined;
      let repositoryBaseBranch: string | undefined;
      const readRepositoryWorkflow = params.readRepositoryWorkflow;
      const project = repositoryProject && { machineId: repositoryProject.machineId, directory: repositoryProject.directory,
        workspaceRefId: repositoryProject.workspaceRefId };
      const ownerSchedule = params.machineOwnRuntime && cause.kind === 'trigger' && cause.triggerKind === 'schedule';
      let ownerPullRequest = false;
      const repositorySources = new Map<string, Promise<WorkflowResolvedRepositoryDefinitionV1 & { savedBy?: WorkflowDefinitionSavedByV1 }>>();
      const readRepository = (workflow: string) => {
        let opened = repositorySources.get(workflow);
        if (!opened) {
          opened = (async () => {
            if (!readRepositoryWorkflow || !project) throw Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
            const file = await readRepositoryWorkflow({ workflow, commit: repositoryBaseCommit, project, signal: claim.signal });
            if (file.consent !== 'trusted') throw Object.assign(new Error('approval_required'), { code: 'approval_required' });
            const resolved = projectWorkflowRepositoryDefinitionV1(repositoryBaseBranch === undefined ? file : { ...file, branch: repositoryBaseBranch });
            return ownerSchedule || ownerPullRequest ? { ...resolved, savedBy: { kind: 'person' as const, accountId: params.accountId } } : resolved;
          })();
          repositorySources.set(workflow, opened);
        }
        return opened;
      };
      const refuseRepositorySource = (error: unknown) => {
        claim.signal?.throwIfAborted();
        return refuse('source', readActionErrorCodeV1(error) ?? 'source_unavailable', undefined,
          error instanceof Error && 'details' in error ? error.details : parseActionExecuteFailure(error)?.details);
      };
      let admissionRevision = claim.expectedRevision;
      if (cause.kind === 'trigger' && cause.triggerKind === 'pluginEvent') {
        // The daemon starts without loading any plugin's code; only an event-started Run needs these.
        const { GITHUB_AUTOMATION_EVENT_LOCAL_IDS, readGithubPullRequestChecksHead,
          parseGithubRepositorySourceConfig } = await import('@happier-dev/plugins-scm-github/daemon');
        const payload = matchedOccurrence?.payload;
        const prPayload = isWorkflowJsonObject(payload) ? payload.pullRequest : undefined;
        const id = cause.evidence.eventRef.localId;
        // These lifecycle and legacy IDs are shared by the bundled forges.
        const knownPrEvent = id === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle
          || id === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestOpened
          || id === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestMerged;
        const checksEvent = isGithubChecksEventV1(cause.evidence.eventRef);
        if (knownPrEvent || checksEvent || prPayload !== undefined) {
          const pr = ScmHostingPullRequestLifecycleV1Schema.safeParse(prPayload);
          const checks = checksEvent && isWorkflowJsonObject(payload) ? readGithubPullRequestChecksHead(id, payload.checks) : null;
          // Somebody with write access made a merge, so its author no longer controls what the commit holds:
          // it runs on that commit without a review. Every forge says it the same way: merged, and this commit.
          const mergeCommit = pr.success ? (pr.data.action === 'merged' ? pr.data.mergeCommitSha : undefined)
            : id === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestMerged && isWorkflowJsonObject(prPayload) ? prPayload.mergeCommitSha : undefined;
          const mergeOid = ScmCommitOidSchema.safeParse(mergeCommit);
          const mergeCommitSha = mergeOid.success ? mergeOid.data : null;
          const missingGithubMergeCommit = cause.evidence.eventRef.pluginId === GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId
            && (id === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestMerged || (pr.success && pr.data.action === 'merged'))
            && mergeCommitSha === null;
          if (repositoryWorkflow) {
            const target = TriagePullRequestReviewTargetV1Schema.safeParse(isWorkflowJsonObject(payload) ? payload.reviewTarget : undefined);
            const comparison = target.success ? target.data.comparisonSource : undefined;
            const base = ScmCommitOidSchema.safeParse(comparison?.kind === 'pullRequest' ? comparison.locator.baseOid : undefined);
            if (!base.success || !pr.success || !target.success || comparison?.kind !== 'pullRequest'
              || target.data.occurrenceNativeRevision !== pr.data.headSha || comparison.locator.headOid !== pr.data.headSha) {
              return refuse('source', 'source_unavailable');
            }
            repositoryBaseCommit = base.data;
            repositoryBaseBranch = pr.data.baseRef;
            // Do not request permission to run a head until its suite has been admitted.
            try {
              await readRepository(repositoryWorkflow);
            } catch (error) {
              return refuseRepositorySource(error);
            }
          }
          const repository = isWorkflowJsonObject(payload) ? payload.repository : undefined;
          const admissionFacts = WorkflowPrAdmissionReviewFactsV1Schema.safeParse(checksEvent ? {
            occurrenceKey: cause.occurrenceKey, headSha: checks?.headSha, number: checks?.pullRequestNumber,
            repository: isWorkflowJsonObject(repository) ? repository.nameWithOwner : undefined,
          } : mergeCommitSha ? {
            occurrenceKey: cause.occurrenceKey, headSha: mergeCommitSha,
            number: isWorkflowJsonObject(prPayload) ? prPayload.number : undefined,
            repository: isWorkflowJsonObject(repository) ? repository.nameWithOwner : undefined,
          } : pr.success ? {
            occurrenceKey: cause.occurrenceKey, headSha: pr.data.headSha, repository: pr.data.baseRepository.repository,
            number: pr.data.number, author: pr.data.author.login ?? pr.data.author.id,
          } : null);
          const options = claim.signal ? { signal: claim.signal } : undefined;
          const claimIdentity = { runId: claim.runId, parentAttempt: claim.attempt,
            expectedRevision: claim.expectedRevision, occurrenceKey: cause.occurrenceKey };
          const refuseMissingPullRequestHead = async () => {
            if (restricted) await storage.execute({ operation: 'invocations.record_admission',
              ...claimIdentity, ...startAuthorization, accountCurrentness: accountWitness,
              decision: WORKFLOW_PR_HEAD_UNAVAILABLE_V1,
            }, options);
            return refuse('pull_request_admission', WORKFLOW_PR_HEAD_UNAVAILABLE_V1);
          };
          if (missingGithubMergeCommit || !admissionFacts.success) return await refuseMissingPullRequestHead();
          const { headSha } = admissionFacts.data;
          const invocationId = workflowAdmissionReviewIdV1(claim.runId);
          const binding = { v: 1 as const, purpose: 'invocation_progress' as const, accountId: params.accountId,
            runId: claim.runId, recordId: invocationId, ...WORKFLOW_ADMISSION_REVIEW_SLOT_V1 };
          const privateKey = restricted && restricted.mode !== 'plain' ? { mode: 'e2ee' as const, runDataKey: restricted.runDataKey } : undefined;
          const recorded = restricted
            ? asRecord(await storage.execute({ operation: 'invocations.read_admission', ...claimIdentity, ...startAuthorization }, options))
            : await storage.execute({ operation: 'invocations.get', runId: claim.runId, invocationId }, options)
              .then(asRecord, error => {
                if (readAxiosResponseErrorCode(error) === 'run_not_found') return null;
                throw error;
              });
          // Pull request lifecycle events from forks or unknown origins need the person's review.
          const needsReview = !mergeCommitSha && !checksEvent && (!pr.success
            || !sameScmHostingRepositoryIdentity(pr.data.headRepository, pr.data.baseRepository));
          const shouldConfirmHead = !recorded?.invocation && !needsReview && params.readGithubPullRequestForAdmission !== undefined;
          const shouldReadChangedFiles = savedTestSelection?.kind === 'changed_files';
          const githubEvent = cause.evidence.eventRef.pluginId === GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId;
          const preferredAccount = githubEvent ? await readTriggerGithubAccount(openedPluginTrigger) : undefined;
          const accountSelection = preferredAccount ? { account: preferredAccount, operationId: claim.runId } : undefined;
          let githubRepository: ScmHostingRepositoryIdentityV1<'github'> | null = null;
          if (!restricted && (shouldConfirmHead || shouldReadChangedFiles) && openedPluginTrigger?.kind === 'available'
            && githubEvent) {
            try {
              const sourceConfig = asRecord(asRecord(openedPluginTrigger.definition).sourceConfig);
              const repository = parseGithubRepositorySourceConfig(sourceConfig.repository).nameWithOwner;
              githubRepository = normalizeScmHostingRepositoryIdentity({ kind: 'github', deployment: 'https://github.com', repository });
            } catch {
              if (shouldConfirmHead) return refuse('trigger_definition', 'content_unavailable');
            }
            if (shouldConfirmHead && !githubRepository) return await refuseMissingPullRequestHead();
          }
          if (recorded?.invocation) {
            const invocation = asRecord(recorded.invocation);
            const row = WorkflowRunInvocationIndexV1Reader.parse(invocation.index);
            if (row.id !== invocationId || row.runId !== claim.runId || typeof invocation.contentEnvelope !== 'string')
              return refuse('pull_request_admission', 'content_unavailable');
            let encryption: WorkflowRunEncryptionV1;
            if (privateKey) {
              encryption = { witness: accountWitness, runCrypto: privateKey };
            } else {
              if (!accountEncryption) return refuse('pull_request_admission', 'content_unavailable');
              const census = WorkflowRunRecipientCensusResponseV1Schema.parse(recorded.keyCensus);
              if (census.runId !== claim.runId || census.ownerAccountId !== params.accountId)
                return refuse('pull_request_admission', 'content_unavailable');
              const key = await resolveWorkflowRunDataKeyV1({ encryption: accountEncryption, census, accountMadeOnly: true });
              if (key.kind !== 'available') return refuse('pull_request_admission', key.reason);
              encryption = key.encryption;
            }
            const opened = openWorkflowProgressStoredEnvelopeV1({ ...openMode(encryption), binding,
              envelope: parseWorkflowStoredContentEnvelopeV1(invocation.contentEnvelope) });
            if (opened.kind !== 'available') return refuse('pull_request_admission', 'content_unavailable');
            const facts = WorkflowPrAdmissionReviewFactsV1Schema.safeParse(opened.content.input);
            if (!facts.success || facts.data.occurrenceKey !== cause.occurrenceKey || facts.data.headSha !== headSha)
              return refuse('pull_request_admission', 'content_unavailable');
            if (row.lifecycle === 'waiting_for_review') return { state: 'waiting_for_review' };
            if (row.lifecycle !== 'completed') return refuse('pull_request_admission', 'ineligible_state');
            // The Home can't reopen a completed row, so one without the person's kept decision ends the start.
            if (opened.content.review && !isWorkflowHoldAnsweredV1(opened.content.review))
              return refuse('pull_request_admission', 'content_unavailable');
            approvedRunCrypto = encryption.runCrypto;
            expectedHeadSha = facts.data.headSha.toLowerCase();
          } else {
            let park = needsReview;
            let checksAllowAutomaticLocatorRepair = false;
            if (shouldConfirmHead && githubRepository && params.readGithubPullRequestForAdmission) {
              const current = await params.readGithubPullRequestForAdmission({
                repository: githubRepository, number: admissionFacts.data.number,
                ...(accountSelection ? { accountSelection } : {}), ...(claim.signal ? { signal: claim.signal } : {}),
              }).catch(() => {
                claim.signal?.throwIfAborted();
                return null;
              });
              claim.signal?.throwIfAborted();
              if (current === null) {
                park = !checksEvent;
              } else if (current !== undefined) {
                const commitMatches = mergeCommitSha
                  ? current.state === 'merged' && current.mergeCommitSha?.toLowerCase() === headSha.toLowerCase()
                  : current.headSha?.toLowerCase() === headSha.toLowerCase();
                if (!commitMatches) return await refuseMissingPullRequestHead();
                if (checksEvent) {
                  checksAllowAutomaticLocatorRepair = current.isCrossRepository === false;
                } else {
                  park = !mergeCommitSha && current.isCrossRepository !== false;
                }
              }
            }
            const census = !restricted && accountWitness.mode === 'e2ee'
              ? WorkflowRunRecipientCensusResponseV1Schema.parse(await storage.execute({ operation: 'run-key.census', runId: claim.runId }, options))
              : undefined;
            let prepared;
            try {
              prepared = restricted && restricted.mode !== 'plain' && privateKey ? { runCrypto: privateKey, recipientKeyEnvelopes: restricted.recipientKeyEnvelopes }
                : accountEncryption ? await prepareWorkflowRunDataKeyV1({ accountId: params.accountId, encryption: accountEncryption,
                  ...(census ? { census } : {}), ...await confirmTeam(census, claim.workflowDefinitionId ?? null),
                  homeId: params.execution.serverIdentityId, randomBytes: getRandomBytes }) : null;
            } catch (error) {
              claim.signal?.throwIfAborted();
              if (!(error instanceof AccountRecipientKeyUnavailableError)) throw error;
              return { state: 'failed', reason: error.code, preInitializationFailure: true, recipientReason: error.reason };
            }
            if (!prepared) return refuse('pull_request_admission', 'content_unavailable');
            const progress: WorkflowProgressEnvelopeV1 = {
              kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: binding.attempt,
              invocationPath: { blockId: WORKFLOW_PR_ADMISSION_REVIEW_BLOCK_V1, scope: [] },
              logicalInvocationRecordId: invocationId,
              wait: { waitKind: WORKFLOW_PR_ADMISSION_REVIEW_BLOCK_V1 },
              input: checksEvent
                ? { ...admissionFacts.data, automaticLocatorRepair: checksAllowAutomaticLocatorRepair }
                : admissionFacts.data,
              // Retain that the hold needs the person's answer in the same content as the eventual decision.
              ...(park ? { review: {} } : {}),
            };
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
              ...sealMode({ witness: accountWitness, runCrypto: prepared.runCrypto }), binding, progress,
            }));
            const held = asRecord(await storage.execute({ operation: 'invocations.record_admission',
              ...claimIdentity, ...startAuthorization, accountCurrentness: accountWitness,
              decision: park ? 'waiting_for_review' : 'admitted', contentEnvelope, recipientKeyEnvelopes: prepared.recipientKeyEnvelopes,
            }, options));
            admissionRevision = WorkflowRunSummaryV1Schema.shape.revision.parse(held.revision);
            if (park) {
              try {
                await params.onReviewEntered?.({ runId: claim.runId, review: { invocationId, attempt: binding.attempt } });
              }
              catch (error) { logger.warnLocalFile('[WORKFLOW] Admission review notification failed', { runId: claim.runId, error }); }
              return { state: 'waiting_for_review', parkRevision: admissionRevision };
            }
            approvedRunCrypto = prepared.runCrypto;
            expectedHeadSha = headSha.toLowerCase();
          }
          if (githubRepository && shouldReadChangedFiles
            && params.readGithubPullRequestChangedFilesForAdmission) {
            const comparisonHead = mergeCommitSha ? (pr.success ? pr.data.headSha : undefined) : expectedHeadSha;
            if (comparisonHead) {
              const inventory = await params.readGithubPullRequestChangedFilesForAdmission({
                repository: githubRepository, number: admissionFacts.data.number, headSha: comparisonHead,
                ...(accountSelection ? { accountSelection } : {}), ...(claim.signal ? { signal: claim.signal } : {}),
              }).catch(() => {
                claim.signal?.throwIfAborted();
                return undefined;
              });
              claim.signal?.throwIfAborted();
              if (inventory?.complete) testSelectionRequest = {
                kind: 'changed_files', complete: true, paths: [...inventory.paths],
              };
            }
          }
          if (githubEvent) {
            // Any fork review has released this exact occurrence and head. A merge already names
            // the landed commit, and the repository Workflow still comes from the approved base.
            ownerPullRequest = params.machineOwnRuntime === true && repositoryBaseCommit !== undefined
              && (id === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle
                || id === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestOpened);
            admittedPullRequest = {
              repository: admissionFacts.data.repository, number: admissionFacts.data.number, headSha: expectedHeadSha,
              ...(preferredAccount ? { preferredAccount } : {}),
            };
          }
        }
      }
      const pluginEventOccurrence = matchedOccurrence
        ? { event: matchedOccurrence.eventRef, payload: matchedOccurrence.payload } : undefined;
      const subject = matchedOccurrence && readAdmittedEventTriageEntryV1({
        pluginId: matchedOccurrence.eventRef.pluginId,
        payload: matchedOccurrence.payload,
        subjects: pluginEvent?.success ? pluginEvent.data.subjectContexts ?? [] : [],
      });
      // Enrollments saved while only the Home kept the Environment still name it in their stored source.
      const savedPreview: typeof storedDefinition.data.deploymentPreview = storedDefinition.data.deploymentPreview
        ?? (target.target.kind === 'inline' ? readPreviewEnrollmentSourceV1(target.target.definition) : undefined);
      let source: WorkflowTriggerClaimSource | null;
      try {
        if (repositoryWorkflow) {
          source = await readRepository(repositoryWorkflow);
        } else if (restricted) {
          if (savedPreview) return refuse('source', 'source_unavailable');
          source = readArmedWorkflowClaimSource(target.target, restricted.workflowCopy);
          if (!source) return refuse('source', WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1);
        } else if (savedPreview) {
          const encrypted = accountEncryption?.witness.mode !== 'plain';
          if (encrypted && !savedPreview.owner) return refuse('preview_source', WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1);
          if (!params.resolveDeploymentPreviewWorkflow) return refuse('preview_source', 'source_unavailable');
          const payload = matchedOccurrence?.payload;
          const event = ScmHostingPullRequestLifecycleV1Schema.safeParse(isWorkflowJsonObject(payload) ? payload.pullRequest : undefined);
          const cause = claim.automationCause;
          if (!event.success || cause.kind !== 'trigger' || cause.triggerKind !== 'pluginEvent')
            return refuse('preview_source', 'invalid_input');
          const sourceEnrollment = AutomationEventAdmitDefinitionSelectorV1Schema.safeParse({ automationId: claim.automationId,
            triggerId: cause.triggerId, triggerRevision: cause.triggerRevision, sourceSelectorId: cause.evidence.sourceSelectorId });
          if (!sourceEnrollment.success) return refuse('preview_source', 'invalid_input');
          const preview = await params.resolveDeploymentPreviewWorkflow({
            templateRef: { serverId: savedPreview.serverId, environmentId: savedPreview.environmentId },
            ...(encrypted ? { expectedOwner: savedPreview.owner } : {}), event: event.data, sourceEnrollment: sourceEnrollment.data,
            ...(expectedHeadSha === undefined ? {} : { expectedHeadSha }),
            runId: claim.runId, ...(claim.signal ? { signal: claim.signal } : {}),
          });
          if (preview.kind !== 'available') {
            if (preview.kind === 'skipped') return { state: 'skipped', reason: preview.reason, admission: 'refused' };
            return refuse('preview_source', preview.reason);
          }
          source = { kind: 'inline', definition: preview.definition };
        } else {
          source = accountEncryption ? await resolveWorkflowTriggerClaimSource({
            target: target.target, expectedOwner: target.expectedOwner, credentials: params.execution.credentials, encryption: accountEncryption,
            ...(pluginEventOccurrence ? { event: pluginEventOccurrence.event } : {}),
            ...(claim.signal ? { signal: claim.signal } : {}),
          }) : null;
        }
      } catch (error) {
        claim.signal?.throwIfAborted();
        const previewFailure = savedPreview ? parseActionExecuteFailure(error) : null;
        if (previewFailure) return refuse('preview_source', previewFailure.errorCode, undefined, previewFailure.details, previewFailure);
        return repositoryWorkflow
          ? refuseRepositorySource(error)
          : refuseSourceRead('source', error);
      }
      if (!source || claim.causeWorkDepth === undefined
        || !Number.isSafeInteger(claim.causeWorkDepth) || claim.causeWorkDepth < 0) {
        return refuse('source', 'source_unavailable');
      }
      const homeViewCheck = source.definition.homeViewCheck;
      if (homeViewCrossing?.success) {
        const crossing = homeViewCrossing.data;
        if (!homeViewCheck || homeViewCheck.automationId !== crossing.automationId || homeViewCheck.triggerId !== crossing.triggerId) {
          return refuse('trigger_evidence', HOME_VIEW_CHECK_BINDING_MISMATCH_V1);
        }
      }
      const spendingLimit = cause.kind === 'trigger' && (cause.triggerKind === 'schedule' || (isHomeViewCheck && scopeSessionId == null))
        ? storedDefinition.data.spendingLimits?.[cause.triggerId] : undefined;
      if (spendingLimit !== undefined) {
        const nowMs = Date.now();
        const decision = await scheduledWorkSpendingLimitUsageActions.checkWorkSpendingLimitV1({
          limit: spendingLimit, nowMs, requester: { serverId: workspaceServerId, accountId: params.accountId },
          scheduleClaim: { runId: claim.runId, readUsage: dateRange => storage.execute({ operation: 'usage.spending',
            runId: claim.runId, parentAttempt: claim.attempt, dateRange }, { signal: claim.signal }) },
        }, { signal: claim.signal });
        if (decision.status === 'reached' && decision.response === 'pause') {
          const period = resolveWorkSpendingLimitPeriodV1(spendingLimit, nowMs);
          if (period) return { state: 'skipped', reason: WORK_SPENDING_LIMIT_REACHED_V1, admission: 'refused',
            spendingLimitPausedUntil: period.endMs };
        }
      }
      const deploymentOccurrence = resolveDeploymentTriggerOccurrence({ cause: claim.automationCause,
        evidence: evidenceContent, triggers: storedDefinition.data.deploymentTriggers });
      if (deploymentOccurrence.kind === 'refused') return refuse('deployment_occurrence', deploymentOccurrence.code);
      if (deploymentOccurrence.kind === 'skipped') return { state: 'skipped', reason: 'filtered', admission: 'refused' };
      if (restricted && deploymentOccurrence.kind === 'available') return refuse('deployment_occurrence', 'source_unavailable');
      const prepareClaimWorkspace = async () => {
        let workspaceRefs: readonly import('@happier-dev/protocol').WorkspaceRefV1[] = [];
        let workspace = claimWorkspace;
        if (restricted && workspace.sessionPlacement?.kind === 'in_place') return { ok: false, code: 'workspace_unavailable' } as const;
        // A preset runs on the computer made for this claim. Its source Project belongs to another computer.
        const onPreset = workspace.sessionPlacement?.kind === 'preset';
        // A Restricted computer also can't open the person's list of Projects.
        const usesClaimWorkspaceRef = !onPreset && !restricted && Boolean(workspace.workspaceRefId);
        if (usesClaimWorkspaceRef || workspace.sessionPlacement?.kind === 'in_place') {
          try {
            workspaceRefs = repositoryWorkspaceRefs ?? await params.resolveCurrentWorkspaceRefs?.(claim.signal) ?? [];
          } catch {
            claim.signal?.throwIfAborted();
            return { ok: false, code: 'workspace_unavailable' } as const;
          }
        }
        // Repository Workflows already selected a checkout to read their definition.
        if (scheduled && !repositoryWorkflow && usesClaimWorkspaceRef) {
          const checkout = resolveScheduledRepositoryWorkflowCheckoutV1(workspaceRefs, workspace, {
            serverId: workspaceServerId, machineId: params.machineId,
          }, { repositoryWorkflow: false });
          if (!checkout) return { ok: false, code: WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1, message: checkoutRequiredMessage } as const;
          workspace = checkout;
        }
        const { directory, sessionPlacement, workspaceRefId } = workspace;
        // Setup may have been what makes this folder. No step will look for it.
        const unused = claim.creationSetupFailure === undefined ? undefined
          : { definition: { ...source.definition, blocks: [] }, pathIsDirectory: async () => true, inspectLocation: async () => null };
        const copyScheduledProjectFiles = params.copyScheduledProjectFiles;
        const readPresetProjectFiles = async (presetId: string) => {
          const credentials = params.execution.credentials;
          const serverHttpBaseUrl = resolveServerHttpBaseUrl();
          const reads = await readManagedMachineReads({ credentials, serverHttpBaseUrl, homeId: workspaceServerId,
            enrolledMachineId: params.machineId, signal: claim.signal });
          const read = reads.find(candidate => isManagedOpaquePresetReadV1(candidate) && candidate.machine.preset.id === presetId);
          if (!read) return undefined;
          const opened = await createManagedPresetHydrator({ credentials, serverUrl: serverHttpBaseUrl })
            .openReadWithPresetFiles(read, claim.signal);
          return opened.presetProjectFiles;
        };
        let presetClaim: { projectFiles?: SessionProjectFilesV1 } | undefined;
        if (sessionPlacement?.kind === 'preset' && !unused) {
          presetClaim = {};
          if (accountEncryption && sessionPlacement.projectFiles === undefined) {
            try {
              presetClaim.projectFiles = await readPresetProjectFiles(sessionPlacement.presetId);
            } catch {
              claim.signal?.throwIfAborted();
              // Older claims can open their authored directory without access to the preset's private defaults.
            }
          }
        }
        const { openTriggeredRepository, cloneEnrolledRepository } = params;
        const executionTarget = { serverId: workspaceServerId, machineId: params.machineId };
        const poolProject = sessionPlacement?.kind === 'pool' ? placeWorkflowPoolRunV1(executionTarget, sessionPlacement) : undefined;
        let projectTarget = poolProject && unused === undefined ? poolProject
          : { machineId: params.machineId, directory: onPreset && unused ? WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 : directory,
            ...(usesClaimWorkspaceRef && workspaceRefId ? { workspaceRefId } : {}),
            ...(sessionPlacement && sessionPlacement.kind !== 'pool' && unused === undefined ? { sessionPlacement } : {}) };
        const repositoryFiles = sessionPlacement?.kind === 'preset' ? sessionPlacement.projectFiles ?? presetClaim?.projectFiles
          : sessionPlacement?.kind === 'pool' && (cause.kind === 'trigger' || cause.kind === 'manual') ? sessionPlacement.projectFiles : undefined;
        // A named repository is opened once on the enrolled computer for the whole Run.
        // The attempt names the folder: a claim that ended before its Run was accepted leaves an unfinished one behind.
        const projectFiles = workflowRunRepositoryFiles(repositoryFiles);
        if (!unused && projectFiles) {
          const signal = claim.signal ?? new AbortController().signal;
          const openRepository = openTriggeredRepository
            ? { invokeReviewedChild: (child: Parameters<typeof openTriggeredRepository>[0]) => openTriggeredRepository(child, signal) }
            : cloneEnrolledRepository ? { cloneEnrolledRepository } : undefined;
          if (openRepository) {
            const files = await prepareWorkflowRunRepository({ ...openRepository,
              projectFiles, executionTarget, runId: claim.runId, attempt: claim.attempt, signal });
            if (!files.ok) return { ok: false, code: files.errorCode, message: files.error } as const;
            projectTarget = { machineId: executionTarget.machineId, directory: files.directory,
              sessionPlacement: { kind: 'machine', target: executionTarget, projectFiles: { kind: 'none' } } };
          }
        }
        return await (params.prepareAcceptedWorkspaceTarget ?? prepareWorkflowAcceptedWorkspaceTarget)({
          projectTarget,
          ...(presetClaim ? { presetClaim } : {}),
          executionTargetKind: storedDefinition.data.executionTarget.kind,
          definition: source.definition,
          currentServerId: workspaceServerId,
          currentServerProfileId: params.execution.serverId,
          accountId: params.accountId,
          restoreManagedWorkspaceSource: restricted ? undefined : params.restoreManagedWorkspaceSource,
          signal: claim.signal,
          ...(copyScheduledProjectFiles && canCopyWorkflowProjectFilesForCauseV1({
            causeKind: claim.automationCause?.kind,
            triggerKind: claim.automationCause?.kind === 'trigger' ? claim.automationCause.triggerKind : undefined,
            invokedByOwner: claim.invokedByOwner,
            restricted: restricted !== undefined,
          }) ? {
              copyScheduledProjectFiles: (copy: Parameters<import('./resolveWorkflowWorkspace').CopyScheduledProjectFiles>[0]) => copyScheduledProjectFiles(claim, copy),
            } : {}),
          ...(params.resolveRequesterFolder ? { resolveRequesterFolder: params.resolveRequesterFolder } : {}),
          resolveWorkspaceRef: (workspaceRefId) => resolveWorkspaceRefById(workspaceRefs, workspaceRefId, workspaceServerId),
          ...unused,
        });
      };
      // The signed project may use a home alias. Fingerprint the same canonical
      // project that execution receives, without creating any Run-owned worktree.
      const fingerprintWorkspace = originSessionId && source.definition.inputs.some((input) => input.name === 'diffFingerprint')
        ? await prepareClaimWorkspace() : undefined;
      const refuseWorkspace = (failure: Extract<Awaited<ReturnType<typeof prepareClaimWorkspace>>, { ok: false }>) => ({
        ...refuse('workspace', failure.code),
        ...('message' in failure ? { message: failure.message } : {}),
      });
      if (fingerprintWorkspace?.ok === false) return refuseWorkspace(fingerprintWorkspace);
      const fingerprint = fingerprintWorkspace?.ok ? await (async () => {
        const read = () => readWorktreeChangeFingerprint(fingerprintWorkspace.workspaceTarget.project.directory);
        return fingerprintWorkspace.workspaceSource ? await runWithWorkspaceSourceDemand(fingerprintWorkspace.workspaceSource, read) : await read();
      })() : undefined;
      claim.signal?.throwIfAborted();
      const diffFingerprint = fingerprint?.kind === 'available' ? fingerprint.fingerprint : undefined;
      let inputs: ReturnType<typeof bindAutomationWorkflowInputsWithProvenance>['inputs'];
      let evidenceInputNames: ReturnType<typeof bindAutomationWorkflowInputsWithProvenance>['evidenceInputNames'];
      try {
        const { occurrenceEvidence, hostFacts } = resolveAutomationWorkflowOccurrenceInputSources({
          automationId: claim.automationId, cause: claim.automationCause, openedEvidence: evidenceContent,
          ...(diffFingerprint === undefined ? {} : { diffFingerprint }),
          ...(matchedOccurrence ? {
            matchedPluginEvent: matchedOccurrence,
            admittedPluginTrigger: openedPluginTrigger,
            roleOverrides: storedDefinition.data.roleOverrides,
          } : {}),
        });
        const projectedHostFacts = { ...hostFacts, ...(deploymentOccurrence.kind === 'available' ? {
          sha: deploymentOccurrence.occurrence.sha, requestKey: deploymentOccurrence.occurrence.requestKey,
        } : {}), ...(expectedHeadSha === undefined ? {} : { expectedHeadSha }) };
        const occurrenceSeed = WorkflowResolvedInputsV1Schema.parse({ ...occurrenceEvidence, ...projectedHostFacts });
        const calendarInputTime = readAutomationCalendarInputTime(cause);
        ({ inputs, evidenceInputNames } = bindAutomationWorkflowInputsWithProvenance({
          definition: source.definition, evidence: occurrenceSeed, hostFacts: projectedHostFacts,
          constants: storedDefinition.data.inputs,
          ...(calendarInputTime !== undefined && claim.admittedScheduleTimezone !== undefined
            ? { admittedSchedule: { at: calendarInputTime, timeZone: claim.admittedScheduleTimezone } }
            : {}),
        }));
        if (source.definition.starterOrigin === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN
          && (homeViewCrossing?.success || cause.kind === 'trigger' && cause.triggerKind === 'schedule')) {
          inputs = resolveWorkflowRunStartInputsV1(source.definition, inputs, 'trigger');
        }
      } catch (error) {
        return refuse('inputs', error instanceof WorkflowInputResolutionError ? error.code
          : error instanceof WorkflowInputErrorV1 ? 'invalid_input' : 'content_unavailable');
      }
      const workspace = fingerprintWorkspace ?? await prepareClaimWorkspace();
      if (!workspace.ok) return refuseWorkspace(workspace);
      workspaceSource = workspace.workspaceSource;
      if (!params.resolveMaterializationHost) return refuse('materialization_host', 'target_unavailable', undefined,
        { reason: 'materialization_owner_unavailable' });
      let reportPolicy: Awaited<ReturnType<typeof readRunReportPolicy>> | undefined;
      if (storedDefinition.data.onComplete?.kind === 'originating_session' && originSessionId) {
        try {
          reportPolicy = await readRunReportPolicy(claim.signal);
        } catch {
          claim.signal?.throwIfAborted();
          return refuse('report_policy', 'content_unavailable');
        }
      }
      let host: Awaited<ReturnType<NonNullable<typeof params.resolveMaterializationHost>>>;
      try {
        host = await params.resolveMaterializationHost({
          runId: claim.runId, workDepth: claim.causeWorkDepth,
          directory: workspace.workspaceTarget.project.directory,
          ...(restricted ? { restrictedLaunchFacts: restricted.launchFacts } : {}),
          ...(originSessionId ? { originSessionId } : {}),
          ...(placementOrigin ? { placementOrigin } : {}),
          ...(claim.signal ? { signal: claim.signal } : {}),
        });
      } catch (error) {
        // Host preparation only reads required admission sources here; no
        // accepted snapshot or execution exists yet. An unavailable inventory
        // must settle this occurrence rather than silently repeat on reclaim.
        return refuseSourceRead('materialization_host', error);
      }
      // Saved/plugin provenance wins. An inline Account Workflow uses the same name as its Library row.
      const automationDisplayName = storedDefinition.data.display?.name ?? claim.automationName;
      const automationTitle = automationDisplayName === undefined ? undefined : workflowTriggerDisplayNameV1({
        name: automationDisplayName,
        ...(source.kind === 'inline' ? { target: { kind: 'inline', definition: source.definition } as const } : {}),
      })?.trim();
      const runMetadata = (source.kind === 'inline' ? undefined : source.metadata)
        ?? (automationTitle ? { title: automationTitle } : undefined);
      let created: Awaited<ReturnType<typeof materializeWorkflowAcceptedSnapshotV1>>;
      const eventOccurrence = actionEvidence
        ? projectWorkflowActionTriggerEventOccurrenceV1(actionEvidence)
        : pluginEventOccurrence ?? projectWorkflowSessionAttentionEventOccurrenceV1(claim.automationCause);
      let triggerDefaultApprovalProfileId: string | null | undefined;
      let triggerDefContent = savedTriggerPayload;
      const approvalCause = claim.automationCause;
      const triggerAsks = approvalCause.kind === 'manual' && Boolean(storedDefinition.data.actionAsks?.length)
        || approvalCause.kind === 'trigger' && storedDefinition.data.actionAsks?.includes(approvalCause.triggerId);
      const repositoryApprovalKind = ownerSchedule ? 'schedule' : ownerPullRequest && !triggerAsks ? 'pullRequest' : undefined;
      // The Home keeps its check definition. Other encrypted events need the saved private definition.
      if (accountWitness.mode === 'e2ee' && triggerDefContent === null && !claim.inlineAutomationAction
        && approvalCause.kind === 'trigger' && approvalCause.triggerKind === 'pluginEvent' && !isHomeEvent) {
        return refuse('trigger_definition', 'content_unavailable');
      }
      if (verifiedFindingTrigger !== undefined) {
        triggerDefContent = verifiedFindingTrigger;
      } else if (openedPluginTrigger) {
        if (openedPluginTrigger.kind !== 'available' && (claim.triggerDefinitionEnvelope != null || triggerDefContent !== null)) {
          return refuse('trigger_definition', 'content_unavailable');
        }
        triggerDefContent = openedPluginTrigger.kind === 'available' ? openedPluginTrigger.definition : null;
      } else if (approvalCause.kind === 'conversation' && approvalCause.triggerId !== undefined
        && (claim.triggerDefinitionEnvelope != null || triggerDefContent !== null)) {
        const occurrence = AutomationConversationOccurrenceEvidenceV1Schema.safeParse(evidenceContent);
        const scope = occurrence.success ? occurrence.data.hostEvidence : undefined;
        if (!scope || scope.triggerId !== approvalCause.triggerId) return refuse('trigger_definition', 'content_unavailable');
        const openedTrigger = readAutomationTriggerDefinitionStoredPayloadV1({
          binding: { v: 1, automationId: claim.automationId, triggerId: approvalCause.triggerId,
            triggerRevision: scope.triggerRevision, triggerKind: scope.triggerKind },
          payload: triggerDefContent,
        });
        if (openedTrigger.kind !== 'available') return refuse('trigger_definition', 'content_unavailable');
        const definition = AutomationPullRequestTriggerSchema.safeParse(openedTrigger.definition);
        if (!definition.success || definition.data.kind !== scope.triggerKind) return refuse('trigger_definition', 'content_unavailable');
        triggerDefContent = definition.data;
      }
      if (triggerDefContent && typeof triggerDefContent === 'object' && !Array.isArray(triggerDefContent)) {
        const rawProfileId = (triggerDefContent as Record<string, unknown>).defaultApprovalProfileId;
        if (rawProfileId === null) {
          triggerDefaultApprovalProfileId = null;
        } else {
          const parsedProfileId = ApprovalProfileIdV1Schema.safeParse(rawProfileId);
          if (parsedProfileId.success) triggerDefaultApprovalProfileId = parsedProfileId.data;
        }
      }
      const savedApprovalSelection = resolveWorkflowApprovalProfileSelectionV1({
        triggerSet: storedDefinition.data, trigger: triggerDefaultApprovalProfileId,
      });
      let approvalSelection = savedApprovalSelection;
      const chosenProfile = savedApprovalSelection.from === 'trigger'
        ? parseApprovalProfileIdV1(savedApprovalSelection.profileId).profileId : undefined;
      if (chosenProfile !== null && !getBuiltInApprovalProfileV1(chosenProfile)
        && approvalCause.kind === 'trigger' && approvalCause.triggerKind === 'pluginEvent' && !isHomeEvent
        && (await params.mayStrangersWriteEvent?.(approvalCause.evidence.eventRef) ?? true)) {
        const { credentials } = params.execution;
        const held = restricted !== undefined || credentials.heldWorkflowRun !== undefined
          || credentials.pressedWorkflowRun !== undefined;
        const carriedProfiles = (restricted && 'approvalProfiles' in restricted ? restricted.approvalProfiles : undefined)
          ?? credentials.heldWorkflowRun?.birth.approvalProfiles ?? credentials.pressedWorkflowRun?.approvalProfiles;
        try {
          const available = chosenProfile !== undefined && (held
            ? carriedProfiles?.some(profile => profile.id === chosenProfile)
            : await (await import('@/settings/actionsSettingsProvider')).readCliSavedApprovalProfile(credentials, chosenProfile, claim.signal));
          // A deleted choice cannot grant the outside trigger the Account's broader policy.
          if (!available) approvalSelection = resolveWorkflowApprovalProfileSelectionV1({ strangersCanWrite: true });
        } catch (error) {
          return refuseSourceRead('trigger_approval_profile', error);
        }
      }
      const reviewTurn = source.kind === 'catalog' && source.ref === REVIEW_AND_CONVERGE_BUILTIN_ID
        && inputs.reviewSession === undefined
        && lifecycleCause && sourceSessionId !== undefined
        && (lifecycleCause.evidence.event === 'parentTurnCompleted' || lifecycleCause.evidence.event === 'turnCommitted')
        && lifecycleCause.evidence.sourceTurnId
        ? { sessionId: sourceSessionId, turnId: lifecycleCause.evidence.sourceTurnId }
        : undefined;
      try {
        const definition = checkNow ? { version: 1 as const, inputs: [], defaults: {}, blocks: [checkNow.source] }
          : reviewTurn ? bindReviewWorkflowTurnScopeV1(source.definition, reviewTurn) : source.definition;
        const effects: typeof host.effects = restricted ? { ...host.effects,
          readWorkflowDefinition: async ref => {
            const sourceKey = formatWorkflowDefinitionRefV1(ref);
            const child = restricted.workflowCopy?.children[sourceKey];
            return child ? { ...child, sourceKey } : null;
          },
          // A Run that only ends with its setup's failure starts nothing on this computer.
          ...(claim.creationSetupFailure === undefined ? {} : { resolveTargetAvailability: async () => true }),
        } : repositoryWorkflow ? { ...host.effects,
          readWorkflowDefinition: (ref, signal) => ref.kind === 'repo'
            ? readRepository(formatWorkflowDefinitionRefV1(ref))
            : host.effects?.readWorkflowDefinition?.(ref, signal) ?? Promise.resolve(null),
        } : host.effects;
        const testSelection = testSelectionRequest ? await resolveWorkflowRunTestSelectionV1({
          definition, request: testSelectionRequest, saved: true,
          readDefinition: ref => effects?.readWorkflowDefinition?.(ref, claim.signal) ?? Promise.resolve(null),
          matchesChangedPaths: matchesWorkflowChangedPaths,
        }) : undefined;
        const keptBirthSettingsDefaults = claim.keptWorkSettings && {
          ...claim.keptWorkSettings,
          policyDefaults: (await import('@happier-dev/protocol/organizationPolicy/organizationPolicyV1'))
            .getOrganizationPolicySessionDefaults((await import('@/configuration')).configuration.organizationPolicy),
        };
        created = await materializeWorkflowAcceptedSnapshotV1({
          definition,
          ...host,
          effects,
          ...(restricted ? {
            sessionContentPlacement: restricted.launchProfiles ? 'unavailable' as const : 'restricted' as const,
            ...(keptBirthSettingsDefaults ? { keptBirthSettingsDefaults } : { deferQuietReport: true as const }),
          } : {}),
          roleOverrides: storedDefinition.data.roleOverrides,
          automationSettings: storedDefinition.data.settings,
          admission: { kind: 'trigger', workDepth: claim.causeWorkDepth, admitLeaf: host.admitLeaf,
            ...(storedDefinition.data.reportOnly ? { reportOnly: true as const } : {}),
            ...(selectedSessionId === undefined ? {} : { selectedSessionId }),
            ...(eventOccurrence ? { eventOccurrence } : {}),
            ...(repositoryApprovalKind === 'pullRequest' && chosenProfile === undefined && approvalSelection.from === 'outside_start'
              ? { approvalProfileWithoutEventValues: savedApprovalSelection }
              : {}) },
          context: {
            ...(testSelection ? { testSelection } : {}),
            actionCaller: { kind: 'automationRun', runId: claim.runId, automationId: claim.automationId, cause: claim.automationCause },
            inputs, machineId: params.machineId,
            ...(subject ? { subject } : {}),
            executionTarget: storedDefinition.data.executionTarget,
            workspaceTarget: expectedHeadSha !== undefined && !savedPreview
              ? { ...workspace.workspaceTarget, expectedHeadSha }
              : workspace.workspaceTarget,
            authorization: { principal: { kind: 'host' } },
            source: source.kind === 'repo' ? { ...source.acceptedSource,
              ...(repositoryApprovalKind ? { versionApproval: { kind: repositoryApprovalKind, accountId: params.accountId,
                ...(repositoryApprovalKind === 'pullRequest' && evidenceInputNames.length ? { eventInputNames: evidenceInputNames } : {}),
              } } : {}) }
              : source.kind === 'catalog' ? { kind: 'catalog', ref: source.ref, version: source.version }
              : { kind: 'automation', automationId: claim.automationId,
                ...(source.kind === 'saved' ? { definitionId: source.definitionId, revision: source.revision,
                  savedBy: source.savedBy ?? null }
                  : storedDefinition.data.inlineSavedBy ? { inlineSavedBy: storedDefinition.data.inlineSavedBy } : {}) },
            ...(runMetadata ? { metadata: runMetadata } : {}),
            // This Account owns the admitted trigger occurrence. Retain its
            // requester for contained approvals, independently of saved consent
            // or a Session persona, including later Resume of this snapshot.
            origin: { kind: 'direct', authenticatedStarterV1: {
              requestRef: claim.runId,
              requester: { serverId: params.execution.serverIdentityId ?? params.execution.serverId, accountId: params.accountId },
            },
              ...(originSessionId ? { originSessionId } : {}),
              // A trigger set to Ask is about what its steps do, and nobody named one here, so any such choice keeps the question.
              ...(claim.invokedByOwner && !storedDefinition.data.actionAsks?.length ? { invokedByOwner: true as const } : {}),
              ...(triggerAsks ? { triggerAsks: true as const } : {}),
              ...(approvalSelection.profileId === undefined ? {} : { actionPolicy: {
                authority: 'account_automation', approvalProfileId: approvalSelection.profileId,
                ...(approvalSelection.from === 'none' ? {} : { approvalProfileSource: approvalSelection.from }),
              } }),
            },
            ...(!checkNow && storedDefinition.data.onComplete?.kind === 'originating_session' && originSessionId ? {
              resultDelivery: { kind: 'originating_session', originSessionId, reportPolicy },
            } : {}),
          },
        });
      } catch (error) {
        // Nested definitions are still required source reads before acceptance.
        if (repositoryWorkflow) {
          claim.signal?.throwIfAborted();
          const code = readActionErrorCodeV1(error);
          if (code) {
            const failure = parseActionExecuteFailure(error);
            return refuse('materialization', code, undefined, failure?.details, failure);
          }
        }
        return refuseSourceRead('materialization', error);
      }
      if (!created.ok) {
        const issues = created.error.code === 'invalid_input' && 'issues' in created.error ? created.error.issues ?? [] : [];
        const workflowInputReason = issues.find(issue => issue.code !== 'invalid_input')?.code;
        const fields = listWorkflowActionInputIssueFieldsV1(issues.map(issue => issue.path), 'workflow');
        return { ...refuse('materialization', created.error.code, created.error.blockId, created.error),
          ...(fields.length === 0 ? {} : { workflowActionInputFields: fields }),
          ...(workflowInputReason === undefined ? {} : { workflowInputReason }) };
      }
      const fixedEnvironmentOwners = approvalCause.kind === 'trigger' && accountWitness.mode === 'e2ee'
        ? storedDefinition.data.fixedEnvironmentOwners : undefined;
      if (fixedEnvironmentOwners) {
        created = { ...created, snapshot: { ...created.snapshot,
          materializedLeaves: created.snapshot.materializedLeaves.map(leaf => {
            if (leaf.kind !== 'action' || !leaf.actionId) return leaf;
            const target = readDeploymentEnvironmentOperandV1(leaf.actionId, leaf.actionInput);
            const source = readDeploymentPromotionSourceEnvironmentOperandV1(leaf.actionId, leaf.actionInput);
            return { ...leaf,
              ...(target && Object.hasOwn(fixedEnvironmentOwners, target.environmentId)
                ? { automaticDeploymentOwner: fixedEnvironmentOwners[target.environmentId] } : {}),
              ...(source && Object.hasOwn(fixedEnvironmentOwners, source.environmentId)
                ? { automaticDeploymentSourceOwner: fixedEnvironmentOwners[source.environmentId] } : {}) };
          }),
        } };
      }
      if (deploymentOccurrence.kind === 'available') {
        try {
          const controller = await params.resolveControllerContext({ runId: claim.runId, accepted: created.snapshot,
            ...(claim.signal ? { signal: claim.signal } : {}) });
          const context: ActionExecutorContext = { ...controller, executionRunTargetMachineId: params.machineId,
            externalActionTarget: { kind: 'machine', machineId: params.machineId }, ...(claim.signal ? { signal: claim.signal } : {}) };
          const decision = await admitDeploymentTriggerOccurrence({ occurrence: deploymentOccurrence.occurrence,
            snapshot: created.snapshot, machineId: params.machineId, executor: params.execution.detachedRun.actionExecutor, context });
          if (decision.kind === 'refused') return refuse('deployment_filter', decision.code);
          if (decision.kind === 'skipped') return { state: 'skipped', reason: 'filtered', admission: 'refused' };
        } catch (error) {
          return refuseSourceRead('deployment_filter', error);
        }
      }
      // Only a lifecycle event has a source turn that can feed back into itself.
      // A manual/scheduled scoped habit intentionally continues its destination.
      const selfTarget = sourceSessionId ? created.snapshot.materializedLeaves.find((leaf) => {
        if (leaf.selection.conversation?.kind !== 'existing_session' || leaf.selection.conversation.sessionId !== sourceSessionId) return false;
        // A placement default alone does not make an Action or Code step continue a Session.
        const actionId = leaf.kind === 'action' ? leaf.actionId : undefined;
        if (leaf.kind !== 'step' && !(actionId && (
          isSessionMessageApprovalActionV1(actionId) || actionId === SESSION_INPUT_HANDOFF_ACTION_ID_V1
          || actionId === SESSION_PENDING_SEND_NOW_ACTION_ID_V1 || actionId === SESSION_AGENT_TRANSITION_ACTION_ID_V1
          || actionId === EXECUTION_RUN_SEND_ACTION_ID_V1
        ))) return false;
        // A declared source-context input preserves origin_session semantics.
        // An independently selected or literal existing Session still cannot
        // feed the lifecycle event back into its own source.
        return originSessionId !== sourceSessionId || leaf.sessionBindings?.defaultFrom !== 'origin_session'
          || !leaf.sessionBindings?.targets.some((target) => target.address.sessionId === sourceSessionId);
      }) : undefined;
      if (selfTarget) return refuse('self_target', 'self_target', selfTarget.blockId);
      if (accountEncryption && diffFingerprint !== undefined && claim.lastSucceededRun) {
        // Use the previous Run's canonical key census. Checkpoints are bound to
        // their Run and cannot be opened with the new occurrence's key.
        let endFingerprint: string | undefined;
        try {
          const previous = claim.lastSucceededRun;
          const census = WorkflowRunRecipientCensusResponseV1Schema.parse(await storage.execute({
            operation: 'run-key.census', runId: previous.runId,
          }, claim.signal ? { signal: claim.signal } : {}));
          const key = await resolveWorkflowRunDataKeyV1({ encryption: accountEncryption, census });
          if (key.kind === 'available' && census.runId === previous.runId && census.ownerAccountId === params.accountId) {
            const opened = openWorkflowCheckpointStoredEnvelopeV1({ ...openMode(key.encryption),
              binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: previous.runId },
              envelope: parseWorkflowStoredContentEnvelopeV1(previous.checkpointEnvelope) });
            if (opened.kind === 'available') endFingerprint = opened.content.endFingerprint;
          }
        } catch {
          claim.signal?.throwIfAborted();
          // Unreadable historical evidence never suppresses a fresh review.
        }
        if (endFingerprint === diffFingerprint) return { state: 'skipped', reason: 'diff_unchanged', admission: 'refused' };
      }
      if (claim.automationCause.kind !== 'manual') {
        const statementLeaves = created.snapshot.materializedLeaves.flatMap(leaf => {
          const paid = readWorkflowPaidWorkAction(leaf.actionId, leaf.actionInput);
          return paid ? [{ leaf, paid }] : [];
        });
        if (statementLeaves.length > 0) {
          const quoteContext = await params.resolveControllerContext({ runId: claim.runId, accepted: created.snapshot,
            ...(claim.signal ? { signal: claim.signal } : {}) });
          const policy = quoteContext.paidAutomaticWorkV1;
          if (policy !== undefined && policy.mode !== 'unlimited') {
            const decisionRequired = (blockId?: string) => refuse('paid_automatic_work', 'paid_automatic_work_requires_person', blockId);
            let remainingUsd = policy.mode === 'bounded' ? usageMoneyFromNumber(policy.perRunUsd) : undefined;
            if (policy.mode === 'bounded' && policy.perMonthUsd !== undefined) {
              const monthly = await storage.execute({ operation: 'usage.month', runId: claim.runId,
                parentAttempt: claim.attempt }, { signal: claim.signal }).catch(() => undefined);
              claim.signal?.throwIfAborted();
              const month = WorkflowPaidWorkMonthV1Schema.safeParse(monthly);
              const settled = month.success ? month.data.settledUsd : undefined;
              // A missing or exhausted paid budget cannot refuse a free statement.
              // Only a paid quote consumes the ceiling below.
              const remaining = settled === undefined ? undefined
                : remainingUsageCostUsd(policy.perMonthUsd, deserializeUsageCostUsd(settled));
              if (!remaining || remaining.units <= 0n) remainingUsd = undefined;
              else if (remainingUsd && subtractUsageMoney(remainingUsd, remaining).units > 0n) remainingUsd = remaining;
            }
            type CappedStatement = Readonly<{
              pricing: Extract<DatabaseStatementReadSavedQueryInputV1['pricing'], { kind: 'execute' | 'free' }>;
              input: JsonObject;
              wrapper?: Readonly<JsonObject>;
            }>;
            const quoted = new Map<string, Map<string, CappedStatement>>();
            const rootQuotes = new Map<string, CappedStatement>();
            quoted.set('$root', rootQuotes);
            type AdmittedBoardSources = NonNullable<ReturnType<typeof ReportsBoardDigestDeliveryInputV1Schema.parse>['admittedSources']>;
            const boards = new Map<string, Map<string, AdmittedBoardSources>>();
            let finalQuote: Readonly<{ blockId: string; input: CappedStatement }> | undefined;
            const acceptedSnapshot = created.snapshot;
            // A frozen root Action outside repetition can consume its quote once, including
            // inside a group or a branch. A loop or child Workflow can reuse an invocation.
            const oneShotActions = new Set<string>();
            const pending = [...workflowDefinitionInvocationBlocksV1(acceptedSnapshot.authoredDefinition)];
            while (pending.length > 0) {
              const block = pending.pop()!;
              if (block.kind === 'loop') continue;
              if (block.kind === 'action') oneShotActions.add(block.id);
              for (const list of workflowChildLists(block)) pending.push(...list.blocks);
            }
            const isOneShotAction = (leaf: typeof acceptedSnapshot.materializedLeaves[number]) =>
              leaf.sourceKey === '$root' && oneShotActions.has(leaf.blockId);
            for (const { leaf, paid } of statementLeaves) {
              // A result-bound Action target can become known only after a Workflow step.
              // A constrained Run cannot admit an effect it cannot price at first start.
              if (paid.kind === 'unresolved') return decisionRequired(leaf.blockId);
              const remaining = remainingUsd === undefined || remainingUsd.units <= 0n ? undefined : usageMoneyToNumber(remainingUsd);
              if (paid.kind === 'board') {
                const operand = ReportsBoardDigestDeliveryInputV1Schema.safeParse(paid.input);
                const quoteBoard = params.execution.detachedRun.actionExecutor.quoteBoardDigest;
                if (!operand.success || !quoteBoard) return decisionRequired(leaf.blockId);
                const result = await quoteBoard(operand.data, { ...quoteContext, executionRunTargetMachineId: params.machineId },
                  remaining === undefined ? {} : { maximumUsd: remaining });
                if ('ok' in result) return refuse('paid_automatic_work', result.failureCause?.errorCode ?? result.errorCode, leaf.blockId);
                const sources: NonNullable<typeof operand.data.admittedSources> = [];
                for (const source of result.sources) {
                  if (source.cost === undefined) {
                    sources.push({ slot: source.slot, input: source.input, pricing: { kind: 'free' } });
                    continue;
                  }
                  if (!isOneShotAction(leaf)) return decisionRequired(leaf.blockId);
                  const parsed = DatabaseStatementCostV1ProtocolSchema.safeParse(source.cost);
                  if (!parsed.success) return decisionRequired(leaf.blockId);
                  const { estimatedBytes, estimatedUsd, maximumBytesBilled, preview } = parsed.data;
                  if (remaining === undefined || remainingUsd === undefined || estimatedBytes === undefined || estimatedUsd === undefined
                    || maximumBytesBilled === undefined || preview === undefined || estimatedBytes === '0'
                    || BigInt(estimatedBytes) > BigInt(maximumBytesBilled)) return decisionRequired(leaf.blockId);
                  remainingUsd = subtractUsageMoney(remainingUsd, usageMoneyFromNumber(estimatedUsd));
                  if (remainingUsd.units < 0n) return decisionRequired(leaf.blockId);
                  const earlier = finalQuote && rootQuotes.get(finalQuote.blockId);
                  if (earlier?.pricing.kind === 'execute' && earlier.pricing.maximumBytesBilled === '0') {
                    return decisionRequired(finalQuote?.blockId);
                  }
                  finalQuote = undefined;
                  sources.push({ slot: source.slot, input: source.input,
                    pricing: { kind: 'execute', preview, maximumBytesBilled: estimatedBytes } });
                }
                const sourceBoards = boards.get(leaf.sourceKey) ?? new Map<string, AdmittedBoardSources>();
                sourceBoards.set(leaf.blockId, sources);
                boards.set(leaf.sourceKey, sourceBoards);
                continue;
              }
              const isView = paid.kind !== 'statement';
              const operand = (paid.kind === 'view' ? AnalyticsViewReadInputV1Schema
                : paid.kind === 'view_series' ? AnalyticsViewSeriesInputV1Schema
                  : DatabaseStatementReadSavedQueryInputV1Schema).safeParse(paid.input);
              const action = parseQualifiedPluginActionId(paid.targetId);
              if (!operand.success || !action || 'subscriptionId' in operand.data && operand.data.subscriptionId !== undefined) {
                return decisionRequired(leaf.blockId);
              }
              const result = await params.execution.detachedRun.actionExecutor.execute(ACTION_INVOKE_ACTION_ID_V1, { action, input: {
                ...operand.data, pricing: { kind: 'estimate', ...(remaining === undefined ? {} : { maximumUsd: remaining }) },
              } }, { ...quoteContext, executionRunTargetMachineId: params.machineId,
                externalActionTarget: { kind: 'machine', machineId: params.machineId }, ...(claim.signal ? { signal: claim.signal } : {}) });
              if (!result.ok) return refuse('paid_automatic_work', result.failureCause?.errorCode ?? result.errorCode, leaf.blockId);
              let cost: DatabaseStatementCostV1 | undefined;
              if (isView) {
                const quote = AnalyticsViewSourceEstimateV1Schema.safeParse(result.result);
                if (!quote.success) return decisionRequired(leaf.blockId);
                cost = quote.data.cost;
              } else {
                const quote = DatabaseOperationResultV1Schema.safeParse(result.result);
                if (!quote.success || !quote.data.ok || quote.data.operation !== 'statement.run') return decisionRequired(leaf.blockId);
                cost = quote.data.cost;
              }
              if (cost === undefined) {
                let sourceQuotes = quoted.get(leaf.sourceKey);
                if (!sourceQuotes) {
                  sourceQuotes = new Map();
                  quoted.set(leaf.sourceKey, sourceQuotes);
                }
                sourceQuotes.set(leaf.blockId, { input: operand.data, pricing: { kind: 'free' },
                  ...(paid.wrapper ? { wrapper: paid.wrapper } : {}) });
                continue;
              }
              if (remaining === undefined || remainingUsd === undefined || cost.estimatedUsd === undefined
                || cost.estimatedBytes === undefined || cost.maximumBytesBilled === undefined || cost.preview === undefined) {
                return decisionRequired(leaf.blockId);
              }
              const nextBudget = subtractUsageMoney(remainingUsd, usageMoneyFromNumber(cost.estimatedUsd));
              if (nextBudget.units < 0n || BigInt(cost.estimatedBytes) > BigInt(cost.maximumBytesBilled)
                || !isOneShotAction(leaf)) {
                return decisionRequired(leaf.blockId);
              }
              // Each admitted priced Action runs at most once. Earlier leaves get their quoted byte needs,
              // and the final priced leaf keeps the remainder. No leaf can spend another's share.
              const capped = { input: operand.data, pricing: { kind: 'execute' as const, preview: cost.preview,
                maximumBytesBilled: cost.maximumBytesBilled }, ...(paid.wrapper ? { wrapper: paid.wrapper } : {}) };
              if (finalQuote) {
                const earlier = rootQuotes.get(finalQuote.blockId);
                if (!earlier || earlier.pricing.kind !== 'execute' || earlier.pricing.maximumBytesBilled === '0') {
                  return decisionRequired(finalQuote.blockId);
                }
              }
              rootQuotes.set(leaf.blockId, { ...capped, pricing: { ...capped.pricing, maximumBytesBilled: cost.estimatedBytes } });
              finalQuote = { blockId: leaf.blockId, input: capped };
              remainingUsd = nextBudget;
            }
            if (finalQuote) rootQuotes.set(finalQuote.blockId, finalQuote.input);
            if (rootQuotes.size > 0 || quoted.size > 1 || boards.size > 0) {
              // Retain the selected operand and its executable binding using the
              // same source/leaf identity. Existing readers carry both through replay.
              const keep = <T,>(value: T): T => value;
              const bindPricing = (definition: WorkflowDefinitionV1, sourceKey: string): WorkflowDefinitionV1 => {
                const sourceQuotes = quoted.get(sourceKey);
                const sourceBoards = boards.get(sourceKey);
                if (!sourceQuotes?.size && !sourceBoards?.size) return definition;
                const annotate = (block: WorkflowBlock): WorkflowBlock => {
                  if (block.kind === 'action') {
                    const admitted = sourceQuotes?.get(block.id);
                    const admittedSources = sourceBoards?.get(block.id);
                    if (admitted !== undefined) return { ...block, input: { ...block.input,
                      ...(admitted.wrapper ? { input: { kind: 'literal', value: { ...admitted.input, pricing: admitted.pricing } } }
                        : { pricing: { kind: 'literal', value: admitted.pricing } }) } };
                    if (admittedSources !== undefined) return { ...block, input: { ...block.input,
                      admittedSources: { kind: 'literal', value: admittedSources } } };
                    return block;
                  }
                  return rewriteWorkflowBlockReferences(block, {
                    reference: keep, producer: keep, inputName: keep, child: annotate,
                  });
                };
                return { ...definition, blocks: definition.blocks.map(annotate),
                  ...(definition.onRunFailure === undefined ? {} : { onRunFailure: definition.onRunFailure.map(annotate) }),
                  ...(definition.alwaysAtEnd === undefined ? {} : { alwaysAtEnd: definition.alwaysAtEnd.map(annotate) }),
                };
              };
              created = { ...created, snapshot: { ...created.snapshot,
                materializedLeaves: created.snapshot.materializedLeaves.map(leaf => {
                  const admitted = quoted.get(leaf.sourceKey)?.get(leaf.blockId);
                  const admittedSources = boards.get(leaf.sourceKey)?.get(leaf.blockId);
                  if (admitted !== undefined) {
                    const operand = { ...admitted.input, pricing: admitted.pricing };
                    return { ...leaf, actionInput: admitted.wrapper ? { ...admitted.wrapper, input: operand } : operand };
                  }
                  if (admittedSources !== undefined && leaf.actionInput && typeof leaf.actionInput === 'object'
                    && !Array.isArray(leaf.actionInput)) return { ...leaf, actionInput: { ...leaf.actionInput, admittedSources } };
                  return leaf;
                }),
                definition: bindPricing(created.snapshot.definition, '$root'),
                frozenChildren: Object.fromEntries(Object.entries(created.snapshot.frozenChildren)
                  .map(([sourceKey, definition]) => [sourceKey, bindPricing(definition, sourceKey)])),
              } };
            }
          }
        }
      }
      const sourceArtifactId = 'definitionId' in created.snapshot.source ? created.snapshot.source.definitionId ?? null : null;
      const visibility = storedDefinition.data.visibleTeamId === undefined ? {} : { visibleTeamId: storedDefinition.data.visibleTeamId };
      const atHome = claim.signal ? { signal: claim.signal } : {};
      /** Home decides who may start and see this Run. Its refusal ends the Run; any other failure leaves it to be claimed again. */
      const refuseAtHome = (error: unknown): WorkflowTriggerAdmissionRefusal => {
        const code = readAxiosResponseErrorCode(error);
        if (code !== 'visible_team_not_granted' && code !== 'run_access_denied') throw error;
        return refuse('home_admission', code);
      };
      if (isMorningDigestWorkflowV1(created.snapshot.authoredDefinition)) {
        const admission = claim.workflowAdmission;
        if (!admission || !accountEncryption) return refuse('morning_digest_history', 'content_unavailable');
        const historyRefusal = (reason: string) =>
          createActionExecuteFailureError({ ok: false, errorCode: reason, error: reason, effectAttempted: false });
        const morningDigestSpan = await readMorningDigestAdmissionSpanV1({
          accountId: params.accountId,
          runId: claim.runId,
          scope: { origin: 'automation', automationId: AutomationIdV1Schema.parse(claim.automationId), cause: claim.automationCause },
          createdAt: admission.createdAt,
          periodMs: admission.schedulePeriodMs,
          readCandidateErrorCode: readAxiosResponseErrorCode,
          readPage: async request => storage.execute({ operation: 'list', request,
            pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES }, atHome),
          isDigest: async runId => {
            const raw = await storage.execute({ operation: 'get', runId }, atHome)
              .catch(error => {
                if (readAxiosResponseErrorCode(error) === 'run_not_found') return null;
                throw error;
              });
            if (raw === null) return false;
            const prior = parseRunSnapshot(raw);
            if (prior.run.id !== runId || prior.keyCensus.runId !== runId || prior.keyCensus.ownerAccountId !== params.accountId) {
              throw historyRefusal('run_access_denied');
            }
            const resolved = await resolveWorkflowRunDataKeyV1({ encryption: accountEncryption, census: prior.keyCensus, accountMadeOnly: true });
            if (resolved.kind !== 'available') throw historyRefusal(resolved.reason);
            const opened = openWorkflowRunAcceptedContentStoredEnvelopeV1({
              ...openMode(resolved.encryption),
              binding: { v: 1, purpose: 'accepted_snapshot', accountId: params.accountId, runId },
              envelope: parseWorkflowStoredContentEnvelopeV1(prior.acceptedEnvelope),
            });
            if (opened.kind !== 'available') throw historyRefusal(workflowStoredContentReadErrorCodeV1(opened));
            return 'morningDigestSpan' in opened.content && opened.content.morningDigestSpan !== undefined;
          },
        }).catch(error => {
          const code = readActionErrorCodeV1(error) ?? readAxiosResponseErrorCode(error);
          if (code !== 'run_access_denied' && code !== 'history_not_readable' && code !== 'content_unavailable'
            && code !== 'encryption_setup_required' && code !== 'waiting_for_keys') throw error;
          return refuse('morning_digest_history', code);
        });
        if ('admission' in morningDigestSpan) return morningDigestSpan;
        created = { ...created, snapshot: { ...created.snapshot, morningDigestSpan } };
      }
      const keyCensus = accountEncryption?.witness.mode === 'e2ee'
        ? await storage.execute({ operation: 'run-key.census', runId: claim.runId, sourceArtifactId, ...visibility }, atHome)
          .then(answer => WorkflowRunRecipientCensusResponseV1Schema.parse(answer), refuseAtHome)
        : undefined;
      if (keyCensus && 'admission' in keyCensus) return keyCensus;
      const census = keyCensus;
      // The person's saved choice travels sealed in the start. Their own device later gives that Team the Run's key.
      const confirmedTeam = !restricted ? await confirmTeam(census, sourceArtifactId)
        : storedDefinition.data.visibleTeamId ? { visibleTeamId: storedDefinition.data.visibleTeamId } : {};
      created = { ...created, snapshot: { ...created.snapshot, ...confirmedTeam } };
      let prepared;
      try {
        prepared = restricted?.mode === 'plain' ? { runCrypto: { mode: 'plain' as const }, recipientKeyEnvelopes: [] }
          : restricted ? {
          runCrypto: { mode: 'e2ee' as const, runDataKey: restricted.runDataKey },
          recipientKeyEnvelopes: restricted.recipientKeyEnvelopes,
        } : accountEncryption ? await prepareWorkflowRunDataKeyV1({ accountId: params.accountId, encryption: accountEncryption,
          ...(census ? { census } : {}), ...confirmedTeam,
          ...(approvedRunCrypto?.mode === 'e2ee' ? { existingRunCrypto: approvedRunCrypto } : {}),
          homeId: params.execution.serverIdentityId, randomBytes: getRandomBytes }) : null;
      } catch (error) {
        claim.signal?.throwIfAborted();
        if (!(error instanceof AccountRecipientKeyUnavailableError)) throw error;
        logger.debug('[WORKFLOW] Run recipient unavailable before snapshot publication', {
          runId: claim.runId, attempt: claim.attempt, reason: error.reason,
        });
        return { state: 'failed', reason: error.code, preInitializationFailure: true, recipientReason: error.reason };
      }
      if (!prepared) return refuse('run_key', 'content_unavailable');
      if (homeViewCrossing?.success) {
        const admitted = pluginEvent?.success ? pluginEvent.data.homeViewCheck : undefined;
        if (!admitted) return refuse('trigger_evidence', 'content_unavailable');
        let crossing;
        const scope = homeViewCrossing.data;
        if (accountWitness.mode === 'plain' && admitted.evidence.t === 'plain') {
          crossing = admitted.evidence.v;
        } else if (accountWitness.mode === 'e2ee' && accountEncryption?.kind === 'available' && accountEncryption.material
          && params.execution.serverIdentityId) {
          const content = createAutomationStoredContentReader(accountEncryption, claim.signal);
          try {
            crossing = await openHomeViewCheckInvestigationV1(admitted, {
              ...scope, homeId: params.execution.serverIdentityId,
            }, (kind, c) => content.openEnvelope({ t: 'encrypted', c }, kind));
          } finally {
            content.dispose();
          }
        }
        if (!crossing) return refuse('trigger_evidence', 'content_unavailable');
        const activeView = created.snapshot.definition.homeViewCheck?.viewRef;
        const homeViewCheckCrossing = activeView?.artifactId === scope.viewId && activeView.revision.bodyVersion === scope.viewRevision
          ? crossing : { ...crossing, originalView: { viewId: scope.viewId, viewRevision: scope.viewRevision } };
        created = { ...created, snapshot: { ...created.snapshot, homeViewCheckCrossing } };
      }
      const triggerCause = claim.automationCause;
      const approvedOperation = triggerCause.kind === 'trigger'
        ? readTriggerApprovedOperationForRun(storedDefinition.data, triggerCause.triggerId, params.accountId)
        : undefined;
      if (approvedOperation) created = { ...created, snapshot: { ...created.snapshot, approvedOperation } };
      if (checkNow) created = { ...created, snapshot: { ...created.snapshot, checkNow: checkNow.condition } };
      const { acceptedEnvelope: candidate, displayEnvelope, hasCleanup, starterOrigin } = sealWorkflowRunAcceptedEnvelopesV1({
        ...sealMode({ witness: accountWitness, runCrypto: prepared.runCrypto }),
        accountId: params.accountId, runId: claim.runId, acceptedSnapshot: created.snapshot,
      });
      const lookupSource = created.snapshot.source.kind === 'repo' && accountEncryption
        ? projectRepositoryWorkflowLookupSourceV1(created.snapshot.source) : undefined;
      const repositoryWorkflowLookupKey = lookupSource && accountEncryption ? deriveAdmittedRepositoryWorkflowLookupKeyV1({
        accountId: params.accountId, homeId: params.execution.serverIdentityId,
      }, lookupSource, accountEncryption) : undefined;
      const resolved = await storage.execute({
        operation: 'accepted-snapshot.resolve',
        ...startAuthorization,
        accountCurrentness: accountWitness,
        runId: claim.runId,
        automationId: claim.automationId,
        expectedAttempt: claim.attempt,
        expectedRevision: admissionRevision,
        definitionEnvelope: claim.definitionEnvelope,
        acceptedEnvelope: candidate,
        displayEnvelope,
        // A Stop must return here for a final status, just as it does for authored cleanup.
        hasCleanup: hasCleanup || (admittedPullRequest !== undefined
          && params.preparePullRequestPublication !== undefined
          && (claim.machineAdmission?.actorAccountId === claim.machineAdmission?.custodianAccountId
            || !params.execution.enrolledRunAdmission?.pressed)
          && canPublishPendingWorkflowPullRequestStatus(created.snapshot)),
        sourceArtifactId,
        ...(repositoryWorkflowLookupKey === undefined ? {} : { repositoryWorkflowLookupKey }),
        ...(starterOrigin === undefined ? {} : { starterOrigin }),
        ...(created.snapshot.origin?.originSessionId ? { originSessionId: created.snapshot.origin.originSessionId } : {}),
        ...(created.snapshot.resultDelivery ? { resultDelivery: { kind: created.snapshot.resultDelivery.kind } } : {}),
        recipientKeyEnvelopes: prepared.recipientKeyEnvelopes,
        ...(census ? { visibleTeamId: census.visibleTeamId } : visibility),
      }, atHome).then(answer => ({ answer: asRecord(answer) }), refuseAtHome);
      if ('admission' in resolved) return resolved;
      const resolution = resolved.answer;
      if (typeof resolution.acceptedEnvelope !== 'string') throw new Error('workflow_storage_response_invalid');
      if (restricted) {
        if (resolution.acceptedEnvelope !== candidate
          || (resolution.disposition !== 'created' && resolution.disposition !== 'existing')) {
          return refuse('accepted_snapshot', 'content_unavailable');
        }
        const exact = WorkflowRunSummaryV1Reader.parse(resolution.run);
        if (exact.id !== claim.runId || exact.ownerAccountId !== params.accountId || exact.machineId !== params.machineId
          || exact.state !== 'claimed' || exact.revision !== admissionRevision + 1) {
          return refuse('accepted_snapshot', 'content_unavailable');
        }
      }
      resolvedAcceptedEnvelope = resolution.acceptedEnvelope;
      if (resolution.disposition === 'created') {
        if (resolution.acceptedEnvelope === candidate) createdAcceptedSnapshot = created.snapshot;
        resolvedSnapshot = parseRunSnapshot({ run: resolution.run, acceptedEnvelope: resolution.acceptedEnvelope,
          checkpointEnvelope: null, resultEnvelope: null, keyCensus: resolution.keyCensus });
      }
    }
    // The key the person sealed when saving opens this one Run, exactly as for a guest's Run.
    const runEncryption = claimEncryption ?? await params.resolveAccountEncryption(claim.signal);
    if (restricted && restricted.mode !== 'plain' && !('heldRun' in runEncryption)) return refuseWorkflowTriggerAdmission('content_unavailable');
    const claimedSnapshot = claim.workflowSnapshot && claim.acceptedEnvelope
      ? { ...claim.workflowSnapshot, acceptedEnvelope: claim.acceptedEnvelope }
      : undefined;
    const availableSnapshot = cancellation?.snapshot ?? resolvedSnapshot ?? claim.loadedSnapshot ?? claimedSnapshot;
    let initial: RunStorageSnapshot;
    if (availableSnapshot) {
      initial = availableSnapshot;
    } else {
      try {
        initial = parseRunSnapshot(await storage.execute({ operation: 'get', runId: claim.runId }, { ...(claim.signal ? { signal: claim.signal } : {}) }));
      } catch (error) {
        const reason = readAxiosResponseErrorCode(error);
        if (!restricted && runEncryption.witness.mode === 'e2ee'
          && (reason === 'content_unavailable' || reason === 'history_not_readable')) {
          // Home rejected the stored envelope before returning Run progress. It still owns custody.
          return { state: 'failed', reason, unreadableStoredContent: true };
        }
        if (reason !== 'content_unavailable') throw error;
        return { state: 'failed', reason, preInitializationFailure: true };
      }
    }
    const beforeInitialization = initial.run.state === 'claimed' && initial.checkpointEnvelope === null && initial.rootProgress == null;
    const refuseStoredStart = (reason: UnreadableWorkflowContentReason | 'workspace_conflict'): WorkflowClaimCoordinationResult => {
      if (!beforeInitialization) return { state: 'failed', reason };
      if (restricted) return refuseWorkflowTriggerAdmission(reason);
      return { state: 'failed', reason, preInitializationFailure: true };
    };
    const refuseUnreadableStoredContent = (
      failure: WorkflowStoredContentOpenFailureV1 | 'history_not_readable',
    ): WorkflowClaimCoordinationResult => {
      const result = { state: 'failed', reason: 'content_unavailable' } as const;
      if (initial.keyCensus.encryptionMode !== 'e2ee' || restricted) {
        return refuseStoredStart(result.reason);
      }
      if (typeof failure !== 'string' && failure.kind === 'materialUnavailable') return result;
      const reason = typeof failure === 'string' ? failure : workflowStoredContentReadErrorCodeV1(failure);
      if (beforeInitialization) return refuseStoredStart(reason);
      if (cancellation || initial.run.id !== claim.runId || initial.run.machineId !== params.machineId
        || initial.keyCensus.runId !== claim.runId || initial.keyCensus.ownerAccountId !== params.accountId
        || (initial.run.state !== 'claimed' && initial.run.state !== 'running')
        || (initial.checkpointEnvelope === null && initial.rootProgress == null)) return result;
      return { state: 'failed', reason, unreadableStoredContent: true };
    };
    // Every claim meets here, before any step. Home can hand over a Run, but can't make one for this Account.
    const resolved = await resolveWorkflowRunDataKeyV1({ encryption: runEncryption, census: initial.keyCensus, accountMadeOnly: true });
    if (resolved.kind !== 'available' || initial.keyCensus.ownerAccountId !== params.accountId) {
      logger.debug('[WORKFLOW] Run key unavailable before initialization', { runId: claim.runId, attempt: claim.attempt,
        stage: 'run_key', reason: resolved.kind === 'unavailable' ? resolved.reason : 'owner_mismatch' });
      if (resolved.kind === 'unavailable' && resolved.reason === 'waiting_for_keys'
        && initial.keyCensus.ownerAccountId === params.accountId && beforeInitialization) {
        return { state: 'failed', reason: resolved.reason, preInitializationFailure: true };
      }
      return resolved.kind === 'unavailable' && resolved.reason === 'history_not_readable'
        && initial.keyCensus.ownerAccountId === params.accountId
        ? refuseUnreadableStoredContent(resolved.reason)
        : refuseStoredStart('content_unavailable');
    }
    const encryption = resolved.encryption;
    // Recipients are prepared once per Run claim from the claimed snapshot's
    // census (before initialize or before resuming into running); the commit
    // rechecks live access, the owner key, and recipient bindings. Resume or
    // reclaim begins a new claim and reads a fresh census automatically.
    const prepareRecipients = async (signal?: AbortSignal, census?: WorkflowRunRecipientCensusResponseV1) => await runWorkflowRecipientKeyPreparationV1({
      runId: claim.runId, runCrypto: encryption.runCrypto, openedDataEncryptionKey: initial.keyCensus.callerDataEncryptionKey,
      readActor: () => ({ accountId: params.accountId }), readSealedTeamId: () => accepted.visibleTeamId,
      homeId: params.execution.serverIdentityId, randomBytes: getRandomBytes,
      readCensus: async () => census ?? WorkflowRunRecipientCensusResponseV1Schema.parse(await storage.execute({ operation: 'run-key.census', runId: claim.runId }, signal ? { signal } : {})),
      commit: async input => WorkflowRunRecipientKeyEnvelopeCommitResponseV1Schema.parse(await storage.execute({ operation: 'run-key.commit', ...input }, signal ? { signal } : {})),
      ...(signal ? { signal } : {}),
    });
    if (resolvedAcceptedEnvelope !== undefined && initial.acceptedEnvelope !== resolvedAcceptedEnvelope) {
      logger.debug('[WORKFLOW] Accepted snapshot unavailable before initialization', {
        runId: claim.runId, attempt: claim.attempt, stage: 'accepted_snapshot', reason: 'envelope_mismatch' });
      return refuseStoredStart('content_unavailable');
    }
    let accepted: WorkflowAcceptedSnapshotV1;
    if (createdAcceptedSnapshot !== undefined && initial.acceptedEnvelope === resolvedAcceptedEnvelope) {
      accepted = createdAcceptedSnapshot;
    } else {
      const acceptedEnvelope = parseWorkflowStoredContentEnvelopeV1(resolvedAcceptedEnvelope ?? initial.acceptedEnvelope);
      if (!acceptedEnvelope) {
        logger.debug('[WORKFLOW] Accepted snapshot unavailable before initialization', {
          runId: claim.runId, attempt: claim.attempt, stage: 'accepted_snapshot', reason: 'invalid_envelope' });
        return refuseUnreadableStoredContent({ kind: 'contentInvalid' });
      }
      const openedAccepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({
        ...openMode(encryption),
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: params.accountId, runId: claim.runId },
        envelope: acceptedEnvelope,
      });
      if (openedAccepted.kind !== 'available') {
        logger.debug('[WORKFLOW] Accepted snapshot unavailable before initialization', {
          runId: claim.runId, attempt: claim.attempt, stage: 'accepted_snapshot', reason: openedAccepted.kind });
        return refuseUnreadableStoredContent(openedAccepted);
      }
      accepted = openedAccepted.content;
    }
    const inputs = accepted.inputs;
    const workflowRevision = accepted.source.kind === 'saved' || accepted.source.kind === 'automation'
      ? accepted.source.revision
      : undefined;
    if (initial.run.machineId !== params.machineId
      || accepted.machineId !== params.machineId
      || accepted.workspaceTarget.project.machineId !== params.machineId) {
      return refuseStoredStart('workspace_conflict');
    }
    const automationOrigin = initial.run.origin.kind === 'automation' ? initial.run.origin : undefined;
    const pullRequestCause = automationOrigin?.cause;
    const publishPullRequest = automationOrigin && accepted.definition.purpose !== undefined
      && readWorkflowPullRequestPolicyV1(accepted.definition.pullRequests).posts
      && pullRequestCause?.kind === 'trigger' && pullRequestCause.triggerKind === 'pluginEvent'
      && pullRequestCause.evidence.eventRef.pluginId === GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId;
    function readPullRequestAdmission(store: DurableWorkflowCoordinatorStore) {
      return store.readInvocationBindingRow(workflowAdmissionReviewIdV1(claim.runId));
    }

    async function allowsAutomaticLocatorRepair(store: DurableWorkflowCoordinatorStore): Promise<boolean> {
      if (pullRequestCause?.kind !== 'trigger' || pullRequestCause.triggerKind !== 'pluginEvent') return true;
      const checksEvent = isGithubChecksEventV1(pullRequestCause.evidence.eventRef);
      try {
        const admission = await readPullRequestAdmission(store);
        if (checksEvent) {
          const facts = WorkflowPrAdmissionReviewFactsV1Schema.safeParse(admission?.progress.input);
          return facts.success && facts.data.automaticLocatorRepair === true;
        }
        // The person's approval of the checkout covers running the tests.
        return admission?.progress.review === undefined;
      } catch (error) {
        // Other plugin events can run without a pull request admission row.
        return !checksEvent && readAxiosResponseErrorCode(error) === 'run_not_found';
      }
    }

    async function readAdmittedPullRequest(store: DurableWorkflowCoordinatorStore) {
      if (!publishPullRequest || admittedPullRequest) return admittedPullRequest;
      try {
        const admission = await readPullRequestAdmission(store);
        const facts = WorkflowPrAdmissionReviewFactsV1Schema.safeParse(admission?.progress.input);
        if (admission?.index.lifecycle === 'completed' && facts.success && facts.data.occurrenceKey === pullRequestCause.occurrenceKey) {
          admittedPullRequest = facts.data;
          if (accountEncryption && claim.triggerDefinitionEnvelope != null) {
            const reader = createAutomationStoredContentReader(accountEncryption, claim.storageSignal);
            try {
              const payload = await reader.open(claim.triggerDefinitionEnvelope, 'automation_trigger_definition');
              const preferredAccount = await readTriggerGithubAccount(
                readBoundPluginEventTrigger(automationOrigin.automationId, pullRequestCause, payload),
              );
              if (preferredAccount) admittedPullRequest = { ...facts.data, preferredAccount };
            } finally {
              reader.dispose();
            }
          }
        }
      } catch {
        logger.warnLocalFile('[WORKFLOW] Pull request publication failed', { runId: claim.runId, code: 'pull_request_evidence_unavailable' });
      }
      return admittedPullRequest;
    }

    let pullRequestPublication = cancellation?.pullRequestPublication;
    // The local films are gone when the finished Run is published, so their stills wait here.
    const testStills = new Map<string, Promise<Uint8Array | undefined>>();
    const { comment: pullRequestComment, pictures: pullRequestPictures } = readWorkflowPullRequestPolicyV1(accepted.definition.pullRequests);
    const wantsTestStills = Boolean(publishPullRequest) && pullRequestComment !== 'off' && pullRequestPictures !== 'none';
    async function prepareAdmittedPullRequest(run: WorkflowRunSummaryV1, store: DurableWorkflowCoordinatorStore, sendPending: boolean) {
      if (pullRequestPublication || !params.preparePullRequestPublication) return;
      const target = await readAdmittedPullRequest(store);
      if (target) pullRequestPublication = params.preparePullRequestPublication({ run, accepted, target, machineAdmission: claim.machineAdmission, signal: claim.storageSignal }, sendPending);
    }

    async function wantsLocatorRepair(result: WorkflowCoordinatorResult, store: DurableWorkflowCoordinatorStore): Promise<boolean> {
      return result.state === 'failed' && result.reason === WORKFLOW_TESTS_FAILED
        && accepted.definition.purpose === 'suite' && accepted.definition.automaticLocatorRepair !== false
        && isWorkflowLocatorRepairSourceEligible(accepted.source, 'executionSeed' in accepted && accepted.executionSeed !== undefined)
        && await allowsAutomaticLocatorRepair(store);
    }

    async function readLocatorRepairSearchDiagnostic(result: WorkflowCoordinatorResult, store: DurableWorkflowCoordinatorStore) {
      const code = params.readLocatorRepairSearchRefusal?.(accepted);
      if (code === undefined) return undefined;
      try {
        return await wantsLocatorRepair(result, store)
          && (await readAutomaticLocatorRepairOccurrences(claim.runId, accepted, store)).length > 0 ? { code } : undefined;
      } catch (error) {
        // The reason is extra; the tests' own result is saved without it.
        logger.debug('[WORKFLOW] Locator repair search reason unavailable', { runId: claim.runId, errorCode: readAxiosResponseErrorCode(error) ?? readActionErrorCodeV1(error) });
        return undefined;
      }
    }

    async function handOverFinishedPublication(run: WorkflowRunSummaryV1, result: WorkflowCoordinatorResult,
      store: DurableWorkflowCoordinatorStore, publicationRecovery = false) {
      const canPublish = isTerminalAutomationRunStateV3(run.state) || run.state === 'interrupted';
      if (canPublish && publicationRecovery && store.checkpoint.pullRequestPublication?.phase !== 'source') {
        await prepareAdmittedPullRequest(run, store, false);
      }
      const publication = canPublish ? pullRequestPublication : undefined;
      if (publicationRecovery && !publication) return result;
      const needsLocatorRepair = !publicationRecovery && run.workflowCustodyState === 'settled'
        && await wantsLocatorRepair(result, store);
      const followUps = await params.onCommittedTransition?.({ run, result,
        ...(needsLocatorRepair ? { locatorRepair: {
          accepted, signal: claim.storageSignal,
          readOccurrences: () => readAutomaticLocatorRepairOccurrences(run.id, accepted, store),
        } } : {}),
        ...(publication ? { publishPullRequest: () => publication.publishFinished({
          result,
          ...(!publicationRecovery ? { readStill: async (recordId?: string) =>
            await testStills.get(recordId ?? store.checkpoint.rootRecordId) } : {}),
          ...(accepted.definition.purpose === 'suite' && pullRequestComment !== 'off'
            ? { readInvocations: () => store.listByLifecycle({ runId: run.id, lifecycles: WORKFLOW_INVOCATION_LIFECYCLES_V1 }) } : {}),
        }) } : {}),
        ...(publicationRecovery ? { publicationRecovery: true } : {}),
      });
      return followUps?.followUps ? { ...result, followUps: followUps.followUps } : result;
    }

    function readSettledResult(run: WorkflowRunSummaryV1, state: WorkflowCoordinatorResult['state']): WorkflowCoordinatorResult {
      const skip = state === 'skipped' ? WorkflowSkippedReasonV1Schema.safeParse(run.errorCode) : undefined;
      return { state, ...(run.errorCode ? { reason: run.errorCode } : {}),
        ...(skip?.success ? { skippedReason: skip.data } : {}) };
    }

    const storedState = initial.run.state;
    if (storedState === 'succeeded' || storedState === 'failed' || storedState === 'cancelled'
      || storedState === 'skipped' || storedState === 'outcome_uncertain') {
      // Open the committed result before attempting optional, post-commit publication.
      // Re-entering authored execution would reserve work and could repeat settlement.
      let result = readSettledResult(initial.run, storedState);
      if (initial.resultEnvelope !== null) {
        const opened = openWorkflowFinalResultStoredEnvelopeV1({
          ...openMode(encryption), binding: { v: 1, purpose: 'final_result', accountId: params.accountId, runId: claim.runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(initial.resultEnvelope),
        });
        if (opened.kind === 'available') result = { ...result, finalResult: opened.content, finalOutput: opened.content.result.value };
      }
      if (initial.checkpointEnvelope === null) return result;
      const opened = openWorkflowCheckpointStoredEnvelopeV1({
        ...openMode(encryption), binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: claim.runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(initial.checkpointEnvelope),
      });
      if (opened.kind !== 'available') return result;
      if (storedState === 'succeeded' && opened.content.observationFingerprint !== undefined) {
        result = { ...result, observationFingerprint: opened.content.observationFingerprint };
      }
      if (storedState === 'cancelled' && !publishPullRequest) return result;
      let store: DurableWorkflowCoordinatorStore;
      try {
        store = await DurableWorkflowCoordinatorStore.load({
          accountId: params.accountId, runId: claim.runId, parentAttempt: claim.attempt, machineId: params.machineId,
          storage, encryption, rootRecordId: opened.content.rootRecordId, checkpoint: opened.content, revision: initial.run.revision,
        });
        if (storedState === 'succeeded') {
          if (await hasCurrentWorkflowFailure(claim.runId, store)) result = { ...result, completedWithFailures: true };
        } else {
          const root = store.rootIndex && store.readCommittedBindingRow(store.rootIndex.id);
          const progress = root?.index.lifecycle === storedState ? root.progress : undefined;
          const message = progress?.reason?.message;
          const observedAgentTurns = progress?.observedAgentTurns;
          result = {
            ...result,
            ...(message === undefined ? {} : storedState === 'skipped' ? { skippedSummary: message } : { reasonMessage: message }),
            ...(observedAgentTurns === undefined ? {} : { observedAgentTurns }),
          };
        }
      } catch {
        logger.warnLocalFile('[WORKFLOW] Terminal checkpoint could not be restored', { runId: claim.runId });
        return result;
      }
      if (!publishPullRequest || !params.onCommittedTransition) return result;
      try {
        return await handOverFinishedPublication(initial.run, result, store, true);
      } catch {
        logger.warnLocalFile('[WORKFLOW] Pull request publication failed', { runId: claim.runId, code: 'pull_request_publication_unavailable' });
        return result;
      }
    }
    let starterTokenEnded = false;
    let sourceEnded = false;
    const isOpenedAuthorizationCurrent = async (signal?: AbortSignal): Promise<boolean> => {
      const current = await params.resolveAccountEncryption(signal);
      return sameAutomationAccountContentIdentityV1(current.witness, runEncryption.witness)
        && !(sourceEnded = !await params.isAcceptedAuthorizationCurrent({
          authorization: accepted.authorization, onCredentialNotCurrent: () => { starterTokenEnded = true; },
          ...(signal ? { signal } : {}),
        }));
    };

    // Delivering a result to the frozen origin Discussion is admitted work: it keeps the
    // Account-encryption witness and abort signal but never re-reads principal authority.
    const isPublicationEncryptionCurrent = async (signal?: AbortSignal): Promise<boolean> =>
      sameAutomationAccountContentIdentityV1((await params.resolveAccountEncryption(signal)).witness, runEncryption.witness);

    const checkResumeSourceCurrentness = async (signal?: AbortSignal) => {
      try {
        // The Resume Action already compared its actual controller. Rebuilding
        // that controller from accepted.authorization would compare the Run
        // with itself. Key-free person controls still need this source check.
        return await isOpenedAuthorizationCurrent(signal) ? undefined : 'run_access_denied' as const;
      } catch (error) {
        signal?.throwIfAborted();
        const code = WorkflowOperationErrorCodeV1Schema.safeParse(error !== null && typeof error === 'object' && 'code' in error ? error.code : undefined);
        if (!code.success) throw error;
        return code.data;
      }
    };
    let recoveryFailure: Awaited<ReturnType<typeof checkResumeSourceCurrentness>> | 'workspace_unavailable' = claim.workflowResumeRequestedRevision === undefined
      ? undefined
      : await checkResumeSourceCurrentness(claim.signal);

    const placement = accepted.workspaceTarget.sessionPlacement;
    if (!recoveryFailure && accepted.testSelection?.tests.length !== 0 && placement?.kind === 'in_place' && !workspaceSource) {
      workspaceSource = await selectManagedWorkflowWorkspaceSource({ workspace: placement.workspace,
        accountId: params.accountId, restore: params.restoreManagedWorkspaceSource, signal: claim.signal }) ?? undefined;
      if (!workspaceSource) recoveryFailure = 'workspace_unavailable';
    }
    const destinations = deriveWorkflowDestinationsV1({ definition: accepted.authoredDefinition, children: accepted.frozenChildren,
      materializedLeaves: accepted.materializedLeaves, originSessionId: accepted.origin?.originSessionId }).leaves;
    let checkpoint: WorkflowCheckpointEnvelopeV1;
    let rootRecordId: string;
    let currentRun: WorkflowRunSummaryV1 = initial.run;
    let revision = initial.run.revision;
    let createdRoot: ConstructorParameters<typeof DurableWorkflowCoordinatorStore>[0]['createdRoot'];
    // A fresh start that will run at once prepares recipients first and opens
    // its root running, so no separate running transition follows.
    const startsOnInitialize = initial.checkpointEnvelope === null && !recoveryFailure;
    if (startsOnInitialize) await prepareRecipients(claim.signal, initial.keyCensus);
    // Cooldown can open prior root state during fresh initialization. An Action
    // opens its prior look only when a new invocation needs it, including on Resume.
    let priorAlertProgress: Pick<WorkflowProgressEnvelopeV1, 'alertConditionStates' | 'alertHistoryUnknown'> | undefined;
    const topLevel = accepted.authoredDefinition.blocks;
    const listProducers = new Set(topLevel.flatMap(block => block.kind === 'action'
      && block.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID && block.onlyWhen?.kind === 'list_changed'
      ? [block.onlyWhen.producer.blockId] : []));
    const sampledActions = new Map(topLevel.flatMap((block, ordinal) =>
      block.kind === 'action' && ((block.actionId === ACTION_INVOKE_ACTION_ID_V1 && block.report?.previousSampleInput)
        || (block.actionId === DISCUSSION_READ_ACTION_ID_V1 && listProducers.has(block.id)))
        ? [[block.id, String(ordinal)] as const] : []));
    const carriesAlertState = startsOnInitialize
      && [accepted.authoredDefinition, ...Object.values(accepted.frozenChildren)].some(definition =>
        walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).some(block =>
          block.kind === 'action' && block.actionId === NOTIFICATION_NOTIFY_ME_ACTION_ID
          && isWorkflowSeriesCondition(block.onlyWhen)));
    const historyAutomationId = claim.automationId;
    const triggerCause = claim.automationCause?.kind === 'trigger' ? claim.automationCause : undefined;
    const executeContext = !recoveryFailure && historyAutomationId && triggerCause && (carriesAlertState || sampledActions.size > 0)
      ? { ...buildWorkflowActionContext({ ...accepted, runId: claim.runId }, params.requesterWorkAttributionV1),
        ...(claim.signal ? { signal: claim.signal } : {}) }
      : undefined;
    const historyParams = executeContext && historyAutomationId && triggerCause ? {
      automationId: historyAutomationId, triggerId: triggerCause.triggerId,
      actionExecutor: params.execution.detachedRun.actionExecutor, context: executeContext,
      before: { runId: claim.runId, occurredAt: triggerCause.occurredAt, includeUnstamped: carriesAlertState },
    } : undefined;
    const history = historyParams ? createPriorWorkflowHistoryReader(historyParams) : undefined;
    if (carriesAlertState && historyParams && history) {
      const prior = await readPriorWorkflowAlertHistory(historyParams, history);
      if (prior.kind === 'unavailable') return { state: 'failed', reason: prior.reason, preInitializationFailure: true };
      if (prior.kind === 'found') priorAlertProgress = { alertConditionStates: prior.states };
      if (prior.kind === 'comparison_unknown') priorAlertProgress = { alertHistoryUnknown: true };
    }
    const priorLooks = new Map<string, Promise<WorkflowInvocationDetailV1 | undefined>>();
    const findPriorLook = async (blockId: string, memberOrdinal: string): Promise<WorkflowInvocationDetailV1 | undefined> => {
      if (!history) return undefined;
      for await (const prior of history.readRoots()) {
        if (prior.kind === 'unreadable') continue;
        if (prior.kind === 'open_failed') throw createActionExecuteFailureError(prior.failure);
        if (!prior.earlierOccurrence) continue;
        const source = await history.openInvocation(prior.runId, prior.recordId, memberOrdinal);
        if (!source.ok) {
          claim.signal?.throwIfAborted();
          if (source.errorCode === 'run_not_found' || source.errorCode === 'history_not_readable') continue;
          throw createActionExecuteFailureError(source);
        }
        const look = WorkflowInvocationListResultV1Reader.parse(source.result).invocationDetails?.find(detail =>
          detail.index.lifecycle === 'completed' && detail.progress.invocationPath.blockId === blockId
          && detail.progress.execution?.kind === 'action');
        if (look) return look;
      }
      return undefined;
    };
    const readPriorLook = (blockId: string) => {
      const memberOrdinal = sampledActions.get(blockId);
      if (memberOrdinal === undefined) return undefined;
      const prior = priorLooks.get(blockId);
      if (prior) return prior;
      const lookup = findPriorLook(blockId, memberOrdinal);
      priorLooks.set(blockId, lookup);
      return lookup;
    };
    if (initial.checkpointEnvelope === null) {
      const initialized = await initializeFreshRoot({ accepted, encryption, revision, destinations,
        startsRunning: startsOnInitialize, priorAlertProgress });
      checkpoint = initialized.checkpoint;
      rootRecordId = initialized.rootRecordId;
      currentRun = initialized.run;
      revision = initialized.run.revision;
      createdRoot = initialized.createdRoot;
    } else {
      const envelope = parseWorkflowStoredContentEnvelopeV1(initial.checkpointEnvelope);
      const opened = openWorkflowCheckpointStoredEnvelopeV1({
        ...openMode(encryption), binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: claim.runId }, envelope,
      });
      if (opened.kind !== 'available') return refuseUnreadableStoredContent(opened);
      checkpoint = opened.content;
      rootRecordId = checkpoint.rootRecordId;
    }

    if (!recoveryFailure && checkpoint.frontier.paused) {
      checkpoint = { ...checkpoint, frontier: { ...checkpoint.frontier, paused: false } };
    }
    const durableStore = await DurableWorkflowCoordinatorStore.load({
      accountId: params.accountId, runId: claim.runId, parentAttempt: claim.attempt, machineId: params.machineId,
      storage, encryption, rootRecordId, checkpoint, revision,
      canReportWorkflowOnStop: params.canReportWorkflowOnStop,
      originSessionId: accepted.origin?.originSessionId,
      authoredDefinition: accepted.authoredDefinition,
      definition: accepted.definition,
      frozenChildren: accepted.frozenChildren,
      materializeInsertion: async (definition, insertion, signal) => {
        const unavailable = { ok: false, error: { code: 'target_unavailable' } } as const;
        const { credentials } = params.execution;
        const restrictedLaunchFacts = claim.restrictedFirstStart?.launchFacts
          ?? credentials.heldWorkflowRun?.birth.launchFacts ?? credentials.pressedWorkflowRun?.launchFacts;
        if (!params.resolveMaterializationHost || accepted.startedBy === 'agent'
          || (credentials.heldWorkflowRun || credentials.pressedWorkflowRun) && !restrictedLaunchFacts) return unavailable;
        const { machineDriveReach, machineDriveReachCallerMachineId } = accepted.authorization;
        const originSessionId = accepted.origin?.originSessionId;
        let host: Awaited<ReturnType<NonNullable<typeof params.resolveMaterializationHost>>>;
        try {
          host = await params.resolveMaterializationHost({ runId: claim.runId, workDepth: accepted.workDepth,
            directory: accepted.workspaceTarget.project.directory, originSessionId, restrictedLaunchFacts,
            machineDriveReach, machineDriveReachCallerMachineId, signal });
        } catch {
          signal?.throwIfAborted();
          return unavailable;
        }
        return await materializeWorkflowAcceptedSnapshotV1({
          definition, insertion, roleOverrides: accepted.roleOverrides,
          context: { source: accepted.source, inputs: accepted.inputs, origin: accepted.origin,
            authorization: accepted.authorization, machineId: accepted.machineId,
            executionTarget: accepted.executionTarget, workspaceTarget: accepted.workspaceTarget, subject: accepted.subject },
          roleSelection: host.roleSelection, effects: host.effects,
          ...(restrictedLaunchFacts ? { holdsOnlyRunKey: true } : {}),
          admission: accepted.startedBy === 'trigger'
            ? { kind: 'trigger', workDepth: accepted.workDepth, admitLeaf: host.admitLeaf }
            : { kind: 'user' },
        });
      },
      discussionRound: readWorkflowDiscussionRoundBindingV1(accepted),
      ...(createdRoot ? { createdRoot } : {}),
      destinations,
    });
    durableStopStore = durableStore;
    await durableStore.refreshStepProgress();
    const rootAtStart = durableStore.rootIndex;
    if (!rootAtStart) throw new Error('workflow_root_invocation_missing');
    rootRecordId = rootAtStart.id;
    const runCancelCleanup = initial.run.hasCleanup === true && rootAtStart.lifecycle === 'cancel_requested';
    if (runCancelCleanup) durableStore.cancelCleanup = true;
    // Settling reads it, also where a failed recovery settles before the Run goes on.
    let answerRecording: Parameters<NonNullable<Parameters<typeof createWorkflowCoordinator>[0]['retainAnswerRecording']>>[0] | undefined;
    const discardAnswerRecording = () => answerRecording?.dispose();
    let discussionPublicationPending = false;
    if (recoveryFailure) {
      const root = await durableStore.readByLogicalInvocation(rootRecordId);
      if (!root) throw new Error('workflow_root_invocation_missing');
      await durableStore.commitFact({ key: root.key, lifecycle: root.lifecycle,
        reason: recoveryFailure, reasonMessage: recoveryFailure === 'workspace_unavailable'
          ? 'The retained workspace is unavailable'
          : sourceEnded && !starterTokenEnded && accepted.authorization.sourceAuthority
            ? 'The connection this Run was started through is gone. Stop this Run and start a new one as yourself.'
            : readWorkflowOperationProblemCopyV1(recoveryFailure, starterTokenEnded ? { reason: 'credential_not_current' } : undefined).text });
      const active = await durableStore.listByLifecycle({ runId: claim.runId,
        lifecycles: ['admitting', 'running', 'waiting_for_approval', 'needs_attention', 'cancel_requested', 'outcome_uncertain'] });
      const hasInputCustody = active.some(row => (row.blockKind === 'step' || row.blockKind === 'action')
        && (row.execution !== undefined || row.lifecycle === 'admitting' || row.lifecycle === 'cancel_requested' || row.lifecycle === 'outcome_uncertain'));
      const control = await durableStore.readControl();
      const state = control === 'cancel_requested' ? 'cancelled' : hasInputCustody ? 'interrupted' : 'paused';
      // A denied resumed boundary owns no input. Reclaimed active custody must
      // remain recoverable rather than being mislabeled a quiescent pause.
      if (state !== 'paused') {
        await prepareAdmittedPullRequest(currentRun, durableStore, false);
        return await settleCoordinatorResult({ state, reason: recoveryFailure });
      }
      const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        ...sealMode(encryption), binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: claim.runId },
        checkpoint: { ...durableStore.checkpoint, frontier: { ...durableStore.checkpoint.frontier, paused: state === 'paused' } },
      }));
      await storage.execute({ operation: 'transition', runId: claim.runId, parentAttempt: claim.attempt,
        accountCurrentness: encryption.witness, expectedRevision: durableStore.revision, state, checkpointEnvelope });
      return { state, reason: recoveryFailure };
    }
    if (!startsOnInitialize) await prepareRecipients(claim.signal, initial.keyCensus);
    if (!startsOnInitialize && (rootAtStart.lifecycle === 'pending' || initial.run.state === 'claimed')) {
      const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
        ...sealMode(encryption), binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: claim.runId },
        checkpoint: durableStore.checkpoint,
      }));
      const started = WorkflowRunSummaryV1Reader.parse(await storage.execute({
        operation: 'transition', runId: claim.runId, parentAttempt: claim.attempt,
        accountCurrentness: encryption.witness,
        expectedRevision: durableStore.revision,
        state: 'running', checkpointEnvelope,
        ...(rootAtStart.lifecycle === 'pending' ? {
          invocationTransitions: [{ id: rootAtStart.id, expectedLifecycle: 'pending', expectedContentRevision: rootAtStart.contentRevision, lifecycle: 'running' }],
        } : {}),
      }));
      currentRun = started;
      durableStore.applyParentTransition(started, rootAtStart.lifecycle === 'pending' ? 'running' : rootAtStart.lifecycle);
    }
    await prepareAdmittedPullRequest(currentRun, durableStore, createdRoot !== undefined);
    const resolveSharedSessionConversation = async ({ conversationBinding }: Readonly<{ conversationBinding?: WorkflowConversationBinding }>) => {
      const record = await durableStore.resolveSharedInvocation(conversationBinding);
      return (record?.execution?.kind === 'session' || record?.execution?.kind === 'session_ready') && record.workspace?.descriptor
        ? { sessionId: record.execution.sessionId, machineId: record.workspace.descriptor.machineId,
            directory: record.workspace.descriptor.directory }
        : null;
    };
    const resolveProducerSessionConversation = async ({ producer, producerBinding }: Readonly<{
      producer: import('@happier-dev/protocol').WorkflowAuthoredProducerRef;
      producerBinding?: WorkflowProducerBinding;
    }>) => {
      if (!producerBinding) throw new Error('workflow_producer_binding_missing');
      const record = await producerBinding.resolve(producer);
      return (record?.execution?.kind === 'session' || record?.execution?.kind === 'session_ready') && record.workspace?.descriptor
        ? { sessionId: record.execution.sessionId, machineId: record.workspace.descriptor.machineId,
            directory: record.workspace.descriptor.directory }
        : null;
    };
    const runStartupScope = createWorkflowRunSessionStartupScope({
      registerStart: creationKey => {
        detachForStop.signal.throwIfAborted();
        const start = stop.starts.get(creationKey) ?? { dispatched: false };
        stop.starts.set(creationKey, start);
        return {
          beforeDispatch: () => {
            detachForStop.signal.throwIfAborted();
            start.dispatched = true;
          },
          isBeforeDispatch: () => detachForStop.signal.aborted && !start.dispatched,
        };
      },
      ...(claim.signal ? { signal: claim.signal } : {}),
    });
    const claimSandboxLifetime = new AbortController();
    let runSandbox: Awaited<ReturnType<OpenWorkflowRunSandbox>> | undefined;
    claim.signal?.addEventListener('abort', discardAnswerRecording, { once: true });
    try {
    if (placement?.kind === 'machine' && placement.configuredSandbox && !claim.creationSetupFailure) {
      if (!params.openRunSandbox) return await settleCoordinatorResult({ state: 'failed', reason: 'workspace_unavailable' });
      const signal = claim.signal ? AbortSignal.any([claim.signal, claimSandboxLifetime.signal]) : claimSandboxLifetime.signal;
      try {
        const { managedCreationId } = parseRunSnapshot(await storage.execute({ operation: 'get', runId: claim.runId }));
        if (!runCancelCleanup || managedCreationId) {
          runSandbox = await params.openRunSandbox({ runId: claim.runId, managedCreationId,
            selection: placement.configuredSandbox, project: accepted.workspaceTarget.project,
            projectFiles: accepted.workspaceTarget.projectFiles ?? placement.projectFiles,
            settledProjectFiles: durableStore.checkpoint.runSandboxProjectFiles,
            retainProjectFiles: async projectFiles => {
              currentRun = await durableStore.retainRunSandboxProjectFiles(projectFiles);
            },
            signal });
          workspaceSource = runSandbox.source;
        }
      } catch (error) {
        signal.throwIfAborted();
        const failure = parseActionExecuteFailure(error)
          ?? (error instanceof Error ? parseActionExecuteFailure(error.cause) : null);
        if (failure?.errorCode === SAVED_CONTENT_AUTHORSHIP_REQUIRED) {
          return await settleCoordinatorResult({ state: 'failed', reason: failure.errorCode,
            reasonMessage: failure.error, failureCause: failure.failureCause });
        }
        // Claiming the Run again can't change a refusal its owner marks as final.
        if (error instanceof ManagedMachineControllerError || (isPluginError(error) && !error.retryable)) {
          return await settleCoordinatorResult({ state: 'failed', reason: error.code });
        }
        if (!failure) throw error;
        return await settleCoordinatorResult({ state: 'failed', reason: failure.failureCause?.errorCode ?? failure.errorCode });
      }
    }
    const { materializedLeaves } = accepted;
    const { sessionStartup: startSession } = params.execution;
    const isAcceptedStep = (creationKey: string) => durableStore.resolveAdmittedStep(accepted, creationKey);
    const sessionStartup: typeof startSession = startSession && (request => startSession({ ...request, isAcceptedStep, homeReadConnection: params.homeReadConnection }));
    // An encrypted Run seals its Team. For a pressed Run Home supplies only that admitted Team's Session policy.
    const visibleTeamId = readWorkflowSessionStartVisibleTeamId(encryption.runCrypto.mode, accepted, initial.keyCensus);
    let pressedTeamPolicy: TeamSessionCreationPolicyV1 | null | undefined;
    if (params.execution.enrolledRunAdmission?.pressed && visibleTeamId) {
      const teamSnapshot = initial.pressedTeamPolicy === undefined && claimedSnapshot
        ? parseRunSnapshot(await storage.execute({ operation: 'get', runId: claim.runId }, { signal: claim.signal }))
        : initial;
      pressedTeamPolicy = teamSnapshot.keyCensus.visibleTeamId === visibleTeamId ? teamSnapshot.pressedTeamPolicy ?? null : null;
    }
    const stepPlacement = accepted.workspaceTarget.newSessionPlacement;
    const { machineDriveReach, machineDriveReachCallerMachineId, principal } = accepted.authorization;
    const callerMachineId = machineDriveReachCallerMachineId ?? null;
    const admission = claim.machineAdmission;
    const remoteStartRefusal = principal.kind === 'api' ? WORKFLOW_API_TOKEN_REMOTE_SESSION_REQUIRES_LEAD_V1
      : encryption.runCrypto.mode === 'e2ee' && admission && admission.actorAccountId !== admission.custodianAccountId
        ? WORKFLOW_ENCRYPTED_REMOTE_SESSION_REQUIRES_OWN_LEAD_V1 : undefined;
    const reachableMachines = machineDriveReach?.kind === 'machines' ? machineDriveReach.machineIds
      : machineDriveReach?.kind === 'own_machine' ? (callerMachineId ? [callerMachineId] : []) : undefined;
    const mayCopyProject = workflowRequesterMayCopyProject(accepted.authorization)
      && (!admission || admission.actorAccountId === admission.custodianAccountId);
    const allowedMachineIds = remoteStartRefusal
      ? [params.machineId].filter(machineId => !reachableMachines || reachableMachines.includes(machineId))
      : reachableMachines;
    const placementPublisher = { runId: claim.runId, publisherMachineId: params.machineId };
    const selectPoolMachines = (poolId: string, requestKeys: string[], signal: AbortSignal, unavailable?: ReadonlySet<string>) =>
      retryHomeOperation(poolReplyRetry(signal), async () => {
        const outcome = await requestPoolPlacement({ operation: 'select', ...placementPublisher, poolId, requestKeys,
          ...(unavailable?.size ? { unavailableMachineIds: [...unavailable] } : {}) }, signal);
        if (outcome.kind !== 'selected') throw new Error('workflow_pool_placement_response_invalid');
        return outcome.results;
      });
    const waitForPoolPlacement = (wait: MachinePoolCapacityWaitV1, signal: AbortSignal, machineId?: string,
      unavailable?: ReadonlySet<string>) => retryHomeOperation(poolReplyRetry(signal), async () => {
        await requestPoolPlacement({ operation: 'wait', ...placementPublisher, poolId: wait.poolId, blockers: wait.blockers,
          ...(wait.code === undefined ? {} : { code: wait.code }),
          ...(machineId === undefined ? {} : { committed: true }),
          ...(unavailable?.size ? { unavailableMachineIds: [...unavailable] } : {}) }, signal,
          machineId === undefined ? allowedMachineIds : allowedMachineIds?.filter(id => id === machineId) ?? [machineId]);
      });
    const poolPlacement = stepPlacement && createWorkflowPoolPlacement({
      select: (requestKeys, signal) => selectPoolMachines(stepPlacement.poolId, requestKeys, signal),
      wait: waitForPoolPlacement,
    });
    function poolReplyRetry(signal: AbortSignal) {
      return { signal, pollIntervalMs: REMOTE_HOME_ENROLLMENT_POLL_INTERVAL_MS };
    }
    const waitForCommittedPoolCapacity = poolPlacement && (async (wait: MachinePoolCapacityWaitV1, signal: AbortSignal) => {
      const began = performance.now();
      await poolPlacement.wait(wait, signal, wait.blockers[0]?.machineId);
      // Home can see room while the Machine has starts in progress for other Accounts.
      // An immediate Home reply must yield before replaying the same refused start.
      const remaining = REMOTE_HOME_ENROLLMENT_POLL_INTERVAL_MS - (performance.now() - began);
      if (remaining > 0) await waitForHomeRetry(remaining, signal);
    });
    async function requestPoolPlacement(input: MachinePoolWorkflowPlacementInputV1, signal: AbortSignal, machineIds = allowedMachineIds) {
      const body = { ...input, ...(machineIds === undefined ? {} : { allowedMachineIds: machineIds }) };
      const path = MACHINE_POOL_WORKFLOW_PLACEMENT_PATH_V1;
      const { signAsThisComputer } = await import('./heldWorkflowSessionStart');
      const headers = await signAsThisComputer(params.execution.credentials.token)(path, body);
      if (!headers) throw new WorkflowSessionCompositionError('permission_denied');
      const response = await axios.post<unknown>(`${resolveServerHttpBaseUrl()}${path}`, body, {
        headers, signal, validateStatus: () => true, maxRedirects: 0,
      });
      const refusal = MachinePoolErrorV1Schema.safeParse(response.data);
      if (refusal.success) throw new WorkflowSessionCompositionError(refusal.data.code);
      const outcome = MachinePoolWorkflowPlacementResultV1Schema.safeParse(response.data);
      const expected = input.operation === 'select' ? 'selected' : 'changed';
      if (response.status >= 200 && response.status < 300 && outcome.success) {
        if (outcome.data.kind === expected) return outcome.data;
        if (outcome.data.kind === 'server_shutdown') {
          throw Object.assign(new Error('Home stopped during Workflow pool placement'), { retryable: true });
        }
      }
      const code = readServerRefusalCode(response.data);
      const failure = createHttpStatusError(response.status, 'Workflow pool reply unavailable');
      const disposition = classifyServerEndpointError(failure);
      // A proxy can cut the exchange with an empty success reply or a retryable HTTP status.
      const emptyReply = response.status >= 200 && response.status < 300 && (response.data == null || response.data === '');
      if (emptyReply || (disposition.retryable && disposition.kind !== 'generation_conflict')) {
        throw carryServerRetryAfter(Object.assign(failure, { retryable: true }), response);
      }
      const authCode = isAuthenticationStatus(response.status)
        ? createAuthenticationHttpStatusError(response.status, NOT_AUTHENTICATED_MESSAGE, response.data).code
        : undefined;
      throw new WorkflowSessionCompositionError(code ?? authCode ?? (response.status === 404 ? 'not_found' : 'target_unavailable'));
    }
    const selectPressedPoolMachine = async (poolId: string, requestKey: string, signal?: AbortSignal) => {
      const response = await axios.post<unknown>(
        `${resolveServerHttpBaseUrl()}${machinePoolActionEndpointPathV1('machines.pools.resolve')}`, {
          purpose: 'workflow', poolId, requestKey,
          ...(allowedMachineIds === undefined ? {} : { allowedMachineIds }),
        }, {
          headers: { Authorization: `Bearer ${params.execution.credentials.token}` },
          signal, validateStatus: () => true,
        },
      );
      const refusal = MachinePoolErrorV1Schema.safeParse(response.data);
      if (refusal.success) throw new WorkflowSessionCompositionError(refusal.data.code);
      const selection = MachinePoolResolveResultV1Schema.safeParse(response.data);
      if (!selection.success || selection.data.poolId !== poolId) throw new WorkflowSessionCompositionError('target_unavailable');
      if (selection.data.kind === 'resolved') return selection.data;
      if (selection.data.kind === 'unavailable' && (selection.data.code || selection.data.reason === 'presence_unavailable')) {
        throw new WorkflowSessionCompositionError(selection.data.code ?? selection.data.reason);
      }
      throw new WorkflowSessionCompositionError(remoteStartRefusal
        ?? (selection.data.kind === 'unavailable' ? selection.data.reason : 'no_available_machine'));
    };
    const projectFiles = readSessionPlacementProjectFilesV1(placement, accepted.workspaceTarget.projectFiles);
    const requiresProjectFiles = Boolean((projectFiles.projectFiles && projectFiles.projectFiles.kind !== 'none')
      || projectFiles.projectFilesSource);
    const projectCopyPlacement = (machineId: string) => {
      const serverId = params.execution.serverIdentityId;
      return serverId && mayCopyProject && !runSandbox ? resolveWorkflowSessionProjectCopyPlacement({
        project: accepted.workspaceTarget.project, placement, projectFiles: accepted.workspaceTarget.projectFiles,
        leadMachineId: params.machineId, target: { serverId, machineId },
      }) : undefined;
    };
    const prepareFreshSessionPlacement = async (execution: Parameters<WorkflowStepPreparer>[0]) => {
      if (execution.invocation.workspace?.descriptor || !execution.invocationRecordId) return undefined;
      const launch = execution.participant?.kind === 'model' ? execution.participant.launch : undefined;
      const requestId = readWorkflowStepSessionCreationKey(claim.runId, execution.invocationRecordId);
      const signal = execution.signal ?? claim.signal ?? new AbortController().signal;
      let selected: Extract<ReturnType<typeof MachinePoolResolveResultV1Schema.parse>, { kind: 'resolved' }> | undefined;
      if (!launch && stepPlacement && poolPlacement) {
        const startSurface = accepted.origin?.actionPolicy?.surface;
        const automatic = execution.invocation.previousAttemptRecordId === undefined
          && (execution.item !== undefined || execution.iteration !== undefined || currentRun.origin.kind === 'automation'
            || accepted.startedBy !== 'user' || startSurface === 'mcp' || startSurface === 'api' || principal.kind === 'api');
        const unavailableMachineIds = execution.unavailablePoolMachines ?? new Set<string>();
        if (!automatic && unavailableMachineIds.size === 0 && !execution.invocation.poolCapacityWait) {
          selected = await selectPressedPoolMachine(stepPlacement.poolId, requestId, signal);
        } else {
          let wait = execution.invocation.poolCapacityWait;
          for (;;) {
            if (wait) {
              await execution.onPoolCapacityWait?.(wait);
              if (unavailableMachineIds.size > 0) await waitForPoolPlacement(wait, signal, undefined, unavailableMachineIds);
              else await poolPlacement.wait(wait, signal);
              wait = undefined;
              unavailableMachineIds.clear();
            }
            signal.throwIfAborted();
            const choice = unavailableMachineIds.size === 0 ? await poolPlacement.select(requestId, signal)
              : (await selectPoolMachines(stepPlacement.poolId, [requestId], signal, unavailableMachineIds))[0];
            if (!choice) throw new WorkflowSessionCompositionError('target_unavailable');
            signal.throwIfAborted();
            if (choice.poolId !== stepPlacement.poolId) throw new WorkflowSessionCompositionError('target_unavailable');
            if (choice.kind === 'resolved') {
              selected = choice;
              break;
            }
            if (choice.kind === 'waiting_for_capacity') {
              wait = choice;
              continue;
            }
            throw new WorkflowSessionCompositionError((choice.kind === 'unavailable' ? choice.code : undefined)
              ?? remoteStartRefusal ?? (choice.kind === 'unavailable' ? choice.reason : 'no_available_machine'));
          }
        }
      }
      const machineId = launch?.executionTarget.machineId ?? selected?.machineId;
      const poolWorkerStart = selected && (selected.poolWorkerStart ?? { poolId: selected.poolId, startOrigin: 'press' as const });
      if (!machineId) return undefined;
      if (machineDriveReach && readMachineReachDenialDetailsV1(machineDriveReach, callerMachineId, machineId)) {
        throw new WorkflowSessionCompositionError('machine_reach_denied');
      }
      if (remoteStartRefusal && machineId !== params.machineId) throw new WorkflowSessionCompositionError(remoteStartRefusal);
      if (machineId === params.machineId) {
        return launch ? undefined : {
          workspace: { machineId, directory: accepted.workspaceTarget.project.directory }, poolWorkerStart,
        };
      }
      const [receiver] = await listCurrentAccountMachines({
        credentials: params.execution.credentials, token: params.execution.credentials.token,
        machineIds: [machineId], projection: 'hostFacts', signal: execution.signal,
      });
      if (receiver?.access?.custodian.accountId !== params.accountId) throw new WorkflowSessionCompositionError('target_unavailable');
      const serverId = params.execution.serverIdentityId;
      const copyPlacement = projectCopyPlacement(machineId);
      const authoredDirectory = launch?.directory ?? (execution.execution.conversation?.kind === 'fresh'
        ? execution.execution.conversation.directory : undefined);
      if (requiresProjectFiles && (!copyPlacement || authoredDirectory)) {
        throw new WorkflowSessionCompositionError(WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1);
      }
      if (!serverId || !params.execution.remoteSessionStartup || !params.execution.prepareFreshSessionTarget) {
        throw new WorkflowSessionCompositionError('target_unavailable');
      }
      const directory = copyPlacement ? { kind: 'managed' as const }
        : authoredDirectory ?? { kind: 'path' as const, path: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 };
      const prepareTarget = params.execution.prepareFreshSessionTarget;
      const sessionCreationTag = deriveWorkflowSessionCreationTag(serverId, claim.runId, requestId);
      signal.throwIfAborted();
      const prepared = await prepareTarget({ executionTarget: { serverId, machineId }, directory,
        sessionCreationTag, signal: execution.signal });
      if (!prepared.ok) {
        const failure = projectSessionSpawnNewRefusalFailureV1(prepared.result);
        // No launch was sent: this request can only prepare the target directory.
        const unavailable = poolWorkerStart && prepared.result.code === 'machine_offline'
          && readWorkflowSessionTargetUnavailable(machineId, prepared.result.code, false);
        if (unavailable) throw unavailable;
        throw new WorkflowSessionCompositionError(failure.errorCode, failure.error,
          undefined, undefined, undefined, failure.failureCause);
      }
      return { workspace: { machineId, directory: prepared.preparedTarget.directory }, poolWorkerStart };
    };
    const { remoteSessionStartup } = params.execution;
    const freshConversation = createProductionFreshWorkflowSessionConversation({
      credentials: params.execution.credentials,
      serverId: params.execution.serverId,
      ...(params.execution.serverIdentityId ? { serverIdentityId: params.execution.serverIdentityId } : {}),
      machineId: params.machineId,
      workDepth: accepted.workDepth,
      originRunId: claim.runId,
      projectWorkspace: accepted.workspaceTarget.project,
      ...(runSandbox ? { managedTargetPlacement: { managedId: runSandbox.managedId, workspaceRoot: runSandbox.rootPath,
        projectFiles: { kind: 'none' } } } : {
        ...(placement ? { sessionPlacement: placement } : {}),
        ...(accepted.workspaceTarget.projectFiles ? { projectFiles: accepted.workspaceTarget.projectFiles } : {}),
      }),
      ...(accepted.origin?.originSessionId ? { originSessionId: accepted.origin.originSessionId } : {}),
      startedByOriginAgent: isWorkflowRunStartedByOriginAgentV1(accepted),
      ...(accepted.origin?.discussion ? { discussionOrigin: accepted.origin.discussion } : {}),
      machineAdmissionTransport: params.execution.machineAdmissionTransport,
      visibleTeamId,
      pressedTeamPolicy,
      runStartupScope,
      ...(params.execution.action ? { action: params.execution.action } : {}),
      ...(sessionStartup ? { sessionStartup } : {}),
      ...(remoteSessionStartup ? { remoteSessionStartup } : {}),
      ...(waitForCommittedPoolCapacity ? { waitForPoolCapacity: waitForCommittedPoolCapacity } : {}),
    });
    const resolveFrozenRole = (executionParams: Pick<Parameters<WorkflowStepExecutor>[0], 'role'>) => executionParams.role;
    const homeOrigin = createWorkflowHomeOriginInput(storage);
    const conversations = createProductionWorkflowConversationOwner({
      credentials: params.execution.credentials,
      homeOrigin,
      serverId: params.execution.serverId,
      machineId: params.machineId,
      createFreshConversation: async input => {
        const remoteProjectCopyPlacement = projectCopyPlacement(input.workspace.machineId);
        try {
          return await freshConversation({ ...input, remoteProjectCopyPlacement });
        } catch (error) {
          // A copy may have completed before the receiver refused the Session launch.
          if (requiresProjectFiles && error instanceof WorkflowSessionTargetUnavailable) {
            throw new WorkflowSessionCompositionError(error.code, error.message);
          }
          throw error;
        }
      },
      resolveSharedRunConversation: resolveSharedSessionConversation,
      resolveProducerConversation: resolveProducerSessionConversation,
      resolveExistingSessionConversation: params.execution.resolveExistingSessionConversation,
      resolveFrozenRole,
    });
    const resolveRoleInstructions = async (executionParams: Parameters<WorkflowStepExecutor>[0], existing?: WorkflowSessionConversation | null) => {
      const role = resolveFrozenRole(executionParams);
      const conversation = executionParams.conversationBinding ?? executionParams.execution.conversation;
      const origin = existing?.origin;
      const slot = origin?.discussionParticipant?.participantSlotId;
      const continuesExistingSession = conversation?.kind === 'from_step' && Boolean(existing)
        && (origin?.kind === 'run_step' ? origin.runId !== claim.runId : slot === undefined || !await isAcceptedStep(slot));
      const writesIntoExistingSession = workflowStepWritesIntoExistingSessionV1(conversation, () => continuesExistingSession);
      // A Session that already exists keeps its own rules.
      return renderWorkflowRoleInstructions(role, accepted.authorization, writesIntoExistingSession);
    };
    const detachedRunDeps: WorkflowDetachedExecutionRunStepExecutorDeps = {
      ...params.execution.detachedRun,
      workDepth: accepted.workDepth,
      usageLimitRecoveryPreference: projectUsageLimitRecoveryAdmissionV1(
        accepted.startSettingsApplied?.[USAGE_LIMIT_RECOVERY_PREFERENCE_SETTING_ID]?.usageLimitRecoveryDecision,
      ),
      resolveRoleInstructions,
      buildActionContext: async (executionParams) => {
        const role = resolveFrozenRole(executionParams);
        const context = await params.execution.detachedRun.buildActionContext(executionParams);
        return {
          ...context,
          ...(role ? { agentStartWorkspaceWrites: resolveWorkspaceWritesV1(context.agentStartWorkspaceWrites, role.workspaceWrites) } : {}),
          executionRunPermissionRequestStore: createPermissionRequestStore(workflowInvocationKey({
            runId: executionParams.runId,
            blockId: executionParams.invocation.invocationPath.blockId,
            scope: executionParams.invocation.invocationPath.scope,
            attempt: Number(executionParams.invocation.attempt),
          })),
        };
      },
      resolveSharedRunConversation: async ({ conversationBinding }) => {
        const record = await durableStore.resolveSharedInvocation(conversationBinding);
        return record?.execution?.kind === 'detached_run' && record.workspace?.descriptor
          ? {
              runId: record.execution.runId,
              machineId: record.workspace.descriptor.machineId,
              directory: record.workspace.descriptor.directory,
              ...(record.execution.runtimeSelection
                ? { runtimeSelection: record.execution.runtimeSelection }
                : {}),
              ...(record.execution.providerResumeIdentity
                ? { providerResumeIdentity: record.execution.providerResumeIdentity }
                : {}),
            }
          : null;
      },
      resolveProducerConversation: async ({ producer, producerBinding }) => {
        if (!producerBinding) throw new Error('workflow_producer_binding_missing');
        const record = await producerBinding.resolve(producer);
        return record?.execution?.kind === 'detached_run' && record.workspace?.descriptor
          ? {
              runId: record.execution.runId,
              machineId: record.workspace.descriptor.machineId,
              directory: record.workspace.descriptor.directory,
              ...(record.execution.runtimeSelection
                ? { runtimeSelection: record.execution.runtimeSelection }
                : {}),
              ...(record.execution.providerResumeIdentity
                ? { providerResumeIdentity: record.execution.providerResumeIdentity }
                : {}),
            }
          : null;
      },
    };
    const rootInvocation = await durableStore.readByLogicalInvocation(rootRecordId);
    if (!rootInvocation) throw new Error('workflow_root_invocation_missing');
    if (rootInvocation.reason !== undefined
      && rootInvocation.reason !== WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1
      && (rootInvocation.lifecycle === 'running' || rootInvocation.lifecycle === 'needs_attention')) {
      await durableStore.commitFact({ key: rootInvocation.key, lifecycle: 'running' });
    }
    // A refused/aborted publication stays unresolved until the enclosing Run
    // settles it. Only the final successful approval can release this attention.
    let unresolvedPublicationApprovals = 0;
    const reconcilePublicationAttention = () => durableStore.reconcilePublicationApprovalAttention(() => unresolvedPublicationApprovals > 0);
    const publishDiscussionResult = accepted.resultDelivery?.kind === 'originating_discussion'
      ? createWorkflowDiscussionResultPublisher({
        credentials: params.execution.credentials, origin: accepted.resultDelivery,
        isCurrent: isPublicationEncryptionCurrent,
        findApproval: async (publication, signal) => {
          if (!('kind' in publication) || !params.execution.serverIdentityId) return undefined;
          const retained = await createCliApprovalsArtifactStore({ credentials: params.execution.credentials,
            serverId: params.execution.serverId, serverHttpBaseUrl: resolveServerHttpBaseUrl() }).findWorkflowDiscussionReplyApproval({
            serverIdentityId: params.execution.serverIdentityId, accountId: params.accountId, machineId: params.machineId,
            producer: publication.producer, origin: publication.discussion, authorization: accepted.authorization,
          }, { signal });
          return retained ? { kind: 'approval', artifactId: retained.artifactId } : undefined;
        },
        ...(params.execution.action?.observeApproval ? { observeApproval: async ({ artifactId, publication, signal }) => {
          signal?.throwIfAborted();
          unresolvedPublicationApprovals++;
          await reconcilePublicationAttention();
          const observed = await params.execution.action!.observeApproval!({ artifactId, actionId: 'discussion.reply',
            actionRequestId: 'kind' in publication ? deriveWorkflowDiscussionReplyLocalIdV1(publication.workflow)
              : deriveSessionMessageReplyReturnLocalIdV1({ sessionId: publication.requestSessionId,
                localId: publication.requestLocalId, acceptedTurnId: publication.acceptedTurnId }),
            authorization: accepted.authorization, signal: signal ?? claim.signal ?? new AbortController().signal });
          signal?.throwIfAborted();
          if (observed.ok) {
            unresolvedPublicationApprovals--;
            await reconcilePublicationAttention();
          }
          return observed;
        } } : {}),
        // Every newly claimed coordinator may retry retained transient return
        // custody. Equal control hints do not create a claim or a retry loop.
        retryFailedPublications: true,
        publish: createDiscussionReplyReturnPublisher({ credentials: params.execution.credentials,
          machineId: params.machineId, serverId: params.execution.serverId,
          workflowActionContext: buildWorkflowActionContext({ ...accepted, runId: claim.runId }, params.requesterWorkAttributionV1),
          serverHttpBaseUrl: resolveServerHttpBaseUrl(), signal: claim.signal ?? new AbortController().signal,
          ...(params.execution.postWorkflowMessage ? { postWorkflowMessage: params.execution.postWorkflowMessage } : {}),
          ...(params.execution.installationIdentity ? { installationIdentity: params.execution.installationIdentity } : {}),
          isCurrent: isPublicationEncryptionCurrent }),
        ...(claim.signal ? { signal: claim.signal } : {}),
      }) : null;
    const automationId = currentRun.origin.kind === 'automation' ? currentRun.origin.automationId : undefined;
    const prepareHeldAction = async ([actionId, input, context, options]: Parameters<WorkflowActionExecutor['executor']['prepare']>,
      review?: Parameters<NonNullable<WorkflowActionExecutor['prepareStep']>>[3]) => {
      const prepareSession = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && context && sessionStartup
        ? (await import('./heldWorkflowSessionStart')).prepareHeldSessionAction : undefined;
      const session = prepareSession && sessionStartup ? (actionContext: ActionExecutorContext) => prepareSession({
        credentials: params.execution.credentials, runId: claim.runId, serverId: params.execution.serverId,
        machineId: params.machineId, workDepth: accepted.workDepth, directory: accepted.workspaceTarget.project.directory,
        machineAdmissionTransport: params.execution.machineAdmissionTransport, sessionStartup, runStartupScope,
      }, input, actionContext) : undefined;
      const pressed = params.execution.enrolledRunAdmission?.pressed;
      // A pressed Run can prepare its recorded Action, but must never fall back to the computer owner's sign-in.
      return (!pressed && context ? session?.(context) : null)
          ?? (context && (!pressed || review || actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1) && materializedLeaves.some(leaf => leaf.kind === 'action' && leaf.actionId === actionId)
            ? await (await import('./heldWorkflowAction')).prepareEnrolledRunAction({
            credentials: params.execution.credentials, runId: claim.runId, serverId: params.execution.serverId,
            serverIdentityId: params.execution.serverIdentityId, serverHttpBaseUrl: resolveServerHttpBaseUrl(), machineId: params.machineId,
            ...(params.execution.enrolledRunAdmission ? { admission: params.execution.enrolledRunAdmission } : {}),
            isAcceptedStep: async (creationKey, stepActionId) => Boolean(await durableStore.resolveAdmittedStep(accepted, creationKey, stepActionId)),
            prepare: (signed, reviewOptions) => params.execution.action!.executor.prepare(actionId, input, signed,
              pressed && session ? { ...(reviewOptions ?? options), retainSessionBirth: true } : reviewOptions ?? options),
            ...(pressed && session ? { prepareScopedSessionStart: session } : {}),
          }, actionId, input, context, review) : null)
          ?? (pressed ? { kind: 'settled' as const,
            result: { ok: false as const, errorCode: 'credential_scope_denied', error: 'credential_scope_denied', effectAttempted: false } }
            : await params.execution.action!.executor.prepare(actionId, input, context, options));
    };
    const actionVisibleTeamId = readAdmittedWorkflowRunVisibleTeamIdV1(encryption.runCrypto.mode, accepted, initial.keyCensus);
    const nameGoalCaller = (prepare: WorkflowActionExecutor['executor']['prepare']): WorkflowActionExecutor['executor']['prepare'] =>
      (actionId, input, context, options) => prepare(actionId, input,
        actionId === SESSION_GOAL_ACTION_IDS_V1.set && context ? nameWorkflowGoalAccount(context, params.accountId) : context, options);
    const action = params.execution.action && { ...params.execution.action,
      async resolveBrowserFill(...[input, invocationRecordId, machineId]: Parameters<NonNullable<WorkflowActionExecutor['resolveBrowserFill']>>) {
        const receipt = 'startChoicesReceipt' in accepted && typeof accepted.startChoicesReceipt === 'string'
          ? accepted.startChoicesReceipt : undefined;
        const parsed = WorkflowBrowserSecretFillInputV1Schema.safeParse(input);
        const home = params.execution.serverIdentityId;
        if (!parsed.success || !home || machineId !== params.machineId) return undefined;
        const { browserSessionId, viewId, locator, savedSecretReference } = parsed.data;
        if (!browserSessionId || !viewId || readBrowserSurfaceSessionAccountIdV1(browserSessionId) !== params.accountId) return undefined;
        const target = await params.execution.readBrowserCredentialTarget?.({ browserSessionId, viewId }, locator);
        if (!target) return undefined;
        const installationId = params.execution.enrolledRunAdmission?.machineAdmission.installationId
          ?? params.execution.installationIdentity?.installationId;
        return {
          ...target, machineId, serverId: home, purpose: target.field.locator, savedSecretReference,
          executionOrigin: { kind: 'run' as const, runId: claim.runId, invocationRecordId },
          ...(installationId && receipt ? {
            startRecipientProof: { installationId, receipt },
          } : {}),
        };
      },
      executor: { ...params.execution.action.executor, prepare: nameGoalCaller(params.execution.action.executor.prepare) },
      ...(params.execution.enrolledRunAdmission?.pressed || (sessionStartup && params.execution.credentials.heldWorkflowRun) ? {
        executor: { ...params.execution.action.executor, prepare: nameGoalCaller((...args) => prepareHeldAction(args)) },
        ...(params.execution.enrolledRunAdmission?.pressed ? {
          openCodeModeMcpBroker: async () => {
            throw createActionExecuteFailureError({
              ok: false,
              errorCode: 'mcp_broker_unavailable',
              error: 'MCP tools are unavailable in Code steps for guest Runs on this computer.',
              effectAttempted: false,
            });
          },
          prepareCodeStep: async (input, context, review) => {
            const actionId = 'machines.command.run';
            const approval = await (await import('./heldWorkflowAction')).prepareWorkflowRunActionApproval({
              runId: claim.runId, actionId, input, context, review, pressed: true,
              plain: params.execution.enrolledRunAdmission?.pressed?.accountCurrentness.mode === 'plain',
              pin: params.execution.credentials.heldWorkflowRun?.stepApprovalAccountMlDsa65Pk,
              prepareAction: (preparedContext, options) => params.execution.action!.executor.prepare(actionId, input, preparedContext, options),
            });
            return approval.kind === 'settled' ? approval : undefined;
          },
        } : {}),
        ...(params.execution.enrolledRunAdmission?.pressed || params.execution.credentials.heldWorkflowRun?.stepApprovalAccountMlDsa65Pk ? {
          prepareStep: (actionId, input, context, review) => prepareHeldAction([actionId, input, context], review),
        } : {}),
      } satisfies Partial<WorkflowActionExecutor> : {}),
      buildContext: async (execution: Parameters<WorkflowActionExecutor['buildContext']>[0]) =>
        await params.execution.action!.buildContext({ ...execution, visibleTeamId: actionVisibleTeamId,
          ...(automationId === undefined ? {} : { automationId }) }) };
    let paidWorkSettlementFailure: Error | undefined;
    const settlementSignal = claim.storageSignal;
    // Stop ends the Action's work signal while the worker still owns settlement.
    const settleActionObservation = readAutomaticPaidWorkOrigin(initial.run.origin) && createWorkflowPaidWorkSettlement({
      runId: claim.runId, parentAttempt: claim.attempt, machineId: params.machineId, storage,
      actionExecutor: params.execution.detachedRun.actionExecutor,
      resolveActionContext: async () => await params.resolveControllerContext({ runId: claim.runId, accepted,
        ...(settlementSignal ? { signal: settlementSignal } : {}) }),
      ...(settlementSignal ? { signal: settlementSignal } : {}),
    });
    const hasRunConsent = workflowRunHasConsent(currentRun, accepted);
    const takeStartCapacity = claim.acquireMachineStartCapacity
      && workflowRequiresMachineStartCapacityV1(accepted.materializedLeaves, accepted, claim.automationCause)
      ? async (signal?: AbortSignal) => {
        const waitsForCapacity = () => !runCancelCleanup
          && durableStore.read(rootInvocation.key)?.reason === WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1;
        await claim.acquireMachineStartCapacity!(signal, async () => {
          if (runCancelCleanup || waitsForCapacity()) return;
          await durableStore.commitFact({ key: rootInvocation.key, lifecycle: 'running',
            reason: WORKFLOW_RUN_MACHINE_START_CAPACITY_WAIT_V1 });
        });
        signal?.throwIfAborted();
        if (waitsForCapacity()) await durableStore.commitFact({ key: rootInvocation.key, lifecycle: 'running' });
      } : undefined;
    const createPermissionRequestStore = (key: string) => new AgentStateRequestStore({
      target: durableStore.createInteractionPersistenceTarget(key),
      logPrefix: `[WORKFLOW ${claim.runId}]`,
    });
    const reviewDocument = readAdmittedReviewWorkflowDocumentV1(accepted);
    const goalAccount = { accountId: params.accountId, token: params.token,
      credentials: params.execution.credentials, origin: accepted.origin };
    const settleGoalCheck = createWorkflowGoalCheckSettlement(async input => {
      if (!isWorkflowGoalAccount(goalAccount, input.originSessionId)) return 'unavailable';
      const cause = automationOrigin?.cause;
      const scopeSessionId = initial.run.automationScopeSessionId;
      const batch = automationOrigin && cause?.kind === 'trigger' && scopeSessionId === input.originSessionId
        ? await readWorkflowGoalCheckBatchForTrigger(input.batch, {
            automationId: automationOrigin.automationId, sessionId: scopeSessionId,
            triggerId: cause.triggerId, expectedRevision: cause.triggerRevision,
          }, automationId => getAutomationDefinition({ token: params.execution.credentials.token,
            automationId, hostedWorkflowSite: true, ...(input.signal ? { signal: input.signal } : {}) }))
        : input.batch;
      return await publishWorkflowGoalCheck({
        ...input, batch, credentials: params.execution.credentials, machineId: params.machineId,
      });
    }, durableStore, createWorkflowGoalReviewReader({ ...goalAccount, serverHttpBaseUrl: resolveServerHttpBaseUrl(),
      execute: (actionId, input, context) => params.execution.detachedRun.actionExecutor.execute(actionId, input, context),
      buildActionContext: execution => params.execution.detachedRun.buildActionContext({ ...execution, workDepth: accepted.workDepth }),
    }));
    const reportAccount = {
      accountId: params.accountId,
      credentials: params.execution.credentials,
      serverId: params.execution.serverId,
      serverIdentityId: params.execution.serverIdentityId,
      serverHttpBaseUrl: resolveServerHttpBaseUrl(),
    };
    const { writeReport } = storage;
    const publishDeclaredReport = writeReport && placement?.kind === 'preset' && encryption.runCrypto.mode === 'plain'
      ? createDeclaredWorkflowStepReportPublication({
          machineId: params.machineId,
          publish: (target, bytes, signal) => writeReport(target, claim.attempt, bytes, signal),
        })
      : undefined;
    const settleReport = createWorkflowStepReportSettlement(createWorkflowStepReportPublication({
      ...reportAccount, machineId: params.machineId, admitRequesterArtifactCheckout: params.execution.admitWorkflowCheckout,
    }), publishDeclaredReport);
    const acceptedCause = automationOrigin?.cause;
    const chartSource = claim.sharedChartCheckArtifactId
      ? selectWorkflowMetricCheckNow(accepted.definition)?.source.input.viewRef : undefined;
    const sharedChartCheckClient = chartSource?.kind === 'literal' && isWorkflowJsonObject(chartSource.value)
      && chartSource.value.artifactId === claim.sharedChartCheckArtifactId ? createAutomationClaimClient({ token: params.token }) : undefined;
    const homeViewCheck = 'homeViewCheckCrossing' in accepted ? accepted.homeViewCheckCrossing : undefined;
    const coordinator = createWorkflowCoordinator({
      ...(homeViewCheck ? { homeViewCheck } : {}),
      ...(sharedChartCheckClient ? {
        tellSharedChartCheckRecipients: ({ runId, kind, crossing, signal }) =>
          sharedChartCheckClient.tellSharedChartCheckRecipients({
            runId, kind, crossing, mode: encryption.runCrypto.mode, signal, machineId: params.machineId, attempt: claim.attempt,
          }),
      } : {}),
      retainAnswerRecording(recording) { answerRecording = recording; },
      serverId: params.execution.serverId,
      browserAccountId: initial.keyCensus.ownerAccountId,
      keepPassedTestFilms: accepted.keepPassedTestFilms,
      finishPassedTestFilms: wantsTestStills && pullRequestPictures === 'all',
      ...(storage.writeFilm ? { publishTestFilm: ({ invocationId, keep, fullyPassed, failedAtMs, capture }) => {
        const publication = publishWorkflowTestFilm({ invocationId, keep, capture, signal: claim.storageSignal,
          ...(wantsTestStills && (pullRequestPictures === 'all' || !fullyPassed) ? { readStill: recording => {
            const still = takeWorkflowTestStill({ capture: recording, failedAtMs, signal: claim.storageSignal });
            testStills.set(invocationId, still);
            return still;
          } } : {}),
          accountId: initial.keyCensus.ownerAccountId, runId: claim.runId, parentAttempt: claim.attempt,
          crypto: encryption.runCrypto, writeFilm: storage.writeFilm!, executeStorage: storage.execute });
        films.add(publication);
        const forget = () => { films.delete(publication); };
        void publication.then(forget, forget);
        return publication;
      } } : {}),
      storageSignal: settlementSignal,
      cleanupStop: claim.cleanupStop,
      cannotBeContinued,
      ...(takeStartCapacity ? { takeStartCapacity } : {}),
      ...(settleActionObservation ? {
        reconcileRetainedUsage: createdAcceptedSnapshot === undefined && workflowMayHaveRetainedPaidWork(accepted),
        settleActionObservation: async (execution, output) => {
          try {
            await settleActionObservation(execution, output);
          } catch (cause) {
            paidWorkSettlementFailure = new Error('workflow_usage_settlement_pending', { cause });
            throw paidWorkSettlementFailure;
          }
        },
      } : {}),
      store: durableStore,
      settleReviewUpdate: row => durableStore.settleReviewUpdate(row, accepted, claim.signal),
      readSavedPrompt: async (artifactId, signal) => {
        const context = await params.resolveControllerContext({ runId: claim.runId, accepted,
          ...(automationOrigin ? { automation: { id: automationId!, cause: automationOrigin.cause } } : {}), signal });
        const response = await params.execution.detachedRun.actionExecutor.execute('prompt_doc.get', { artifactId }, context);
        if (!response.ok) throw createActionExecuteFailureError(response);
        return PromptDocReadResultV1Schema.parse(response.result).markdown;
      },
      readPriorWorkflowActionLook: async (blockId, actionId, current, previousSampleInput) => {
        const prior = await readPriorLook(blockId);
        const execution = prior?.progress.execution;
        if (!prior || execution?.kind !== 'action' || execution.actionId !== actionId) return undefined;
        let priorInput = execution.input;
        if (previousSampleInput !== undefined) {
          if (actionId !== ACTION_INVOKE_ACTION_ID_V1 || priorInput.requiredReadOnly !== true
            || !isWorkflowJsonObject(priorInput.input)) return undefined;
          const { [previousSampleInput]: _sample, ...operands } = priorInput.input;
          priorInput = { ...priorInput, input: operands };
        }
        if (!sameStrictJsonValue(priorInput, current)) return undefined;
        return {
          result: prior.progress.result,
          listReading: execution.listReading,
        };
      },
      ...(params.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: params.requesterWorkAttributionV1 } : {}),
      ...(params.waitForNewWorkAdmission ? { waitForNewWorkAdmission: params.waitForNewWorkAdmission } : {}),
      ...(params.homeReadConnection ? { homeReadConnection: params.homeReadConnection } : {}),
      ...(action ? { action, createReviewPermissionRequestStore: createPermissionRequestStore } : {}),
      ...(workflowActionUsesStepAdmissionWitness(currentRun, accepted, hasRunConsent) ? {
        resolveActionStepWitness: ({ recordId, context: actionContext }) => {
          if (runCancelCleanup) return undefined;
          const actionInvocation = durableStore.readCommittedBindingRow(recordId);
          if (!actionInvocation) return undefined;
          const ancestorRowsById = new Map<string, WorkflowInvocationBindingRow>();
          let parentId = !hasRunConsent ? undefined : actionInvocation.index.parentRecordId;
          while (parentId && !ancestorRowsById.has(parentId)) {
            const parentRow = durableStore.readCommittedBindingRow(parentId);
            if (!parentRow) break;
            ancestorRowsById.set(parentId, parentRow);
            parentId = parentRow.index.parentRecordId;
          }
          return createWorkflowStepAdmissionWitness({
            run: currentRun,
            accepted,
            nativeAccountId: params.accountId,
            context: actionContext,
            actionInvocation,
            openInvocation: durableStore.openInvocationBindingRow,
            readInvocation: durableStore.readInvocationBindingRow,
            revisions: durableStore.definitionRevisions,
            ...(ancestorRowsById.size > 0 ? { ancestorRowsById } : {}),
          });
        },
      } : {}),
      codeModePlacement: placement?.kind === 'in_place' || (placement?.kind === 'machine' && placement.configuredSandbox)
        ? 'sandbox' : 'machine',
      ...(workspaceSource ? { codeModeWorkspaceSource: workspaceSource } : {}),
      onReviewEntered: async ({ runId, invocation }) => await params.onReviewEntered?.({
        runId, review: { invocationId: invocation.recordId, attempt: String(invocation.attempt) },
      }),
      ...(accepted.resultDelivery?.kind === 'originating_discussion' ? { resolveDiscussionReplyParent: async ({ runId, invocation }) => {
        const destination = accepted.resultDelivery!;
        if (destination.kind !== 'originating_discussion') throw new WorkflowDiscussionPublicationUnavailable();
        const discussionAction = createDiscussionActionDeps({ credentials: params.execution.credentials,
          serverId: params.execution.serverId, serverHttpBaseUrl: resolveServerHttpBaseUrl() }).discussionAction!;
        return await resolveWorkflowDiscussionOrigin({ origin: { kind: 'discussion', discussion: destination.discussion,
          addressingMessageId: destination.messageId }, context: { serverId: params.execution.serverId,
          surface: 'cli', authority: 'account_automation', ...(claim.signal ? { signal: claim.signal } : {}) },
          discussionAction, replyTo: { credentials: params.execution.credentials, runId, invocation,
            ...(params.execution.serverIdentityId ? { serverIdentityId: params.execution.serverIdentityId } : {}) } });
      } } : {}),
      ...(publishDiscussionResult ? { onInvocationSettled: publishDiscussionResult } : {}),
      settleFinalActionReport: createWorkflowFinalActionReportSettlement({
        ...reportAccount,
        origin: accepted.origin,
        buildContext: ({ runId, recordId, signal }) => buildWorkflowActionContext({
          ...accepted, runId, invocationRecordId: recordId, automationId, automationCause: automationOrigin?.cause, signal,
        }, params.requesterWorkAttributionV1),
        resolveProjectKey: async signal => {
          const project = accepted.workspaceTarget.project;
          const refs = await params.resolveCurrentWorkspaceRefs?.(signal) ?? [];
          const serverId = reportAccount.serverIdentityId ?? reportAccount.serverId;
          const ref = project.workspaceRefId ? resolveWorkspaceRefById(refs, project.workspaceRefId, serverId)
            : resolveWorkspaceRefForMachineRoot(refs, { serverId, machineId: project.machineId, rootPath: project.checkoutRootPath });
          return ref ? projectWorkspaceRefV1(ref).projectKey : undefined;
        },
      }),
      settleStepResult: async input => await settleReport({
        step: input.step, result: await settleGoalCheck(input), runId: input.invocation.runId, recordId: input.invocation.recordId,
        sessionId: input.sessionId, directory: input.execution.workspace.directory,
        origin: input.execution.origin, signal: input.execution.signal, recordReportOutcome: input.recordReportOutcome,
      }),
      sessionContext: { ...createProductionWorkflowSessionContextReader({
        credentials: params.execution.credentials,
        machineId: params.machineId,
        originSessionId: accepted.origin?.originSessionId,
        homeReadConnection: params.homeReadConnection,
        runSessions: { runId: claim.runId, serverId: params.execution.serverId,
          readSteps: () => durableStore.listByLifecycle({ runId: claim.runId, lifecycles: WORKFLOW_INVOCATION_LIFECYCLES_V1 }) },
        ...(claim.signal ? { signal: claim.signal } : {}),
      }), ...(accepted.origin?.discussion ? createProductionWorkflowDiscussionContextReader({
        credentials: params.execution.credentials,
        serverId: params.execution.serverId,
        serverHttpBaseUrl: resolveServerHttpBaseUrl(),
        origin: accepted.origin?.discussion,
        ...(params.execution.serverIdentityId ? { serverIdentityId: params.execution.serverIdentityId } : {}),
        ...(claim.signal ? { signal: claim.signal } : {}),
      }) : {}) },
      rootInvocationRecordId: rootInvocation.recordId,
      prepareStep: async (executionParams) => {
        try {
          if (executionParams.executionTarget.kind === 'detached_run') {
            const preparedStep = await prepareWorkflowDetachedExecutionRunStep(
              detachedRunDeps,
              executionParams,
            );
            const retainedConversation = preparedStep.retainedConversation;
            const directory = retainedConversation?.directory;
            return {
              preparedStep,
              ...(directory
                ? {
                    conversationWorkspace: {
                      machineId: retainedConversation.machineId,
                      directory,
                    },
                  }
                : {}),
            };
          }
          const preparedStep = await conversations.prepare(executionParams);
          const freshPlacement = preparedStep.freshSession ? await prepareFreshSessionPlacement(executionParams) : undefined;
          if (freshPlacement) return { preparedStep, freshSession: true, freshSessionWorkspace: freshPlacement.workspace,
            ...(freshPlacement.poolWorkerStart ? { poolWorkerStart: freshPlacement.poolWorkerStart } : {}) };
          return {
            preparedStep,
            ...(preparedStep.freshSession ? { freshSession: true as const } : {}),
            ...(preparedStep.existing
              ? {
                  conversationWorkspace: {
                    machineId: preparedStep.existing.machineId,
                    directory: preparedStep.existing.directory,
                  },
                }
              : executionParams.participant?.kind === 'model' && executionParams.participant.launch.directory.kind === 'path'
                && (!executionParams.execution.workspace || executionParams.execution.workspace.kind === 'inherit')
                ? { conversationWorkspace: {
                    machineId: executionParams.participant.launch.executionTarget.machineId,
                    directory: executionParams.participant.launch.directory.path,
                  } }
              : {}),
          };
        } catch (error) {
          if (error instanceof WorkflowSessionTargetUnavailable) throw error;
          if (error instanceof WorkflowSessionCompositionError) {
            return { failure: { kind: 'failed', code: error.code,
              ...(error.details ? { reasonDetails: error.details } : {}) } };
          }
          if (error instanceof WorkflowExecutionRunCompositionError) {
            return {
              failure: {
                kind: error.code === 'workflow_permission_escalation_denied' ? 'failed' : 'needs_attention',
                code: error.code,
              },
            };
          }
          throw error;
        }
      },
      executeStep: createWorkflowStepExecutorDispatcher({
        session: createWorkflowSessionStepExecutor({
          credentials: params.execution.credentials,
          serverId: params.execution.serverIdentityId ?? params.execution.serverId,
          homeOrigin,
          workDepth: accepted.workDepth,
          resolveRoleInstructions,
          readSavedAppFeatures: async ({ workspace, signal }) => workspace.machineId === params.machineId
            ? await readSavedAppFeatures(workspace.directory, signal) : null,
          ...(action ? { action } : {}),
          materializeReview: async input => {
            const context = await detachedRunDeps.buildActionContext({ ...input.params, workDepth: accepted.workDepth });
            return await materializeAuthorizedWorkflowSessionReview(input, context, {
              credentials: params.execution.credentials,
              actionExecutor: params.execution.detachedRun.actionExecutor,
              resolveReviewServices: params.execution.detachedRun.actionExecutor.resolveReviewServices,
              reviewAuthorization: params.execution.enrolledRunAdmission?.pressed?.reviewAuthorization,
              serverId: params.execution.serverIdentityId ?? params.execution.serverId,
              readTryItView: params.execution.readTryItView,
              ...(input.params.sourceKey === '$root' && reviewDocument ? { reviewDocument } : {}),
            });
          },
          ...(params.execution.sessionInput ? { sessionInput: params.execution.sessionInput } : {}),
          ...(params.execution.originSessionInput ? { originSessionInput: params.execution.originSessionInput } : {}),
          ...(params.execution.readInputContinuation ? { readInputContinuation: params.execution.readInputContinuation } : {}),
          prepareConversation: async (executionParams) => await conversations.prepare(executionParams),
          materializeConversation: async (prepared, executionParams) => {
            const conversation = await conversations.materialize(prepared, executionParams);
            return {
              sessionId: conversation.sessionId,
              machineAdmissionTransport: params.execution.machineAdmissionTransport,
            };
          },
        }),
        detachedRun: createWorkflowDetachedExecutionRunStepExecutor(detachedRunDeps),
      }),
      resolveWorkspace: createCoordinatorWorkspaceResolver({
        store: durableStore,
        projectWorkspace: runSandbox ? { ...accepted.workspaceTarget.project, directory: runSandbox.directory,
          checkoutRootPath: runSandbox.rootPath } : accepted.workspaceTarget.project,
        ...(workspaceSource ? { workspaceSource } : {}),
        ...(accepted.workspaceTarget.originalCommittedRevision
          ? { originalCommittedRevision: accepted.workspaceTarget.originalCommittedRevision }
          : {}),
        ...(accepted.workspaceTarget.expectedHeadSha
          ? { expectedHeadSha: accepted.workspaceTarget.expectedHeadSha } : {}),
        ...(claim.signal ? { signal: claim.signal } : {}),
        ...(params.workspaceScm ? { scm: params.workspaceScm } : {}),
        ...(params.machineOwnRuntime && accountEncryption && !cannotBeContinued && !workspaceSource && claim.signal
          && automationOrigin && pullRequestCause?.kind === 'trigger' && pullRequestCause.triggerKind === 'pluginEvent'
          && accepted.workspaceTarget.expectedHeadSha ? {
          async fetchExpectedHead({ sourcePath, expectedHeadSha }) {
            const { signal, automationEvidenceEnvelope, triggerDefinitionEnvelope } = claim;
            const pluginId = pullRequestCause.evidence.eventRef.pluginId;
            const provider = pluginId === GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId ? 'github'
              : pluginId === GITLAB_DEPLOYMENT_PUSH_EVENT_REF_V1.pluginId ? 'gitlab' : null;
            if (!provider || automationEvidenceEnvelope == null || triggerDefinitionEnvelope == null) return null;
            const reader = createAutomationStoredContentReader(accountEncryption, signal);
            try {
              signal?.throwIfAborted();
              const [triggerPayload, triggerEvidence] = await Promise.all([
                reader.open(triggerDefinitionEnvelope, 'automation_trigger_definition'),
                reader.open(automationEvidenceEnvelope, 'automation_trigger_evidence'),
              ]);
              const trigger = readBoundPluginEventTrigger(automationOrigin.automationId, pullRequestCause, triggerPayload);
              if (trigger?.kind !== 'available') return null;
              const definition = AutomationEventTriggerDefinitionStoredPayloadV1Schema.safeParse(trigger.definition);
              if (!definition.success) return null;
              const fullOccurrence = AutomationRunPluginEventTriggerEvidenceV1Schema.safeParse(triggerEvidence);
              const occurrence = fullOccurrence.success ? fullOccurrence : AutomationPluginEventOccurrenceEvidenceV1Schema.safeParse(triggerEvidence);
              if (!occurrence.success || !matchesCauseEvidence(pullRequestCause, occurrence.data)
                || (fullOccurrence.success && fullOccurrence.data.sourceInstanceId !== definition.data.sourceInstanceId)) return null;

              const pr = ScmHostingPullRequestLifecycleV1Schema.safeParse(asRecord(occurrence.data.payload).pullRequest);
              const config = asRecord(definition.data.sourceConfig);
              const saved = asRecord(config.repository);
              const base = normalizeScmHostingRepositoryIdentity({ kind: provider,
                deployment: provider === 'github' ? 'https://github.com' : saved.baseUrl, repository: saved.nameWithOwner });
              if (!pr.success || pr.data.headSha?.toLowerCase() !== expectedHeadSha || !base
                || !sameScmHostingRepositoryIdentity(pr.data.baseRepository, base)
                || (pr.data.baseRepositoryId !== undefined && pr.data.baseRepositoryId !== saved.repositoryId)) return null;

              const credentialRef = QualifiedConnectedAccountRefSchema.safeParse(config.credentialRef);
              const account = provider === 'github' ? await readTriggerGithubAccount(trigger)
                : credentialRef.success ? credentialRef.data : null;
              if (!account) return null;
              const providerId = provider === 'github'
                ? (await import('@happier-dev/plugins-scm-github/daemon')).GITHUB_SCM_HOSTING_PROVIDER_ID
                : (await import('@happier-dev/plugins-scm-gitlab')).GITLAB_SCM_HOSTING_PROVIDER_ID;
              // GitLab's saved deployment can include a mount path. Both forges serve change refs from the base repository.
              const repositoryPath = String(saved.nameWithOwner).split('/').map(encodeURIComponent).join('/');
              const cloneUrl = `${base.deployment}/${repositoryPath}.git`;
              const selected = await withRepositoryAccountSelection({ providerId, account, operationId: claim.runId, signal },
                async registry => {
                  await fetchWorkspacePullRequestHead({ provider, number: pr.data.number, sourcePath, cloneUrl,
                    expectedCommitSha: expectedHeadSha, useConnectedAccount: true, registry, signal });
                  return true;
                });
              signal?.throwIfAborted();
              return selected === null ? { ok: false, code: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED } : true;
            } catch (error) {
              signal?.throwIfAborted();
              const code = asRecord(error).code;
              // Another push moved the change on: the admitted commit is no longer served.
              if (code === 'approval_stale') return null;
              const failure = WorkflowWorkspaceResolutionV1Schema.safeParse({ ok: false, code });
              if (failure.success && !failure.data.ok) return failure.data;
              throw error;
            } finally {
              reader.dispose();
            }
          },
        } : {}),
      }),
    });
    claim.registerReviewHoldRefresh?.(coordinator.refreshReviewHolds);
    claim.registerSessionCopySource?.(request => {
      if (claim.signal?.aborted || currentRun.machineId !== params.machineId || request.accountId !== params.accountId
        || request.accountId !== currentRun.ownerAccountId || request.runId !== claim.runId) return undefined;
      const invocation = durableStore.readCommittedBindingRow(request.invocationId);
      const machineId = invocation?.progress.workspace?.descriptor?.machineId;
      const copyPlacement = machineId && projectCopyPlacement(machineId);
      return copyPlacement && matchesCommittedWorkflowSessionCopySource({ request, invocation, placement: copyPlacement })
        ? { signal: claim.signal } : undefined;
    });
    claim.registerRunRevisionSubmission?.(submission =>
      durableStore.acceptDefinitionRevision(submission, accepted, params.isAcceptedAuthorizationCurrent, claim.signal));
    const observationTriggerId = claim.automationCause?.kind === 'trigger' ? claim.automationCause.triggerId : undefined;
    let observationSourceScope: readonly (string | number)[] | undefined;
    if (observationTriggerId !== undefined && accepted.definition.observationFingerprint !== undefined) {
      if (accepted.source.kind === 'catalog') {
        observationSourceScope = ['catalog', accepted.source.ref, accepted.source.version];
      } else if (accepted.source.kind === 'repo') {
        observationSourceScope = ['repo', accepted.source.workflow, accepted.source.digest];
      } else if ((accepted.source.kind === 'saved' || accepted.source.kind === 'automation')
        && accepted.source.definitionId !== undefined && workflowRevision !== undefined) {
        observationSourceScope = ['saved', accepted.source.definitionId, workflowRevision.headerVersion, workflowRevision.bodyVersion];
      } else if (accepted.source.kind === 'inline' || (accepted.source.kind === 'automation' && workflowRevision === undefined)) {
        const body = createCanonicalJsonSigningInput(accepted.authoredDefinition ?? accepted.definition);
        observationSourceScope = ['inline', createHash('sha256').update(body).digest('base64url')];
      }
    }

    let previousObservationFingerprint: Readonly<{ fingerprint: JsonValue; workflowRevision?: WorkflowArtifactRevisionV1 }> | undefined;
    // Old checkpoints carry Artifact versions only. Resolve other accepted
    // sources through the source-scoped reservation on the accepted Run.
    if (observationSourceScope === undefined && accepted.definition.observationFingerprint !== undefined && claim.lastSucceededRun) {
      try {
        const previous = claim.lastSucceededRun;
        const census = WorkflowRunRecipientCensusResponseV1Schema.parse(await storage.execute({
          operation: 'run-key.census', runId: previous.runId,
        }, claim.signal ? { signal: claim.signal } : {}));
        const key = await resolveWorkflowRunDataKeyV1({ encryption: runEncryption, census });
        if (key.kind === 'available' && census.runId === previous.runId && census.ownerAccountId === params.accountId) {
          const opened = openWorkflowCheckpointStoredEnvelopeV1({
            ...openMode(key.encryption),
            binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: previous.runId },
            envelope: parseWorkflowStoredContentEnvelopeV1(previous.checkpointEnvelope),
          });
          if (opened.kind === 'available' && opened.content.observationFingerprint !== undefined) {
            previousObservationFingerprint = {
              fingerprint: opened.content.observationFingerprint,
              ...(opened.content.observationFingerprintRevision !== undefined
                ? { workflowRevision: opened.content.observationFingerprintRevision }
                : {}),
            };
          }
        }
      } catch {
        claim.signal?.throwIfAborted();
        // Unreadable historical checkpoint never suppresses a fresh observation.
      }
    }
    const compareManualObservation = initial.compareObservation === true;
    const bypassObservationDedupe = claim.automationCause?.kind === 'manual' && !compareManualObservation;
    const observationMaterial = accountEncryption?.material?.material;
    const deriveObservationReservationKey = observationMaterial === undefined ? claim.deriveObservationReservationKey
      : () => observationMaterial.type === 'contentRoot'
        ? observationMaterial.contentRoot.slice()
        : resolveAccountContentSecretKey(observationMaterial);
    const candidateRecipe = !accepted.testSelection && !('executionSeed' in accepted && accepted.executionSeed)
      ? readSessionWorkSuggestionRecipeV1(accepted.authoredDefinition) : undefined;
    const supportedSource = candidateRecipe?.sourceActionIds.length ? await readConnectedWorkSuggestionActionId() : undefined;
    const suggestionRecipe = candidateRecipe?.sourceActionIds.every(source => source === supportedSource) ? candidateRecipe : undefined;
    const workSuggestion = suggestionRecipe ? readSessionWorkSuggestionSelectionV1(suggestionRecipe, inputs) : undefined;
    const observationLocator = accepted.definition.observationFingerprint;
    const canReserveObservation = observationLocator !== undefined && (observationTriggerId !== undefined || compareManualObservation);
    if (canReserveObservation && accountWitness.mode === 'e2ee' && deriveObservationReservationKey === undefined) {
      return { state: 'failed', reason: 'content_unavailable' };
    }
    function observationDigest(value: unknown): string {
      const canonical = createCanonicalJsonSigningInput(value);
      if (deriveObservationReservationKey === undefined) return createHash('sha256').update(canonical).digest('base64url');
      const secret = deriveObservationReservationKey();
      try { return createHmac('sha256', secret).update(canonical).digest('base64url'); }
      finally { secret.fill(0); }
    }
    let comparisonScope: string | undefined;
    if (compareManualObservation && observationLocator) {
      const binding = accepted.authorization.externalActionExecutionAuthorization?.binding;
      const { principal, admittedPermissionCeiling, callerLimits, sourceAuthority } = accepted.authorization;
      const attribution = accepted.origin?.actionRequestAttributionV1;
      const requester = accepted.origin?.authenticatedStarterV1?.requester ?? attribution?.requester ?? null;
      const reader = observationLocator.kind === 'result' ? accepted.materializedLeaves.find(leaf =>
        leaf.kind === 'action' && leaf.blockId === observationLocator.producer.blockId) : undefined;
      const inputs = Object.fromEntries(Object.entries(accepted.inputs).filter(([name]) =>
        observationLocator.kind !== 'input' || observationLocator.name !== name));
      const source = accepted.source;
      const definitionSource = source.kind === 'repo' ? [source.kind, source.workflow]
        : source.kind === 'catalog' ? [source.kind, source.ref, source.version]
        : source.kind === 'inline' ? [source.kind, source.sourceArtifactId ?? null]
        : [source.kind, source.definitionId ?? null];
      comparisonScope = observationDigest(['happier:workflow-manual-comparison:v1', definitionSource, observationLocator,
        reader?.kind === 'action' ? [reader.actionId, reader.actionInput ?? null] : suggestionRecipe?.sourceActionIds ?? null,
        accepted.subject ?? null, accepted.workspaceTarget.project, accepted.visibleTeamId ?? null, inputs,
        principal, requester, attribution?.persona ?? null, admittedPermissionCeiling, callerLimits ?? null, sourceAuthority ?? null,
        binding && !('authentication' in binding) ? binding.grant : null]);
    }
    const reserveObservation = !canReserveObservation ? undefined : async (fingerprint: JsonValue) => {
      // Preserve scheduled reservation digests. A manual scope names the admitted
      // source, subject and requester separately from its changing evidence.
      const triggerReading = observationSourceScope === undefined
        ? ['happier:workflow-observation-reservation:v1', observationTriggerId,
          workflowRevision?.headerVersion ?? null, workflowRevision?.bodyVersion ?? null, fingerprint]
        : ['happier:workflow-observation-reservation:v2', observationTriggerId, observationSourceScope, fingerprint];
      const key = observationDigest(comparisonScope !== undefined
        ? ['happier:workflow-manual-observation:v1', fingerprint]
        : claim.eventSubject === undefined ? triggerReading
          : ['happier:workflow-event-observation-reservation:v1', claim.eventSubject, triggerReading]);
      const reservation = WorkflowRunObservationReservationResponseV1Schema.parse(await storage.execute({
        operation: 'observation.reserve', runId: claim.runId,
        parentAttempt: claim.attempt, accountCurrentness: accountWitness, key,
        ...(comparisonScope === undefined ? {} : { comparisonScope }),
      }, claim.signal ? { signal: claim.signal } : {}));
      return reservation.reserved;
    };
    const suggestionTriageSchema = workSuggestion?.sources.length
      ? (await import('@happier-dev/triage-protocol/v1').catch(() => undefined))?.TriageScanResultV1Schema
      : undefined;
    let suggestionEvidence: ReturnType<typeof readWorkSuggestionEvidence> | undefined;
    let observedFromCreation = createdRoot !== undefined;
    const runCoordinator = async (): Promise<WorkflowCoordinatorResult> => {
      const observesRunFromStart = observedFromCreation;
      observedFromCreation = false;
      logger.infoFile('[WORKFLOW] Run phase', { event: 'workflow_run_phase', runId: claim.runId,
        phase: 'coordinator_dispatch', timestamp: new Date().toISOString() });
      const releaseActivity = claim.registerLiveWorkProducer?.(coordinator.liveWorkProducer);
      const originSessionId = accepted.origin?.originSessionId;
      const releaseWorkCapacity = originSessionId && (durableStore.checkpoint.workCapacityShareV1 !== undefined
        || accepted.workCapacityShareV1 !== undefined)
        ? registerWorkflowWorkCapacityOwner({ serverId: params.execution.serverIdentityId ?? params.execution.serverId,
          accountId: params.accountId, originSessionId, runId: claim.runId }, durableStore)
        : undefined;
      try {
        const dispatch = () => withSharedUserScopedSocket(() => coordinator.run({ runId: claim.runId, definition: accepted.definition, inputs,
          planSaveStart: { project: accepted.workspaceTarget.project,
            requesterAccountId: readWorkflowRunStarterAccountIdV1(accepted.origin, initial.run.ownerAccountId) },
          testSelection: accepted.testSelection,
          ...('checkNow' in accepted && accepted.checkNow ? { checkNow: accepted.checkNow } : {}),
          ...(accepted.triggerEventValues ? { triggerEventValues: accepted.triggerEventValues } : {}),
          ...('executionSeed' in accepted && accepted.executionSeed ? { executionSeed: accepted.executionSeed } : {}),
          authoredDefinition: accepted.authoredDefinition,
          executionTarget: accepted.executionTarget,
          ...(runCancelCleanup ? { cancelCleanup: true } : {}),
          materializedLeaves: accepted.materializedLeaves,
          frozenChildren: accepted.frozenChildren,
          frozenChildrenSavedBy: accepted.frozenChildrenSavedBy,
          workDepth: accepted.workDepth,
          authorization: accepted.authorization,
          source: accepted.source,
          metadata: accepted.metadata,
          approvedOperation: accepted.approvedOperation,
          hasApprovedOperation: hasRunConsent,
          ...(accepted.origin ? { origin: accepted.origin } : {}),
          startedBy: accepted.startedBy,
          ...(initial.run.origin.kind === 'automation' && initial.run.origin.cause
            ? { automationCause: initial.run.origin.cause } : {}),
          ...(accepted.origin?.originSessionId ? { originSessionId: accepted.origin.originSessionId,
            ...(isSessionNamedByHeldWorkflowStart(params.execution.credentials, accepted.origin.originSessionId)
              ? { heldOrigin: { sessionId: accepted.origin.originSessionId, machineId: params.machineId } } : {}) } : {}),
          ...(previousObservationFingerprint ? { previousObservationFingerprint } : {}),
          ...(reserveObservation ? { reserveObservation } : {}),
          ...(workflowRevision !== undefined ? { workflowRevision } : {}),
          ...(workSuggestion ? { projectObservationFingerprint: (reading: JsonValue) => {
            suggestionEvidence = readWorkSuggestionEvidence(reading, workSuggestion, suggestionTriageSchema);
            return suggestionEvidence.fingerprint;
          } } : {}),
          ...(bypassObservationDedupe ? { bypassObservationDedupe: true } : {}),
          observesRunFromStart,
          ...(claim.signal ? { signal: claim.signal } : {}) }));
        return runSandbox ? await runWithWorkspaceSourceDemand(runSandbox.source, dispatch) : await dispatch();
      } catch (error) {
        if (initial.run.hasCleanup === true && classifyWorkflowAbort(claim.signal) === 'cancelled') {
          return { state: 'cancelled' };
        }
        if (claim.signal?.aborted || error instanceof WorkflowRuntimeInterruption) throw error;
        if (runCancelCleanup) {
          const snapshot = parseRunSnapshot(await storage.execute({ operation: 'get', runId: claim.runId }));
          if (snapshot.run.state === 'cancelled') {
            const settled = readSettledResult(snapshot.run, 'cancelled');
            return await handOverFinishedPublication(snapshot.run, settled, durableStore, true);
          }
          throw error;
        }
        const publicationUnavailable = error instanceof WorkflowDiscussionPublicationUnavailable;
        const storageFailure = readWorkflowRunStorageFailure(error);
        const deterministicDefect = error instanceof TypeError
          || error instanceof ReferenceError
          || error instanceof SyntaxError
          || error instanceof RangeError
          || error instanceof URIError
          || error instanceof EvalError;
        const executorDefect = deterministicDefect || (!publicationUnavailable && storageFailure === null && claim.endsRun?.(error))
          ? error instanceof Error ? error : new Error(String(error)) : null;
        if (!publicationUnavailable && storageFailure === null && !executorDefect) throw error;
        if (executorDefect) {
          logger.warnLocalFile('[WORKFLOW] Workflow coordinator failed with a deterministic executor defect; settling Run as failed', {
            runId: claim.runId,
            errorName: executorDefect.name,
            errorMessage: executorDefect.message,
          });
        }
        if (publicationUnavailable) {
          discussionPublicationPending = !error.terminal;
          // An Ask or unavailable append retains publication custody, not an
          // executable claim. Never replace Cancel with publication attention
          // or reopen an already-cancelled root on every lease reclaim.
          if (await durableStore.readControl() === 'cancel_requested') {
            return { state: 'cancelled' } satisfies WorkflowCoordinatorResult;
          }
        }
        // Preserve every admitted identity and completed result. Known
        // publication refusal needs visible attention; a storage 5xx can follow
        // a committed write; a deterministic JS executor defect cannot recover
        // on lease reclaim and must settle to a typed terminal failure instead
        // of hanging in `running`.
        // If storage is still unavailable, this write also fails and the
        // incumbent lease-reclaim owner remains responsible for recovery.
        const root = await durableStore.readByLogicalInvocation(rootRecordId);
        if (!root) throw error;
        const terminalFailure = executorDefect !== null || (publicationUnavailable && error.terminal);
        const reason = executorDefect ? 'workflow_execution_failed'
          : publicationUnavailable && error.pending ? 'approval_required'
          : publicationUnavailable && error.failure ? error.failure.code
          : publicationUnavailable ? 'workflow_discussion_publication_unavailable' : 'storage_unavailable';
        const defectMessage = executorDefect
          ? (executorDefect.message.trim().length > 0 ? `${executorDefect.name}: ${executorDefect.message.trim()}` : executorDefect.name).slice(0, 500)
          : undefined;
        try {
          await durableStore.commitFact({ key: root.key, lifecycle: terminalFailure ? 'failed' : 'needs_attention',
            reason,
            ...(storageFailure ? { failureCause: storageFailure.failureCause } : {}),
            // What a refused request says is for this computer's log.
            reasonMessage: executorDefect
              ? isAxiosError(error) ? undefined : defectMessage!
              : terminalFailure
              ? 'The accepted result is saved, but its Discussion return was refused. The native execution result is unchanged.'
              : publicationUnavailable && error.pending
              ? 'The accepted result is saved privately for Discussion publication. Resolve its approval request, then resume the run.'
              : publicationUnavailable
              ? 'The accepted result is saved, but Discussion publication is unavailable. Restore access or resolve the publication request, then resume the run.'
              : storageFailure!.message });
        } catch (error) {
          if (error instanceof WorkflowControlBoundary && error.state === 'cancelled') {
            return { state: 'cancelled' } satisfies WorkflowCoordinatorResult;
          }
          throw error;
        }
        return { state: terminalFailure ? 'failed' : 'interrupted', reason } satisfies WorkflowCoordinatorResult;
      }
      finally {
        releaseWorkCapacity?.();
        releaseActivity?.();
      }
    };
    if (claim.creationSetupFailure !== undefined && (await durableStore.listByLifecycle({ runId: claim.runId,
      lifecycles: WORKFLOW_INVOCATION_LIFECYCLES_V1 })).every(record => record.recordId === rootRecordId)) {
      return await settleCoordinatorResult({ state: 'failed', reason: claim.creationSetupFailure });
    }
    try {
      await takeStartCapacity?.(claim.signal);
    } catch (error) {
      if (initial.run.hasCleanup !== true || classifyWorkflowAbort(claim.signal) !== 'cancelled') throw error;
      return await settleCoordinatorResult({ state: 'cancelled' });
    }
    // After the first place, so that a Run taken over while it waits gives that place back.
    if (claim.onStepActivity) durableStore.observeStepActivity(claim.onStepActivity);
    if (initial.run.hasCleanup === true && classifyWorkflowAbort(claim.signal) === 'cancelled') {
      return await settleCoordinatorResult({ state: 'cancelled' });
    }
    claim.signal?.throwIfAborted();
    const runWithPaidWorkSettlement = async () => {
      paidWorkSettlementFailure = undefined;
      const result = await runCoordinator();
      // A paid Action fact is already durable. Leave this claim recoverable
      // before a transition retires its signed Usage authority.
      if (paidWorkSettlementFailure) throw paidWorkSettlementFailure;
      if (!workSuggestion || result.state !== 'succeeded') return result;
      const { sessions, sourceCoverage } = suggestionEvidence
        ?? readWorkSuggestionEvidence(result.finalOutput, workSuggestion, suggestionTriageSchema);
      const finalResult = result.finalResult;
      if (!finalResult) return { ...result, state: 'failed', reason: 'content_unavailable' } as const;
      const serverId = params.execution.serverIdentityId ?? params.execution.serverId;
      try {
        const workSuggestions: { sessionId: string; itemId: string; artifactId: string }[] = [];
        for (const [index, { sessionId, itemId, observation }] of sessions.entries()) {
          if (!('fingerprint' in observation)) continue;
          claim.signal?.throwIfAborted();
          const sessionRead = await readJoinedWorkSuggestionSessionInvocation(durableStore, claim.runId,
            finalResult.producerInvocation.recordId, index);
          if (sessionRead?.lifecycle !== 'completed') {
            return { ...result, state: 'interrupted', reason: 'content_unavailable' } as const;
          }
          const receipt = await publishWorkSuggestion({ sessionId, itemId, observation, serverId,
            credentials: params.execution.credentials, accountId: params.accountId, runId: claim.runId,
            invocationId: sessionRead.recordId, signal: claim.signal });
          if (receipt.revision && observation.kind === 'blocked') workSuggestions.push({ sessionId, itemId, artifactId: receipt.artifactId });
        }
        const value = { workSuggestions, sourceCoverage,
          sessionCoverage: sessions.map(({ sessionId, observation }) => ({ sessionId,
            kind: observation.kind === 'incomplete' ? 'refused' : 'complete' })) };
        const finished = { ...result, observedAgentTurns: 0,
          finalResult: { ...finalResult, result: { kind: 'json' as const, value } } };
        return workSuggestions.length === 0 && sessions.every(({ observation }) => observation.kind !== 'incomplete')
          && sourceCoverage.every(source => source.kind === 'complete')
          ? { ...finished, state: 'skipped', reason: 'no_work', skippedReason: 'no_work' } as const
          : finished;
      } catch (error) {
        if (claim.signal?.aborted) throw error;
        // The frontier and source invocation have already been committed. Resume
        // returns to publication and reuses the Run's original comparison.
        return { ...result, state: 'interrupted', reason: readActionErrorCodeV1(error) ?? 'storage_unavailable' } as const;
      }
    };
    let result = (!createdRoot && !runCancelCleanup
      ? await durableStore.resumeDaemonStoppedSessions(params.execution.credentials, claim.signal, drain)
      : undefined) ?? await runWithPaidWorkSettlement();
    while (result.state === 'waiting_for_review') {
      const { parkRevision } = result;
      if (parkRevision === undefined) throw new Error('workflow_review_park_token_missing');
      try {
        await durableStore.serialized(async () => {
          const parked = WorkflowRunSummaryV1Reader.parse(await storage.execute({ operation: 'transition',
            runId: claim.runId, parentAttempt: claim.attempt, accountCurrentness: encryption.witness,
            expectedRevision: parkRevision, state: 'waiting_for_review',
            checkpointEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
              ...sealMode(encryption), binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: claim.runId },
              checkpoint: durableStore.checkpoint })) }));
          durableStore.applyParentTransition(parked, durableStore.rootIndex!.lifecycle);
        });
        return result;
      } catch (error) {
        const snapshot = parseRunSnapshot(await storage.execute({ operation: 'get', runId: claim.runId }));
        if (snapshot.run.state === 'waiting_for_review') return result;
        if (snapshot.run.revision === parkRevision) throw error;
        const control = await durableStore.applyControlSnapshot(snapshot, true);
        if (control === 'cancel_requested') { result = { state: 'cancelled' }; break; }
        if (control === 'pause_requested') { result = { state: 'paused' }; break; }
        if (snapshot.run.state !== 'running' && snapshot.run.state !== 'claimed') throw error;
        // Human resolution invalidated R. Re-enter the same claim and exact
        // held pipelines; refreshing the store cannot authorize parking.
        result = await runWithPaidWorkSettlement();
      }
    }
    return await settleCoordinatorResult(result);
    } finally {
      discardAnswerRecording();
      claim.signal?.removeEventListener('abort', discardAnswerRecording);
      claimSandboxLifetime.abort();
      runStartupScope.dispose();
    }

    async function settleCoordinatorResult(
      result: WorkflowCoordinatorResult,
      conflictSnapshot?: RunStorageSnapshot,
    ): Promise<WorkflowClaimCoordinationResult> {
      const purposeResult = accepted.definition.purpose && (result.state === 'failed' || result.state === 'cancelled')
        ? result : undefined;
      const originalFailure = cancellation?.originalFailure;
      const reason = originalFailure?.reason ?? recoveryFailure ?? (runCancelCleanup ? result.reason : purposeResult?.reason);
      const reasonMessage = (originalFailure ?? purposeResult)?.reasonMessage;
      const cancelledResult: WorkflowCoordinatorResult = { state: 'cancelled',
        ...(reason === undefined ? {} : { reason }),
        ...(reasonMessage === undefined ? {} : { reasonMessage }) };
      // Cancellation is the terminal authority even when it races the last
      // admitted leaf. A pause that arrives after all authored work completed is
      // intentionally allowed to settle that completed work normally.
      const useFrontierReceipt = result.state === 'succeeded' && !conflictSnapshot && durableStore.hasRunningFrontierReceipt;
      const control = useFrontierReceipt ? 'running'
        : await (conflictSnapshot ? durableStore.applyControlSnapshot(conflictSnapshot, true) : durableStore.readControl());
      if (control === 'cancel_requested' || runCancelCleanup) discardAnswerRecording();
      if (control === 'cancel_requested' && !runCancelCleanup && initial.run.hasCleanup === true && !recoveryFailure) {
        const snapshot = await durableStore.handOver();
        if (snapshot.run.state === 'cancelled') {
          const settled = readSettledResult(snapshot.run, 'cancelled');
          return await handOverFinishedPublication(snapshot.run, settled, durableStore, true);
        }
        // The incumbent has drained its ordinary pipelines. Cleanup consumes
        // the same admitted claim with the worker's lifetime, without the
        // cancellation signal that just stopped ordinary work.
        if (durableStore.rootIndex?.lifecycle === 'cancel_requested') {
          const original = result.state === 'failed' ? result : purposeResult;
          return await coordinate({ ...claim, signal: claim.storageSignal }, films, {
            snapshot, pullRequestPublication,
            ...(original?.reason ? { originalFailure: { reason: original.reason, reasonMessage: original.reasonMessage } } : {}),
          });
        }
      }
      if (control === 'cancel_requested' || runCancelCleanup) {
        if (runCancelCleanup && control === 'cancel_requested') {
          const snapshot = parseRunSnapshot(await storage.execute({ operation: 'get', runId: claim.runId }));
          if (snapshot.run.state === 'cancelled') {
            const settled = readSettledResult(snapshot.run, 'cancelled');
            return await handOverFinishedPublication(snapshot.run, settled, durableStore, true);
          }
        }
        const pendingStops = await durableStore.listByLifecycle({
          runId: claim.runId,
          lifecycles: ['cancel_requested', 'outcome_uncertain'],
        });
        for (const record of pendingStops) {
          if (record.recordId === durableStore.rootIndex?.id) continue;
          if (record.lifecycle === 'cancel_requested' && record.blockKind !== 'step' && record.blockKind !== 'action') {
            // Drained containers and cap-blocked frames have no physical input
            // to stop. Close the same durable row rather than retaining them as
            // child custody after the coordinator has unwound every pipeline.
            await durableStore.commitFact({ key: record.key, lifecycle: 'cancelled' });
          }
        }
        // Cancellation ends authored work, not unresolved child custody. Retain
        // pending custody for the terminal recovery owner instead of leaving the
        // parent claimable and replaying this same cancellation indefinitely.
        result = cancelledResult;
      }
      // Continue advances the batches. The reviewed rollout succeeds only if all required operations succeed.
      if (result.state === 'succeeded' && result.completedWithFailures
        && accepted.approvedOperation?.parent.actionId === MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1) {
        result = { ...result, state: 'failed', reason: 'machine_setup_child_failed' };
      }
      // Nobody could take this Run from here, so what stopped it is its end.
      if (cannotBeContinued && result.state === 'interrupted' && result.reason !== WORKFLOW_STEP_STOPPED_WITH_DAEMON) {
        result = { ...result, state: 'failed' };
      }
      let terminalState: WorkflowRunSummaryV1['state'] = result.state;
      const skippedErrorCode = terminalState === 'skipped' ? (result.skippedReason ?? result.reason) : undefined;
      const terminalReasonMessage = terminalState === 'skipped' ? result.skippedSummary : result.reasonMessage;
      if (((terminalState === 'skipped' || terminalState === 'failed')
        && (skippedErrorCode !== undefined || terminalReasonMessage !== undefined || result.failureCause !== undefined))
        || (terminalState === 'cancelled' && accepted.definition.purpose && result.reason !== undefined)) {
        const terminalReason = skippedErrorCode ?? result.reason;
        const rootRow = await durableStore.readByLogicalInvocation(rootRecordId);
        if (rootRow && rootRow.lifecycle !== terminalState) {
          await durableStore.commitFact({
            key: rootRow.key,
            lifecycle: terminalState,
            ...(terminalReason !== undefined ? { reason: terminalReason } : {}),
            ...(terminalReasonMessage !== undefined ? { reasonMessage: terminalReasonMessage } : {}),
            ...(result.failureCause !== undefined ? { failureCause: result.failureCause } : {}),
            ...(result.observedAgentTurns !== undefined ? { observedAgentTurns: result.observedAgentTurns } : {}),
          });
        }
      }
      if (answerRecording && (result.state !== 'succeeded' || result.completedWithFailures || claim.signal?.aborted)) {
        const count = answerRecording.count();
        discardAnswerRecording();
        answerRecording = undefined;
        try {
          const rootRow = await durableStore.readByLogicalInvocation(rootRecordId);
          if (rootRow) await durableStore.commitFact({ key: rootRow.key, lifecycle: rootRow.lifecycle,
            answerRecording: { status: 'unsaved', count, errorCode: 'browser_har_run_did_not_pass' } });
        } catch { logger.warn('[workflows] Browser recording outcome could not be published.'); }
      }
      const rootBeforeSettlement = durableStore.rootIndex;
      if (!rootBeforeSettlement) throw new Error('workflow_root_invocation_missing');
      let rootTerminal = projectWorkflowRootSettlementLifecycle(result.state, rootBeforeSettlement.lifecycle);
      const endFingerprint = result.state === 'succeeded' && accepted.definition.inputs.some((input) => input.name === 'diffFingerprint')
        ? await durableStore.readFinalReviewFingerprint(new Set(accepted.materializedLeaves
          ?.filter((leaf) => leaf.kind === 'action' && leaf.actionId === 'review.start').map((leaf) => leaf.blockId)))
        : undefined;
      const completedObservation = result.state === 'succeeded'
        || (result.state === 'skipped' && result.skippedReason === 'no_work');
      const releaseObservationReservation = completedObservation && result.completedWithFailures === true;
      const committedObservationFingerprint = completedObservation && !releaseObservationReservation
        ? result.observationFingerprint : undefined;
      const resultEnvelope = result.finalResult
        ? serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
          ...sealMode(encryption),
          binding: { v: 1, purpose: 'final_result', accountId: params.accountId, runId: claim.runId },
          finalResult: result.finalResult,
        }))
        : undefined;
      // Home's terminal transition owns the unsettled-custody check: the root
      // closes in it, and independent accepted inputs or review holds keep
      // custody pending for the existing terminal recovery path.
      const reviewOutcome = readWorkflowReviewEndOutcome(result.state);
      const reviewAuthorization = params.execution.enrolledRunAdmission?.pressed?.reviewAuthorization;
      const reviewFailure = reviewOutcome
        ? await settleWorkflowReviewRound({ runId: claim.runId, accepted, outcome: reviewOutcome,
          readInvocations: () => durableStore.listByLifecycle({ runId: claim.runId, lifecycles: WORKFLOW_INVOCATION_LIFECYCLES_V1 }),
          resolveReviewServices: params.execution.detachedRun.actionExecutor.resolveReviewServices,
          sessionReview: { credentials: params.execution.credentials, readTryItView: params.execution.readTryItView },
          reviewAuthorization,
          requesterWorkAttributionV1: params.requesterWorkAttributionV1,
        })
        : undefined;
      // Publish the Workflow result even if the Review still needs recovery.
      if (reviewFailure) logger.warnLocalFile('[WORKFLOW] Review settlement unavailable; Run custody remains pending', {
        runId: claim.runId, errorCode: readActionErrorCodeV1(reviewFailure.error) ?? 'action_failed',
      });
      const settleCustodyWhenClear = !discussionPublicationPending && !reviewFailure
        && projectWorkflowTerminalCustodySettlement(result.state) === 'settled';
      const discussionRound = await durableStore.readDiscussionRoundProgress();
      const publicationDiagnostic = pullRequestPublication?.readDiagnostic();
      const locatorRepairSearch = await readLocatorRepairSearchDiagnostic(result, durableStore);
      const settlement = await durableStore.serialized(async () => {
        const {
          endFingerprint: _priorFingerprint,
          terminalCancellation: _priorCancellation,
          observationFingerprint: _priorObsFingerprint,
          observationFingerprintRevision: _priorObsRevision,
          ...closingCheckpoint
        } = durableStore.checkpoint;
        const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
          ...sealMode(encryption), binding: { v: 1, purpose: 'checkpoint', accountId: params.accountId, runId: claim.runId },
          checkpoint: {
            ...closingCheckpoint,
            ...(terminalState === 'cancelled' && result.terminalCancellation ? { terminalCancellation: result.terminalCancellation } : {}),
            ...(publicationDiagnostic === undefined ? {} : { pullRequestPublication: publicationDiagnostic }),
            ...(locatorRepairSearch === undefined ? {} : { locatorRepairSearch }),
            ...(endFingerprint === undefined ? {} : { endFingerprint }),
            ...(committedObservationFingerprint === undefined
              ? {}
              : {
                  observationFingerprint: committedObservationFingerprint,
                  ...(workflowRevision !== undefined ? { observationFingerprintRevision: workflowRevision } : {}),
                }),
          },
        }));
        const transition = {
          operation: 'transition', runId: claim.runId, parentAttempt: claim.attempt,
          accountCurrentness: encryption.witness,
          state: terminalState, checkpointEnvelope,
          ...((terminalState === 'failed' || terminalState === 'interrupted' || terminalState === 'skipped' || runCancelCleanup) && (skippedErrorCode ?? result.reason)
            ? { errorCode: skippedErrorCode ?? result.reason } : {}),
          discussionRound,
          ...(resultEnvelope ? { resultEnvelope } : {}),
          ...(settleCustodyWhenClear ? { settleCustodyWhenClear: true } : {}),
          ...(releaseObservationReservation ? { releaseObservationReservation: true } : {}),
          ...(rootTerminal === rootBeforeSettlement.lifecycle ? {} : {
            invocationTransitions: [{ id: rootBeforeSettlement.id, expectedLifecycle: rootBeforeSettlement.lifecycle, expectedContentRevision: rootBeforeSettlement.contentRevision, lifecycle: rootTerminal }],
          }),
        } as const;
        const prepareSettlement = async (expectedRevision: number) => {
          const scopedOriginReport = params.scopedReportHome && encryption.runCrypto.mode === 'e2ee'
            && isWorkflowRunStartedByOriginAgentV1(accepted) && !accepted.origin?.executionRunStarter
            && (terminalState !== 'cancelled' || result.terminalCancellation === 'child_cancelled')
            ? await sealScopedWorkflowOriginReport({ home: params.scopedReportHome, accountId: params.accountId,
              accepted, run: { id: claim.runId, state: terminalState, attentionRequired: false },
              revision: expectedRevision + 1, finalResult: result.finalResult, signal: claim.signal })
            : undefined;
          return { ...transition, expectedRevision, ...(scopedOriginReport ? { scopedOriginReport } : {}) };
        };
        const prepared = await prepareSettlement(durableStore.revision);
        let committed: WorkflowRunSummaryV1;
        let reconciledLostReply = false;
        try {
          claim.signal?.removeEventListener('abort', discardAnswerRecording);
          committed = WorkflowRunSummaryV1Reader.parse(await storage.execute(prepared));
        } catch (error) {
          const snapshot = parseRunSnapshot(await storage.execute({ operation: 'get', runId: claim.runId }));
          if (useFrontierReceipt && snapshot.run.state === 'running' && isWorkflowParentCurrentnessConflict(error)) {
            return { retrySnapshot: snapshot } as const;
          }
          if (snapshot.run.state === 'cancelled') {
            result = snapshot.run.errorCode ? { state: 'cancelled', reason: snapshot.run.errorCode } : cancelledResult;
            terminalState = 'cancelled';
            rootTerminal = 'cancelled';
            committed = snapshot.run;
          } else {
            const persistedRoot = await durableStore.refreshRootIndex();
            // A conditional settlement commits either custody state Home chose.
            const custodyMatches = settleCustodyWhenClear || snapshot.run.workflowCustodyState === 'pending';
            const exactCommittedSettlement = snapshot.run.state === terminalState
              && snapshot.checkpointEnvelope === checkpointEnvelope
              && snapshot.resultEnvelope === (resultEnvelope ?? null)
              && custodyMatches
              && persistedRoot?.lifecycle === rootTerminal;
            if (exactCommittedSettlement) {
              // The transition committed and only its response was lost. Rejoin
              // the exact durable bytes; never replay the mutation.
              committed = snapshot.run;
              reconciledLostReply = true;
            } else if (snapshot.run.state === 'pause_requested') {
              // One control-aware CAS reconciliation is sufficient: either all
              // authored work completed and succeeds, or the paused boundary is
              // durably settled. A second conflict remains visible to recovery.
              committed = WorkflowRunSummaryV1Reader.parse(await storage.execute(await prepareSettlement(snapshot.run.revision)));
            } else {
              throw error;
            }
          }
        }
        durableStore.applyParentTransition(committed, rootTerminal);
        const settledTerminalCustody = !reconciledLostReply && isTerminalAutomationRunStateV3(committed.state)
          && committed.state !== 'cancelled' && committed.workflowCustodyState === 'settled';
        return { committed, settledTerminalCustody } as const;
      });
      if (settlement.retrySnapshot) return await settleCoordinatorResult(result, settlement.retrySnapshot);
      const { committed } = settlement;
      if (committed.state === 'succeeded' && answerRecording) {
        const recording = answerRecording;
        answerRecording = undefined;
        try {
          const rootRow = await durableStore.readByLogicalInvocation(rootRecordId);
          if (rootRow) {
            const fact = { key: rootRow.key, lifecycle: rootRow.lifecycle };
            let outcome: Awaited<ReturnType<typeof recording.finish>> | undefined;
            try {
              const publish = () => recording.finish(claim.storageSignal);
              outcome = runSandbox ? await runWithWorkspaceSourceDemand(runSandbox.source, publish) : await publish();
              await durableStore.commitFact({ ...fact, ...('kind' in outcome ? { suiteAnswerRecording: outcome } : { answerRecording: outcome }) });
            } catch (error) {
              // The file is already written. Only its status needs to reach Home.
              if (outcome && 'status' in outcome && outcome.status === 'saved') {
                await durableStore.commitFact({ ...fact, answerRecording: outcome });
              } else {
                const count = (outcome && 'kind' in outcome ? outcome.answers.length : outcome?.count)
                  ?? rootRow.answerRecording?.count ?? 0;
                const errorCode = (isAxiosError(error) ? readAxiosResponseErrorCode(error) : readActionErrorCodeV1(error))
                  ?? 'browser_har_recording_lost';
                await durableStore.commitFact({ ...fact, answerRecording: { status: 'unsaved', count, errorCode } });
              }
            }
          }
        } catch { logger.warn('[workflows] Browser recording outcome could not be published.'); }
        finally { recording.dispose(); }
      }
      const published = await handOverFinishedPublication(committed, result, durableStore);
      return settlement.settledTerminalCustody ? { ...published, settledTerminalCustody: true } : published;
    }
    } catch (error) {
      if (!detachForStop.signal.aborted) throw error;
      return { state: 'interrupted', reason: 'runtime_interrupted' };
    } finally {
      stop.dispose();
    }
  };
  return async (claim: WorkflowClaimForCoordination): Promise<WorkflowClaimCoordinationResult> => {
    const films = new Set<Promise<void>>();
    const result = await coordinate(claim, films);
    if (films.size === 0) return result;
    return { ...result, followUps: Promise.allSettled([...films, result.followUps]).then(() => {}) };
  };
}
